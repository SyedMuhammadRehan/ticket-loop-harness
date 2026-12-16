'use strict';
// Some teams forbid the agent to commit. With `commits: false` in the profile the loop never
// commits, and every check is held against the files in the worktree, new ones included,
// instead of the ticket branch's tip. Without it, a run under such a rule could only end
// INCOMPLETE however green its work was.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpDir, rmDir, ledger, settleDispatches, freezeRun, judge, SCRIPTS_DIR } = require('./helpers.js');
const { resolve } = require(path.join(SCRIPTS_DIR, 'load_config.js'));

function git(cwd, args) {
  const res = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
  assert.strictEqual(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
}

const PASSES = 'node -e "process.exit(0)"';
const DRAFT =
  `# Done\n## Criteria\n- [ ] C1 (test): the feature answers | run: ${PASSES}\n` +
  `- [ ] C2 (analyzer): clean | run: ${PASSES}\n## Tokens\n- none\n## Out of scope\n- the offline banner\n`;

function setup(config = {}) {
  const root = mkTmpDir('tl-nocommit');
  git(root, ['init', '-q']);
  fs.mkdirSync(path.join(root, '.agents'), { recursive: true });
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, '.agents', 'ticket-loop.config.json'), JSON.stringify({ explain: { default: 'no' }, requireTestFirst: false, verify: { test: PASSES, analyze: PASSES }, ...config }));
  fs.writeFileSync(path.join(root, '.gitignore'), '.agents/ticket-runs/\n');
  fs.writeFileSync(path.join(root, 'src', 'app.js'), 'const a = 1;\n');
  fs.writeFileSync(path.join(root, 'src', 'old.js'), 'module.exports = 0;\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'base']);
  const base = git(root, ['rev-parse', 'HEAD']);
  git(root, ['checkout', '-q', '-b', 'ticket/T-1']);
  const runDir = path.join(root, '.agents', 'ticket-runs', 'T-1');
  fs.mkdirSync(runDir, { recursive: true });
  assert.strictEqual(ledger(root, ['init', runDir, base]).status, 0);
  freezeRun(root, runDir, DRAFT);
  assert.strictEqual(ledger(root, ['decision', runDir, 'none']).status, 0);
  assert.strictEqual(ledger(root, ['baseline', runDir, '--cwd', root]).status, 0);
  const write = (rel, text) => fs.writeFileSync(path.join(root, rel), text);
  const checkAll = () => {
    for (const id of ['C1', 'C2']) {
      const res = ledger(root, ['check', runDir, id, 'PASS', '--by', 'command', '--cwd', root]);
      assert.strictEqual(res.status, 0, res.stderr);
    }
    assert.strictEqual(ledger(root, ['suite', runDir, '--cwd', root]).status, 0);
  };
  const approve = () => {
    assert.strictEqual(judge(root, runDir).status, 0);
    settleDispatches(root, runDir);
  };
  const done = () => JSON.parse(ledger(root, ['verify', runDir]).stdout).completeness;
  return { root, runDir, base, write, checkAll, approve, done };
}

test('with commits off, checks on uncommitted work count, new files included, and the run passes', () => {
  const env = setup({ commits: false });
  try {
    env.write('src/app.js', 'const a = 2;\n');
    env.write('src/new.js', 'module.exports = 1;\n');
    env.checkAll();
    env.approve();
    const done = env.done();
    assert.deepStrictEqual(done.criteria.map((c) => c.atHead), [true, true]);
    assert.strictEqual(done.wholeSuite.test, 'clean');
    assert.strictEqual(done.passed, true, JSON.stringify(done));
    assert.strictEqual(git(env.root, ['rev-parse', 'HEAD']), env.base, 'nothing was committed');
  } finally {
    rmDir(env.root);
  }
});

test('with commits off, a file changed or added after the checks makes them stale', () => {
  const env = setup({ commits: false });
  try {
    env.write('src/app.js', 'const a = 2;\n');
    env.checkAll();
    env.write('src/late.js', 'module.exports = 2;\n');
    assert.deepStrictEqual(env.done().criteria.map((c) => c.atHead), [false, false], 'a new file the checks never saw');
    fs.rmSync(path.join(env.root, 'src', 'late.js'));
    env.write('src/app.js', 'const a = 3;\n');
    const done = env.done();
    assert.deepStrictEqual(done.criteria.map((c) => c.atHead), [false, false], 'an edit the checks never saw');
    assert.strictEqual(done.wholeSuite.test, 'stale');
  } finally {
    rmDir(env.root);
  }
});

test('with commits on, the default, uncommitted work still does not count', () => {
  const env = setup();
  try {
    env.write('src/app.js', 'const a = 2;\n');
    env.checkAll();
    assert.deepStrictEqual(env.done().criteria.map((c) => c.atHead), [false, false]);
  } finally {
    rmDir(env.root);
  }
});

test('ledger patch writes the whole change against the base, new and deleted files included, without staging', () => {
  const env = setup({ commits: false });
  const clone = mkTmpDir('tl-nocommit-clone');
  try {
    env.write('src/app.js', 'const a = 2;\n');
    env.write('src/new.js', 'module.exports = 1;\n');
    fs.rmSync(path.join(env.root, 'src', 'old.js'));
    const out = path.join(clone, '..', `${path.basename(clone)}.patch`);
    const res = ledger(env.root, ['patch', env.runDir, '--out', out]);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.strictEqual(git(env.root, ['diff', '--cached', '--name-only']), '', 'the worktree index is untouched');
    git(clone, ['clone', '-q', env.root, '.']);
    git(clone, ['checkout', '-q', env.base]);
    git(clone, ['apply', out]);
    const read = (rel) => fs.readFileSync(path.join(clone, rel), 'utf8').replace(/\r\n/g, '\n');
    assert.strictEqual(read('src/app.js'), 'const a = 2;\n');
    assert.strictEqual(read('src/new.js'), 'module.exports = 1;\n');
    assert.ok(!fs.existsSync(path.join(clone, 'src', 'old.js')));
    assert.ok(!fs.existsSync(path.join(clone, '.agents', 'ticket-runs')), 'the run dir is not part of the change');
    fs.rmSync(out, { force: true });
  } finally {
    rmDir(env.root);
    rmDir(clone);
  }
});

test('commits must be true or false, and anything else falls back to committing with a warning', () => {
  const root = mkTmpDir('tl-nocommit-cfg');
  try {
    fs.mkdirSync(path.join(root, '.agents'));
    fs.writeFileSync(path.join(root, '.agents', 'ticket-loop.config.json'), JSON.stringify({ explain: { default: 'no' }, requireTestFirst: false, verify: { test: PASSES }, commits: 'no' }));
    const loaded = resolve(root);
    assert.strictEqual(loaded.commits, true);
    assert.ok(loaded._meta.warnings.some((w) => /commits/.test(w)), JSON.stringify(loaded._meta.warnings));
  } finally {
    rmDir(root);
  }
});
