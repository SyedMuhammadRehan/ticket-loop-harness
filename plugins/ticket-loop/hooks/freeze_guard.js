#!/usr/bin/env node
// PreToolUse hook: deny writes to frozen run artifacts and, while a ticket run is active,
// to the enforcement control plane. The decision logic lives in guard_policy.js; this file
// is the I/O shell (read stdin, work out whether a run is active, exit 0 or 2).
//
// Surfaces covered: Edit/Write/NotebookEdit (file_path / notebook_path), Bash/PowerShell
// (command, default-deny — see guard_policy.js), and Read/Grep, refused only on the chain and
// signing keys.
//
// Residual gaps, stated rather than implied: an agent that can run arbitrary code CAN still
// reach these files (a recursive search from an ancestor reads the chain key, and a tool
// surface this hook does not see can write). What changed is that every such route now requires a deliberate, unusual
// command that this hook denies by default, and `ledger.js verify` reports the result as
// TAMPERED afterwards. Enforcement here is tamper-EVIDENT, not tamper-PROOF.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const policy = require('./guard_policy.js');
const lib = require('./hook_lib.js');
const host = require('./agent_host.js');
const { noteRunStart, startVerdict, runContextVerdict, runContextWarning } = require('./start_context.js');

const LEDGER_TIMEOUT_MS = 15000;

// The same run detection every hook uses, orphaned chains included: a guard that reads only the
// run dirs is disarmed by deleting them.
const { activeRuns } = lib;

// The clearance mirror ledger.js writes. Read rather than shelled out to, because this hook
// runs on every single edit; the chain remains authoritative and the mirror is hook-protected.
// Unreadable or malformed means "nothing cleared", so a damaged mirror denies rather than
// opening every risk-tier path.
// Each clearance is held to the worktree on its run's ticket branch, so one run's clearance does
// not open the area in another run's worktree. A run with no such worktree has its clearances
// hold anywhere in the repo.
function clearances(runDirs, worktrees) {
  return (runDirs || []).flatMap((runDir) => {
    const own = worktrees.find((w) => w.branch === `refs/heads/ticket/${path.basename(runDir)}`);
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(runDir, 'clearances.json'), 'utf8'));
      return (parsed.cleared || []).filter((c) => c.glob).map((c) => ({ glob: c.glob, tree: own ? own.path : null }));
    } catch {
      // No mirror, or a damaged one: contributes nothing, so the edit stays denied.
      return [];
    }
  });
}

// Which open run is arming this denial, when it is not this session's own. Read only on a
// denial, never on the edits that pass, so the per-edit cost stays a directory scan.
function armingRuns(root, runs, sessionId, staleHours) {
  const ledger = lib.findLedger(root);
  if (!ledger) return [];
  return runs
    .map((runDir) => {
      const { status } = lib.runStatus(ledger, runDir, root, LEDGER_TIMEOUT_MS);
      return status ? lib.foreignRunNote(status, sessionId, runDir, staleHours) : null;
    })
    .filter(Boolean);
}

// The refused command on one line, so a papercut can quote what was actually run.
const REPORTED_COMMAND_CHARS = 300;
// Where a write to `abs` lands: the nearest existing folder resolved through junctions and
// symlinks, with the rest of the path appended. A junction names one folder and writes another.
function landsAt(abs, realpath) {
  const rest = [];
  for (let dir = abs; ; ) {
    try {
      return path.join(realpath(dir), ...rest);
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) return abs;
      rest.unshift(path.basename(dir));
      dir = parent;
    }
  }
}

// Bash quotes one way and PowerShell another; a shell that may not be bash is read the stricter way.
function shellOf(input) {
  return host.runsBash(input) ? 'bash' : 'other';
}

function quoteForReport(command) {
  const flat = String(command).replace(/\s+/g, ' ').trim();
  return flat.length > REPORTED_COMMAND_CHARS ? `${flat.slice(0, REPORTED_COMMAND_CHARS)}…` : flat;
}

function deny(message, arming = []) {
  const lines = arming.map((note) => `  Arming this gate: ${note}`);
  console.error(['BLOCKED: ' + message, ...lines].join('\n'));
  process.exit(2);
}

// Where the real harness scripts live: beside these hooks in the plugin layout, and under the
// plugin root Claude Code names. A sanctioned call must run one of these files, not a
// lookalike that shares its name.
function harnessDirs() {
  const dirs = [path.join(__dirname, '..', 'skills', 'ticket-loop', 'scripts')];
  if (process.env.CLAUDE_PLUGIN_ROOT) dirs.push(path.join(process.env.CLAUDE_PLUGIN_ROOT, 'skills', 'ticket-loop', 'scripts'));
  return dirs;
}

// Every worktree of the repo with its branch. Empty when git cannot say, which judges every path
// as the repo's and holds every clearance everywhere.
function worktreesOf(root) {
  const res = spawnSync('git', ['-C', root, 'worktree', 'list', '--porcelain'], { encoding: 'utf8', timeout: 5000 });
  if (res.status !== 0) return [];
  const out = [];
  for (const line of (res.stdout || '').split(/\r?\n/)) {
    if (line.startsWith('worktree ')) out.push({ path: line.slice('worktree '.length).trim(), branch: null });
    else if (line.startsWith('branch ') && out.length) out[out.length - 1].branch = line.slice('branch '.length).trim();
  }
  return out;
}

