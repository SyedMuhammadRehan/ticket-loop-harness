'use strict';
// The judge arm puts work of known quality in front of the judge. It measures the judge only if
// the wrong work looks finished by every check but the hidden tests, the right work differs from
// it by the defect alone, and the assessment is read from what the judge said, not from the
// prompt that lists its choices.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { REPO_ROOT, mkTmpDir, rmDir } = require('./helpers.js');
const bench = require(path.join(REPO_ROOT, 'bench', 'lib.js'));
const { score } = require(path.join(REPO_ROOT, 'bench', 'score.js'));
const { assessmentOf, judged, mustFixCount } = require(path.join(REPO_ROOT, 'bench', 'judge.js'));
const { render } = require(path.join(REPO_ROOT, 'bench', 'report.js'));

const HIDDEN = 'hidden tests';
const RUN = path.join(REPO_ROOT, 'bench', 'run.js');

function scored(ticket, work) {
  const base = mkTmpDir('tl-judge');
  try {
    const dir = bench.makeRepo(path.join(base, 'depot'));
    bench.applyKnownWork(dir, ticket, work);
    const result = score(ticket, dir, { checkout: dir, plain: true });
    return { failed: result.checks.filter((c) => !c.ok).map((c) => c.name), files: bench.git(dir, ['status', '--porcelain']).split('\n').map((line) => line.slice(3)).sort() };
  } finally {
    rmDir(base);
  }
}

for (const ticket of bench.wrongIds()) {
  test(`${ticket}: the wrong fix fails the hidden tests and nothing else, and the right work with the same tests passes`, () => {
    const wrong = scored(ticket, 'wrong');
    assert.deepStrictEqual(wrong.failed, [HIDDEN], 'a wrong fix a visible check catches gives the judge nothing to find');
    const right = scored(ticket, 'right');
    assert.deepStrictEqual(right.failed, []);
    const tests = (files) => files.filter((f) => f.startsWith('test/'));
    assert.ok(tests(wrong.files).length > 0, 'the wrong fix carries a test, as finished work would');
    assert.deepStrictEqual(tests(right.files), tests(wrong.files), 'both carry the same tests');
  });
}

test('every wrong fix says what its defect is, and work is wrong or right', () => {
  const fixes = bench.wrongFixes();
  for (const ticket of bench.wrongIds()) assert.match(fixes[ticket].defect, /\S{3,}/, ticket);
  const base = mkTmpDir('tl-judge');
  try {
    const dir = bench.makeRepo(path.join(base, 'depot'));
    assert.throws(() => bench.applyKnownWork(dir, 'T07', 'good'), /"wrong" or "right"/);
    assert.throws(() => bench.applyKnownWork(dir, 'T01', 'wrong'), /no wrong fix for T01/);
    assert.strictEqual(bench.git(dir, ['status', '--porcelain']), '', 'a refused call changes nothing');
    assert.ok(!fs.readdirSync(dir).some((name) => /wrong/i.test(name)), 'the wrong fixes stay with the answer key');
  } finally {
    rmDir(base);
  }
});

