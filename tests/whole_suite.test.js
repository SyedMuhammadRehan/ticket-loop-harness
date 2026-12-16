'use strict';
// A ticket's criteria run the tests it names, so a change that breaks a test somewhere else
// passes every one of them. The ledger runs the repo's whole suite and analyzer on the untouched
// base and again at the tip, and a run passes only when the tip broke nothing that worked.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpDir, rmDir, ledger, settleDispatches, freezeRun, judge, runScript, SCRIPTS_DIR } = require('./helpers.js');

const regression = require(path.join(SCRIPTS_DIR, 'regression.js'));
const nextJs = require(path.join(SCRIPTS_DIR, 'next.js'));
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));

// suite.js fails on any file under checks/ that says "broken"; lint.js prints one warning per
// "sloppy" line under src/, with its line number, and fails when it printed any.
const SUITE =
  "const fs=require('fs');let bad=0;for(const f of fs.readdirSync('checks')){" +
  "if(fs.readFileSync('checks/'+f,'utf8').includes('broken')){console.log('FAIL checks/'+f);bad++;}else console.log('ok checks/'+f);}" +
  "console.log(bad+' failed in '+(Date.now()%997)+'ms');process.exit(bad?1:0);";
const LINT =
  "const fs=require('fs'),path=require('path');let n=0;for(const f of fs.readdirSync('src')){" +
  "fs.readFileSync('src/'+f,'utf8').split('\\n').forEach((l,i)=>{if(l.includes('sloppy')){n++;" +
  "console.log('warning: sloppy code at '+path.join(process.cwd(),'src',f)+':'+(i+1)+':1');}});}" +
  "console.log(n+' issues found');process.exit(n?1:0);";
const PASSES = 'node -e "process.exit(0)"';
const DRAFT =
  `# Done\n## Criteria\n- [ ] C1 (test): the feature answers | run: ${PASSES}\n` +
  `- [ ] C2 (analyzer): clean | run: ${PASSES}\n## Tokens\n- none\n## Out of scope\n- the offline banner\n`;

function git(root, args) {
  const res = spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
  assert.strictEqual(res.status, 0, res.stderr);
  return res.stdout.trim();
}

// An init record as a release before the whole-suite rule wrote it: the same, without the marker.
function asLegacyInit(runDir) {
  const payload = { ...chain.first(runDir, 'init').payload };
  delete payload.wholeSuite;
  const dir = chain.resolveChainDir(runDir).dir;
  fs.rmSync(path.join(dir, chain.CHAIN_FILE));
  fs.rmSync(path.join(dir, chain.HEAD_FILE), { force: true });
  chain.append(runDir, 'init', payload);
}

