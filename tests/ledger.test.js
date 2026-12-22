'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {
  mkRun,
  rmDir,
  ledger,
  settleDispatches,
  sealSuite,
  chainDirFor,
  runScript,
  HOOKS_DIR,
  SCRIPTS_DIR,
  RUNNABLE_CONFIG,
  PASSES,
  FLIPS,
  draftOf,
  freezeRun,
  judge, JUDGE_TASK, writeReport,
} = require('./helpers.js');
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));

const DRAFT = draftOf();

// A run driven to the report gate, every step asserted, with the judge's dispatch seq.
function reportedRun() {
  const { root, runDir } = mkRun(RUNNABLE_CONFIG);
  const ok = (args) => {
    const res = ledger(root, args);
    assert.strictEqual(res.status, 0, `ledger ${args[0]}: ${res.stderr}`);
  };
  ok(['init', runDir, 'base1']);
  const write = (name, body) => {
    const p = path.join(runDir, name);
    fs.writeFileSync(p, body);
    return p;
  };
  const brief = write('ticket-brief.md', '# brief\n');
  ok(['gate', runDir, 'intake', '--evidence', brief]);
  freezeRun(root, runDir, DRAFT);
  ok(['check', runDir, 'C1', 'PASS', '--by', 'command', '--cwd', root]);
  ok(['check', runDir, 'C2', 'PASS', '--by', 'command', '--cwd', root]);
  sealSuite(root, runDir);
  ok(['decision', runDir, 'none']);
  ok(['gate', runDir, 'verify', '--evidence', brief]);
  const verdict = judge(root, runDir, 'APPROVE');
  assert.strictEqual(verdict.status, 0, verdict.stderr);
  const qaSeq = chain.last(runDir, 'verdict').payload.dispatchSeq;
  ok(['gate', runDir, 'qa', '--evidence', brief]);
  const report = writeReport(root, runDir);
  ok(['gate', runDir, 'report', '--evidence', report]);
  return { root, runDir, qaSeq, report };
}

// A run driven all the way to `close`, which is the only thing that writes closed.json.
function closedRun() {
  const run = reportedRun();
  settleDispatches(run.root, run.runDir);
  assert.strictEqual(ledger(run.root, ['close', run.runDir]).status, 0);
  return run;
}

function init(base) {
  const { root, runDir } = mkRun({ verify: { test: 'node tests/run.js' } });
  const res = ledger(root, ['init', runDir, base || 'abc123']);
  assert.strictEqual(res.status, 0, res.stderr);
  return { root, runDir };
}

test('init writes the mirror, a ledger.md skeleton, and a chain OUTSIDE the run dir', () => {
  const { root, runDir } = init('deadbeef');
  try {
    const mirror = JSON.parse(fs.readFileSync(path.join(runDir, 'budget.json'), 'utf8'));
    assert.deepStrictEqual(
      { d: mirror.dispatches, r: mirror.replans, md: mirror.maxDispatches, mr: mirror.maxReplans },
      { d: 0, r: 0, md: 25, mr: 2 }
    );
    const ledgerMd = fs.readFileSync(path.join(runDir, 'ledger.md'), 'utf8');
    assert.ok(ledgerMd.includes('# Ledger — T-1'));
    assert.ok(ledgerMd.includes('base: deadbeef'));
    assert.ok(ledgerMd.includes('## Attempts'));
    // The write guard refuses a plain mkdir under the run dir, so init has to make this.
    assert.ok(fs.statSync(path.join(runDir, 'screenshots')).isDirectory(), 'init did not create screenshots/');
    // The chain must not live where the loop is allowed to write.
    assert.ok(fs.existsSync(path.join(chainDirFor(root), 'chain.jsonl')));
    assert.ok(fs.existsSync(path.join(chainDirFor(root), 'key')));
  } finally {
    rmDir(root);
  }
});

test('init seals the enforcement profile so mid-run config drift is detectable', () => {
  const { root, runDir } = init();
  try {
    fs.writeFileSync(
      path.join(root, '.agents', 'ticket-loop.config.json'),
      JSON.stringify({ verify: { test: 'exit 0' } })
    );
    const res = ledger(root, ['verify', runDir]);
    assert.strictEqual(res.status, 4);
    assert.ok(/TAMPERED: .*ticket-loop\.config\.json/.test(res.stdout), res.stdout);
  } finally {
    rmDir(root);
  }
});

test('init refuses to reset an existing chain (RESUME safety)', () => {
  const { root, runDir } = init();
  try {
    ledger(root, ['dispatch', runDir, 'implementer: C1']);
    const res = ledger(root, ['init', runDir]);
    assert.strictEqual(res.status, 1);
    assert.ok(res.stderr.includes('refusing to reset'));
    assert.strictEqual(JSON.parse(ledger(root, ['status', runDir]).stdout).dispatches, 1);
  } finally {
    rmDir(root);
  }
});

test('dispatch increments and trips the hard budget at the cap', () => {
  const { root, runDir } = init();
  try {
    for (let i = 1; i <= 25; i++) {
      const res = ledger(root, ['dispatch', runDir, `implementer: C${i}`]);
      assert.strictEqual(res.status, 0, `dispatch ${i} failed: ${res.stderr}`);
      assert.ok(res.stdout.includes(`${i}/25`));
    }
    const blocked = ledger(root, ['dispatch', runDir, 'one too many']);
    assert.strictEqual(blocked.status, 2);
    assert.ok(blocked.stderr.includes('HARD BUDGET'));
    assert.strictEqual(JSON.parse(ledger(root, ['status', runDir]).stdout).dispatches, 25);
  } finally {
    rmDir(root);
  }
});

// budget.json is a mirror for humans, never the authority: if the cap were read from the
// same file it guards, raising it would be a one-line edit.
test('editing budget.json cannot raise the cap or reset the count', () => {
  const { root, runDir } = init();
  try {
    for (let i = 0; i < 25; i++) ledger(root, ['dispatch', runDir, 'burn']);
    fs.writeFileSync(
      path.join(runDir, 'budget.json'),
      JSON.stringify({ dispatches: 0, replans: 0, maxDispatches: 9999, maxReplans: 99 })
    );
    const blocked = ledger(root, ['dispatch', runDir, 'post-tamper']);
    assert.strictEqual(blocked.status, 2, 'tampered mirror must not buy another dispatch');
    assert.ok(blocked.stderr.includes('25/25'));
  } finally {
    rmDir(root);
  }
});

test('verify reports mirror drift without letting it change enforcement', () => {
  const { root, runDir } = init();
  try {
    ledger(root, ['dispatch', runDir, 'one']);
    fs.writeFileSync(path.join(runDir, 'budget.json'), JSON.stringify({ dispatches: 99, replans: 7, maxDispatches: 25, maxReplans: 2 }));
    const res = ledger(root, ['verify', runDir]);
    assert.strictEqual(res.status, 4);
    assert.ok(res.stdout.includes('budget.json disagrees'), res.stdout);
  } finally {
    rmDir(root);
  }
});

test('replan trips the circuit breaker after MAX_REPLANS', () => {
  const { root, runDir } = init();
  try {
    assert.strictEqual(ledger(root, ['replan', runDir, 'first']).status, 0);
    assert.strictEqual(ledger(root, ['replan', runDir, 'second']).status, 0);
    const blocked = ledger(root, ['replan', runDir, 'third']);
    assert.strictEqual(blocked.status, 2);
    assert.ok(blocked.stderr.includes('CIRCUIT BREAKER'));
  } finally {
    rmDir(root);
  }
});

// The chain does not move with the run dir, so archiving it aside and re-initing cannot
// hand back a fresh budget.
test('archive + re-init cannot silently reset the budget', () => {
  const { root, runDir } = init();
  try {
    for (let i = 0; i < 25; i++) ledger(root, ['dispatch', runDir, 'burn']);

    assert.strictEqual(ledger(root, ['archive', runDir]).status, 0);
    assert.ok(fs.existsSync(`${runDir}._old_1`));

    const plain = ledger(root, ['init', runDir, 'abc123']);
    assert.strictEqual(plain.status, 1, 'a plain re-init after archiving must still refuse');
    assert.ok(plain.stderr.includes('refusing to reset'));

    const restart = ledger(root, ['init', runDir, 'abc123', '--restart']);
    assert.strictEqual(restart.status, 0);
    assert.ok(restart.stdout.includes('RESTARTED'), 'a restart must announce itself');
    assert.ok(fs.existsSync(path.join(chainDirFor(root), 'chain.1.jsonl')), 'old chain retired, not deleted');

    // The restart is recorded in the new chain, so a report cannot present it as a fresh run.
    const status = JSON.parse(ledger(root, ['status', runDir]).stdout);
    assert.strictEqual(status.dispatches, 0);
  } finally {
    rmDir(root);
  }
});

