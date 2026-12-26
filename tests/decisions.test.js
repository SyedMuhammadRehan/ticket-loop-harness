'use strict';
// What the build chose that the contract did not fix — a default, a scope cut, a requirement read
// one way — is recorded, sealed, and handed to the judge. A summary that says "all good" hides it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkRun, rmDir, ledger, SCRIPTS_DIR, JUDGE_TASK, RUNNABLE_CONFIG, sealSuite, findingsFor, rulingsFor } = require('./helpers.js');
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));
const { parseDecision } = require(path.join(SCRIPTS_DIR, 'decisions.js'));

function frozen() {
  const made = mkRun(RUNNABLE_CONFIG);
  const { root, runDir } = made;
  assert.strictEqual(ledger(root, ['init', runDir, 'abc123']).status, 0);
  fs.writeFileSync(path.join(runDir, 'done.md'), '# Done\n');
  fs.writeFileSync(path.join(runDir, 'done.approved.md'), '# Done\n## Criteria\n- [ ] C1 (test): x | run: node tests.js\n');
  fs.writeFileSync(path.join(runDir, 'done-additions.md'), '# Additions\n');
  chain.append(runDir, 'validate', { file: 'done.draft.md', sha256: chain.sha256File(path.join(runDir, 'done.md')) });
  assert.strictEqual(ledger(root, ['gate', runDir, 'freeze', '--evidence', path.join(runDir, 'done.md')]).status, 0);
  return made;
}

const file = (runDir) => path.join(runDir, 'decisions.md');

test('a decision is one line naming what it is about, the choice, and why', () => {
  assert.deepStrictEqual(parseDecision('C2: kept the v1 route | why: AC3 says old clients keep working'), {
    anchor: 'C2',
    decision: 'kept the v1 route',
    why: 'AC3 says old clients keep working',
  });
  assert.strictEqual(parseDecision('none').anchor, 'none');
  assert.strictEqual(parseDecision('C2: kept the v1 route'), null, 'a choice with no reason');
  assert.strictEqual(parseDecision('kept the v1 route | why: compat'), null, 'a choice about nothing');
  assert.strictEqual(parseDecision('C2: a | why: b\nC3: c | why: d'), null, 'two at once');
});

test('the decision command appends, seals each line, and refuses a hand-edited file', () => {
  const { root, runDir } = frozen();
  try {
    assert.notStrictEqual(ledger(root, ['decision', runDir, 'kept the old route']).status, 0);
    assert.strictEqual(ledger(root, ['decision', runDir, 'C1: retries capped at 3 | why: the ticket names no limit']).status, 0);
    assert.strictEqual(ledger(root, ['decision', runDir, 'none']).status, 0);
    assert.match(fs.readFileSync(file(runDir), 'utf8'), /- C1: retries capped at 3 \| why: the ticket names no limit\n- none\n$/);
    assert.strictEqual(chain.ofKind(runDir, 'decision').length, 2);
    assert.deepStrictEqual(JSON.parse(ledger(root, ['verify', runDir]).stdout).problems.filter((p) => /decisions/.test(p)), []);

    fs.appendFileSync(file(runDir), '- C1: quietly dropped AC2 | why: hard\n');
    assert.match(ledger(root, ['decision', runDir, 'none']).stderr, /edited by hand/);
    assert.ok(JSON.parse(ledger(root, ['verify', runDir]).stdout).problems.some((p) => /TAMPERED: decisions\.md changed/.test(p)));
  } finally {
    rmDir(root);
  }
});

test('a decisions file written around the ledger is refused and reported', () => {
  const { root, runDir } = frozen();
  try {
    fs.writeFileSync(file(runDir), '# Decisions\n- none\n');
    assert.match(ledger(root, ['decision', runDir, 'none']).stderr, /written by hand/);
    assert.ok(JSON.parse(ledger(root, ['verify', runDir]).stdout).problems.some((p) => /no decision record sealed it/.test(p)));
  } finally {
    rmDir(root);
  }
});

test('the verify gate is refused until a decision is recorded', () => {
  const { root, runDir } = frozen();
  try {
    sealSuite(root, runDir);
    assert.strictEqual(ledger(root, ['check', runDir, 'C1', 'PASS', '--by', 'command', '--cwd', root]).status, 0);
    const refused = ledger(root, ['gate', runDir, 'verify']);
    assert.notStrictEqual(refused.status, 0);
    assert.match(refused.stderr, /no decision is recorded/);
    assert.strictEqual(ledger(root, ['decision', runDir, 'none']).status, 0);
    const ok = ledger(root, ['gate', runDir, 'verify']);
    assert.strictEqual(ok.status, 0, ok.stderr);
  } finally {
    rmDir(root);
  }
});