function setup({ files = {}, config = {}, legacy = false } = {}) {
  const root = mkTmpDir('tl-whole');
  spawnSync('git', ['init', '-q', root]);
  fs.mkdirSync(path.join(root, '.agents'), { recursive: true });
  fs.mkdirSync(path.join(root, 'checks'));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(
    path.join(root, '.agents', 'ticket-loop.config.json'),
    JSON.stringify({ explain: { default: 'no' }, requireTestFirst: false, verify: { test: 'node suite.js', analyze: 'node lint.js' }, ...config })
  );
  fs.writeFileSync(path.join(root, '.gitignore'), '.agents/ticket-runs/\n');
  fs.writeFileSync(path.join(root, 'suite.js'), SUITE);
  fs.writeFileSync(path.join(root, 'lint.js'), LINT);
  const all = { 'checks/a.txt': 'fine\n', 'checks/b.txt': 'fine\n', 'src/app.js': 'const a = 1;\n', ...files };
  for (const [rel, text] of Object.entries(all)) fs.writeFileSync(path.join(root, rel), text);
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'base']);
  const base = git(root, ['rev-parse', 'HEAD']);
  git(root, ['checkout', '-q', '-b', 'ticket/T-1']);
  const runDir = path.join(root, '.agents', 'ticket-runs', 'T-1');
  fs.mkdirSync(runDir, { recursive: true });
  assert.strictEqual(ledger(root, ['init', runDir, base]).status, 0);
  if (legacy) asLegacyInit(runDir);
  freezeRun(root, runDir, DRAFT);
  assert.strictEqual(ledger(root, ['decision', runDir, 'none']).status, 0);
  const write =(rel, text) => fs.writeFileSync(path.join(root, rel), text);
  const commit = (msg = 'work') => git(root, ['commit', '-qam', msg]);
  const run = (cmd) => ledger(root, [cmd, runDir, '--cwd', root]);
  const checkAll = () => {
    for (const id of ['C1', 'C2']) {
      const res = ledger(root, ['check', runDir, id, 'PASS', '--by', 'command', '--cwd', root]);
      assert.strictEqual(res.status, 0, res.stderr);
    }
  };
  const approve = () => {
    assert.strictEqual(judge(root, runDir).status, 0);
    settleDispatches(root, runDir);
  };
  const done = () => JSON.parse(ledger(root, ['verify', runDir]).stdout).completeness;
  // The stage `next` picks once the stages before verify are gated, from this run's completeness.
  const next = (gates = ['freeze', 'validate']) =>
    nextJs.decide({ gates: ['intake', 'survey', 'design', 'approach', ...gates], skipped: [], criteria: done().criteria, wholeSuite: done().wholeSuite, verdict: null, verdictAfterLastCheck: false });
  return { root, runDir, write, commit, run, checkAll, approve, done, next, cleanup: () => rmDir(root) };
}

test('a change that breaks a test the ticket never named does not pass, though every criterion does', () => {
  const env = setup();
  try {
    assert.strictEqual(env.run('baseline').status, 0);
    env.write('checks/b.txt', 'broken by the ticket\n');
    env.commit();
    env.checkAll();
    env.approve();
    const res = env.run('suite');
    assert.strictEqual(res.status, 2, 'the suite record is sealed, and the command says it is not clean');
    assert.match(res.stderr, /passed on the base and fails at the tip: this change broke it/);
    assert.match(res.stderr, /FAIL checks\/b\.txt/, 'the failing output is shown');
    const done = env.done();
    assert.ok(done.criteria.every((c) => c.result === 'PASS' && c.atHead === true), 'every criterion passed at the tip');
    assert.strictEqual(done.wholeSuite.test, 'regression');
    assert.strictEqual(done.passed, false, 'a regression elsewhere fails the run');
  } finally {
    env.cleanup();
  }
});

test('a clean change passes, and the whole-suite result is part of completeness', () => {
  const env = setup();
  try {
    assert.strictEqual(env.run('baseline').status, 0);
    env.write('src/app.js', 'const a = 2;\n');
    env.commit();
    env.checkAll();
    const res = env.run('suite');
    assert.strictEqual(res.status, 0, res.stderr);
    env.approve();
    const done = env.done();
    assert.deepStrictEqual([done.wholeSuite.test, done.wholeSuite.analyze], ['clean', 'clean']);
    assert.strictEqual(done.passed, true);
  } finally {
    env.cleanup();
  }
});

test('with no suite run at the tip the run does not pass, and the verify gate refuses', () => {
  const env = setup();
  try {
    env.write('src/app.js', 'const a = 2;\n');
    env.commit();
    env.checkAll();
    env.approve();
    const done = env.done();
    assert.strictEqual(done.wholeSuite.test, 'missing');
    assert.strictEqual(done.passed, false);
    const gate = ledger(env.root, ['gate', env.runDir, 'verify']);
    assert.notStrictEqual(gate.status, 0);
    assert.match(gate.stderr, /has not been run at the tip/);
    assert.match(env.next().why, /has not been run at the tip/);
  } finally {
    env.cleanup();
  }
});