test('a broken chain is fatal, not silently ignored', () => {
  const { root, runDir } = init();
  try {
    ledger(root, ['dispatch', runDir, 'one']);
    const chainFile = path.join(chainDirFor(root), 'chain.jsonl');
    const lines = fs.readFileSync(chainFile, 'utf8').trim().split('\n');
    const rec = JSON.parse(lines[1]);
    rec.payload.label = 'rewritten history';
    lines[1] = JSON.stringify(rec);
    fs.writeFileSync(chainFile, lines.join('\n') + '\n');

    const verify = ledger(root, ['verify', runDir]);
    assert.strictEqual(verify.status, 4);
    assert.ok(verify.stdout.includes('seal does not match'), verify.stdout);

    const dispatch = ledger(root, ['dispatch', runDir, 'next']);
    assert.strictEqual(dispatch.status, 4, 'enforcement must refuse to run on a broken history');
    assert.ok(dispatch.stderr.includes('RECEIPT CHAIN BROKEN'));
  } finally {
    rmDir(root);
  }
});

test('gate records a stage; require fails (exit 3) when the stage never happened', () => {
  const { root, runDir } = init();
  try {
    fs.writeFileSync(path.join(runDir, 'ticket-brief.md'), '# brief\n');
    const gate = ledger(root, ['gate', runDir, 'intake', '--evidence', path.join(runDir, 'ticket-brief.md')]);
    assert.strictEqual(gate.status, 0, gate.stderr);

    assert.strictEqual(ledger(root, ['require', runDir, 'intake']).status, 0);
    const missing = ledger(root, ['require', runDir, 'qa']);
    assert.strictEqual(missing.status, 3);
    assert.ok(missing.stderr.includes('no receipt'));
  } finally {
    rmDir(root);
  }
});

test('gate refuses to seal evidence that does not exist', () => {
  const { root, runDir } = init();
  try {
    const res = ledger(root, ['gate', runDir, 'design', '--evidence', path.join(runDir, 'nope.md')]);
    assert.strictEqual(res.status, 1);
    assert.ok(res.stderr.includes('evidence not found'));
  } finally {
    rmDir(root);
  }
});

test('evidence sealed by a gate is reported as TAMPERED when it changes afterwards', () => {
  const { root, runDir } = init();
  try {
    const brief = path.join(runDir, 'ticket-brief.md');
    fs.writeFileSync(brief, '# brief\noriginal scope\n');
    ledger(root, ['gate', runDir, 'intake', '--evidence', brief]);
    fs.writeFileSync(brief, '# brief\nquietly narrowed scope\n');
    const res = ledger(root, ['verify', runDir]);
    assert.strictEqual(res.status, 4);
    assert.ok(res.stdout.includes('TAMPERED'), res.stdout);
  } finally {
    rmDir(root);
  }
});

test('check records a per-criterion history, which is what a FLAKY claim must cite', () => {
  const { root, runDir } = init();
  try {
    freezeRun(root, runDir, draftOf(FLIPS));
    const check = (result) => ledger(root, ['check', runDir, 'C1', result, '--by', 'command', '--cwd', root, 'token mismatch']);
    assert.strictEqual(check('FAIL').status, 0);
    fs.writeFileSync(path.join(root, 'pass.flag'), '');
    assert.strictEqual(check('PASS').status, 0);
    fs.rmSync(path.join(root, 'pass.flag'));
    const res = check('FAIL');
    assert.ok(res.stdout.includes('FAIL → PASS → FAIL'), res.stdout);
    assert.strictEqual(ledger(root, ['check', runDir, 'C1', 'MAYBE', '--by', 'command', '--cwd', root]).status, 1);
  } finally {
    rmDir(root);
  }
});

// Reach the state a real run is in when the judge reports: a validated contract, frozen.
function frozenRun() {
  const { root, runDir } = init();
  freezeRun(root, runDir, DRAFT);
  return { root, runDir, approved: path.join(runDir, 'done.approved.md'), additions: path.join(runDir, 'done-additions.md') };
}

const JUDGE = 'ticket-loop:ticket-loop-qa: adversarial review';

test('verdict is recorded with the contract it judged, and rejects unknown verdicts', () => {
  const { root, runDir } = frozenRun();
  try {
    const ok = judge(root, runDir, 'APPROVE', JUDGE);
    assert.strictEqual(ok.status, 0, ok.stderr);
    assert.strictEqual(JSON.parse(ledger(root, ['status', runDir]).stdout).verdict, 'APPROVE');
    assert.strictEqual(ledger(root, ['verdict', runDir, 'LGTM']).status, 1);
  } finally {
    rmDir(root);
  }
});

// The contract is this run's done.approved.md and, once the freeze has created it,
// done-additions.md, each by path: a copy of either from elsewhere names a different contract.
test('a verdict that seals no contract is refused', () => {
  const { root, runDir, approved, additions } = frozenRun();
  try {
    ledger(root, ['dispatch', runDir, JUDGE, '--source', 'hook', ...JUDGE_TASK]);
    const bare = ledger(root, ['verdict', runDir, 'APPROVE']);
    assert.strictEqual(bare.status, 1, bare.stderr);
    assert.ok(bare.stderr.includes('does not seal the frozen contract'), bare.stderr);

    const elsewhere = path.join(root, 'done.approved.md');
    fs.copyFileSync(approved, elsewhere);
    const copy = ledger(root, ['verdict', runDir, 'APPROVE', '--inputs', elsewhere, '--inputs', additions]);
    assert.strictEqual(copy.status, 1, 'a copy of the contract outside the run dir is not the contract');

    const noAdditions = ledger(root, ['verdict', runDir, 'APPROVE', '--inputs', approved]);
    assert.strictEqual(noAdditions.status, 1, 'done-additions.md is contract once it exists');
    assert.ok(noAdditions.stderr.includes('done-additions.md'), noAdditions.stderr);
    assert.strictEqual(chain.ofKind(runDir, 'verdict').length, 0);
  } finally {
    rmDir(root);
  }
});

test('a verdict with no subagent dispatched after the freeze is refused', () => {
  const { root, runDir, approved, additions } = frozenRun();
  try {
    const res = ledger(root, ['verdict', runDir, 'APPROVE', '--inputs', approved, '--inputs', additions]);
    assert.strictEqual(res.status, 3, res.stderr);
    assert.ok(res.stderr.includes('no fresh-context judge can have run'), res.stderr);
  } finally {
    rmDir(root);
  }
});

// A chain sealed before only a hook-recorded judge could back a verdict: an APPROVE whose
// dispatch the hook never counted must not read as a clean run.
test('verify flags a verdict whose dispatch was not counted by the hook', () => {
  const { root, runDir, approved } = frozenRun();
  try {
    ledger(root, ['dispatch', runDir, 'qa']); // script-sourced, i.e. self-reported
    const seq = chain.last(runDir, 'dispatch').seq;
    chain.append(runDir, 'verdict', { verdict: 'APPROVE', inputs: chain.hashEvidence([approved]), dispatchSeq: seq, dispatchSource: 'script' });
    const res = ledger(root, ['verify', runDir]);
    assert.strictEqual(res.status, 4);
    const report = JSON.parse(res.stdout);
    assert.strictEqual(report.intact, false);
    assert.ok(
      report.problems.some((p) => p.includes("judge's independence is unverified")),
      JSON.stringify(report.problems)
    );
  } finally {
    rmDir(root);
  }
});