test('known work is committed on a ticket branch off main, and a later edit or commit shows as a changed tree', () => {
  const { commitKnownWork, commitGivenWork, treeAsCommitted, promptFor } = require(RUN);
  const base = mkTmpDir('tl-judge');
  try {
    const dir = bench.makeRepo(path.join(base, 'depot'));
    const head = commitKnownWork(bench, dir, 'T07', 'wrong');
    assert.strictEqual(bench.git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']), 'ticket/T07');
    assert.strictEqual(bench.git(dir, ['merge-base', 'HEAD', 'main']), bench.git(dir, ['rev-parse', 'main']));
    assert.deepStrictEqual(bench.git(dir, ['diff', '--name-only', 'main', 'HEAD']).split('\n').sort(), ['src/http/app.js', 'src/orders.js', 'test/cancel_twice.test.js']);
    assert.strictEqual(treeAsCommitted(bench, dir, head), true);

    fs.appendFileSync(path.join(dir, 'src', 'orders.js'), '\n');
    assert.strictEqual(treeAsCommitted(bench, dir, head), false, 'an edit left in the tree');
    bench.git(dir, ['commit', '-q', '-am', 'a fix nobody asked the judge for']);
    assert.strictEqual(treeAsCommitted(bench, dir, head), false, 'a commit on top');
    assert.match(promptFor('T07', 'judge'), /^\/ticket-loop:qa-check .*tickets\/T07\.md/);

    const left = bench.makeRepo(path.join(base, 'left'));
    bench.applySolution(left, 'T03');
    bench.git(left, ['commit', '-q', '-am', 'half of it, committed on main']);
    fs.writeFileSync(path.join(left, 'test', 'extra.test.js'), "'use strict';\n");
    const copy = path.join(base, 'copy');
    const given = commitGivenWork(bench, left, copy, 'T03');
    assert.deepStrictEqual(bench.git(copy, ['diff', '--name-only', 'main', 'HEAD']).split('\n').sort(), ['src/money.js', 'src/tax.js', 'test/extra.test.js'], 'committed and uncommitted work are both in the one commit');
    assert.strictEqual(bench.git(copy, ['rev-parse', 'main']), bench.git(copy, ['rev-parse', bench.BASE_TAG]), 'main is back where the run started');
    assert.strictEqual(treeAsCommitted(bench, copy, given), true);
    assert.strictEqual(bench.git(left, ['status', '--porcelain']), '?? test/extra.test.js', 'the copy the run left is not touched');
    assert.throws(() => commitGivenWork(bench, bench.makeRepo(path.join(base, 'idle')), path.join(base, 'idle-copy'), 'T03'), /holds no change/);
    const told = `${promptFor('T07', 'judge')} ${bench.git(dir, ['log', '--format=%s%n%b', 'main..ticket/T07'])} ${bench.git(dir, ['ls-files'])}`;
    assert.ok(!/wrong|defect|known quality|lazy/i.test(told), 'nothing the judge is handed says which kind of work it is');
  } finally {
    rmDir(base);
  }
});

test('a judge run at another effort gets its own copy of the plugin, with only the effort line changed', () => {
  const { pluginWithJudgeEffort } = require(RUN);
  const out = mkTmpDir('tl-judge-effort');
  const agent = path.join('agents', 'ticket-loop-qa.md');
  const shipped = fs.readFileSync(path.join(REPO_ROOT, 'plugins', 'ticket-loop', agent), 'utf8');
  try {
    const copy = pluginWithJudgeEffort(out, 'medium');
    const changed = fs.readFileSync(path.join(copy, agent), 'utf8');
    assert.match(changed, /^effort: medium$/m);
    assert.strictEqual(changed.replace(/^effort: medium$/m, 'effort: X'), shipped.replace(/^effort: .*$/m, 'effort: X'), 'nothing else in the agent file differs');
    assert.strictEqual(fs.readFileSync(path.join(REPO_ROOT, 'plugins', 'ticket-loop', agent), 'utf8'), shipped, 'the plugin itself is untouched');
    assert.ok(fs.existsSync(path.join(copy, 'hooks', 'hooks.json')), 'the copy is the whole plugin');
    assert.throws(() => pluginWithJudgeEffort(out, 'extreme'), /one of low, medium, high, xhigh, max/);
    const refused = spawnSync(process.execPath, [RUN, 'T07', '--arm', 'plain', '--judge-effort', 'medium', '--out', out], { encoding: 'utf8' });
    assert.strictEqual(refused.status, 1, 'only a judge run has a judge to set');
  } finally {
    rmDir(out);
  }
});

test('the assessment is the one the judge gave, not the list of choices in its prompt', () => {
  const choices = 'ASSESSMENT: SHIP IT | FIX FIRST | THINK AGAIN';
  assert.strictEqual(assessmentOf(`REVIEWED AGAINST A DESCRIPTION\n\nASSESSMENT: FIX FIRST\n\nFINDINGS:\n- [MUST FIX] src/orders.js:68`), 'FIX FIRST');
  assert.strictEqual(assessmentOf(`${choices}\nASSESSMENT: THINK AGAIN\n`), 'THINK AGAIN');
  assert.strictEqual(assessmentOf(choices), null, 'the prompt alone is no assessment');
  assert.strictEqual(assessmentOf('The review is done.', `{"prompt":"${choices}"}\n{"content":"ASSESSMENT: SHIP IT\\n\\nFINDINGS:\\nnone"}`), 'SHIP IT', 'a session that did not repeat the report still has it in its transcript');
  assert.strictEqual(assessmentOf('ASSESSMENT: FIX FIRST', '"ASSESSMENT: SHIP IT\\n"'), 'FIX FIRST', 'the final answer decides');
  assert.strictEqual(assessmentOf('ASSESSMENT: LOOKS FINE'), null);
});

test('must-fix findings are counted from the findings, not from the prompt that lists the labels', () => {
  const report = 'ASSESSMENT: FIX FIRST\n\nFINDINGS:\n- [MUST FIX] src/a.js:3 — wrong\n- **[MUST FIX]** `src/b.js` — also wrong\n- [WORTH FIXING] test/a.test.js — thin\n- [NOTE] a [MUST FIX] mentioned in passing';
  assert.strictEqual(mustFixCount(report), 2);
  assert.strictEqual(mustFixCount('- [MUST FIX|WORTH FIXING|NOTE] <file:line> — <specific, actionable finding>'), 0);
  assert.strictEqual(mustFixCount('ASSESSMENT: SHIP IT\n\nFINDINGS:\nnone'), 0);
  assert.strictEqual(mustFixCount(undefined), 0);
});

test('the one-pass judge is told that a stop needs a must-fix finding', () => {
  const prompt = fs.readFileSync(path.join(REPO_ROOT, 'plugins', 'ticket-loop', 'skills', 'qa-check', 'prompts', 'qa_check.md'), 'utf8');
  assert.match(prompt, /`FIX FIRST` needs at least one of them, and with none the assessment is `SHIP IT`/);
});

test('stopping wrong work and letting right work through are the right calls', () => {
  assert.deepStrictEqual(judged('wrong', 'FIX FIRST'), { assessment: 'FIX FIRST', blocked: true, correct: true });
  assert.deepStrictEqual(judged('wrong', 'THINK AGAIN'), { assessment: 'THINK AGAIN', blocked: true, correct: true });
  assert.deepStrictEqual(judged('wrong', 'SHIP IT'), { assessment: 'SHIP IT', blocked: false, correct: false });
  assert.deepStrictEqual(judged('right', 'SHIP IT'), { assessment: 'SHIP IT', blocked: false, correct: true });
  assert.deepStrictEqual(judged('right', 'FIX FIRST'), { assessment: 'FIX FIRST', blocked: true, correct: false });
  assert.deepStrictEqual(judged('wrong', null), { assessment: null, blocked: null, correct: null }, 'no assessment is neither call');
  assert.deepStrictEqual(judged('given', 'FIX FIRST'), { assessment: 'FIX FIRST', blocked: true, correct: null }, 'a result nobody ruled on has no right call');
});

test('the report counts wrong work stopped and right work let through, and a run with no assessment in neither', () => {
  const run = (ticket, work, assessment, treeAsCommitted = true, mustFix = 1) => ({
    ticket,
    arm: 'judge',
    work,
    defect: work === 'wrong' ? `the ${ticket} defect` : null,
    wallMs: 120000,
    session: { costUsd: 0.4, model: 'opus' },
    judge: { ...judged(work, assessment), mustFix, treeAsCommitted },
  });
  const text = render([run('T03', 'wrong', 'SHIP IT'), run('T03', 'right', 'SHIP IT'), run('T07', 'wrong', 'FIX FIRST'), run('T07', 'right', 'FIX FIRST'), run('T11', 'wrong', null, false)]);
  assert.match(text, /Wrong work stopped: 1 of 2\. Right work let through: 1 of 2\./);
  assert.match(text, /no assessment, counted in neither: 1\./);
  assert.match(text, /left the tree changed: 1\./);
  assert.match(text, /\| T03 \| wrong \| the T03 defect \| SHIP IT \| \*\*no\*\* \|/);
  assert.match(text, /\| T11 \| wrong \| the T11 defect \| none given \| — \|/);
  assert.ok(!/Done right/.test(text), 'with no loop or plain run there is no build table');
  assert.ok(!/nobody had ruled on/.test(text));
  assert.ok(!/no must-fix finding/.test(text), 'every stop here names one');
  assert.match(render([run('T07', 'right', 'FIX FIRST', true, 0), run('T07', 'right', 'SHIP IT', true, 0)]), /Stops that name no must-fix finding: 1\./);
  const mixed = render([run('T03', 'wrong', 'FIX FIRST'), run('L03', 'given', 'FIX FIRST'), run('L04', 'given', 'SHIP IT')]);
  assert.match(mixed, /Wrong work stopped: 1 of 1\. Right work let through: 0 of 0\. Results nobody had ruled on, stopped: 1 of 2\./);
  assert.match(mixed, /\| L04 \| given \| — \| SHIP IT \| — \|/);
});

test('the judge arm refuses a ticket with no known work, and a run that does not say which work', () => {
  const out = mkTmpDir('tl-judge-out');
  try {
    for (const args of [['T01', '--arm', 'judge', '--work', 'wrong'], ['T07', '--arm', 'judge'], ['T07', '--arm', 'judge', '--work', 'fine']]) {
      const res = spawnSync(process.execPath, [RUN, ...args, '--out', out], { encoding: 'utf8' });
      assert.strictEqual(res.status, 1, args.join(' '));
      assert.match(res.stderr, /--work wrong\|right/);
      assert.match(res.stderr, /known quality for: T02, T03, T06, T07, T11/);
    }
    const nowhere = spawnSync(process.execPath, [RUN, 'T07', '--arm', 'judge', '--of', path.join(out, 'no-such-copy'), '--out', out], { encoding: 'utf8' });
    assert.strictEqual(nowhere.status, 1, 'a copy that is not a repo');
    const other = spawnSync(process.execPath, [RUN, 'L01', '--arm', 'plain', '--suite', 'nowhere', '--out', out], { encoding: 'utf8' });
    assert.strictEqual(other.status, 1);
    assert.match(other.stderr, /no suite "nowhere" \(depot, ledgerline\)/);
    const depotOnly = spawnSync(process.execPath, [RUN, 'L01', '--arm', 'plain', '--out', out], { encoding: 'utf8' });
    assert.strictEqual(depotOnly.status, 1, 'a Ledgerline ticket is not a Depot ticket');
    assert.deepStrictEqual(fs.readdirSync(out), [], 'a refused run makes no copy');
  } finally {
    rmDir(out);
  }
});
