'use strict';
// `ledger.js red --at-base` runs a criterion's tests on the base's code in a scratch worktree, so a
// red run can be sealed after the code is written, or again after a test was fixed, without undoing
// the change. The scratch copy is removed, and the run's own dependency folder is left alone.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { SCRIPTS_DIR, rmDir, ledger, judge } = require('./helpers.js');
const Q = require('./quick_helpers.js');
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));

const TAX_TEST = "const round = require('./vendor/round.js');\nprocess.exit(require('./src/tax.js')(1.234) === round(1.234) ? 0 : 1);\n";
const ROUND = 'module.exports = (n) => Math.round(n * 100) / 100;\n';
const CONTRACT = '- [ ] C2 (analyzer): clean | run: node lint.js\n## Tokens\n- none\n## Out of scope\n- the offline banner\n';

// A quick run whose C1 runs tests.js, which needs vendor/, a folder git ignores, as node_modules is.
function contracted() {
  const env = Q.setupRepo({
    profile: Q.profileOf({ verify: { test: 'node tests.js', analyze: 'node lint.js' }, requireTestFirst: true, deps: { dir: 'vendor', lockfile: null } }),
    files: { 'tests.js': TAX_TEST, 'lint.js': 'process.exit(0);\n', '.gitignore': '.agents/ticket-runs/\nvendor/\n' },
  });
  assert.strictEqual(env.begin().status, 0);
  fs.mkdirSync(path.join(env.wt, 'vendor'));
  fs.writeFileSync(path.join(env.wt, 'vendor', 'round.js'), ROUND);
  fs.writeFileSync(path.join(env.runDir, 'ticket-brief.md'), Q.BRIEF);
  fs.writeFileSync(path.join(env.runDir, 'done.draft.md'), `# Done\n## Criteria\n- [ ] C1 (test): tax is rounded | run: node tests.js\n${CONTRACT}`);
  const res = env.quick('contract', [env.runDir, '--files', 'src/**,tests.js']);
  assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  const red = (...more) => ledger(env.root, ['red', env.runDir, 'C1', '--cwd', env.wt, ...more]);
  const write = (rel, text) => fs.writeFileSync(path.join(env.wt, rel), text);
  const finish = () => {
    assert.strictEqual(env.quick('check', [env.runDir, '--decision', 'none']).status, 0);
    assert.strictEqual(judge(env.root, env.runDir, 'APPROVE').status, 0);
    return env.quick('finish', [env.runDir, '--tokens', '900', '--ms', '2100', '--summary', 'The tax line is rounded.']);
  };
  const completeness = () => JSON.parse(ledger(env.root, ['verify', env.runDir]).stdout).completeness;
  return { ...env, red, write, finish, completeness };
}

const worktrees = (env) => spawnSync('git', ['-C', env.root, 'worktree', 'list'], { encoding: 'utf8' }).stdout;

test('a red run on the base code proves test-first for code written before the red run', () => {
  const env = contracted();
  try {
    env.write('src/tax.js', Q.FIX);
    assert.notStrictEqual(env.red().status, 0, 'in the worktree the fixed code already passes');
    const res = env.red('--at-base');
    assert.strictEqual(res.status, 0, res.stderr);
    assert.match(res.stdout, /on the base code/);
    assert.strictEqual(chain.last(env.runDir, 'red').payload.atBase, true);
    assert.strictEqual(env.finish().status, 0);
    const c = env.completeness();
    assert.strictEqual(c.criteria.find((x) => x.id === 'C1').testFirst, 'proven');
    assert.strictEqual(c.passed, true);
  } finally {
    rmDir(env.parent);
  }
});

test('a test fixed after its red run is proven again by a red run on the base code, with nothing undone', () => {
  const env = contracted();
  try {
    assert.strictEqual(env.red().status, 0);
    env.write('src/tax.js', Q.FIX);
    env.write('tests.js', `${TAX_TEST}// the fixture now names the rounding it expects\n`);
    assert.strictEqual(env.red('--at-base').status, 0);
    assert.strictEqual(env.finish().status, 0);
    assert.strictEqual(env.completeness().criteria.find((x) => x.id === 'C1').testFirst, 'proven');
  } finally {
    rmDir(env.parent);
  }
});

test('a test that passes on the base code is refused a red run there', () => {
  const env = contracted();
  try {
    env.write('src/tax.js', Q.FIX);
    env.write('tests.js', "require('./vendor/round.js');\nprocess.exit(0);\n");
    const res = env.red('--at-base');
    assert.notStrictEqual(res.status, 0);
    assert.match(res.stderr, /already passes/);
    assert.strictEqual(chain.ofKind(env.runDir, 'red').length, 0);
  } finally {
    rmDir(env.parent);
  }
});

test('the scratch copy is removed and the run worktree\'s dependency folder is left as it was', () => {
  const env = contracted();
  try {
    env.write('src/tax.js', Q.FIX);
    assert.strictEqual(env.red('--at-base').status, 0);
    assert.strictEqual(fs.readFileSync(path.join(env.wt, 'vendor', 'round.js'), 'utf8'), ROUND);
    assert.doesNotMatch(worktrees(env), /tl-red-/);
  } finally {
    rmDir(env.parent);
  }
});

test('check --all names the criteria whose red run no longer stands and the call that proves them again', () => {
  const env = contracted();
  try {
    const all = () => ledger(env.root, ['check', env.runDir, '--all', '--cwd', env.wt]);
    assert.strictEqual(env.red().status, 0);
    env.write('src/tax.js', Q.FIX);
    assert.doesNotMatch(all().stdout, /--at-base/, 'a red run that stands needs nothing');
    env.write('tests.js', `${TAX_TEST}// one more case\n`);
    const changed = all();
    assert.strictEqual(changed.status, 0, 'the checks themselves passed');
    assert.match(changed.stdout, /C1 passed, but no red run stands[\s\S]*ledger\.js red .* C1 --at-base/);
    assert.strictEqual(env.red('--at-base').status, 0);
    assert.doesNotMatch(all().stdout, /--at-base/);
    assert.strictEqual(env.completeness().criteria.find((c) => c.id === 'C1').testFirst, 'proven');
  } finally {
    rmDir(env.parent);
  }
});

test('a report of a run with no red run says so', () => {
  const env = contracted();
  try {
    env.write('src/tax.js', Q.FIX);
    const done = env.finish();
    assert.strictEqual(done.status, 0, done.stdout + done.stderr);
    assert.match(fs.readFileSync(path.join(env.runDir, 'report.md'), 'utf8'), /^Status: INCOMPLETE — C1 has no red run before its pass$/m);
  } finally {
    rmDir(env.parent);
  }
});
