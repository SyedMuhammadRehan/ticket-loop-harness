'use strict';
// report.md is written by report.js from the sealed records on both paths, and the report gate
// takes no other: a report typed by hand can say more, or less, than the record does.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { RUNNABLE_CONFIG, FLIPS, PASSES, SCRIPTS_DIR, mkRun, rmDir, runScript, ledger, draftOf, freezeRun, sealSuite, judge, settleDispatches, writeReport } = require('./helpers.js');
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));

function ok(root, args) {
  const res = ledger(root, args);
  assert.strictEqual(res.status, 0, `ledger ${args.join(' ')}: ${res.stdout}${res.stderr}`);
  return res;
}

function started(config = RUNNABLE_CONFIG) {
  const run = mkRun(config);
  ok(run.root, ['init', run.runDir, 'base1']);
  return run;
}

// A full run whose C1 failed once and was then fixed, judged and waiting for its report.
function judgedRun() {
  const { root, runDir } = started();
  freezeRun(root, runDir, draftOf(FLIPS, PASSES));
  ok(root, ['check', runDir, 'C1', 'FAIL', '--by', 'command', '--cwd', root]);
  fs.writeFileSync(path.join(root, 'pass.flag'), 'made\n');
  for (const id of ['C1', 'C2']) ok(root, ['check', runDir, id, 'PASS', '--by', 'command', '--cwd', root]);
  sealSuite(root, runDir);
  ok(root, ['decision', runDir, 'none']);
  assert.strictEqual(judge(root, runDir, 'APPROVE_WITH_COMMENTS').status, 0);
  settleDispatches(root, runDir);
  return { root, runDir };
}

const gateReport = (root, runDir) => ledger(root, ['gate', runDir, 'report', '--evidence', path.join(runDir, 'report.md')]);

test('the report gate refuses a report report.js did not write, and one edited after it', () => {
  const { root, runDir } = judgedRun();
  try {
    fs.writeFileSync(path.join(runDir, 'report.md'), '# Report\nStatus: COMPLETE\n');
    const typed = gateReport(root, runDir);
    assert.strictEqual(typed.status, 1);
    assert.match(typed.stderr, /report\.js did not write this report\.md/);

    const file = writeReport(root, runDir);
    fs.appendFileSync(file, '\nEverything went well.\n');
    const edited = gateReport(root, runDir);
    assert.strictEqual(edited.status, 1);
    assert.match(edited.stderr, /edited after report\.js wrote it/);

    writeReport(root, runDir);
    assert.strictEqual(gateReport(root, runDir).status, 0);
  } finally {
    rmDir(root);
  }
});

test('the report gate refuses a report written before the last result', () => {
  const { root, runDir } = judgedRun();
  try {
    writeReport(root, runDir);
    ok(root, ['check', runDir, 'C1', 'PASS', '--by', 'command', '--cwd', root]);
    const stale = gateReport(root, runDir);
    assert.strictEqual(stale.status, 1);
    assert.match(stale.stderr, /a check was recorded at seq \d+, after the report was written/);
    writeReport(root, runDir);
    assert.strictEqual(gateReport(root, runDir).status, 0);
  } finally {
    rmDir(root);
  }
});

test('a gated report goes stale when a result is recorded after it: close refuses until it is written again, and the record stays intact', () => {
  const { root, runDir } = judgedRun();
  const verified = () => JSON.parse(ledger(root, ['verify', runDir]).stdout);
  try {
    writeReport(root, runDir);
    assert.strictEqual(gateReport(root, runDir).status, 0);
    assert.throws(() => writeReport(root, runDir), /nothing was recorded since/);
    ok(root, ['check', runDir, 'C1', 'PASS', '--by', 'command', '--cwd', root]);
    const refused = ledger(root, ['close', runDir]);
    assert.strictEqual(refused.status, 3);
    assert.match(refused.stderr, /a check was recorded at seq \d+, after the report/);
    writeReport(root, runDir);
    ok(root, ['close', runDir]);
    assert.strictEqual(verified().intact, true, JSON.stringify(verified().problems));
    assert.ok(verified().revisions.some((r) => r.file.endsWith('report.md')), 'the rewrite is listed');
    fs.appendFileSync(path.join(runDir, 'report.md'), 'x');
    assert.strictEqual(verified().intact, false, 'an edit no report record covers is still tampering');
  } finally {
    rmDir(root);
  }
});

test('an explain gate recorded after the report makes it stale', () => {
  const { root, runDir } = judgedRun();
  try {
    writeReport(root, runDir);
    chain.append(runDir, 'gate', { stage: 'explain', evidence: [] });
    assert.match(gateReport(root, runDir).stderr, /a explain gate was recorded at seq/);
  } finally {
    rmDir(root);
  }
});