test('a suite run on files the tip has moved past counts for nothing', () => {
  const env = setup();
  try {
    env.write('src/app.js', 'const a = 2;\n');
    env.commit();
    env.checkAll();
    assert.strictEqual(env.run('suite').status, 0);
    assert.strictEqual(ledger(env.root, ['gate', env.runDir, 'verify']).status, 0, 'fresh: the gate accepts it');
    env.write('checks/b.txt', 'broken after the suite ran\n');
    env.commit('later');
    assert.strictEqual(env.done().wholeSuite.test, 'stale');
    assert.match(ledger(env.root, ['gate', env.runDir, 'verify']).stderr, /branch tip has moved past/);
  } finally {
    env.cleanup();
  }
});

test('an analyzer finding the base already had passes, even when the code above it moved', () => {
  const env = setup({ files: { 'src/old.js': 'let x = sloppy;\n' } });
  try {
    assert.strictEqual(env.run('baseline').status, 0);
    env.write('src/old.js', '// header\n// more\nlet x = sloppy;\n');
    env.commit();
    const res = env.run('suite');
    assert.strictEqual(res.status, 0, res.stderr);
    assert.strictEqual(env.done().wholeSuite.analyze, 'clean');
  } finally {
    env.cleanup();
  }
});

test('an analyzer finding the change added is listed, and fails the run', () => {
  const env = setup({ files: { 'src/old.js': 'let x = sloppy;\n' } });
  try {
    assert.strictEqual(env.run('baseline').status, 0);
    env.write('src/app.js', 'const a = 1;\nlet y = sloppy;\n');
    env.write('src/old.js', 'let x = sloppy;\nlet z = sloppy;\n');
    env.commit();
    env.checkAll();
    const res = env.run('suite');
    assert.strictEqual(res.status, 2);
    assert.match(res.stderr, /reports findings the base did not have/);
    assert.match(res.stderr, /\+ warning: sloppy code at .*app\.js:2:1/);
    assert.ok((res.stderr.match(/^\s+\+ warning/gm) || []).length === 2, `two new findings, the old one not listed:\n${res.stderr}`);
    const done = env.done();
    assert.strictEqual(done.wholeSuite.analyze, 'new-issues');
    assert.strictEqual(done.passed, false);
    assert.match(env.next().why, /reports findings the base did not have/);
  } finally {
    env.cleanup();
  }
});

// The repo's own red test is not the run's to fix, and not the run's to hide either.
test('a suite already red on the base does not pass, and does not send the run to fix it', () => {
  const env = setup({ files: { 'checks/a.txt': 'broken before the ticket\n' } });
  try {
    assert.strictEqual(env.run('baseline').status, 0);
    env.write('src/app.js', 'const a = 2;\n');
    env.commit();
    env.checkAll();
    const res = env.run('suite');
    assert.strictEqual(res.status, 2);
    assert.match(res.stderr, /was already failing on the base/);
    const done = env.done();
    assert.strictEqual(done.wholeSuite.test, 'already-red');
    assert.strictEqual(done.passed, false);
    assert.notStrictEqual(env.next().stage, 10, 'the failure loop is for what this run broke');
  } finally {
    env.cleanup();
  }
});

test('a red suite with no baseline is reported as red, not as a regression', () => {
  const env = setup();
  try {
    env.write('checks/b.txt', 'broken\n');
    env.commit();
    env.checkAll();
    assert.strictEqual(env.run('suite').status, 2);
    assert.strictEqual(env.done().wholeSuite.test, 'red');
    assert.strictEqual(env.next().stage, 10);
  } finally {
    env.cleanup();
  }
});

