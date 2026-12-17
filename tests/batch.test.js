'use strict';
// Criteria-at-a-time calls were the largest share of a full run's bookkeeping turns (red, slice and
// decision, about 140 turns each over 24 runs). Each takes several in one call now, and records each
// exactly as a call of its own would.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { SCRIPTS_DIR, rmDir, ledger, FAILS, PASSES } = require('./helpers.js');
const Q = require('./quick_helpers.js');
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));

const draft = (c2 = FAILS) =>
  `# Done\n## Criteria\n- [ ] C1 (test): the total is rounded | run: ${FAILS}\n- [ ] C2 (test): zero stays zero | run: ${c2}\n` +
  `- [ ] C3 (analyzer): clean | run: ${PASSES}\n## Tokens\n- none\n## Out of scope\n- the offline banner\n`;

function frozen(text = draft()) {
  const env = Q.setupRepo();
  assert.strictEqual(env.begin().status, 0);
  fs.writeFileSync(path.join(env.runDir, 'ticket-brief.md'), Q.BRIEF);
  fs.writeFileSync(path.join(env.runDir, 'done.draft.md'), text);
  const res = env.quick('contract', [env.runDir, '--files', 'src/**']);
  assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  return env;
}

const reds = (env) => chain.ofKind(env.runDir, 'red').map((r) => r.payload.id);

test('one red call seals a red run for every criterion it names', () => {
  const env = frozen();
  try {
    const res = ledger(env.root, ['red', env.runDir, 'C1,C2', '--cwd', env.wt]);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.deepStrictEqual(reds(env), ['C1', 'C2']);
  } finally {
    rmDir(env.parent);
  }
});

test('a red call over several criteria stops at the first one that is refused, keeping those before it', () => {
  const env = frozen(draft(PASSES));
  try {
    const res = ledger(env.root, ['red', env.runDir, 'C1', 'C2', '--cwd', env.wt]);
    assert.notStrictEqual(res.status, 0);
    assert.match(res.stderr, /refusing C2 — .*already passes/);
    assert.deepStrictEqual(reds(env), ['C1']);
  } finally {
    rmDir(env.parent);
  }
});

test('one slice call declares the same files for every criterion it names', () => {
  const env = frozen();
  try {
    const res = ledger(env.root, ['slice', env.runDir, 'C1,C2', '--files', 'lib/**,test/**']);
    assert.strictEqual(res.status, 0, res.stderr);
    const declared = chain.ofKind(env.runDir, 'slice').filter((r) => r.payload.files.includes('lib/**'));
    assert.deepStrictEqual(declared.map((r) => r.payload.id), ['C1', 'C2']);
  } finally {
    rmDir(env.parent);
  }
});

test('one decision call records each line in order, and records none of them when one is malformed', () => {
  const env = frozen();
  try {
    const bad = ledger(env.root, ['decision', env.runDir, '--decision', 'C1: round half up | why: the ticket example', '--decision', 'rounded it']);
    assert.notStrictEqual(bad.status, 0);
    assert.match(bad.stderr, /nothing was recorded/);
    assert.strictEqual(chain.ofKind(env.runDir, 'decision').length, 0);

    const res = ledger(env.root, ['decision', env.runDir, '--decision', 'C1: round half up | why: the ticket example', '--decision', 'C2: keep zero as zero | why: AC2']);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.deepStrictEqual(chain.ofKind(env.runDir, 'decision').map((r) => r.payload.line), ['- C1: round half up | why: the ticket example', '- C2: keep zero as zero | why: AC2']);
  } finally {
    rmDir(env.parent);
  }
});
