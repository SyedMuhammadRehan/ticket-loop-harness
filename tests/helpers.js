'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO_ROOT = path.join(__dirname, '..');
const SCRIPTS_DIR = path.join(REPO_ROOT, 'plugins', 'ticket-loop', 'skills', 'ticket-loop', 'scripts');
const HOOKS_DIR = path.join(REPO_ROOT, 'plugins', 'ticket-loop', 'hooks');
// The limit only stops a hung script from holding the suite. The slowest script takes 20 s alone
// and five times that when the files run in parallel beside another suite.
const SCRIPT_TIMEOUT_MS = 120000;

function mkTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
}

function rmDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

const TEST_HOME = path.join(os.tmpdir(), `ticket-loop-test-home-${process.pid}`);
const trust = require(path.join(SCRIPTS_DIR, 'trust.js'));
const { findRepoRoot } = require(path.join(HOOKS_DIR, 'hook_lib.js'));

// Fixtures that record a judge's dispatch by hand pass these, as the hook passes the judge's prompt.
const JUDGE_TASK_FILE = path.join(os.tmpdir(), `ticket-loop-judge-task-${process.pid}.md`);
fs.writeFileSync(JUDGE_TASK_FILE, '# Adversarial QA judge\nJudge the frozen contract.\n');
const JUDGE_TASK = ['--prompt-file', JUDGE_TASK_FILE];

function inputPaths(input) {
  try {
    const parsed = JSON.parse(input);
    return [parsed.cwd, parsed.tool_input && parsed.tool_input.file_path];
  } catch {
    return [];
  }
}

function approveFixtures(candidates, cwd, home) {
  const roots = new Set();
  for (const c of candidates) {
    if (typeof c !== 'string' || !c) continue;
    const p = path.resolve(cwd || process.cwd(), c);
    if (fs.existsSync(p)) roots.add(findRepoRoot(fs.statSync(p).isDirectory() ? p : path.dirname(p)));
  }
  for (const root of roots) {
    const state = trust.trustOf(root, home);
    if (!state.trusted && trust.profileHash(root) !== null && !state.reason.includes('inside the repo')) trust.approve(root, home);
  }
}

// Run a harness script as a child process, the way the skill/hooks invoke it.
//
// CLAUDE_PLUGIN_ROOT is scrubbed unless a test sets it deliberately. When the suite runs from
// inside Claude Code (a Stop hook, say) that variable points at the INSTALLED plugin, and
// dispatch_guard prefers it when locating ledger.js — so without this the tests silently
// exercise whatever version happens to be installed instead of the code under test. That is
// how a green suite hid a real regression once already.
function runScript(scriptPath, args = [], opts = {}) {
  const env = { ...process.env, ...(opts.env || {}) };
  if (!opts.env || !('CLAUDE_PLUGIN_ROOT' in opts.env)) delete env.CLAUDE_PLUGIN_ROOT;
  // The hooks also look for a run in the session's project dir, which is this repo when the
  // suite runs inside Claude Code.
  if (!opts.env || !('CLAUDE_PROJECT_DIR' in opts.env)) delete env.CLAUDE_PROJECT_DIR;
  // An org policy on the machine running the suite would change what every case resolves to.
  if (!opts.env || !('TICKET_LOOP_POLICY' in opts.env)) env.TICKET_LOOP_POLICY = path.join(os.tmpdir(), 'ticket-loop-no-policy.json');
  // Nor may a notify config on that machine send real messages from the suite.
  if (!opts.env || !('TICKET_LOOP_NOTIFY' in opts.env)) env.TICKET_LOOP_NOTIFY = path.join(os.tmpdir(), 'ticket-loop-no-notify.json');
  // Nor may the session logs of the person running the suite be read as a fixture's cost.
  if (!opts.env || !('CLAUDE_CONFIG_DIR' in opts.env)) env.CLAUDE_CONFIG_DIR = path.join(os.tmpdir(), 'ticket-loop-no-claude-config');
  // Nor may the person's own approvals be read or written. Every fixture's profile counts as
  // approved in the home the script will see; trust.test.js passes `untrusted` to see what an
  // unapproved one does.
  if (!opts.env || !('HOME' in opts.env)) {
    env.HOME = TEST_HOME;
    env.USERPROFILE = TEST_HOME;
  }
  const childHome = process.platform === 'win32' ? env.USERPROFILE : env.HOME;
  if (!opts.untrusted && childHome && path.resolve(childHome) !== path.resolve(os.homedir())) {
    approveFixtures([opts.cwd, ...args, ...inputPaths(opts.input)], opts.cwd, childHome);
  }
  const timeout = opts.timeoutMs || SCRIPT_TIMEOUT_MS;
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: 'utf8',
    cwd: opts.cwd,
    input: opts.input,
    env,
    timeout,
  });
  if (!res.error || res.error.code !== 'ETIMEDOUT') return res;
  // A killed script has no exit status, which an assertion prints as "null !== 0" with nothing
  // to tell it from a script that exited wrongly.
  const note = `[test helper] ${path.basename(scriptPath)} was killed after ${timeout} ms and gave no exit status`;
  return { ...res, stderr: `${res.stderr || ''}\n${note}\n` };
}

