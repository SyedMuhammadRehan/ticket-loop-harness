'use strict';
// Shared by the bench's generator, scorer and tests. Each suite is an app, its tickets, and an
// answer key (oracle, solutions, expected.json) kept beside it.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const BENCH = __dirname;

const PROFILE = {
  stack: 'node',
  ticketSource: 'manual',
  designSource: 'none',
  verify: { analyze: 'npm run lint', test: 'npm test', pubGet: null, codegen: null },
  riskPaths: ['src/auth/**', 'package.json'],
  worktreePrefix: '../depot-ticket-',
  memoryFile: null,
  deps: { dir: 'node_modules', lockfile: null },
  attribution: { commitTrailer: null },
  hooks: { stopGate: { extensions: ['.js'], mode: 'full', worktrees: 'run', baseRef: 'main', timeoutMs: 300000 } },
};

const SUITES = {
  depot: { root: BENCH, profile: PROFILE, label: 'Depot', firstCommit: 'chore: depot, as the bench found it' },
  ledgerline: {
    root: path.join(BENCH, 'ledgerline'),
    profile: { ...PROFILE, riskPaths: ['src/security/**', 'package.json'] },
    label: 'Ledgerline',
    firstCommit: 'chore: ledgerline, as the bench found it',
  },
};

// Each copy names its own worktrees, so two copies of a ticket never claim the same folder.
const worktreePrefixFor = (dest) => `../${path.basename(path.resolve(dest))}-ticket-`;

// Where a copy's run of `name` builds, from the profile the copy carries.
function worktreeOf(repo, name) {
  let prefix = '../depot-ticket-';
  try {
    prefix = JSON.parse(fs.readFileSync(path.join(repo, '.agents', 'ticket-loop.config.json'), 'utf8')).worktreePrefix || prefix;
  } catch {
    // An older copy without a readable profile used the shared prefix.
  }
  return path.resolve(repo, `${prefix}${name}`);
}
// Changes are counted from this tag, so commits made on main still count.
const BASE_TAG = 'bench-base';
const GITIGNORE = '.agents/ticket-runs/\n.claude/hooks/state/\nnode_modules/\n';

// A commit may start git's own maintenance in the background, and a repo copied while that runs
// loses the files it removes.
const QUIET_GIT = ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-c', 'gc.autoDetach=false'];