// A baseline taken after work began would count that work's findings as the repo's own.
test('a baseline is refused once the checkout has moved off the base or holds changes', () => {
  const env = setup();
  try {
    env.write('src/app.js', 'let y = sloppy;\n');
    let res = env.run('baseline');
    assert.notStrictEqual(res.status, 0);
    assert.match(res.stderr, /uncommitted or untracked changes/);
    env.commit();
    res = env.run('baseline');
    assert.notStrictEqual(res.status, 0);
    assert.match(res.stderr, /is not at the run's base/);
    env.write('src/new.js', 'let n = 1;\n');
    spawnSync('git', ['-C', env.root, 'reset', '-q', '--hard', 'HEAD~1']);
    res = env.run('baseline');
    assert.match(res.stderr, /uncommitted or untracked changes/, 'an untracked file can carry findings too');
  } finally {
    env.cleanup();
  }
});

test('requireWholeSuite: false leaves completeness to the criteria, as before', () => {
  const env = setup({ config: { requireWholeSuite: false } });
  try {
    env.write('checks/b.txt', 'broken\n');
    env.commit();
    env.checkAll();
    env.approve();
    const done = env.done();
    assert.strictEqual(done.wholeSuite.required, false);
    assert.strictEqual(done.passed, true);
    assert.strictEqual(ledger(env.root, ['gate', env.runDir, 'verify']).status, 0);
  } finally {
    env.cleanup();
  }
});

// A run initialised before the rule carries no marker; re-verifying it must not flip its verdict.
test('a run whose init carries no whole-suite marker is not held to it', () => {
  const env = setup({ legacy: true });
  try {
    env.write('checks/b.txt', 'broken\n');
    env.commit();
    env.checkAll();
    env.approve();
    const done = env.done();
    assert.deepStrictEqual(done.wholeSuite, { required: false });
    assert.strictEqual(done.passed, true, 'the run is judged as it was when it ran');
  } finally {
    env.cleanup();
  }
});

test('the comparison ignores line numbers, timings and the checkout path, and counts copies', () => {
  const roots = ['C:/w/app-ticket-T-1'];
  const base = regression.issueCounts('warn: x at C:\\w\\app-ticket-T-1\\src\\a.js:3:1\n2 issues (0.4s)\nwarn: x at C:/w/app-ticket-T-1/src/a.js:9:1\n', roots);
  const moved = 'warn: x at C:/w/app-ticket-T-1/src/a.js:12:1\n2 issues (1.9s)\nwarn: x at C:\\w\\app-ticket-T-1\\src\\a.js:40:1\n';
  assert.strictEqual(regression.newIssues(moved, base, roots).count, 0);
  const third = `${moved}warn: x at C:/w/app-ticket-T-1/src/a.js:41:1\n`;
  assert.deepStrictEqual(regression.newIssues(third, base, roots), { count: 1, lines: ['warn: x at C:/w/app-ticket-T-1/src/a.js:41:1'] });
  // A baseline taken in the main checkout and a suite run in the worktree print different paths.
  const elsewhere = ['C:/w/app', 'C:/w/app-ticket-T-1'];
  const fromMain = regression.issueCounts('warn: x at C:\\w\\app\\src\\a.js:3:1\n', elsewhere);
  assert.strictEqual(regression.newIssues('warn: x at C:\\w\\app-ticket-T-1\\src\\a.js:3:1\n', fromMain, elsewhere).count, 0);
  assert.strictEqual(regression.analyzeStatus(1, { exitCode: 0, issues: {} }, { count: 0 }, false), 'new-issues', 'failing where it passed before');
  assert.strictEqual(regression.analyzeStatus(1, { exitCode: 1, issues: {}, truncated: true }, { count: 0 }, false), 'unmeasured');
});

test('the CLI refuses without a worktree, and with nothing configured to run', () => {
  const env = setup({ config: { verify: {} } });
  try {
    const res = env.run('suite');
    assert.notStrictEqual(res.status, 0);
    assert.match(res.stderr, /names neither verify\.test nor verify\.analyze/);
    const noCwd = runScript(path.join(SCRIPTS_DIR, 'ledger.js'), ['suite', env.runDir], { cwd: env.root });
    assert.notStrictEqual(noCwd.status, 0);
  } finally {
    env.cleanup();
  }
});