test('a decision after the judge passed the run is refused, and one recorded around that is reported', () => {
  const { root, runDir } = frozen();
  try {
    assert.strictEqual(ledger(root, ['decision', runDir, 'none']).status, 0);
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'ticket-loop:ticket-loop-qa: contract [full]', '--source', 'hook', ...JUDGE_TASK]).status, 0);
    const inputs = ['done.approved.md', 'done-additions.md', 'decisions.md'].flatMap((f) => ['--inputs', path.join(runDir, f)]);
    assert.strictEqual(ledger(root, ['verdict', runDir, 'APPROVE', ...inputs, ...rulingsFor(runDir)]).status, 0);
    const late = ledger(root, ['decision', runDir, 'C1: dropped the retry | why: simpler']);
    assert.notStrictEqual(late.status, 0);
    assert.match(late.stderr, /already passed/);

    fs.appendFileSync(file(runDir), '- C1: dropped the retry | why: simpler\n');
    chain.append(runDir, 'decision', { file: file(runDir).replace(/\\/g, '/'), line: 'x', sha256: chain.sha256File(file(runDir)), reason: 'x' });
    const problems = JSON.parse(ledger(root, ['verify', runDir]).stdout).problems;
    assert.ok(problems.some((p) => /after the passing verdict, so no judge read it/.test(p)), problems.join('\n'));
  } finally {
    rmDir(root);
  }
});

// L06: the person answered a judge's open comment after the passing verdict, and the ledger
// refused to record it.
test("a person's answer after the passing verdict is recorded as theirs, and is not an unjudged decision", () => {
  const { root, runDir } = frozen();
  try {
    assert.strictEqual(ledger(root, ['decision', runDir, 'none']).status, 0);
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'ticket-loop:ticket-loop-qa: contract [full]', '--source', 'hook', ...JUDGE_TASK]).status, 0);
    const inputs = ['done.approved.md', 'done-additions.md', 'decisions.md'].flatMap((f) => ['--inputs', path.join(runDir, f)]);
    assert.strictEqual(ledger(root, ['verdict', runDir, 'APPROVE_WITH_COMMENTS', ...inputs, ...findingsFor('APPROVE_WITH_COMMENTS'), ...rulingsFor(runDir)]).status, 0);
    assert.notStrictEqual(ledger(root, ['decision', runDir, 'C1: keep the 0 line | why: it shows the period', '--by-person', '']).status, 0);
    const res = ledger(root, ['decision', runDir, 'C1: keep the 0 line | why: it shows the period', '--by-person', 'Rehan']);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.match(fs.readFileSync(file(runDir), 'utf8'), /- C1: keep the 0 line \| why: it shows the period \(by Rehan\)\n$/);
    assert.strictEqual(chain.last(runDir, 'decision').payload.person, 'Rehan');
    const problems = JSON.parse(ledger(root, ['verify', runDir]).stdout).problems;
    assert.deepStrictEqual(problems.filter((p) => /no judge read it|TAMPERED/.test(p)), []);
  } finally {
    rmDir(root);
  }
});

test('a verdict must seal the decisions it judged, and a later decision is not tampering', () => {
  const { root, runDir } = frozen();
  try {
    assert.strictEqual(ledger(root, ['decision', runDir, 'C1: kept the v1 route | why: AC3']).status, 0);
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'ticket-loop:ticket-loop-qa: contract [full]', '--source', 'hook', ...JUDGE_TASK]).status, 0);
    const contract = ['done.approved.md', 'done-additions.md'].flatMap((f) => ['--inputs', path.join(runDir, f)]);
    const without = ledger(root, ['verdict', runDir, 'BLOCK', ...contract, ...findingsFor('BLOCK')]);
    assert.notStrictEqual(without.status, 0);
    assert.match(without.stderr, /decisions\.md/);
    const sealed = ledger(root, ['verdict', runDir, 'BLOCK', ...contract, '--inputs', file(runDir), ...findingsFor('BLOCK')]);
    assert.strictEqual(sealed.status, 0, sealed.stderr);
    assert.strictEqual(ledger(root, ['decision', runDir, 'C1: v1 route behind a flag | why: the BLOCK finding']).status, 0);
    const problems = JSON.parse(ledger(root, ['verify', runDir]).stdout).problems;
    assert.deepStrictEqual(problems.filter((p) => /TAMPERED/.test(p)), [], 'the fix round appends through the ledger');
  } finally {
    rmDir(root);
  }
});