// Reads are judged on the path alone: no run lookup, so every other Read costs nothing.
const READ_TOOLS = new Set(['Read', 'Grep']);
function judgeRead(input, toolInput) {
  const target = input.tool_name === 'Grep' ? toolInput.path : toolInput.file_path;
  if (typeof target !== 'string' || !target) process.exit(0);
  const verdict = policy.secretPathVerdict(target, { directory: input.tool_name === 'Grep' });
  if (verdict) deny(`${target} is ${verdict.reason}.`);
  process.exit(0);
}

function main() {
  const input = lib.readStdinJson();
  if (!input) process.exit(0); // never let a malformed payload wedge the session
  const toolInput = input.tool_input || {};
  if (READ_TOOLS.has(input.tool_name)) judgeRead(input, toolInput);

  // A patch whose files can be read is judged file by file; its text is not a command.
  const patched = host.patchTargets(input);
  const targets = patched || [toolInput.file_path || toolInput.notebook_path].filter(Boolean);
  const command = patched ? null : toolInput.command;
  const named = [...targets, ...(typeof command === 'string' ? lib.commandPaths(command) : [])];
  const root = lib.runRoot(input, named);
  const runs = activeRuns(root);
  const runActive = runs.length > 0;
  // Only touch the profile when a run is in flight — outside one this hook does no I/O
  // beyond the run-dir scan and the word it leaves for a run's start.
  const config = runActive ? lib.loadConfig(root).config : {};
  const standing = runActive ? [] : policy.standingGuard(lib.loadConfig(root).config);
  const arming = () => (runActive ? armingRuns(root, runs, input.session_id, config.staleRunHours) : []);
  const realpath = (p) => fs.realpathSync.native(p);
  const riskArmed = runActive && (config.riskPaths || []).length > 0;
  const worktrees = (runActive && (riskArmed || typeof command === 'string')) || (standing.length > 0 && typeof command === 'string') ? worktreesOf(root) : [];
  const cleared = riskArmed ? clearances(runs, worktrees) : [];

  if (runActive) {
    const full = runContextVerdict(input, config, runs);
    const handingOff =
      typeof command === 'string' && policy.isSanctioned(command, { runActive, harnessDirs: harnessDirs(), cwd: input.cwd || process.cwd(), realpath, shell: shellOf(input) });
    if (full && !handingOff) deny(full);
  }

  for (const target of targets) {
    const cwd = input.cwd || process.cwd();
    const landing = landsAt(path.resolve(cwd, target), realpath);
    // A junction names one folder and writes another, so the place the write lands is judged too.
    for (const spelled of new Set([target, landing])) {
      const verdict = policy.pathVerdict(spelled, { runActive });
      if (verdict) deny(`${target} is a ${verdict.reason}.`, arming());
    }

    if (runActive) {
      for (const spelled of new Set([target, landing])) {
        const risk = policy.riskVerdict(spelled, {
          runActive,
          riskPaths: config.riskPaths || [],
          cleared: policy.clearedAt(path.resolve(cwd, spelled), { clearances: cleared, realpath }),
        });
        if (risk) deny(`${target} is a ${risk.reason}.`, arming());
      }
    }
    for (const spelled of standing.length > 0 ? new Set([target, landing]) : []) {
      const guarded = policy.riskVerdict(spelled, { standing: true, riskPaths: standing });
      if (guarded) deny(`${target} is a ${guarded.reason}.`);
    }
  }

  if (typeof command === 'string') {
    const verdict = policy.commandVerdict(command, {
      runActive,
      shell: shellOf(input),
      cwd: input.cwd || process.cwd(),
      repoDirs: worktrees.length ? [root, ...worktrees.map((w) => w.path)] : [],
      harnessDirs: harnessDirs(),
      realpath,
      riskPaths: runActive ? config.riskPaths || [] : standing,
      standing: standing.length > 0,
      clearances: cleared,
      checkCommands: runActive ? [(config.verify || {}).analyze, (config.verify || {}).test] : [],
    });
    if (verdict && verdict.hit === policy.GUARDED_HIT) deny(`${verdict.reason}.\n  Refused: ${quoteForReport(command)}`);
    if (verdict) {
      deny(
        `${verdict.reason}.\n` +
          `  Refused: ${quoteForReport(command)}\n` +
          `  Read-only inspection (cat / git diff / grep) is allowed. Writes go through the harness:\n` +
          `    criteria      -> done-additions.md, through node <scripts>/ledger.js addition <runDir> "<criterion line>"\n` +
          `    counters/gates-> node <scripts>/ledger.js <cmd> <runDir>\n` +
          `    clean restart -> node <scripts>/ledger.js archive <runDir>\n` +
          `  A harness call passes only as one bare command: node, then the installed script by its\n` +
          `  full path (${harnessDirs()[0]}), then its arguments.\n` +
          `  No variable for the path, nothing chained after it with ; && or |, and not a copy of the script elsewhere.\n` +
          `  TROUBLESHOOTING.md in the plugin's repository explains each refusal by its wording.`,
        arming()
      );
    }
    const tooFull = startVerdict(command, input.transcript_path, runActive ? config : lib.loadConfig(root).config);
    if (tooFull) deny(tooFull);
    noteRunStart(command);
  }

  const nearLimit = runActive ? runContextWarning(input, config, runs) : null;
  if (nearLimit) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: nearLimit } }) + '\n');
  process.exit(0);
}

if (require.main === module) main();
module.exports = { activeRuns };
