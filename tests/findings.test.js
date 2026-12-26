'use strict';
// A judge's BLOCK has to point at something this change did: a line it touched, a criterion, or
// the run's contract. A bug in code the change never touched is reported as pre-existing and
// cannot hold the run in the loop, or every round finds one more old bug and the loop never ends.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpDir, rmDir, ledger, SCRIPTS_DIR, JUDGE_TASK, rulingsFor } = require('./helpers.js');
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));
const { parseFinding, changedLines, originOf } = require(path.join(SCRIPTS_DIR, 'findings.js'));

function git(cwd, ...args) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 20000 });
  assert.strictEqual(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
  return res.stdout;
}

const OLD = Array.from({ length: 20 }, (_, i) => `const v${i} = ${i};`).join('\n') + '\n';

// A repo on base, the run's branch checked out, line 10 of src/a.js edited and src/new.js added.
function mkChangedRun() {
  const root = mkTmpDir('tl-find');
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@test');
  git(root, 'config', 'user.name', 'test');
  git(root, 'config', 'diff.noprefix', 'true');
  fs.mkdirSync(path.join(root, '.agents'), { recursive: true });
  fs.writeFileSync(path.join(root, '.agents', 'ticket-loop.config.json'), JSON.stringify({ verify: { test: 'x' } }));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'a.js'), OLD);
  fs.writeFileSync(path.join(root, 'src', 'old.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(root, '.gitignore'), '.agents/ticket-runs/\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  const base = git(root, 'rev-parse', 'HEAD').trim();
  git(root, 'checkout', '-q', '-b', 'ticket/T-1');
  fs.writeFileSync(path.join(root, 'src', 'a.js'), OLD.replace('const v9 = 9;', 'const v9 = compute();'));
  fs.writeFileSync(path.join(root, 'src', 'new.js'), 'a\nb\nc\n');
  const runDir = '.agents/ticket-runs/T-1';
  fs.mkdirSync(path.join(root, runDir), { recursive: true });
  assert.strictEqual(ledger(root, ['init', runDir, base]).status, 0);
  fs.writeFileSync(path.join(root, runDir, 'done.md'), '# Done\n');
  fs.writeFileSync(path.join(root, runDir, 'done.approved.md'), '# Done\n');
  chain.append(path.join(root, runDir), 'validate', { file: 'done.draft.md', sha256: chain.sha256File(path.join(root, runDir, 'done.md')) });
  assert.strictEqual(ledger(root, ['gate', runDir, 'freeze', '--evidence', path.join(runDir, 'done.md')]).status, 0);
  assert.strictEqual(ledger(root, ['dispatch', runDir, 'ticket-loop:ticket-loop-qa: contract [full]', '--source', 'hook', ...JUDGE_TASK]).status, 0);
  return { root, runDir, base };
}

const seal = (root, runDir, verdict, ...findings) =>
  ledger(root, ['verdict', runDir, verdict, '--inputs', path.join(runDir, 'done.approved.md'), ...findings.flatMap((f) => ['--finding', f]), ...rulingsFor(runDir)]);

const sealedFindings = (root, runDir) => (chain.last(path.join(root, runDir), 'verdict') || { payload: {} }).payload.findings;

test('a finding is read as severity, anchor and text, and anything else is refused', () => {
  assert.deepStrictEqual(parseFinding('[BLOCK] src/a.js:10 — null deref'), { severity: 'BLOCK', anchor: 'src/a.js:10', text: 'null deref' });
  assert.deepStrictEqual(parseFinding('COMMENT C2 - weak assertion'), { severity: 'COMMENT', anchor: 'C2', text: 'weak assertion' });
  assert.ok(parseFinding('looks wrong to me').error);
  assert.ok(parseFinding('[BLOCK] src/a.js:10 —').error, 'a finding with no text says nothing to fix');
});

test('the changed lines are what base..worktree touched, untracked files whole', () => {
  const { root, base } = mkChangedRun();
  try {
    const changes = changedLines(root, base);
    assert.deepStrictEqual(changes.get('src/a.js'), [[10, 10]]);
    assert.strictEqual(changes.get('src/new.js'), 'all');
    assert.ok(!changes.has('src/old.js'));
    assert.strictEqual(originOf('src/a.js:10', changes, root), 'introduced');
    assert.strictEqual(originOf('src/a.js:9-11', changes, root), 'introduced', 'a range overlapping the change');
    assert.strictEqual(originOf('src/a.js:3', changes, root), 'pre-existing');
    assert.strictEqual(originOf('src/old.js:1', changes, root), 'pre-existing');
    assert.strictEqual(originOf('src/new.js:2', changes, root), 'introduced');
    assert.strictEqual(originOf('src\\a.js:10', changes, root), 'introduced', 'Windows separators');
    assert.strictEqual(originOf(path.join(root, 'src', 'a.js') + ':10', changes, root), 'introduced', 'an absolute path in the worktree');
    assert.strictEqual(originOf('src/a.js', changes, root), 'unlocated', 'a changed file holds untouched lines too');
    assert.strictEqual(originOf('src/new.js', changes, root), 'introduced', 'a new file is all change');
    assert.strictEqual(originOf('C3', changes, root), 'criterion');
    assert.strictEqual(originOf('AC#2', changes, root), 'criterion');
  } finally {
    rmDir(root);
  }
});

test('a BLOCK on a line the change touched is sealed with its origin', () => {
  const { root, runDir } = mkChangedRun();
  try {
    const res = seal(root, runDir, 'BLOCK', '[BLOCK] src/a.js:10 — compute() can throw unhandled', '[COMMENT] src/old.js:1 — magic number');
    assert.strictEqual(res.status, 0, res.stderr);
    assert.deepStrictEqual(
      sealedFindings(root, runDir).map((f) => [f.severity, f.origin]),
      [['BLOCK', 'introduced'], ['COMMENT', 'pre-existing']]
    );
    const status = JSON.parse(ledger(root, ['status', runDir]).stdout);
    assert.deepStrictEqual(status.findings.map((f) => f.anchor), ['src/a.js:10', 'src/old.js:1'], 'the report reads them from status');
  } finally {
    rmDir(root);
  }
});

test('a BLOCK on code the change never touched is refused, naming the lines that did change', () => {
  const { root, runDir } = mkChangedRun();
  try {
    const res = seal(root, runDir, 'BLOCK', '[BLOCK] src/old.js:1 — magic number');
    assert.notStrictEqual(res.status, 0);
    assert.match(res.stderr, /pre-existing/);
    assert.match(res.stderr, /src\/a\.js: 10/);
    assert.strictEqual(chain.last(path.join(root, runDir), 'verdict'), null, 'nothing sealed');
    const fixed = seal(root, runDir, 'APPROVE_WITH_COMMENTS', '[COMMENT] src/old.js:1 — magic number');
    assert.strictEqual(fixed.status, 0, `the same finding as a COMMENT goes in the report: ${fixed.stderr}`);
  } finally {
    rmDir(root);
  }
});

test('a BLOCK on a criterion or on the run contract needs no changed line', () => {
  const { root, runDir } = mkChangedRun();
  try {
    const res = seal(root, runDir, 'BLOCK', '[BLOCK] C1 — the test cannot fail', `[BLOCK] ${runDir}/done-additions.md — weakens C2`);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.deepStrictEqual(sealedFindings(root, runDir).map((f) => f.origin), ['criterion', 'contract']);
  } finally {
    rmDir(root);
  }
});

test('a run-dir file named without its folder is the contract, a repo file of no such name is not', () => {
  const { root, runDir } = mkChangedRun();
  try {
    fs.writeFileSync(path.join(root, runDir, 'assumptions.md'), '- Q: x → default: y (risk: low)\n');
    const res = seal(root, runDir, 'BLOCK', '[BLOCK] assumptions.md — contradicts decisions.md C4', '[COMMENT] README.md — stale');
    assert.strictEqual(res.status, 0, res.stderr);
    assert.deepStrictEqual(sealedFindings(root, runDir).map((f) => f.origin), ['contract', 'pre-existing']);
  } finally {
    rmDir(root);
  }
});

test('the verdict and its findings have to agree', () => {
  const { root, runDir } = mkChangedRun();
  try {
    assert.match(seal(root, runDir, 'BLOCK').stderr, /at least one \[BLOCK\] finding/);
    assert.match(seal(root, runDir, 'BLOCK', '[COMMENT] src/a.js:10 — naming').stderr, /at least one \[BLOCK\] finding/);
    assert.match(seal(root, runDir, 'APPROVE', '[BLOCK] src/a.js:10 — throws').stderr, /APPROVE.*\[BLOCK\]/);
    assert.match(seal(root, runDir, 'APPROVE_WITH_COMMENTS').stderr, /at least one finding/);
    assert.match(seal(root, runDir, 'BLOCK', 'src/a.js:10 throws').stderr, /finding/);
    assert.strictEqual(chain.last(path.join(root, runDir), 'verdict'), null);
    assert.strictEqual(seal(root, runDir, 'APPROVE').status, 0, 'a clean APPROVE needs no findings');
  } finally {
    rmDir(root);
  }
});

test('a BLOCK naming a changed file but no line, or reaching untouched code through the run dir, is refused', () => {
  const { root, runDir } = mkChangedRun();
  try {
    assert.match(seal(root, runDir, 'BLOCK', '[BLOCK] src/a.js — old bug further down').stderr, /no line/);
    const trick = seal(root, runDir, 'BLOCK', `[BLOCK] ../${runDir}/../../src/old.js:1 — magic number`);
    assert.match(trick.stderr, /did not touch/, 'a path through the run dir that lands in code is code');
    assert.strictEqual(chain.last(path.join(root, runDir), 'verdict'), null);
  } finally {
    rmDir(root);
  }
});

test('the diff is read right for spaces in a path, a pure deletion, and an added line starting "++"', () => {
  const { root } = mkChangedRun();
  try {
    fs.writeFileSync(path.join(root, 'src', 'my file.js'), 'one\ntwo\n');
    fs.writeFileSync(path.join(root, 'src', 'gone.js'), 'a\nb\nc\nd\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'more');
    const mid = git(root, 'rev-parse', 'HEAD').trim();
    fs.writeFileSync(path.join(root, 'src', 'my file.js'), 'one\ntwo\nthree\n');
    fs.writeFileSync(path.join(root, 'src', 'gone.js'), 'a\nd\n');
    fs.writeFileSync(path.join(root, 'src', 'a.js'), OLD.replace('const v4 = 4;', '++ x').replace('const v5 = 5;\n', '-- y\n') + 'more\n');
    const changes = changedLines(root, mid);
    assert.strictEqual(originOf('"src/my file.js":3', changes, root), 'introduced');
    assert.deepStrictEqual(parseFinding('[BLOCK] "src/my file.js":3 — off by one').anchor, '"src/my file.js":3');
    assert.strictEqual(originOf('src/gone.js:2', changes, root), 'introduced', 'the line now where the removed ones were');
    assert.strictEqual(originOf('src/gone.js:1', changes, root), 'introduced', 'and the line before the gap');
    assert.strictEqual(originOf('src/a.js:21', changes, root), 'introduced', 'a hunk after lines "++ x" and "-- y" is still read');
  } finally {
    rmDir(root);
  }
});

test('a code-anchored BLOCK is refused when the run has no worktree to compare', () => {
  const { root, runDir } = mkChangedRun();
  try {
    git(root, 'checkout', '-q', 'main');
    const res = seal(root, runDir, 'BLOCK', '[BLOCK] src/a.js:10 — throws');
    assert.notStrictEqual(res.status, 0);
    assert.match(res.stderr, /worktree/);
    const comment = seal(root, runDir, 'APPROVE_WITH_COMMENTS', '[COMMENT] src/a.js:10 — naming');
    assert.strictEqual(comment.status, 0, comment.stderr);
    assert.strictEqual(sealedFindings(root, runDir)[0].origin, 'unknown', 'not guessed as pre-existing');
  } finally {
    rmDir(root);
  }
});