// A fixture owes no walkthrough and no red run unless it names them, so a test of another
// mechanism can pass and close its run.
function fixtureDefaults(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return config;
  return { ...('explain' in config ? {} : { explain: { default: 'no' } }), ...('requireTestFirst' in config ? {} : { requireTestFirst: false }), ...config };
}

// Create a fake repo root (a `.git` dir is all the resolvers look for), optionally
// with a ticket-loop config.
function mkFakeRepo(config) {
  const dir = mkTmpDir('tl-repo');
  fs.mkdirSync(path.join(dir, '.git'));
  if (config !== undefined) {
    fs.mkdirSync(path.join(dir, '.agents'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.agents', 'ticket-loop.config.json'),
      typeof config === 'string' ? config : JSON.stringify(fixtureDefaults(config), null, 2)
    );
  }
  return dir;
}

// A fake repo plus a run dir inside it, which is what the receipt chain needs: the chain
// resolves to <root>/.git/ticket-loop/<TICKET>/, i.e. OUTSIDE the run dir.
function mkRun(config) {
  const root = mkFakeRepo(config);
  const runDir = path.join(root, '.agents', 'ticket-runs', 'T-1');
  fs.mkdirSync(runDir, { recursive: true });
  return { root, runDir };
}

// Scripts resolve the profile from cwd, so tests must run them from the fake repo root.
function ledger(root, args) {
  return runScript(path.join(SCRIPTS_DIR, 'ledger.js'), args, { cwd: root });
}

// Record an `ok` outcome for every dispatch still open, the way an orchestrator does when each
// returns. Fixtures that dispatch and then close or verify need this, because an open dispatch
// is itself a reported problem.
function settleDispatches(root, runDir, env) {
  const run = (args) => runScript(path.join(SCRIPTS_DIR, 'ledger.js'), args, { cwd: root, env });
  const status = JSON.parse(run(['status', runDir]).stdout);
  for (const o of status.open) {
    const res = run(['outcome', runDir, String(o.seqs[0]), 'ok']);
    if (res.status !== 0) throw new Error(`settle failed for seq ${o.seqs[0]}: ${res.stderr}`);
  }
}

// The whole suite and analyzer at the tip, as Stage 8 runs them, for a repo whose RUNNABLE_CONFIG
// commands are green. Writes tests.js and lint.js only where they do not exist yet.
function sealSuite(root, runDir, cwd = root) {
  for (const f of ['tests.js', 'lint.js']) {
    const file = path.join(cwd, f);
    if (!fs.existsSync(file)) fs.writeFileSync(file, 'process.exit(0);\n');
  }
  const res = runScript(path.join(SCRIPTS_DIR, 'ledger.js'), ['suite', runDir, '--cwd', cwd], { cwd: root });
  if (res.status !== 0) throw new Error(`suite failed: ${res.stderr}`);
}

function chainDirFor(root, ticket = 'T-1') {
  return path.join(root, '.git', 'ticket-loop', ticket);
}

// A contract whose criteria really run, because `check --by command` executes the frozen run:
// line. The profile's verify commands are `node ...`, which is what validate_done compares the
// first token against.
const RUNNABLE_CONFIG = { verify: { test: 'node tests.js', analyze: 'node lint.js' } };
const PASSES = 'node -e "process.exit(0)"';
const FAILS = 'node -e "process.exit(1)"';
// Passes once pass.flag exists in the directory it runs in.
const FLIPS = `node -e "process.exit(require('fs').existsSync('pass.flag')?0:1)"`;

function draftOf(c1 = PASSES, c2 = PASSES) {
  return (
    `# Done\n## Criteria\n- [ ] C1 (test): behaviour holds | run: ${c1}\n` +
    `- [ ] C2 (analyzer): clean | run: ${c2}\n## Tokens\n- none\n## Out of scope\n- the offline banner\n`
  );
}

// Validate and freeze a draft the way the playbook does; the freeze gate needs both receipts.
function freezeRun(root, runDir, draft = draftOf()) {
  fs.writeFileSync(path.join(runDir, 'done.draft.md'), draft);
  for (const script of ['validate_done.js', 'freeze_done.js']) {
    const res = runScript(path.join(SCRIPTS_DIR, script), [runDir], { cwd: root });
    if (res.status !== 0) throw new Error(`${script} failed: ${res.stderr}`);
  }
}

// The QA judge as the dispatch hook records it, then the verdict it seals over the frozen
// contract. Returns the verdict command's result.
function judge(root, runDir, verdict = 'APPROVE', label = 'ticket-loop:ticket-loop-qa: contract [full]') {
  const d = ledger(root, ['dispatch', runDir, label, '--source', 'hook', ...JUDGE_TASK]);
  if (d.status !== 0) throw new Error(`judge dispatch failed: ${d.stderr}`);
  const inputs = ['done.approved.md', 'done-additions.md', 'decisions.md']
    .map((f) => path.join(runDir, f))
    .filter((f) => fs.existsSync(f))
    .flatMap((f) => ['--inputs', f]);
  return ledger(root, ['verdict', runDir, verdict, ...inputs, ...findingsFor(verdict), ...rulingsFor(runDir)]);
}

// The report as Stage 11 writes it, ready for its gate. Returns its path.
function writeReport(root, runDir, { worktree = root, env, args = [] } = {}) {
  const res = runScript(path.join(SCRIPTS_DIR, 'report.js'), [runDir, '--worktree', worktree, '--summary', 'fixture change', ...args], { cwd: root, env });
  if (res.status !== 0) throw new Error(`report failed: ${res.stderr}`);
  return path.join(runDir, 'report.md');
}

// A ruling on every out-of-scope line of the frozen contract, as a passing verdict owes.
function rulingsFor(runDir) {
  const { scopeLines } = require(path.join(SCRIPTS_DIR, 'scope_rulings.js'));
  return scopeLines(runDir).flatMap((_, i) => ['--scope', `${i + 1} — tested against C1, which holds with this case left out`]);
}

// The least a verdict of each kind has to carry, anchored on a criterion so no diff is needed.
function findingsFor(verdict) {
  const kind = { BLOCK: 'BLOCK', APPROVE_WITH_COMMENTS: 'COMMENT' }[verdict];
  return kind ? ['--finding', `[${kind}] C1 — fixture finding`] : [];
}

module.exports = {
  REPO_ROOT,
  SCRIPTS_DIR,
  HOOKS_DIR,
  mkTmpDir,
  rmDir,
  runScript,
  mkFakeRepo,
  mkRun,
  ledger,
  settleDispatches,
  sealSuite,
  chainDirFor,
  RUNNABLE_CONFIG,
  PASSES,
  FAILS,
  FLIPS,
  draftOf,
  freezeRun,
  rulingsFor,
  TEST_HOME,
  findingsFor,
  judge,
  writeReport,
  JUDGE_TASK,
};
