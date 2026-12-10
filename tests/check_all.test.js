'use strict';
// `check --all` records every command criterion in one call, each as its own sealed result, so a
// full run's verify step costs one turn instead of one per criterion.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpDir, rmDir, ledger, freezeRun } = require('./helpers.js');

const FEATURE_OK = `node -e "process.exit(require('fs').readFileSync('feature.js','utf8').includes('ok')?0:1)"`;
const PASSES = 'node -e "process.exit(0)"';
const DRAFT =
  `# Done\n## Criteria\n- [ ] C1 (test): the feature answers ok | run: ${FEATURE_OK}\n` +
  `- [ ] C2 (analyzer): clean | run: ${PASSES}\n` +
  `- [ ] C3 (manual): a person reads the copy\n## Tokens\n- none\n## Out of scope\n- the offline banner\n`;

function git(root, args) {
  const res = spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
  assert.strictEqual(res.status, 0, res.stderr);
}

function frozenRun() {
  const root = mkTmpDir('tl-checkall');
  spawnSync('git', ['init', '-q', root]);
  fs.mkdirSync(path.join(root, '.agents'), { recursive: true });
  fs.writeFileSync(path.join(root, '.agents', 'ticket-loop.config.json'), JSON.stringify({ verify: { test: 'node tests.js', analyze: 'node lint.js' }, requireWholeSuite: false }));
  fs.writeFileSync(path.join(root, '.gitignore'), '.agents/ticket-runs/\n');
  fs.writeFileSync(path.join(root, 'feature.js'), 'module.exports = "no";\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'base']);
  git(root, ['checkout', '-q', '-b', 'ticket/T-1']);
  const runDir = path.join(root, '.agents', 'ticket-runs', 'T-1');
  fs.mkdirSync(runDir, { recursive: true });
  assert.strictEqual(ledger(root, ['init', runDir]).status, 0);
  freezeRun(root, runDir, DRAFT);
  return { root, runDir };
}

const checks = (root, runDir) =>
  JSON.parse(ledger(root, ['verify', runDir]).stdout).completeness.criteria.reduce((acc, c) => ({ ...acc, [c.id]: c.result === 'unchecked' ? null : c.result }), {});

test('check --all records a pass and a failure for each command criterion as the command decides, and leaves the rest', () => {
  const { root, runDir } = frozenRun();
  try {
    const failing = ledger(root, ['check', runDir, '--all', '--cwd', root]);
    assert.strictEqual(failing.status, 1, 'a failing criterion fails the call');
    assert.match(failing.stdout, /C1 FAIL/);
    assert.match(failing.stdout, /C2 PASS/);
    assert.match(failing.stdout, /C3 .*by hand/);
    const first = checks(root, runDir);
    assert.strictEqual(first.C1, 'FAIL');
    assert.strictEqual(first.C2, 'PASS');
    assert.strictEqual(first.C3, null, 'a manual criterion is never decided by a command');

    fs.writeFileSync(path.join(root, 'feature.js'), 'module.exports = "ok";\n');
    git(root, ['commit', '-qam', 'the feature answers ok']);
    const passing = ledger(root, ['check', runDir, '--all', '--cwd', root]);
    assert.strictEqual(passing.status, 0, passing.stderr + passing.stdout);
    assert.strictEqual(checks(root, runDir).C1, 'PASS');
    assert.strictEqual(JSON.parse(ledger(root, ['verify', runDir]).stdout).intact, true);
  } finally {
    rmDir(root);
  }
});

test('check --all takes no result, method or note, and needs the worktree', () => {
  const { root, runDir } = frozenRun();
  try {
    for (const extra of [['PASS'], ['--by', 'command']]) {
      const res = ledger(root, ['check', runDir, '--all', '--cwd', root, ...extra]);
      assert.strictEqual(res.status, 1, extra.join(' '));
      assert.match(res.stderr, /--all decides each result by its command/);
    }
    assert.match(ledger(root, ['check', runDir, '--all']).stderr, /--cwd <dir>/);
    assert.strictEqual(checks(root, runDir).C2, null, 'a refused call records nothing');
  } finally {
    rmDir(root);
  }
});
