'use strict';
// Runs a check's command to its deadline and fingerprints the worktree.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const OUTPUT_TAIL_LINES = 40;
// Enough output for the sealed tail however long its lines run, without holding all of it.
const CHECK_OUTPUT_KEEP_CHARS = 256 * 1024;

function tailOf(text, lines) {
  return String(text || '').replace(/\s+$/, '').split(/\r?\n/).slice(-lines).join('\n');
}

// Runs one shell command and kills its whole process tree at the deadline. A timeout on the
// shell alone orphans what the shell started — on Windows the command keeps running and holds
// its directory — so the deadline is enforced by this child, which can wait asynchronously.
const CRITERION_RUNNER = `
const { spawn, spawnSync } = require('child_process');
const [command, cwd, timeoutMs, keep] = JSON.parse(process.argv[1]);
const win = process.platform === 'win32';
const kid = spawn(command, { shell: true, cwd, detached: !win, windowsHide: true });
let out = '';
const take = (c) => { out = (out + c).slice(-keep); };
kid.stdout.on('data', take);
kid.stderr.on('data', take);
let timedOut = false;
const timer = setTimeout(() => {
  timedOut = true;
  if (win) spawnSync('taskkill', ['/pid', String(kid.pid), '/T', '/F'], { windowsHide: true });
  else { try { process.kill(-kid.pid, 'SIGKILL'); } catch (e) { kid.kill('SIGKILL'); } }
}, timeoutMs);
kid.on('error', (e) => take('\\n' + e.message));
kid.on('close', (code) => {
  clearTimeout(timer);
  process.stdout.write(JSON.stringify({ code: timedOut ? null : code, timedOut, out }));
});
`;
// Grace for the runner itself to report after it has killed the command.
const RUNNER_GRACE_MS = 30000;

// The criterion's own frozen command, run by the ledger rather than reported to it: a result
// "by command" is the exit code this process saw.
function runCriterion(command, cwd, timeoutMs, env = process.env) {
  return runCapturing(command, cwd, timeoutMs, env, CHECK_OUTPUT_KEEP_CHARS).result;
}

// The same run, returning the kept output beside the sealable result, and whether the start of
// the output was cut to fit.
function runCapturing(command, cwd, timeoutMs, env, keep) {
  const started = Date.now();
  const res = spawnSync(process.execPath, ['-e', CRITERION_RUNNER, JSON.stringify([command, cwd, timeoutMs, keep])], {
    encoding: 'utf8',
    timeout: timeoutMs + RUNNER_GRACE_MS,
    windowsHide: true,
    env,
    maxBuffer: keep * 2 + 1024 * 1024,
  });
  let ran;
  try {
    ran = JSON.parse(res.stdout);
  } catch {
    ran = { code: null, timedOut: false, out: `the command could not be run: ${(res.stderr || (res.error && res.error.message) || '').trim()}` };
  }
  return {
    result: {
      command,
      cwd: path.resolve(cwd).replace(/\\/g, '/'),
      exitCode: typeof ran.code === 'number' ? ran.code : null,
      ms: Date.now() - started,
      ...(ran.timedOut ? { timedOut: true } : {}),
      outputTail: tailOf(ran.out, OUTPUT_TAIL_LINES),
    },
    output: ran.out || '',
    truncated: String(ran.out || '').length >= keep,
  };
}

// What the worktree held when a command ran: HEAD, the uncommitted diff, and the untracked files.
// A red run and the pass that follows it must differ here, or no code changed between them.
function treeOf(cwd) {
  const run = (args) => spawnSync('git', ['-C', cwd, ...args], { maxBuffer: 256 * 1024 * 1024, timeout: 60000 });
  const head = run(['rev-parse', 'HEAD']);
  if (head.status !== 0) return null;
  const hash = crypto.createHash('sha256');
  hash.update(head.stdout);
  hash.update(run(['diff', 'HEAD', '--binary']).stdout || '');
  const untracked = String(run(['ls-files', '-o', '--exclude-standard', '-z']).stdout || '').split('\0').filter(Boolean).sort();
  for (const f of untracked) {
    hash.update(`\0${f}\0`);
    try {
      hash.update(fs.readFileSync(path.join(cwd, f)));
    } catch {
      hash.update('unreadable');
    }
  }
  return hash.digest('hex');
}

// The git tree a commit of the worktree's tracked files would have, staged new files included. A
// pass on uncommitted work and the commit made from it share this id, as do a squash and an empty
// commit; a commit sha would differ for each. Built in a scratch index, so the worktree's own
// index is not staged. The scratch index takes only the real index's file list and hashes each
// file afresh: a copied index carries its stat cache under a new file time, and git then takes a
// same-size edit made in that instant for unchanged.
// With { untracked: true } new files not yet added count too, as a commit of everything would
// carry them; that is the tree when nobody commits. Paths in `without` are left out of the tree.
function contentOf(cwd, { untracked = false, without = [] } = {}) {
  const scratch = path.join(os.tmpdir(), `tl-index-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  const env = { ...process.env, GIT_INDEX_FILE: scratch };
  const git = (args, opts = {}) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 120000, env, ...opts });
  try {
    const tracked = git(['ls-files', '-z'], { env: process.env });
    if (tracked.status !== 0) return null;
    if (git(['read-tree', 'HEAD']).status !== 0) return null;
    if (untracked) {
      if (git(['add', '-A', '--', '.']).status !== 0) return null;
    } else if (tracked.stdout && git(['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: tracked.stdout }).status !== 0) return null;
    if (without.length && git(['update-index', '--force-remove', '--', ...without]).status !== 0) return null;
    const tree = git(['write-tree']);
    return tree.status === 0 ? tree.stdout.trim() : null;
  } catch {
    return null;
  } finally {
    for (const f of [scratch, `${scratch}.lock`]) fs.rmSync(f, { force: true });
  }
}

// The tree of a commit with the paths in `without` left out; null when git cannot answer.
function treeWithout(cwd, rev, without) {
  const scratch = path.join(os.tmpdir(), `tl-index-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  const git = (args) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 120000, env: { ...process.env, GIT_INDEX_FILE: scratch } });
  try {
    if (git(['read-tree', rev]).status !== 0) return null;
    if (without.length && git(['update-index', '--force-remove', '--', ...without]).status !== 0) return null;
    const tree = git(['write-tree']);
    return tree.status === 0 ? tree.stdout.trim() : null;
  } finally {
    for (const f of [scratch, `${scratch}.lock`]) fs.rmSync(f, { force: true });
  }
}

module.exports = {
  treeWithout,
  runCriterion,
  runCapturing,
  treeOf,
  contentOf,
};
