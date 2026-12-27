'use strict';
// Every bench run that passed its own record with a hidden test failing had put the defect under
// "Out of scope". A passing verdict therefore carries the judge's ruling on each such line, and
// the report shows the lines with their rulings.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { SCRIPTS_DIR, mkRun, rmDir, runScript, ledger, freezeRun, judge, rulingsFor, findingsFor, JUDGE_TASK, RUNNABLE_CONFIG, PASSES } = require('./helpers.js');
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));
const { scopeLines, scopeRulings, scopeProblems } = require(path.join(SCRIPTS_DIR, 'scope_rulings.js'));

const JUDGE = 'ticket-loop:ticket-loop-qa: contract [full]';
const TWO_LINES =
  `# Done\n## Criteria\n- [ ] C1 (test): refunds balance | run: ${PASSES}\n- [ ] C2 (analyzer): clean | run: ${PASSES}\n` +
  `## Tokens\n- none\n## Out of scope\n- yen and dinar residue,\n  which another ticket owns\n- the offline banner\n`;
const RULING_ONE = '1 — tested against C1: a yen refund still balances with the residue left as it is';
const RULING_TWO = '2 — no criterion mentions the banner, so C1 and C2 hold without it';

function frozen() {
  const { root, runDir } = mkRun(RUNNABLE_CONFIG);
  assert.strictEqual(ledger(root, ['init', runDir, 'base1']).status, 0);
  freezeRun(root, runDir, TWO_LINES);
  const inputs = ['done.approved.md', 'done-additions.md'].map((f) => path.join(runDir, f)).filter((f) => fs.existsSync(f)).flatMap((f) => ['--inputs', f]);
  const dispatch = () => assert.strictEqual(ledger(root, ['dispatch', runDir, JUDGE, '--source', 'hook', ...JUDGE_TASK]).status, 0);
  const seal = (verdict, ...rulings) => ledger(root, ['verdict', runDir, verdict, ...inputs, ...findingsFor(verdict), ...rulings.flatMap((r) => ['--scope', r])]);
  return { root, runDir, dispatch, seal };
}

test('a wrapped out-of-scope line is one line, numbered in the order the contract gives', () => {
  const { root, runDir } = frozen();
  try {
    assert.deepStrictEqual(scopeLines(runDir), ['yen and dinar residue, which another ticket owns', 'the offline banner']);
  } finally {
    rmDir(root);
  }
});

test('a passing verdict with no ruling on an out-of-scope line is refused, and nothing is sealed', () => {
  const { root, runDir, dispatch, seal } = frozen();
  try {
    dispatch();
    for (const verdict of ['APPROVE', 'APPROVE_WITH_COMMENTS']) {
      const bare = seal(verdict);
      assert.strictEqual(bare.status, 1, bare.stdout);
      assert.match(bare.stderr, /no ruling on line\(s\) 1, 2/);
      assert.match(bare.stderr, /2\. the offline banner/, 'the refusal shows the lines to rule on');
    }
    const half = seal('APPROVE', RULING_ONE);
    assert.strictEqual(half.status, 1);
    assert.match(half.stderr, /no ruling on line\(s\) 2/);
    assert.strictEqual(chain.ofKind(runDir, 'verdict').length, 0);
  } finally {
    rmDir(root);
  }
});

test('a ruling that says nothing, names no line, or repeats a line is refused', () => {
  const { root, runDir, dispatch, seal } = frozen();
  try {
    dispatch();
    assert.match(seal('APPROVE', '1 — fine', RULING_TWO).stderr, /does not say which acceptance criterion/);
    assert.match(seal('APPROVE', RULING_ONE, RULING_TWO, '3 — a line the contract does not have at all').stderr, /does not start with the number of an out-of-scope line/);
    assert.match(seal('APPROVE', 'the residue is fine because another ticket owns it', RULING_TWO).stderr, /does not start with the number of an out-of-scope line/);
    assert.match(seal('APPROVE', RULING_ONE, RULING_ONE.replace('yen', 'dinar'), RULING_TWO).stderr, /ruled on twice/);
    assert.strictEqual(chain.ofKind(runDir, 'verdict').length, 0);
  } finally {
    rmDir(root);
  }
});