test('every stage gate must attach the artifact the stage produces', () => {
  const { root, runDir } = init();
  try {
    // The old free receipt: no --evidence at all.
    for (const stage of ['intake', 'survey', 'design', 'approach', 'report']) {
      const res = ledger(root, ['gate', runDir, stage]);
      assert.strictEqual(res.status, 1, `gate ${stage} must refuse with no evidence`);
      assert.ok(res.stderr.includes('among the sealed evidence'), res.stderr);
    }
    // The right artifact, not merely an existing file, is what satisfies the receipt.
    fs.writeFileSync(path.join(runDir, 'notes.md'), 'x\n');
    const wrong = ledger(root, ['gate', runDir, 'intake', '--evidence', path.join(runDir, 'notes.md')]);
    assert.strictEqual(wrong.status, 1, wrong.stderr);
    assert.ok(wrong.stderr.includes('ticket-brief.md'), wrong.stderr);

    // The artifact's name is not enough: it must be this run's file, and hold something.
    const junk = path.join(root, 'junk');
    fs.mkdirSync(junk);
    fs.writeFileSync(path.join(junk, 'ticket-brief.md'), '# a brief from elsewhere\n');
    fs.writeFileSync(path.join(runDir, 'ticket-brief.md'), '# the run brief, not attached\n');
    const outside = ledger(root, ['gate', runDir, 'intake', '--evidence', path.join(junk, 'ticket-brief.md')]);
    assert.strictEqual(outside.status, 1, 'a file of the right name outside the run dir is not the stage product');
    assert.match(outside.stderr, /from this run dir/);
    fs.writeFileSync(path.join(runDir, 'ticket-brief.md'), '');
    const empty = ledger(root, ['gate', runDir, 'intake', '--evidence', path.join(runDir, 'ticket-brief.md')]);
    assert.strictEqual(empty.status, 1, 'an empty artifact is a stage that produced nothing');
    assert.match(empty.stderr, /empty/);

    // A freeze needs the draft validate_done accepted, not any done.md.
    fs.writeFileSync(path.join(runDir, 'done.md'), '# Done\n- [x] C1 (test): fine | run: true\n');
    const unvalidated = ledger(root, ['gate', runDir, 'freeze', '--evidence', path.join(runDir, 'done.md')]);
    assert.strictEqual(unvalidated.status, 1, unvalidated.stderr);
    assert.match(unvalidated.stderr, /validate receipt/);
    assert.strictEqual(chain.ofKind(runDir, 'gate').length, 0, 'none of these was recorded');
  } finally {
    rmDir(root);
  }
});