test('a full run report holds what a person needs from its records: the design, failed checks, judge rounds, papercuts and what was typed in', () => {
  const { root, runDir } = judgedRun();
  try {
    fs.writeFileSync(path.join(runDir, 'approach.md'), '# Approach\n## Options\n- A: rejected thing\n## Chosen\n- B: the smaller change\n## Slice order\n- 1st: C1\n');
    fs.writeFileSync(path.join(runDir, 'papercuts.md'), '## the seq was not printed\n- trying: x\n- happened: guessed it\n- fix: print it\n');
    fs.writeFileSync(path.join(runDir, 'screenshots', 'runtime_c1_768.png'), 'png');
    writeReport(root, runDir, { args: ['--toolchain', 'node v24', '--gap', 'dark mode was not looked at', '--gap', 'one flaky run', '--action', 'regenerate the goldens'] });
    const report = fs.readFileSync(path.join(runDir, 'report.md'), 'utf8');
    const part = (title) => report.split(/^(?=## )/m).find((s) => s.startsWith(`## ${title}\n`)) || '';
    assert.match(part('Check history'), /^- C1: FAIL → PASS$/m);
    assert.doesNotMatch(part('Check history'), /C2/);
    assert.match(part('Criteria evidence'), /C1 .*pass\.flag.* exited 0/);
    assert.match(part('Screenshots'), /runtime_c1_768\.png/);
    assert.match(part('QA rounds'), /seq \d+, .*: APPROVE_WITH_COMMENTS/);
    assert.match(part('Design'), /B: the smaller change/);
    assert.doesNotMatch(part('Design'), /rejected thing|1st: C1/);
    assert.match(part('Papercuts'), /the seq was not printed: guessed it → print it/);
    assert.match(part('Known gaps'), /dark mode was not looked at[\s\S]*one flaky run/);
    assert.match(part('Manual actions'), /regenerate the goldens/);
    assert.match(part('Cost'), /^Tokens: /m);
    assert.match(report, /^Toolchain: node v24$/m);
  } finally {
    rmDir(root);
  }
});

test('a dispatch prints the seq its outcome takes, and a wrong seq is answered with the ones still owed', () => {
  const { root, runDir } = started();
  try {
    const said = ok(root, ['dispatch', runDir, 'implementer: C1']).stdout;
    const seq = Number(/at seq (\d+)/.exec(said)[1]);
    assert.strictEqual(chain.last(runDir, 'dispatch').seq, seq);
    const wrong = ledger(root, ['outcome', runDir, '1', 'ok']);
    assert.strictEqual(wrong.status, 1);
    assert.ok(wrong.stderr.includes(`${seq} (implementer: C1)`), wrong.stderr);
    ok(root, ['outcome', runDir, String(seq), 'ok']);
    assert.match(ledger(root, ['outcome', runDir, '1', 'ok']).stderr, /with no outcome: none/);
  } finally {
    rmDir(root);
  }
});

test('one skip call takes several stages, and records none of them when one is refused', () => {
  const { root, runDir } = started();
  try {
    const why = 'one constant in one file';
    assert.strictEqual(ledger(root, ['skip', runDir, 'survey,verify', why]).status, 1);
    assert.strictEqual(chain.ofKind(runDir, 'skip').length, 0);
    ok(root, ['skip', runDir, 'survey,approach', why]);
    assert.deepStrictEqual(chain.ofKind(runDir, 'skip').map((r) => [r.payload.stage, r.payload.reason]), [['survey', why], ['approach', why]]);
  } finally {
    rmDir(root);
  }
});

test('settling the survey seals the design skip only where the profile says there is no design source', () => {
  const skipped = (designSource, settle) => {
    const { root, runDir } = started({ ...RUNNABLE_CONFIG, ...(designSource ? { designSource } : {}) });
    try {
      settle(root, runDir);
      return chain.ofKind(runDir, 'skip').filter((r) => r.payload.stage === 'design').map((r) => r.payload.reason);
    } finally {
      rmDir(root);
    }
  };
  const bySkip = (root, runDir) => ok(root, ['skip', runDir, 'survey', 'one constant in one file']);
  const byGate = (root, runDir) => {
    fs.writeFileSync(path.join(runDir, 'codebase-map.md'), '# map\n');
    ok(root, ['gate', runDir, 'survey', '--evidence', path.join(runDir, 'codebase-map.md')]);
  };
  const byHand = (root, runDir) => ok(root, ['skip', runDir, 'survey,design', 'one constant in one file']);
  for (const settle of [bySkip, byGate]) {
    assert.deepStrictEqual(skipped('none', settle), ['LOGIC-ONLY: the profile sets designSource to none']);
    assert.deepStrictEqual(skipped('figma', settle), []);
    assert.deepStrictEqual(skipped(null, settle), []);
  }
  assert.deepStrictEqual(skipped('none', byHand), ['one constant in one file'], 'a reason already given is not doubled');
});

test('survey.js maps every path it is given, by comma or by space', () => {
  const { root, runDir } = started();
  try {
    for (const name of ['a', 'b', 'c']) {
      fs.mkdirSync(path.join(root, name));
      fs.writeFileSync(path.join(root, name, `${name}.js`), `function ${name}Fn() {}\n`);
    }
    const res = runScript(path.join(SCRIPTS_DIR, 'survey.js'), [runDir, '--worktree', root, '--paths', 'a,b', 'c'], { cwd: root });
    assert.strictEqual(res.status, 0, res.stderr);
    const map = fs.readFileSync(path.join(runDir, 'codebase-map.md'), 'utf8');
    for (const name of ['aFn', 'bFn', 'cFn']) assert.ok(map.includes(name), map);
  } finally {
    rmDir(root);
  }
});