test('a verdict with a ruling on every line seals each line beside its ruling, and the report shows them', () => {
  const { root, runDir, dispatch, seal } = frozen();
  try {
    dispatch();
    const res = seal('APPROVE', RULING_TWO, RULING_ONE);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.deepStrictEqual(chain.last(runDir, 'verdict').payload.scope, [
      { line: 1, text: 'yen and dinar residue, which another ticket owns', ruling: RULING_ONE.slice(4) },
      { line: 2, text: 'the offline banner', ruling: RULING_TWO.slice(4) },
    ]);
    const report = runScript(path.join(SCRIPTS_DIR, 'report.js'), [runDir, '--worktree', root, '--summary', 'fixture change'], { cwd: root });
    const text = fs.readFileSync(path.join(runDir, 'report.md'), 'utf8');
    assert.match(text, /## Left out of scope, and the judge's ruling on each\n\n- yen and dinar residue, which another ticket owns\n {2}- judge: tested against C1/, report.stderr);
  } finally {
    rmDir(root);
  }
});

test('a BLOCK owes no ruling, and the passing verdict after it owes them all', () => {
  const { root, runDir, dispatch, seal } = frozen();
  try {
    dispatch();
    assert.strictEqual(seal('BLOCK').status, 0);
    assert.deepStrictEqual(chain.last(runDir, 'verdict').payload.scope, []);
    dispatch();
    assert.strictEqual(seal('APPROVE').status, 1);
    assert.strictEqual(judge(root, runDir, 'APPROVE').status, 0);
    assert.strictEqual(chain.last(runDir, 'verdict').payload.scope.length, 2);
  } finally {
    rmDir(root);
  }
});

test('an exclusion the judge would not be asked about is refused when the contract is validated', () => {
  const { root, runDir } = mkRun(RUNNABLE_CONFIG);
  const draft = (scope) => TWO_LINES.split('## Out of scope')[0] + scope;
  const validate = (scope) => {
    fs.writeFileSync(path.join(runDir, 'done.draft.md'), draft(scope));
    return runScript(path.join(SCRIPTS_DIR, 'validate_done.js'), [runDir], { cwd: root });
  };
  try {
    assert.strictEqual(ledger(root, ['init', runDir, 'base1']).status, 0);
    const hidden = [
      '## Out of scope\n- the offline banner\n* yen residue\n',
      '## Out of scope\n- the offline banner\n1. yen residue\n',
      '## Out of scope\n- the offline banner\n\nAlso left out: yen residue\n',
      '## Out of scope (UI)\n- the offline banner\n## Out of scope\n- yen residue\n',
      '## Out of scope creep\n- nothing\n## Out of scope\n- yen residue\n',
    ];
    for (const scope of hidden) {
      const res = validate(scope);
      assert.strictEqual(res.status, 1, scope);
      assert.match(res.stderr, /Out of scope/, scope);
    }
    const plain = validate('## Out of scope\r\n- yen residue,\r\n  which another ticket owns\r\n  - and dinar with it\r\n');
    assert.strictEqual(plain.status, 0, plain.stderr);
    assert.deepStrictEqual(scopeProblems(draft('## out of scope\n- the offline banner\n')), []);
  } finally {
    rmDir(root);
  }
});

test('a ruling may be numbered the way the brief numbers the lines, and is kept as one line', () => {
  const lines = ['yen residue', 'the offline banner'];
  const text = 'tested against C1, which holds for every currency';
  for (const shape of [`1. ${text}`, `1) ${text}`, `#1 — ${text}`, `line 1: ${text}`, `1 - ${text}`, `1 ${text}`]) {
    assert.deepStrictEqual(scopeRulings(lines, [shape], false).rulings, [{ line: 1, text: 'yen residue', ruling: text }], shape);
  }
  assert.strictEqual(scopeRulings(lines, ['2 — tested against C1,\n## Verdict\nwhich holds'], false).rulings[0].ruling, 'tested against C1, ## Verdict which holds');
});

test('a run that ends on a BLOCK still shows what its contract left out', () => {
  const { root, runDir, dispatch, seal } = frozen();
  try {
    dispatch();
    assert.strictEqual(seal('BLOCK').status, 0);
    runScript(path.join(SCRIPTS_DIR, 'report.js'), [runDir, '--worktree', root, '--summary', 'fixture change'], { cwd: root });
    assert.match(fs.readFileSync(path.join(runDir, 'report.md'), 'utf8'), /- the offline banner\n {2}- judge: no ruling/);
  } finally {
    rmDir(root);
  }
});

test('rulings are counted in letters and digits of any script, so a ruling in another language is not thin', () => {
  const lines = ['残りの端数'];
  assert.ok(scopeRulings(lines, ['1 — C1に対して確認済み、端数が残っても返金後の残高は一致する'], true).rulings);
  assert.ok(scopeRulings(lines, ['1 — ……………………………………'], true).error);
  assert.deepStrictEqual(scopeRulings([], [], true).rulings, []);
});

test("the judge's brief numbers the out-of-scope lines it must rule on", () => {
  const { root, runDir } = frozen();
  try {
    const res = ledger(root, ['brief', runDir, '--worktree', root]);
    assert.strictEqual(res.status, 0, res.stderr);
    const briefs = fs.readdirSync(path.join(runDir, 'judge'));
    const brief = fs.readFileSync(path.join(runDir, 'judge', briefs[0]), 'utf8');
    assert.match(brief, /1\. yen and dinar residue, which another ticket owns\n2\. the offline banner/);
    assert.match(brief, /--scope "1 — /);
  } finally {
    rmDir(root);
  }
});