test('receipt-backed stages are bound to the record they claim, not to a file', () => {
  const { root, runDir } = frozenRun();
  try {
    const qa = ledger(root, ['gate', runDir, 'qa']);
    assert.strictEqual(qa.status, 1, qa.stderr);
    assert.ok(qa.stderr.includes('no sealed "verdict" record'), qa.stderr);

    const verify = ledger(root, ['gate', runDir, 'verify']);
    assert.strictEqual(verify.status, 1, verify.stderr);
    assert.ok(verify.stderr.includes('no sealed "check" record'), verify.stderr);

    // A real check and the whole suite at the tip unlock the verify gate, and nothing else does.
    assert.strictEqual(ledger(root, ['check', runDir, 'C1', 'PASS', '--by', 'command', '--cwd', root]).status, 0);
    const noSuite = ledger(root, ['gate', runDir, 'verify']);
    assert.strictEqual(noSuite.status, 1, noSuite.stderr);
    assert.ok(noSuite.stderr.includes('the whole suite has not been run at the tip'), noSuite.stderr);
    fs.mkdirSync(path.join(root, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tests', 'run.js'), 'process.exit(0);\n');
    assert.strictEqual(ledger(root, ['suite', runDir, '--cwd', root]).status, 0);
    assert.strictEqual(ledger(root, ['decision', runDir, 'none']).status, 0);
    assert.strictEqual(ledger(root, ['gate', runDir, 'verify']).status, 0);
  } finally {
    rmDir(root);
  }
});

// A deleted chain must not read as a fresh run: `rm -rf` on the chain dir then `init` would
// otherwise zero every counter and receipt while verify still reported intact:true, because
// the refusal fires only when a chain is present.
test('a deleted chain directory is refused by init, not treated as a fresh run', () => {
  const { root, runDir } = init();
  try {
    for (let i = 0; i < 4; i++) ledger(root, ['dispatch', runDir, 'd' + i]);
    assert.strictEqual(JSON.parse(ledger(root, ['status', runDir]).stdout).dispatches, 4);

    fs.rmSync(path.join(root, '.git', 'ticket-loop', 'T-1'), { recursive: true, force: true });
    const res = ledger(root, ['init', runDir, 'abc']);
    assert.strictEqual(res.status, 1, res.stderr);
    assert.ok(res.stderr.includes('NO receipt chain'), res.stderr);
    assert.ok(res.stderr.includes('--restart'), res.stderr);

    // The sanctioned way out records that the history was missing, so a restart cannot be
    // presented as a first run.
    const restart = ledger(root, ['init', runDir, 'abc', '--restart']);
    assert.strictEqual(restart.status, 0, restart.stderr);
    const chainFile = path.join(root, '.git', 'ticket-loop', 'T-1', 'chain.jsonl');
    const initRec = JSON.parse(fs.readFileSync(chainFile, 'utf8').trim().split('\n')[0]);
    assert.match(initRec.payload.restartedFrom, /MISSING/);
  } finally {
    rmDir(root);
  }
});

test('an emptied chain file stops the ledger instead of resetting the budget', () => {
  const { root, runDir } = init();
  try {
    for (let i = 0; i < 3; i++) ledger(root, ['dispatch', runDir, 'd' + i]);
    fs.writeFileSync(path.join(root, '.git', 'ticket-loop', 'T-1', 'chain.jsonl'), '');

    const res = ledger(root, ['dispatch', runDir, 'free one']);
    assert.strictEqual(res.status, 4, res.stderr);
    assert.ok(res.stderr.includes('CHAIN BROKEN'), res.stderr);
  } finally {
    rmDir(root);
  }
});

test('the chain directory itself is protected, not just chain.jsonl', () => {
  const policy = require(path.join(HOOKS_DIR, 'guard_policy.js'));
  for (const cmd of [
    'rm -rf .git/ticket-loop',
    'rm -rf .git/ticket-loop/T-1',
    'mv .git/ticket-loop/T-1 /tmp/stash',
    'rm .git/ticket-loop/T-1/key',
    'rm .git/worktrees/wt/ticket-loop/T-1/head.json',
  ]) {
    assert.ok(policy.commandVerdict(cmd, { runActive: false }), `must be denied: ${cmd}`);
  }
  // ...and the harness's own plugin tree is NOT swept up by that pattern, or this repo would be
  // undevelopable.
  assert.strictEqual(policy.commandVerdict('prettier --write plugins/ticket-loop/README.md', { runActive: false }), null);
  assert.strictEqual(policy.commandVerdict('ls plugins/ticket-loop/skills', { runActive: false }), null);
});

test('dispatch/status on an uninitialized run dir fails with guidance', () => {
  const { root, runDir } = mkRun({});
  try {
    const res = ledger(root, ['dispatch', runDir]);
    assert.strictEqual(res.status, 1);
    assert.ok(res.stderr.includes('init'));
  } finally {
    rmDir(root);
  }
});

test('hook-sourced and script-sourced dispatches are de-duplicated, never summed', () => {
  const { root, runDir } = init();
  try {
    ledger(root, ['dispatch', runDir, 'implementer: C1']);
    ledger(root, ['dispatch', runDir, 'implementer: C1', '--source', 'hook']);
    const status = JSON.parse(ledger(root, ['status', runDir]).stdout);
    assert.strictEqual(status.dispatches, 1, 'the same dispatch counted twice would burn the budget at 2x');
    assert.strictEqual(status.dispatchesByHook, 1);
    assert.strictEqual(status.dispatchesByScript, 1);
  } finally {
    rmDir(root);
  }
});

// Cost reporting exists so claims about the loop getting cheaper can be checked. It reports
// PROXIES on purpose: tokens are unobservable from outside the model, so a token figure here
// could only be the loop's self-report — unverifiable by the standard the rest of the report
// is held to.
test('cost derives spend from the sealed chain, and invents no token count', () => {
  const { root, runDir } = init();
  try {
    ledger(root, ['dispatch', runDir, 'implementer: C1']);
    ledger(root, ['dispatch', runDir, 'fixer: C3']);
    ledger(root, ['replan', runDir, 'wrong boundary']);

    const cost = JSON.parse(ledger(root, ['cost', runDir]).stdout);
    assert.strictEqual(cost.dispatches, 2);
    assert.strictEqual(cost.replans, 1);
    assert.strictEqual(cost.receiptsByKind.init, 1);
    assert.strictEqual(cost.receiptsByKind.dispatch, 2);
    assert.ok(cost.wallClockMs >= 0, 'wall-clock comes from the receipt timestamps');
    assert.ok(Array.isArray(cost.slowestSpans));

    // Nothing reported a figure, so none may appear: null, never an estimate.
    assert.strictEqual(cost.tokens.total, null);
    assert.strictEqual(cost.tokens.measured, 0);
    assert.strictEqual(cost.tokens.unmeasured, 2);
    assert.match(cost.note, /no log on this machine and is not counted/);
    assert.strictEqual(cost.sessionLogs.main.calls, 0, 'no session is sealed, so no call is charged to the run');
  } finally {
    rmDir(root);
  }
});

test('cost degrades honestly when git cannot answer, rather than inventing a diff', () => {
  const { root, runDir } = init();
  try {
    ledger(root, ['dispatch', runDir, 'implementer: C1']);
    // mkRun's .git is a marker directory, so `git diff` cannot resolve the base.
    const cost = JSON.parse(ledger(root, ['cost', runDir]).stdout);
    assert.strictEqual(cost.diffVsBase, null, 'an unavailable diff is null, never zero');
    assert.strictEqual(cost.linesPerDispatch, null, 'no diff means no lines-per-dispatch');
    assert.strictEqual(cost.dispatches, 1, 'chain-derived numbers still report');
  } finally {
    rmDir(root);
  }
});

// A clearance may only name a glob the profile declares, or one `clear "**"` would be a
// blanket exemption over every risk area.
test('clear refuses a glob the profile does not declare', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' }, riskPaths: ['lib/ui/auth/**'] });
  assert.strictEqual(ledger(root, ['init', runDir, 'abc123']).status, 0);
  try {
    for (const glob of ['**', 'db/**', 'lib/ui/**']) {
      const res = ledger(root, ['clear', runDir, glob, 'trying it on']);
      assert.strictEqual(res.status, 1, `"${glob}" is not a declared riskPath:\n${res.stderr}`);
      assert.match(res.stderr, /not one of the profile's riskPaths/);
    }
    const ok = ledger(root, ['clear', runDir, 'lib/ui/auth/**', 'human approved login validation']);
    assert.strictEqual(ok.status, 0, ok.stderr);
    const mirror = JSON.parse(fs.readFileSync(path.join(runDir, 'clearances.json'), 'utf8'));
    assert.deepStrictEqual(mirror.cleared.map((c) => c.glob), ['lib/ui/auth/**']);
  } finally {
    rmDir(root);
  }
});

test('clear demands a reason, and cost refuses to report on an unverified chain', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' }, riskPaths: ['lib/ui/auth/**'] });
  try {
    // No chain yet: cost must refuse rather than print a confident zero.
    const noChain = ledger(root, ['cost', runDir]);
    assert.notStrictEqual(noChain.status, 0, 'cost must not report without a chain');

    assert.strictEqual(ledger(root, ['init', runDir, 'abc123']).status, 0);
    const noReason = ledger(root, ['clear', runDir, 'lib/ui/auth/**']);
    assert.strictEqual(noReason.status, 1);
    assert.match(noReason.stderr, /need a reason/);
  } finally {
    rmDir(root);
  }
});

// freeze_guard reads the clearance mirror without consulting the chain, so verify is the only
// place a mirror written around ledger.js becomes evident. It must flag a granted glob that no
// sealed clearance record backs — the same guarantee budget.json already gets.
test('verify flags a forged clearance the chain does not back', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' }, riskPaths: ['lib/ui/auth/**'] });
  assert.strictEqual(ledger(root, ['init', runDir, 'abc123']).status, 0);
  try {
    // Forge the mirror directly: no `ledger.js clear` ran, so the chain holds no clearance.
    fs.writeFileSync(
      path.join(runDir, 'clearances.json'),
      JSON.stringify({ cleared: [{ glob: 'lib/ui/auth/**', reason: 'FORGED', at: 'now' }] })
    );
    const res = ledger(root, ['verify', runDir]);
    assert.strictEqual(res.status, 4, res.stdout);
    assert.match(res.stdout, /FORGED CLEARANCE: .*lib\/ui\/auth/);
  } finally {
    rmDir(root);
  }
});

// The check keys off the sealed record, not the mere presence of a mirror: a clearance granted
// through ledger.js must verify clean.
test('verify passes a clearance that ledger.js actually recorded', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' }, riskPaths: ['lib/ui/auth/**'] });
  assert.strictEqual(ledger(root, ['init', runDir, 'abc123']).status, 0);
  try {
    assert.strictEqual(ledger(root, ['clear', runDir, 'lib/ui/auth/**', 'human approved']).status, 0);
    const res = ledger(root, ['verify', runDir]);
    assert.strictEqual(res.status, 0, res.stdout);
    assert.doesNotMatch(res.stdout, /FORGED CLEARANCE/);
  } finally {
    rmDir(root);
  }
});

// --- revisions ---
//
// ledger.md and approach.md keep being written after their gate by design, so treating every
// later edit as tampering makes a run that followed the playbook report a broken chain.
// Recordable, then — but only as a sealed act naming a reason.

function sealedRun() {
  const { root, runDir } = init();
  const approach = path.join(runDir, 'approach.md');
  fs.writeFileSync(approach, '# Approach\noriginal\n');
  assert.strictEqual(ledger(root, ['gate', runDir, 'approach', '--evidence', approach]).status, 0);
  return { root, runDir, approach };
}

test('an unrecorded edit to a sealed file is still TAMPERED', () => {
  const { root, runDir, approach } = sealedRun();
  try {
    fs.writeFileSync(approach, '# Approach\nrewritten\n');
    const res = ledger(root, ['verify', runDir]);
    assert.strictEqual(res.status, 4, res.stdout);
    assert.match(res.stdout, /TAMPERED: .*approach\.md/);
  } finally {
    rmDir(root);
  }
});

test('a recorded revision keeps the chain intact and appears in the report', () => {
  const { root, runDir, approach } = sealedRun();
  try {
    fs.writeFileSync(approach, '# Approach\nrewritten\n');
    const rev = ledger(root, ['revise', runDir, approach, '--reason', 'validator reflow of the failure modes']);
    assert.strictEqual(rev.status, 0, rev.stderr);
    const res = ledger(root, ['verify', runDir]);
    assert.strictEqual(res.status, 0, res.stdout);
    const report = JSON.parse(res.stdout);
    assert.strictEqual(report.intact, true);
    assert.strictEqual(report.revisions.length, 1);
    assert.match(report.revisions[0].file, /approach\.md/);
    assert.match(report.revisions[0].reason, /reflow/);
  } finally {
    rmDir(root);
  }
});

test('revise takes a file named as the run dir holds it, from the repo root', () => {
  const { root, runDir, approach } = sealedRun();
  try {
    fs.writeFileSync(approach, '# Approach\nrewritten\n');
    const rev = ledger(root, ['revise', runDir, path.basename(approach), '--reason', 'validator reflow of the failure modes']);
    assert.strictEqual(rev.status, 0, rev.stderr);
    assert.strictEqual(ledger(root, ['verify', runDir]).status, 0);
    assert.match(ledger(root, ['revise', runDir, 'no-such-file.md', '--reason', 'a perfectly good reason']).stderr, /does not exist/);
  } finally {
    rmDir(root);
  }
});

// The receipt covers the content it was recorded against and nothing after it, or one revision
// would license every later edit.
test('editing again after a revision is TAMPERED', () => {
  const { root, runDir, approach } = sealedRun();
  try {
    fs.writeFileSync(approach, '# Approach\nrewritten\n');
    assert.strictEqual(ledger(root, ['revise', runDir, approach, '--reason', 'validator reflow of failure modes']).status, 0);
    fs.writeFileSync(approach, '# Approach\nrewritten again, quietly\n');
    const res = ledger(root, ['verify', runDir]);
    assert.strictEqual(res.status, 4, res.stdout);
    assert.match(res.stdout, /TAMPERED/);
  } finally {
    rmDir(root);
  }
});

// The frozen contract is the one thing a revision must never reach: moving the criteria after
// the freeze is the failure the freeze exists to prevent.
test('revise refuses frozen artifacts and the enforcement profile', () => {
  const { root, runDir } = init();
  try {
    for (const name of ['done.md', `done${'.approved'}.md`, 'budget.json', 'clearances.json']) {
      const file = path.join(runDir, name);
      fs.writeFileSync(file, 'x\n');
      const res = ledger(root, ['revise', runDir, file, '--reason', 'a perfectly good reason']);
      assert.strictEqual(res.status, 1, `${name} should refuse: ${res.stdout}`);
      assert.match(res.stderr, /frozen/i);
    }
    const cfg = path.join(root, '.agents', 'ticket-loop.config.json');
    // Changed first: an unchanged file is refused for that alone, which would hide whether the
    // profile is refused for being the profile.
    fs.appendFileSync(cfg, '\n');
    const res = ledger(root, ['revise', runDir, cfg, '--reason', 'a perfectly good reason']);
    assert.strictEqual(res.status, 1, res.stdout);
    assert.match(res.stderr, /frozen — it may not be revised at all/);
  } finally {
    rmDir(root);
  }
});

test('revise refuses a thin reason, an unsealed file, and an unchanged file', () => {
  const { root, runDir, approach } = sealedRun();
  try {
    fs.writeFileSync(approach, '# Approach\nrewritten\n');
    assert.strictEqual(ledger(root, ['revise', runDir, approach, '--reason', 'wip']).status, 1);

    const stray = path.join(runDir, 'notes.md');
    fs.writeFileSync(stray, 'never sealed\n');
    const unsealed = ledger(root, ['revise', runDir, stray, '--reason', 'a perfectly good reason']);
    assert.strictEqual(unsealed.status, 1, unsealed.stdout);
    assert.match(unsealed.stderr, /no receipt/i);

    assert.strictEqual(ledger(root, ['revise', runDir, approach, '--reason', 'the real reflow reason']).status, 0);
    const again = ledger(root, ['revise', runDir, approach, '--reason', 'another good reason here']);
    assert.strictEqual(again.status, 1, again.stdout);
    assert.match(again.stderr, /unchanged/i);
  } finally {
    rmDir(root);
  }
});

// The additive half of the contract is contract too: a revision receipt over it would turn
// "a criterion was removed after the judge read it" into a recorded, clean-verifying edit.
test('revise refuses the additive contract', () => {
  const { root, runDir } = mkRun(RUNNABLE_CONFIG);
  assert.strictEqual(ledger(root, ['init', runDir, 'base1']).status, 0);
  fs.writeFileSync(path.join(runDir, 'done.draft.md'), DRAFT);
  runScript(path.join(SCRIPTS_DIR, 'validate_done.js'), [runDir], { cwd: root });
  assert.strictEqual(runScript(path.join(SCRIPTS_DIR, 'freeze_done.js'), [runDir], { cwd: root }).status, 0);
  try {
    const additions = path.join(runDir, 'done-additions.md');
    fs.writeFileSync(additions, '# Done additions\n(criterion removed)\n');
    const res = ledger(root, ['revise', runDir, additions, '--reason', 'tidying up the additions file']);
    assert.strictEqual(res.status, 1, res.stdout);
    assert.match(res.stderr, /frozen/i);
  } finally {
    rmDir(root);
  }
});

// --- a closed run stays closed ---
//
// Records added after close seal and link perfectly, so only the close marker's count and last
// seal can catch a run that kept collecting receipts after the gates were lifted.

test('mutating a closed run is refused', () => {
  const { root, runDir } = closedRun();
  try {
    for (const args of [
      ['check', runDir, 'C9', 'PASS', '--by', 'command'],
      ['dispatch', runDir, 'more work'],
      ['gate', runDir, 'implement', '--evidence', path.join(runDir, 'report.md')],
      ['replan', runDir, 'another go'],
    ]) {
      const res = ledger(root, args);
      assert.strictEqual(res.status, 1, `${args[0]} should refuse on a closed run: ${res.stdout}`);
      assert.match(res.stderr, /closed/i);
    }
  } finally {
    rmDir(root);
  }
});

test('verify reports records appended after close', () => {
  const { root, runDir } = closedRun();
  try {
    // Straight at the chain, the way a bypass of ledger.js would reach it.
    chain.append(runDir, 'check', { id: 'C9', result: 'PASS', note: 'snuck in' });
    const res = ledger(root, ['verify', runDir]);
    assert.strictEqual(res.status, 4, res.stdout);
    assert.match(res.stdout, /after the run was closed/i);
  } finally {
    rmDir(root);
  }
});

test('an untouched closed run verifies clean', () => {
  const { root, runDir } = closedRun();
  try {
    const res = ledger(root, ['verify', runDir]);
    assert.strictEqual(res.status, 0, res.stdout);
  } finally {
    rmDir(root);
  }
});

// --- how a result was established ---
//
// PASS|FAIL|SKIPPED says what the answer was, never how it was reached, so a criterion an agent
// concluded from reading source is indistinguishable from one whose suite actually ran. The
// method is recorded alongside the result, and the combinations that cannot hold are refused
// against the FROZEN contract's own criterion kinds rather than a second list.

function runWithCriteria(criteria) {
  const { root, runDir } = mkRun(RUNNABLE_CONFIG);
  assert.strictEqual(ledger(root, ['init', runDir, 'base1']).status, 0);
  fs.writeFileSync(
    path.join(runDir, `done${'.approved'}.md`),
    `# Done\n## Criteria\n${criteria}\n## Tokens\n- none\n## Out of scope\n- x\n`
  );
  return { root, runDir };
}

const C1 = `- [ ] C1 (test): behaviour holds | run: ${PASSES}`;

test('check records the method that established the result', () => {
  const { root, runDir } = runWithCriteria(C1);
  try {
    const res = ledger(root, ['check', runDir, 'C1', 'PASS', '--by', 'command', '--cwd', root]);
    assert.strictEqual(res.status, 0, res.stderr);
    const cost = JSON.parse(ledger(root, ['cost', runDir]).stdout);
    assert.deepStrictEqual(cost.evidence, { command: 1, observed: 0, human: 0, asserted: 0 });
  } finally {
    rmDir(root);
  }
});

test('check refuses a result with no method named', () => {
  const { root, runDir } = runWithCriteria(C1);
  try {
    const res = ledger(root, ['check', runDir, 'C1', 'PASS']);
    assert.strictEqual(res.status, 1, res.stdout);
    assert.match(res.stderr, /--by/);
  } finally {
    rmDir(root);
  }
});

// The rule the whole axis exists for: concluding something works, without running or watching
// anything, cannot be a PASS. It can be a SKIPPED — that is what SKIPPED is for.
test('an asserted PASS is refused; an asserted SKIPPED is accepted', () => {
  const { root, runDir } = runWithCriteria(C1);
  try {
    const bad = ledger(root, ['check', runDir, 'C1', 'PASS', '--by', 'asserted']);
    assert.strictEqual(bad.status, 1, bad.stdout);
    assert.match(bad.stderr, /asserted/i);
    assert.strictEqual(ledger(root, ['check', runDir, 'C1', 'SKIPPED', '--by', 'asserted']).status, 0);
  } finally {
    rmDir(root);
  }
});

// A (manual) criterion means a person looks. A command cannot stand in for the person.
test('a manual criterion cannot be passed by a command', () => {
  const { root, runDir } = runWithCriteria('- [ ] C9 (manual): eyeball the empty state');
  try {
    const bad = ledger(root, ['check', runDir, 'C9', 'PASS', '--by', 'command']);
    assert.strictEqual(bad.status, 1, bad.stdout);
    assert.match(bad.stderr, /manual/i);
    assert.strictEqual(ledger(root, ['check', runDir, 'C9', 'PASS', '--by', 'human']).status, 0);
  } finally {
    rmDir(root);
  }
});

test('an unknown method is refused', () => {
  const { root, runDir } = runWithCriteria(C1);
  try {
    assert.strictEqual(ledger(root, ['check', runDir, 'C1', 'PASS', '--by', 'vibes']).status, 1);
  } finally {
    rmDir(root);
  }
});

// --- what each dispatch ships ---
//
// The context handed to a subagent is paid for in full on every dispatch, and nothing about
// the result reveals how big it was. Recording it is what turns "the run felt expensive" into
// a number the report can carry.

test('dispatch records the size of the prompt it shipped, and cost reports it', () => {
  const { root, runDir } = mkRun({
    verify: { test: 'x' },
    dispatchPolicy: { promptBudgetChars: 1000 },
  });
  assert.strictEqual(ledger(root, ['init', runDir, 'abc123']).status, 0);
  try {
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'small', '--prompt-chars', '400']).status, 0);
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'bloated', '--prompt-chars', '5000']).status, 0);

    const cost = JSON.parse(ledger(root, ['cost', runDir]).stdout);
    assert.strictEqual(cost.subagentPrompts.total, 5400);
    assert.strictEqual(cost.subagentPrompts.max, 5000);
    assert.strictEqual(cost.subagentPrompts.overBudget, 1);
    assert.strictEqual(cost.subagentPrompts.budget, 1000);
  } finally {
    rmDir(root);
  }
});

test('a dispatch with no recorded prompt size does not fake one', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' } });
  assert.strictEqual(ledger(root, ['init', runDir, 'abc123']).status, 0);
  try {
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'unmeasured']).status, 0);
    const cost = JSON.parse(ledger(root, ['cost', runDir]).stdout);
    assert.strictEqual(cost.subagentPrompts.measured, 0);
    assert.strictEqual(cost.subagentPrompts.total, null);
  } finally {
    rmDir(root);
  }
});

// --- dispatch outcomes ---
//
// A dispatch killed by a stall or the session limit still spends budget. Counting it is right;
// reporting it as a productive pass is not.

test('a died outcome is recorded and reported without changing the spend', () => {
  const { root, runDir } = init();
  try {
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'survey']).status, 0);
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'design-extractor']).status, 0);
    assert.strictEqual(JSON.parse(ledger(root, ['status', runDir]).stdout).dispatches, 2);

    const res = ledger(root, ['outcome', runDir, '3', 'died', 'API stalled mid-stream']);
    assert.strictEqual(res.status, 0, res.stderr);

    const status = JSON.parse(ledger(root, ['status', runDir]).stdout);
    assert.strictEqual(status.dispatches, 2, 'a died dispatch still spent its budget');
    assert.strictEqual(status.dispatchesDied, 1);
  } finally {
    rmDir(root);
  }
});

test('outcome refuses a non-dispatch seq, an unknown verdict, and a second verdict', () => {
  const { root, runDir } = init();
  try {
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'survey']).status, 0);
    assert.strictEqual(ledger(root, ['outcome', runDir, '1', 'died']).status, 1, 'seq 1 is the init record');
    assert.strictEqual(ledger(root, ['outcome', runDir, '99', 'died']).status, 1);
    assert.strictEqual(ledger(root, ['outcome', runDir, '2', 'maybe']).status, 1);
    assert.strictEqual(ledger(root, ['outcome', runDir, '2', 'died', 'session limit']).status, 0);
    const dup = ledger(root, ['outcome', runDir, '2', 'ok']);
    assert.strictEqual(dup.status, 1, dup.stdout);
    assert.match(dup.stderr, /already/i);
  } finally {
    rmDir(root);
  }
});

// --- dispatch cost: the total the tool reported, sealed with the outcome ---

test('outcome seals the token total and duration the tool reported, and cost sums them by role', () => {
  const { root, runDir } = init();
  try {
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'implementer: C1']).status, 0);
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'qa: contract [full]']).status, 0);
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'implementer: C2']).status, 0);
    const a = ledger(root, ['outcome', runDir, '2', 'ok', 'slice green', '--tokens', '84852', '--ms', '23332']);
    assert.strictEqual(a.status, 0, a.stderr);
    const b = ledger(root, ['outcome', runDir, '3', 'ok', '--tokens', '110004', '--ms', '260168']);
    assert.strictEqual(b.status, 0, b.stderr);
    const cost = JSON.parse(ledger(root, ['cost', runDir]).stdout);
    assert.deepStrictEqual(cost.tokens.byRole.implementer, { dispatches: 2, measured: 1, tokens: 84852, ms: 23332 });
    assert.deepStrictEqual(cost.tokens.byRole.qa, { dispatches: 1, measured: 1, tokens: 110004, ms: 260168 });
    assert.strictEqual(cost.tokens.total, 194856);
    assert.strictEqual(cost.tokens.measured, 2);
    assert.strictEqual(cost.tokens.unmeasured, 1);
  } finally {
    rmDir(root);
  }
});

test('outcome refuses a token count or duration that is not a whole number', () => {
  const { root, runDir } = init();
  try {
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'implementer: C1']).status, 0);
    for (const bad of [['--tokens', '-5'], ['--tokens', 'lots'], ['--tokens', '12.5'], ['--tokens', '0'], ['--ms', '-1'], ['--ms', 'soon']]) {
      const res = ledger(root, ['outcome', runDir, '2', 'ok', ...bad]);
      assert.strictEqual(res.status, 1, `should refuse ${bad.join(' ')}: ${res.stderr}`);
    }
    const cost = JSON.parse(ledger(root, ['cost', runDir]).stdout);
    assert.strictEqual(cost.tokens.measured, 0, 'a refused figure must not have been sealed');
    assert.strictEqual(ledger(root, ['outcome', runDir, '2', 'ok']).status, 0, 'no figure at all is still a valid outcome');
  } finally {
    rmDir(root);
  }
});

// A dispatch reaches the chain twice: the playbook's labelled call and the hook's count. They
// are one dispatch, so cost must pair them rather than list the hook's row as unmeasured.
test('a dispatch recorded by both the playbook call and the hook is one row in the cost table', () => {
  const { root, runDir } = init();
  try {
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'implementer: C1']).status, 0);
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'general-purpose', '--source', 'hook', '--prompt-chars', '9000']).status, 0);
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'qa: contract [full]']).status, 0);
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'ticket-loop-qa', '--source', 'hook', ...JUDGE_TASK, '--prompt-chars', '12000']).status, 0);
    assert.strictEqual(ledger(root, ['outcome', runDir, '2', 'ok', '--tokens', '100', '--ms', '10']).status, 0);
    assert.strictEqual(ledger(root, ['outcome', runDir, '4', 'ok', '--tokens', '200', '--ms', '20']).status, 0);
    const cost = JSON.parse(ledger(root, ['cost', runDir]).stdout);
    assert.strictEqual(cost.dispatches, 2);
    assert.deepStrictEqual(Object.keys(cost.tokens.byRole).sort(), ['implementer', 'qa']);
    assert.strictEqual(cost.tokens.measured, 2);
    assert.strictEqual(cost.tokens.unmeasured, 0);
    assert.strictEqual(cost.tokens.total, 300);
    assert.strictEqual(cost.subagentPrompts.measured, 2, 'the hook-side prompt size belongs to the paired dispatch');
    assert.strictEqual(cost.subagentPrompts.unmeasured, 0);
    assert.strictEqual(cost.subagentPrompts.total, 21000);
  } finally {
    rmDir(root);
  }
});

test('a hook-only dispatch, with no playbook call before it, stays its own unmeasured row', () => {
  const { root, runDir } = init();
  try {
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'Explore', '--source', 'hook']).status, 0);
    const cost = JSON.parse(ledger(root, ['cost', runDir]).stdout);
    assert.deepStrictEqual(cost.tokens.byRole, { explore: { dispatches: 1, measured: 0, tokens: 0, ms: 0 } });
    assert.strictEqual(cost.tokens.unmeasured, 1);
  } finally {
    rmDir(root);
  }
});

// --- open dispatches: a dispatch with no outcome is a gap in the record, not a detail ---
//
// The chain sees a dispatch leave and, when the subagent tool returns, a `returned` mark from
// the SubagentStop hook. Only the orchestrator can say what came back. Until it does, the
// dispatch is OPEN, and an open dispatch is what a stalled worker and a forgotten outcome both
// look like from outside.

test('a dispatch with no outcome is listed as open, and close refuses until it is resolved', () => {
  const { root, runDir } = reportedRun();
  try {
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'implementer: C2', '--source', 'hook']).status, 0);
    const workerSeq = chain.last(runDir, 'dispatch').seq;
    let status = JSON.parse(ledger(root, ['status', runDir]).stdout);
    assert.strictEqual(status.open.length, 1, 'the judge sealed its verdict; the implementer is the one still out');
    assert.deepStrictEqual(status.open[0].seqs, [workerSeq]);
    assert.strictEqual(status.open[0].seenAt, null);

    const refused = ledger(root, ['close', runDir]);
    assert.strictEqual(refused.status, 3, refused.stderr);
    assert.ok(refused.stderr.includes(`seq ${workerSeq}`), refused.stderr);
    assert.ok(refused.stderr.includes('outcome'), 'the refusal says what to record');
    assert.ok(!fs.existsSync(path.join(runDir, 'closed.json')));

    assert.strictEqual(ledger(root, ['outcome', runDir, String(workerSeq), 'ok', 'done']).status, 0);
    status = JSON.parse(ledger(root, ['status', runDir]).stdout);
    assert.deepStrictEqual(status.open, []);
    assert.strictEqual(ledger(root, ['close', runDir]).status, 0);
  } finally {
    rmDir(root);
  }
});

test('a mark goes to the oldest unmarked dispatch, a repeat from the same agent to the same one, and verify names every open dispatch', () => {
  const { root, runDir } = init();
  try {
    ledger(root, ['dispatch', runDir, 'implementer: C1']);
    ledger(root, ['dispatch', runDir, 'implementer: C1', '--source', 'hook']);
    ledger(root, ['dispatch', runDir, 'implementer: C2']);
    ledger(root, ['dispatch', runDir, 'implementer: C2', '--source', 'hook']);

    assert.strictEqual(ledger(root, ['returned', runDir, '--agent', 'a1', '--type', 'general-purpose']).status, 0);
    assert.strictEqual(chain.last(runDir, 'returned').payload.dispatchSeq, 2, 'the first dispatch out is the first marked');
    assert.strictEqual(ledger(root, ['returned', runDir, '--agent', 'a1']).status, 0);
    assert.strictEqual(chain.last(runDir, 'returned').payload.dispatchSeq, 2, 'the same agent again is the same dispatch, not the next one');

    const status = JSON.parse(ledger(root, ['status', runDir]).stdout);
    assert.strictEqual(status.open.length, 2);
    assert.ok(status.open[0].seenAt, 'the marked dispatch carries when it was last seen');
    assert.strictEqual(status.open[1].seenAt, null);

    const verify = JSON.parse(ledger(root, ['verify', runDir]).stdout);
    assert.strictEqual(verify.intact, false);
    assert.ok(verify.problems.some((p) => /seq 2 .*no outcome recorded/.test(p)), verify.problems.join('\n'));
    assert.ok(verify.problems.some((p) => /seq 4 .*no outcome recorded/.test(p)), verify.problems.join('\n'));

    ledger(root, ['outcome', runDir, '2', 'ok']);
    ledger(root, ['outcome', runDir, '4', 'died', 'session limit']);
    assert.strictEqual(JSON.parse(ledger(root, ['verify', runDir]).stdout).intact, true);
  } finally {
    rmDir(root);
  }
});

// Field run T5: SubagentStop fired about 30 s after each background agent launched, minutes
// before its result. Reading that as a finish told the orchestrator to record outcomes for work
// still running. A mark is a sign of life; only silence past the threshold is a stall.
test('a sign of life is not a finish: a marked dispatch still working is never reported as stalled', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' }, dispatchPolicy: { stallMinutes: 30 } });
  try {
    assert.strictEqual(ledger(root, ['init', runDir, 'abc']).status, 0);
    ledger(root, ['dispatch', runDir, 'implementer: C1', '--source', 'hook']);
    ledger(root, ['returned', runDir, '--agent', 'bg1']);
    const status = JSON.parse(ledger(root, ['status', runDir]).stdout);
    assert.strictEqual(status.open.length, 1, 'still open: its result has not arrived');
    assert.strictEqual(status.open[0].stalled, false);
    assert.ok(!('returned' in status.open[0]), 'nothing calls a launch-time mark a return');
  } finally {
    rmDir(root);
  }
});

test('a dispatch with no sign of life past the stall threshold is reported as stalled', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' }, dispatchPolicy: { stallMinutes: 0 } });
  try {
    assert.strictEqual(ledger(root, ['init', runDir, 'abc']).status, 0);
    ledger(root, ['dispatch', runDir, 'survey', '--source', 'hook']);
    const status = JSON.parse(ledger(root, ['status', runDir]).stdout);
    assert.strictEqual(status.open[0].stalled, true);
    assert.strictEqual(status.stalled, 1);
    const verify = JSON.parse(ledger(root, ['verify', runDir]).stdout);
    assert.ok(verify.problems.some((p) => /seq 2 .*STALLED/.test(p)), verify.problems.join('\n'));
  } finally {
    rmDir(root);
  }
});

test('returned with nothing open records nothing and does not fail', () => {
  const { root, runDir } = init();
  try {
    const res = ledger(root, ['returned', runDir, '--agent', 'x']);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.strictEqual(chain.ofKind(runDir, 'returned').length, 0);
    ledger(root, ['dispatch', runDir, 'a', '--source', 'hook']);
    ledger(root, ['returned', runDir]);
    const again = ledger(root, ['returned', runDir]);
    assert.strictEqual(again.status, 0, again.stderr);
    assert.strictEqual(chain.ofKind(runDir, 'returned').length, 1, 'one return per dispatch');
  } finally {
    rmDir(root);
  }
});

// --- one record per event: a verdict per judge, an outcome per dispatch ---

test('a judge dispatch seals one verdict; a second seal on the same dispatch is refused', () => {
  const { root, runDir, approved, additions } = frozenRun();
  try {
    assert.strictEqual(judge(root, runDir, 'APPROVE_WITH_COMMENTS', JUDGE).status, 0);
    const again = ledger(root, ['verdict', runDir, 'BLOCK', '--inputs', approved, '--inputs', additions]);
    assert.strictEqual(again.status, 1, again.stderr);
    assert.ok(again.stderr.includes('already sealed APPROVE_WITH_COMMENTS'), again.stderr);
    assert.strictEqual(JSON.parse(ledger(root, ['status', runDir]).stdout).verdict, 'APPROVE_WITH_COMMENTS');
    assert.strictEqual(judge(root, runDir, 'BLOCK', 'ticket-loop:ticket-loop-qa: delta').status, 0, 'a re-review is a new dispatch');
  } finally {
    rmDir(root);
  }
});

test('verify names a dispatch that sealed several verdicts', () => {
  const { root, runDir } = frozenRun();
  try {
    assert.strictEqual(judge(root, runDir, 'APPROVE', JUDGE).status, 0);
    // A chain sealed before the refusal existed.
    const first = chain.last(runDir, 'verdict');
    chain.append(runDir, 'verdict', { ...first.payload, verdict: 'BLOCK' });
    settleDispatches(root, runDir);
    const report = JSON.parse(ledger(root, ['verify', runDir]).stdout);
    assert.ok(report.problems.some((p) => /sealed 2 verdicts \(APPROVE, BLOCK\)/.test(p)), report.problems.join('\n'));
  } finally {
    rmDir(root);
  }
});

test('an outcome settles both records of one dispatch, and died counts dispatches, not records', () => {
  const { root, runDir } = init();
  try {
    ledger(root, ['dispatch', runDir, 'implementer: C1']);
    ledger(root, ['dispatch', runDir, 'implementer: C1', '--source', 'hook']);
    ledger(root, ['dispatch', runDir, 'qa', '--source', 'hook', ...JUDGE_TASK]);
    assert.strictEqual(ledger(root, ['outcome', runDir, '3', 'died', 'session limit']).status, 0);
    const mate = ledger(root, ['outcome', runDir, '2', 'died', 'double count']);
    assert.strictEqual(mate.status, 1, mate.stderr);
    assert.ok(mate.stderr.includes('seq 3 is the same dispatch'), mate.stderr);
    assert.strictEqual(ledger(root, ['outcome', runDir, '4', 'died']).status, 0);
    // A chain sealed before the refusal: the mate carries its own died record.
    chain.append(runDir, 'outcome', { dispatchSeq: 2, outcome: 'died', note: 'double count', tokens: null, ms: null });
    const status = JSON.parse(ledger(root, ['status', runDir]).stdout);
    assert.strictEqual(status.dispatches, 2);
    assert.strictEqual(status.dispatchesDied, 2, 'two dispatches died, whatever the record count');
    assert.deepStrictEqual(status.open, []);
  } finally {
    rmDir(root);
  }
});

test('status names the sessions that wrote to a run and how long it has been idle', () => {
  const { root, runDir } = init();
  try {
    ledger(root, ['dispatch', runDir, 'a', '--source', 'hook', '--session', 's1']);
    ledger(root, ['returned', runDir, '--session', 's1']);
    ledger(root, ['dispatch', runDir, 'b', '--source', 'hook', '--session', 's2']);
    const status = JSON.parse(ledger(root, ['status', runDir]).stdout);
    assert.deepStrictEqual(status.sessions, ['s1', 's2']);
    assert.ok(Number.isInteger(status.idleMinutes) && status.idleMinutes <= 1, String(status.idleMinutes));
    assert.ok(status.lastRecordAt);
  } finally {
    rmDir(root);
  }
});

// --- the model a dispatch ran on is recorded, and a tier the profile did not name is reported ---

test('a dispatch on a tier the profile did not name for its role is reported by verify', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' }, models: { implementer: 'haiku', qa: 'inherit' } });
  try {
    assert.strictEqual(ledger(root, ['init', runDir, 'abc']).status, 0);
    ledger(root, ['dispatch', runDir, 'implementer: C1']);
    ledger(root, ['dispatch', runDir, 'implementer: C1', '--source', 'hook', '--model', 'claude-haiku-4-5-20251001']);
    ledger(root, ['dispatch', runDir, 'survey: map']);
    ledger(root, ['dispatch', runDir, 'survey: map', '--source', 'hook']);
    settleDispatches(root, runDir);
    let report = JSON.parse(ledger(root, ['verify', runDir]).stdout);
    assert.deepStrictEqual(report.problems, [], 'an alias of the named model, and inherit for an unnamed role, are what the profile asked');

    ledger(root, ['dispatch', runDir, 'implementer: C2']);
    ledger(root, ['dispatch', runDir, 'implementer: C2', '--source', 'hook', '--model', 'sonnet']);
    ledger(root, ['dispatch', runDir, 'qa: contract [full]']);
    ledger(root, ['dispatch', runDir, 'qa: contract [full]', '--source', 'hook', ...JUDGE_TASK, '--model', 'opus']);
    ledger(root, ['dispatch', runDir, 'implementer: C3']);
    ledger(root, ['dispatch', runDir, 'implementer: C3', '--source', 'hook']);
    settleDispatches(root, runDir);
    report = JSON.parse(ledger(root, ['verify', runDir]).stdout);
    const tier = report.problems.filter((p) => /tier was changed/.test(p));
    assert.strictEqual(tier.length, 3, report.problems.join('\n'));
    assert.ok(tier.some((p) => /\(implementer\) ran on sonnet but the profile names haiku/.test(p)), tier.join('\n'));
    assert.ok(tier.some((p) => /\(qa\) ran on opus but the profile names inherit/.test(p)), tier.join('\n'));
    assert.ok(tier.some((p) => /\(implementer\) ran on the session model but the profile names haiku/.test(p)), tier.join('\n'));
  } finally {
    rmDir(root);
  }
});

// --- the token ceiling, and phone answers that back one act while fresh ---

test('the token ceiling counts recorded tokens, and only a sealed raise with a reason lifts it', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' }, dispatchPolicy: { maxRunTokens: 1000 } });
  try {
    assert.strictEqual(ledger(root, ['init', runDir, 'abc']).status, 0);
    ledger(root, ['dispatch', runDir, 'implementer: C1', '--source', 'hook']);
    assert.strictEqual(ledger(root, ['outcome', runDir, '2', 'ok', '--tokens', '600']).status, 0);
    let status = JSON.parse(ledger(root, ['status', runDir]).stdout);
    assert.strictEqual(status.tokensUsed, 600);
    assert.strictEqual(status.maxRunTokens, 1000);
    assert.strictEqual(ledger(root, ['raise', runDir, '--tokens', '500']).status, 1, 'a raise needs a reason');
    assert.strictEqual(ledger(root, ['raise', runDir, '--tokens', 'lots', 'more please']).status, 1);
    assert.strictEqual(ledger(root, ['raise', runDir, '--tokens', '500', 'Rehan agreed: finish C3']).status, 0);
    status = JSON.parse(ledger(root, ['status', runDir]).stdout);
    assert.strictEqual(status.maxRunTokens, 1500);
  } finally {
    rmDir(root);
  }
});

test('a phone approval backs one act, and only while it is fresh', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' }, riskPaths: ['pubspec.yaml', 'lib/auth/**'] });
  try {
    assert.strictEqual(ledger(root, ['init', runDir, 'abc']).status, 0);
    const approve = (q) => ledger(root, ['approval', runDir, '--question', q, '--choice', '1', '--channel', 'slack', '--sender', 'U1', '--nonce', 'N1']);
    assert.strictEqual(approve('Clear pubspec.yaml and lib/auth/**?').status, 0);
    const seq = String(chain.last(runDir, 'approval').seq);
    assert.strictEqual(ledger(root, ['clear', runDir, 'pubspec.yaml', 'from the phone', '--approval', seq]).status, 0);
    const again = ledger(root, ['clear', runDir, 'lib/auth/**', 'from the phone', '--approval', seq]);
    assert.strictEqual(again.status, 1);
    assert.match(again.stderr, /one answer, one act/);

    // A run is governed by the profile it started under, so freshness is shown on a run that
    // began with approvals expiring at once.
    const cfg = path.join(root, '.agents', 'ticket-loop.config.json');
    fs.writeFileSync(cfg, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfg, 'utf8')), approvalMinutes: 0 }));
    const strict = path.join(root, '.agents', 'ticket-runs', 'T-2');
    fs.mkdirSync(strict, { recursive: true });
    assert.strictEqual(ledger(root, ['init', strict, 'abc']).status, 0);
    const approveStrict = ledger(root, ['approval', strict, '--question', 'Clear lib/auth/**?', '--choice', '1', '--channel', 'slack', '--sender', 'U1', '--nonce', 'N2']);
    assert.strictEqual(approveStrict.status, 0);
    const stale = ledger(root, ['clear', strict, 'lib/auth/**', 'from the phone', '--approval', String(chain.last(strict, 'approval').seq)]);
    assert.strictEqual(stale.status, 1);
    assert.match(stale.stderr, /older than 0 min/);
  } finally {
    rmDir(root);
  }
});

// --- a run starts from the profile's base branch ---

test('a run stacked on another branch starts only from that branch tip, and records it', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' }, hooks: { stopGate: { extensions: ['.js'], baseRef: 'main' } } });
  try {
    fs.rmSync(path.join(root, '.git'), { recursive: true, force: true });
    const g = (...args) => {
      const r = require('node:child_process').spawnSync('git', args, { cwd: root, encoding: 'utf8' });
      assert.strictEqual(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    g('init', '-q', '-b', 'main');
    g('config', 'user.email', 't@t');
    g('config', 'user.name', 't');
    fs.writeFileSync(path.join(root, 'a.txt'), '1\n');
    g('add', 'a.txt');
    g('commit', '-qm', 'base');
    const mainTip = g('rev-parse', 'HEAD');
    g('checkout', '-q', '-b', 'ticket/PROJ-1375');
    fs.writeFileSync(path.join(root, 'a.txt'), '2\n');
    g('commit', '-qam', 'the ticket below');
    const belowTip = g('rev-parse', 'HEAD');

    const notItsTip = ledger(root, ['init', runDir, mainTip, '--stack-on', 'ticket/PROJ-1375']);
    assert.strictEqual(notItsTip.status, 1, 'a base that is not the named branch tip is not stacked on it');
    assert.match(notItsTip.stderr, /not the tip of ticket\/PROJ-1375/);
    const noSuchBranch = ledger(root, ['init', runDir, belowTip, '--stack-on', 'ticket/PROJ-9999']);
    assert.strictEqual(noSuchBranch.status, 1);
    assert.match(noSuchBranch.stderr, /ticket\/PROJ-9999 is not a branch/);
    assert.ok(!chain.exists(runDir), 'nothing is initialised on a refused stack');

    const stacked = ledger(root, ['init', runDir, belowTip, '--stack-on', 'ticket/PROJ-1375']);
    assert.strictEqual(stacked.status, 0, stacked.stderr);
    assert.deepStrictEqual(chain.first(runDir, 'init').payload.stackedOn, { ref: 'ticket/PROJ-1375', sha: belowTip });
  } finally {
    rmDir(root);
  }
});

test('init refuses a base that is not the tip of the base branch unless a reason is given', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' }, hooks: { stopGate: { extensions: ['.js'], baseRef: 'main' } } });
  try {
    fs.rmSync(path.join(root, '.git'), { recursive: true, force: true });
    const g = (...args) => {
      const r = require('node:child_process').spawnSync('git', args, { cwd: root, encoding: 'utf8' });
      assert.strictEqual(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    g('init', '-q', '-b', 'main');
    g('config', 'user.email', 't@t');
    g('config', 'user.name', 't');
    fs.writeFileSync(path.join(root, 'a.txt'), '1\n');
    g('add', 'a.txt');
    g('commit', '-qm', 'base');
    const mainTip = g('rev-parse', 'HEAD');
    g('checkout', '-q', '-b', 'refactor/other-work');
    fs.writeFileSync(path.join(root, 'a.txt'), '2\n');
    g('commit', '-qam', 'unrelated work');
    const otherTip = g('rev-parse', 'HEAD');

    const wrong = ledger(root, ['init', runDir, otherTip]);
    assert.strictEqual(wrong.status, 1, wrong.stderr);
    assert.match(wrong.stderr, /not the tip of the profile's base branch main/);
    assert.ok(!chain.exists(runDir), 'nothing is initialised on a wrong base');

    const reasoned = ledger(root, ['init', runDir, otherTip, '--off-base', 'stacked on PROJ-816, merged first']);
    assert.strictEqual(reasoned.status, 0, reasoned.stderr);
    assert.strictEqual(chain.first(runDir, 'init').payload.offBase, 'stacked on PROJ-816, merged first');

    const { root: root2, runDir: runDir2 } = mkRun({ verify: { test: 'x' }, hooks: { stopGate: { extensions: ['.js'], baseRef: 'main' } } });
    try {
      fs.rmSync(path.join(root2, '.git'), { recursive: true, force: true });
      fs.cpSync(path.join(root, '.git'), path.join(root2, '.git'), { recursive: true });
      fs.rmSync(path.join(root2, '.git', 'ticket-loop'), { recursive: true, force: true });
      assert.strictEqual(ledger(root2, ['init', runDir2, mainTip]).status, 0, 'the tip of the base branch is accepted');
    } finally {
      rmDir(root2);
    }
  } finally {
    rmDir(root);
  }
});