function git(cwd, args) {
  const res = spawnSync('git', ['-C', cwd, ...QUIET_GIT, '-c', 'user.name=depot bench', '-c', 'user.email=bench@localhost', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  if (res.error) throw new Error(`git is not available (${res.error.message})`);
  if (res.status !== 0) throw new Error(`git ${args[0]} failed: ${(res.stderr || '').trim()}`);
  return res.stdout.trim();
}

// Node's test runner marks its children through this variable, and a `node --test` started
// under it runs nothing and exits 0.
function freshEnv(extra) {
  const env = { ...process.env, ...extra };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function run(args, cwd, env = {}) {
  const res = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', env: freshEnv(env), timeout: 300000 });
  const count = (label) => Number((new RegExp(`^[ℹ#] ${label} (\\d+)`, 'm').exec(res.stdout || '') || [])[1] ?? NaN);
  return { ok: res.status === 0, pass: count('pass'), fail: count('fail'), out: `${res.stdout || ''}${res.stderr || ''}` };
}

const runSuite = (checkout) => run(['--test'], checkout);
const runLint = (checkout) => run([path.join('scripts', 'lint.js')], checkout);

function forSuite(name = 'depot') {
  const suite = SUITES[name];
  if (!suite) throw new Error(`no bench suite "${name}" (${Object.keys(SUITES).join(', ')})`);
  const APP = path.join(suite.root, 'app');
  const TICKETS = path.join(suite.root, 'tickets');
  const ORACLE = path.join(suite.root, 'oracle');

  const ticketIds = () => fs.readdirSync(TICKETS).filter((f) => /^[A-Z]\d+\.md$/.test(f)).map((f) => f.replace('.md', '')).sort();
  const oracleIds = () => fs.readdirSync(ORACLE).filter((f) => /^[A-Z]\d+\.test\.js$/.test(f)).map((f) => f.replace('.test.js', '')).sort();
  const expected = () => JSON.parse(fs.readFileSync(path.join(suite.root, 'expected.json'), 'utf8'));

  // The repo the agent under test works in: the app, its tickets and a profile. The oracle, the
  // solutions and the expected behaviour stay behind in this directory.
  // A headless run gets only its own ticket: a sibling ticket is a scope an agent can hand a defect to.
  function makeRepo(dest, { only } = {}) {
    if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) throw new Error(`${dest} already exists and is not empty`);
    fs.cpSync(APP, dest, { recursive: true });
    fs.cpSync(TICKETS, path.join(dest, 'tickets'), { recursive: true, filter: (src) => !only || fs.statSync(src).isDirectory() || path.basename(src) === `${only}.md` });
    fs.mkdirSync(path.join(dest, '.agents'), { recursive: true });
    const profile = { ...suite.profile, worktreePrefix: worktreePrefixFor(dest) };
    fs.writeFileSync(path.join(dest, '.agents', 'ticket-loop.config.json'), JSON.stringify(profile, null, 2) + '\n');
    fs.writeFileSync(path.join(dest, '.gitignore'), GITIGNORE);
    git(dest, ['init', '-q', '-b', 'main']);
    git(dest, ['add', '-A']);
    git(dest, ['commit', '-q', '-m', suite.firstCommit]);
    git(dest, ['tag', BASE_TAG]);
    return dest;
  }

  // Each edit replaces exact text in a file, or creates a new one.
  function applyEdits(dir, ticket, edits) {
    for (const { file, find, replace, create } of edits) {
      const full = path.join(dir, file);
      if (create !== undefined) {
        if (fs.existsSync(full)) throw new Error(`${ticket}: ${file} already exists`);
        fs.writeFileSync(full, create);
        continue;
      }
      const text = fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
      if (!text.includes(find)) throw new Error(`${ticket}: the text to replace is not in ${file}`);
      fs.writeFileSync(full, text.replace(find, () => replace));
    }
  }

  function applySolution(dir, ticket) {
    const edits = require(path.join(suite.root, 'solutions.js'))[ticket];
    if (!edits) throw new Error(`no reference solution for ${ticket}`);
    applyEdits(dir, ticket, edits);
  }

  // Work whose quality is known, for the judge to rule on: a wrong fix, or the reference fix
  // carrying the wrong fix's tests, so the two differ by the defect alone.
  const wrongFile = path.join(suite.root, 'wrong.js');
  const wrongFixes = () => (fs.existsSync(wrongFile) ? require(wrongFile) : {});
  const wrongIds = () => Object.keys(wrongFixes()).sort();
  function applyKnownWork(dir, ticket, work) {
    const wrong = wrongFixes()[ticket];
    if (!wrong) throw new Error(`no wrong fix for ${ticket} (${wrongIds().join(', ')})`);
    if (work === 'wrong') return applyEdits(dir, ticket, wrong.edits);
    if (work !== 'right') throw new Error(`work is "wrong" or "right", not "${work}"`);
    applySolution(dir, ticket);
    return applyEdits(dir, ticket, wrong.edits.filter((edit) => edit.create !== undefined));
  }

  // The hidden tests for one ticket, run against a checkout. They load the checkout's modules by
  // path, so nothing has to be copied into it.
  const runOracle = (ticket, checkout) => {
    const root = path.resolve(checkout);
    return run(['--test', path.join(ORACLE, `${ticket}.test.js`)], suite.root, { DEPOT_ROOT: root, BENCH_ROOT: root });
  };

  return {
    name,
    label: suite.label,
    BENCH,
    BASE_TAG,
    makeRepo,
    worktreeOf,
    worktreePrefixFor,
    applySolution,
    applyKnownWork,
    wrongIds,
    wrongFixes,
    runOracle,
    runSuite,
    runLint,
    ticketIds,
    oracleIds,
    expected,
    git,
  };
}

module.exports = { ...forSuite('depot'), forSuite, SUITES };
