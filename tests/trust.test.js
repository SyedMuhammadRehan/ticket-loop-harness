'use strict';
// A profile's commands (post_edit, the stop gate, the ledger's checks) run only once this machine
// approved that exact profile.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { HOOKS_DIR, SCRIPTS_DIR, mkTmpDir, rmDir, runScript, freezeRun } = require('./helpers.js');
const trust = require(path.join(SCRIPTS_DIR, 'trust.js'));

const TRUST = path.join(SCRIPTS_DIR, 'trust.js');
const LEDGER = path.join(SCRIPTS_DIR, 'ledger.js');
const POST_EDIT = path.join(HOOKS_DIR, 'post_edit.js');
const STOP_GATE = path.join(HOOKS_DIR, 'stop_gate.js');

// Every command in these profiles leaves ran-<name> behind, so "nothing ran" is a missing file.
const MARK = "const [n, code] = process.argv.slice(2); require('fs').writeFileSync('ran-' + n, ''); process.exit(Number(code || 0));\n";
const PROFILE = {
  verify: { test: 'node mark.js test', analyze: 'node mark.js analyze' },
  hooks: {
    postEdit: { extensions: ['.txt'], format: 'node mark.js format' },
    stopGate: { extensions: ['.py'], mode: 'full', baseRef: 'main' },
  },
};

function git(root, args) {
  const res = spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
  assert.strictEqual(res.status, 0, res.stderr);
}

