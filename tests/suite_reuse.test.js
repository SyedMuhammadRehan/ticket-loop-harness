'use strict';
// A criterion whose run: is the profile's own whole-suite or analyzer command needs no second run
// when `ledger.js suite` already ran that command on the same files. On a Flutter repo the second
// run doubled the memory and the time, and the machine stopped it twice.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpDir, rmDir, ledger, freezeRun, SCRIPTS_DIR } = require('./helpers.js');
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));

function git(cwd, args) {
  const res = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
  assert.strictEqual(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
}

// Counts its own runs in a file outside the worktree, so counting changes none of the files the
// checks are bound to; fails when src/app.js says "broken".
function setup() {
  const root = mkTmpDir('tl-reuse');
  const counter = path.join(os.tmpdir(), `tl-reuse-runs-${process.pid}-${Date.now()}.log`);
  const suite = `node suite.js`;
  git(root, ['init', '-q']);
  fs.mkdirSync(path.join(root, '.agents'), { recursive: true });
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(
    path.join(root, 'suite.js'),
    `const fs=require('fs');fs.appendFileSync(${JSON.stringify(counter)},'x');process.exit(fs.readFileSync('src/app.js','utf8').includes('broken')?1:0);\n`
  );
  fs.writeFileSync(path.join(root, '.agents', 'ticket-loop.config.json'), JSON.stringify({ requireTestFirst: false, verify: { test: suite, analyze: null } }));
  fs.writeFileSync(path.join(root, '.gitignore'), '.agents/ticket-runs/\n');
  fs.writeFileSync(path.join(root, 'src', 'app.js'), 'const a = 1;\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'base']);
  const base = git(root, ['rev-parse', 'HEAD']);
  git(root, ['checkout', '-q', '-b', 'ticket/T-1']);
  const runDir = path.join(root, '.agents', 'ticket-runs', 'T-1');
  fs.mkdirSync(runDir, { recursive: true });
  assert.strictEqual(ledger(root, ['init', runDir, base]).status, 0);
  const draft =
    `# Done\n## Criteria\n- [ ] C1 (test): the whole suite passes | run: ${suite}\n` +
    `- [ ] C2 (analyzer): clean | run: node -e "process.exit(0)"\n## Tokens\n- none\n## Out of scope\n- nothing\n`;
  freezeRun(root, runDir, draft);
  const runs = () => (fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8').length : 0);
  const write = (text) => fs.writeFileSync(path.join(root, 'src', 'app.js'), text);
  const commit = () => git(root, ['commit', '-qam', 'work']);
  const check = (result) => ledger(root, ['check', runDir, 'C1', result, '--by', 'command', '--cwd', root]);
  const suiteRun = () => ledger(root, ['suite', runDir, '--cwd', root]);
  return { root, runDir, runs, write, commit, check, suiteRun, cleanup: () => { rmDir(root); fs.rmSync(counter, { force: true }); } };
}

test('a criterion that is the whole suite takes the suite run on the same files, and runs nothing again', () => {
  const env = setup();
  try {
    env.write('const a = 2;\n');
    env.commit();
    assert.strictEqual(env.suiteRun().status, 0);
    assert.strictEqual(env.runs(), 1);
    const res = env.check('PASS');
    assert.strictEqual(res.status, 0, res.stderr);
    assert.strictEqual(env.runs(), 1, 'the suite did not run a second time');
    assert.match(res.stdout, /whole-suite run at seq \d+/);
    const rec = chain.last(env.runDir, 'check');
    assert.strictEqual(rec.payload.reusedSuiteSeq, chain.last(env.runDir, 'suite').seq);
    assert.strictEqual(rec.payload.exitCode, 0);
    const c1 = JSON.parse(ledger(env.root, ['verify', env.runDir]).stdout).completeness.criteria.find((c) => c.id === 'C1');
    assert.strictEqual(c1.atHead, true);
  } finally {
    env.cleanup();
  }
});

test('after a change to the files, the criterion runs its command itself', () => {
  const env = setup();
  try {
    env.write('const a = 2;\n');
    env.commit();
    assert.strictEqual(env.suiteRun().status, 0);
    env.write('const a = 3;\n');
    env.commit();
    assert.strictEqual(env.check('PASS').status, 0);
    assert.strictEqual(env.runs(), 2, 'files changed since the suite ran, so the command ran again');
    assert.strictEqual(chain.last(env.runDir, 'check').payload.reusedSuiteSeq, undefined);
  } finally {
    env.cleanup();
  }
});

test('a red suite run decides the criterion as a failure, so a claimed pass is refused', () => {
  const env = setup();
  try {
    env.write('broken\n');
    env.commit();
    env.suiteRun();
    const res = env.check('PASS');
    assert.notStrictEqual(res.status, 0);
    assert.match(res.stderr, /not a PASS/);
    assert.strictEqual(env.runs(), 1);
    assert.strictEqual(env.check('FAIL').status, 0);
  } finally {
    env.cleanup();
  }
});