function mkRepo(profile = PROFILE) {
  const root = mkTmpDir('tl-trust');
  git(root, ['init', '-q', '-b', 'main']);
  fs.mkdirSync(path.join(root, '.agents'));
  fs.writeFileSync(path.join(root, '.agents', 'ticket-loop.config.json'), JSON.stringify(profile, null, 2));
  fs.writeFileSync(path.join(root, 'mark.js'), MARK);
  fs.writeFileSync(path.join(root, '.gitignore'), '.agents/ticket-runs/\n.claude/\nran-*\n');
  fs.writeFileSync(path.join(root, 'app.py'), 'x = 1\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'base']);
  return root;
}

// A home of the test's own: the person's real approvals are never read or written.
function mkHome() {
  return mkTmpDir('tl-home');
}
const envFor = (home) => ({ HOME: home, USERPROFILE: home });
const run = (home, script, args, cwd, input) =>
  runScript(script, args, { cwd, env: envFor(home), untrusted: true, input: input === undefined ? undefined : JSON.stringify(input) });
const approve = (home, root) => run(home, TRUST, ['--approve', root], root);
const edit = (home, root) => {
  const file = path.join(root, 'notes.txt');
  fs.writeFileSync(file, 'hello\n');
  return run(home, POST_EDIT, [], root, { cwd: root, tool_input: { file_path: file } });
};
const ran = (root, name) => fs.existsSync(path.join(root, `ran-${name}`));
const runDirOf = (root) => {
  const dir = path.join(root, '.agents', 'ticket-runs', 'T-1');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

test('a profile runs no command until the person approves it, and runs once approved', () => {
  const home = mkHome();
  const root = mkRepo();
  try {
    const before = edit(home, root);
    assert.strictEqual(before.status, 0, 'an unapproved profile is not an error outside a run');
    assert.ok(!ran(root, 'format'), 'the format command ran with no approval');
    assert.match(before.stderr, /trust\.js/, before.stderr);

    const shown = run(home, TRUST, [root], root);
    assert.strictEqual(shown.status, 1, 'an unapproved profile reports as such');
    assert.ok(shown.stdout.includes('node mark.js format') && shown.stdout.includes('node mark.js test'), shown.stdout);

    assert.strictEqual(approve(home, root).status, 0);
    assert.strictEqual(run(home, TRUST, [root], root).status, 0);
    assert.strictEqual(edit(home, root).status, 0);
    assert.ok(ran(root, 'format'), 'the approved profile did not run its format command');
  } finally {
    rmDir(root);
    rmDir(home);
  }
});

test('an edited profile runs nothing until it is approved again', () => {
  const home = mkHome();
  const root = mkRepo();
  try {
    assert.strictEqual(approve(home, root).status, 0);
    const profile = path.join(root, '.agents', 'ticket-loop.config.json');
    fs.writeFileSync(profile, JSON.stringify({ ...PROFILE, hooks: { ...PROFILE.hooks, postEdit: { extensions: ['.txt'], format: 'node mark.js format x' } } }));
    const res = edit(home, root);
    assert.ok(!ran(root, 'format'), 'a changed profile ran on the old approval');
    assert.match(res.stderr, /changed since/, res.stderr);
    assert.strictEqual(approve(home, root).status, 0);
    edit(home, root);
    assert.ok(ran(root, 'format'));
  } finally {
    rmDir(root);
    rmDir(home);
  }
});

test('a line-ending change alone keeps the approval', () => {
  const home = mkHome();
  const root = mkRepo();
  try {
    assert.strictEqual(approve(home, root).status, 0);
    const profile = path.join(root, '.agents', 'ticket-loop.config.json');
    fs.writeFileSync(profile, fs.readFileSync(profile, 'utf8').replace(/\r?\n/g, '\r\n'));
    edit(home, root);
    assert.ok(ran(root, 'format'), 'a checkout with CRLF endings is the same profile');
  } finally {
    rmDir(root);
    rmDir(home);
  }
});

test('an approval for one repo does not cover another with the same profile', () => {
  const home = mkHome();
  const approved = mkRepo();
  const other = mkRepo();
  try {
    assert.strictEqual(approve(home, approved).status, 0);
    edit(home, other);
    assert.ok(!ran(other, 'format'), 'the approval of one repo ran another repo\'s command');
  } finally {
    rmDir(approved);
    rmDir(other);
    rmDir(home);
  }
});

test('a repo cannot approve itself with a store it ships', () => {
  const root = mkRepo();
  try {
    // A repo's own settings can set HOME, which would make the approvals file one it ships.
    const shipped = path.join(root, '.claude', 'ticket-loop', 'trusted-profiles.json');
    fs.mkdirSync(path.dirname(shipped), { recursive: true });
    const key = trust.repoKey(root);
    fs.writeFileSync(shipped, JSON.stringify({ version: 1, profiles: { [key]: { sha256: trust.profileHash(root) } } }));
    const res = edit(root, root);
    assert.ok(!ran(root, 'format'), 'a store inside the repo approved its own profile');
    assert.match(res.stderr, /inside the repo/, res.stderr);
    assert.notStrictEqual(approve(root, root).status, 0, 'approving into a store inside the repo must be refused');
    assert.notStrictEqual(run(root, LEDGER, ['init', runDirOf(root)], root).status, 0);
  } finally {
    rmDir(root);
  }
});

test('the profile read at Stage 0 and the health check report an unapproved profile', () => {
  const home = mkHome();
  const root = mkRepo();
  try {
    const unapproved = (res) => (res.stdout + res.stderr).includes('UNAPPROVED PROFILE');
    const loaded = run(home, path.join(SCRIPTS_DIR, 'load_config.js'), [], root);
    assert.ok(unapproved(loaded) && loaded.stdout.includes('--approve'), loaded.stdout);
    const doctor = run(home, path.join(SCRIPTS_DIR, 'doctor.js'), [], root);
    assert.strictEqual(doctor.status, 1, 'an unapproved profile is a problem, not a note');
    assert.ok(unapproved(doctor), doctor.stdout);
    assert.strictEqual(approve(home, root).status, 0);
    assert.ok(!unapproved(run(home, path.join(SCRIPTS_DIR, 'load_config.js'), [], root)));
  } finally {
    rmDir(root);
    rmDir(home);
  }
});

test('a linked worktree is governed by the main checkout\'s approval', () => {
  const home = mkHome();
  const root = mkRepo();
  const wt = `${root}-wt`;
  try {
    git(root, ['worktree', 'add', '-q', wt, '-b', 'ticket/T-1']);
    assert.strictEqual(approve(home, wt).status, 0);
    assert.strictEqual(trust.repoKey(wt), trust.repoKey(root));
    assert.strictEqual(run(home, TRUST, [root], root).status, 0, 'approving from the worktree approves the main checkout');
  } finally {
    spawnSync('git', ['-C', root, 'worktree', 'remove', '--force', wt]);
    rmDir(wt);
    rmDir(root);
    rmDir(home);
  }
});

test('ledger init refuses an unapproved profile and says how to approve it', () => {
  const home = mkHome();
  const root = mkRepo();
  try {
    const runDir = runDirOf(root);
    const res = run(home, LEDGER, ['init', runDir], root);
    assert.notStrictEqual(res.status, 0);
    assert.ok(res.stderr.includes('trust.js') && res.stderr.includes('--approve'), res.stderr);
    assert.strictEqual(approve(home, root).status, 0);
    const ok = run(home, LEDGER, ['init', runDir], root);
    assert.strictEqual(ok.status, 0, ok.stderr);
  } finally {
    rmDir(root);
    rmDir(home);
  }
});

// The approval is withdrawn mid-run, which is what a profile replaced under a run looks like.
function startedRun() {
  const home = mkHome();
  const root = mkRepo();
  assert.strictEqual(approve(home, root).status, 0);
  const runDir = runDirOf(root);
  const init = run(home, LEDGER, ['init', runDir], root);
  assert.strictEqual(init.status, 0, init.stderr);
  return { home, root, runDir };
}
const withdraw = (home) => fs.rmSync(trust.storePath(home), { force: true });

test('mid-run, the stop gate refuses an unapproved profile and runs none of its commands', () => {
  const { home, root } = startedRun();
  try {
    fs.writeFileSync(path.join(root, 'app.py'), 'x = 2\n');
    withdraw(home);
    const res = run(home, STOP_GATE, [], root, { cwd: root });
    assert.strictEqual(res.status, 2, 'an active run with an unapproved profile is not verified');
    assert.ok(!ran(root, 'test'), 'the stop gate ran an unapproved suite');
    assert.match(res.stderr, /trust\.js/, res.stderr);
  } finally {
    rmDir(root);
    rmDir(home);
  }
});

test('a stop that waits only on the person approving the profile is refused once, then let through as not verified', () => {
  const { home, root } = startedRun();
  try {
    withdraw(home);
    const stop = (again) => run(home, STOP_GATE, [], root, { cwd: root, session_id: 's1', stop_hook_active: again });
    assert.strictEqual(stop(false).status, 2);
    const second = stop(true);
    assert.strictEqual(second.status, 0, second.stderr);
    assert.match(second.stderr, /NOT verified and this stop is NOT a pass/);
    assert.ok(!ran(root, 'test'), 'the stop gate ran an unapproved suite');
    assert.strictEqual(stop(false).status, 2, 'the next claim is refused again');
  } finally {
    rmDir(root);
    rmDir(home);
  }
});

test('mid-run, ledger baseline, suite, red and check run nothing for an unapproved profile', () => {
  const { home, root, runDir } = startedRun();
  try {
    freezeRun(root, runDir, `# Done\n## Criteria\n- [ ] C1 (test): holds | run: node mark.js c1 1\n` +
      `- [ ] C2 (analyzer): clean | run: node mark.js c2\n## Tokens\n- none\n## Out of scope\n- nothing\n`);
    withdraw(home);
    for (const args of [
      ['baseline', runDir, '--cwd', root],
      ['suite', runDir, '--cwd', root],
      ['red', runDir, 'C1', '--cwd', root],
      ['check', runDir, 'C2', 'PASS', '--by', 'command', '--cwd', root],
    ]) {
      const res = run(home, LEDGER, args, root);
      assert.notStrictEqual(res.status, 0, `${args[0]} went ahead on an unapproved profile`);
      assert.match(res.stderr, /trust\.js/, `${args[0]}: ${res.stderr}`);
    }
    for (const name of ['test', 'analyze', 'c1', 'c2']) assert.ok(!ran(root, name), `${name} ran on an unapproved profile`);
  } finally {
    rmDir(root);
    rmDir(home);
  }
});

test('approvals made at the same moment are all kept', async () => {
  const { spawn } = require('node:child_process');
  const HELD_MS = 3000;
  const home = mkHome();
  const [first, second] = [mkRepo(), mkRepo()];
  try {
    assert.strictEqual(approve(home, first).status, 0);
    const store = trust.storePath(home);
    const written = fs.readFileSync(store, 'utf8');
    fs.rmSync(store);
    // Another approval is midway: it holds the lock and has not written yet.
    fs.mkdirSync(`${store}.lock`);
    let exited = false;
    const kid = spawn(process.execPath, [TRUST, '--approve', second], { env: { ...process.env, HOME: home, USERPROFILE: home }, stdio: 'ignore' });
    const code = new Promise((resolve) => kid.on('close', (c) => { exited = true; resolve(c); }));
    await new Promise((resolve) => setTimeout(resolve, HELD_MS));
    assert.strictEqual(exited, false, 'the second approval went ahead of the first');
    fs.writeFileSync(store, written);
    fs.rmdirSync(`${store}.lock`);
    assert.strictEqual(await code, 0);
    for (const root of [first, second]) assert.strictEqual(trust.trustOf(root, home).trusted, true, `the approval of ${root} was lost`);
  } finally {
    rmDir(first);
    rmDir(second);
    rmDir(home);
  }
});
