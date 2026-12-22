'use strict';
// `quick.js finish` closes a small ticket's run once a judge has passed it: the judge's outcome,
// the qa gate, the report written from the sealed records, the report gate and the close.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpDir, rmDir, runScript, ledger, judge, draftOf, PASSES, FLIPS, SCRIPTS_DIR } = require('./helpers.js');
const { TICKET, FIX, git, profileOf, built } = require('./quick_helpers.js');
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));
const { buildReport } = require(path.join(SCRIPTS_DIR, 'report.js'));

const REPORT = path.join(SCRIPTS_DIR, 'report.js');
const SUMMARY = 'The tax line is rounded to two places.';

// A run checked and ruled on, waiting for finish. C1's command fails until the change is made.
function judged({ verdict = 'APPROVE', ...opts } = {}) {
  const env = built({ draft: draftOf(FLIPS, PASSES), red: 'C1', ...opts });
  env.edit('made\n', 'pass.flag');
  const checked = env.check();
  assert.strictEqual(checked.status, 0, checked.stdout + checked.stderr);
  if (verdict) {
    const ruled = judge(env.root, env.runDir, verdict);
    assert.strictEqual(ruled.status, 0, ruled.stdout + ruled.stderr);
  }
  const report = () => path.join(env.runDir, 'report.md');
  const verify = () => ledger(env.root, ['verify', env.runDir]);
  return { ...env, report, verify };
}

test("a quick run from begin to finish passes ledger verify, and its chain holds every record kind a full run's does", () => {
  const env = judged();
  try {
    const res = env.finish();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    const verified = JSON.parse(env.verify().stdout);
    assert.strictEqual(verified.intact, true, JSON.stringify(verified.problems));
    assert.strictEqual(verified.completeness.passed, true);
    assert.strictEqual(verified.completeness.quick, true);
    const kinds = new Set(env.kinds());
    for (const kind of ['init', 'quick', 'skip', 'baseline', 'gate', 'slice', 'red', 'suite', 'check', 'decision', 'scope', 'dispatch', 'verdict', 'outcome', 'close']) {
      assert.ok(kinds.has(kind), `the chain has no ${kind} record`);
    }
    assert.deepStrictEqual(env.gates(), ['intake', 'freeze', 'validate', 'verify', 'qa', 'report']);
    const outcome = chain.last(env.runDir, 'outcome').payload;
    assert.deepStrictEqual([outcome.outcome, outcome.tokens, outcome.ms], ['ok', 900, 2100]);
    const report = fs.readFileSync(env.report(), 'utf8');
    assert.match(report, /^Status: COMPLETE$/m);
    assert.ok(report.includes(SUMMARY));
    assert.match(res.stdout, /report: .*report\.md/);
  } finally {
    rmDir(env.parent);
  }
});

test('the written report carries the verify output byte for byte', () => {
  const env = judged();
  try {
    const verifyText = env.verify().stdout;
    const costText = ledger(env.root, ['cost', env.runDir, '--worktree', env.wt]).stdout;
    const res = runScript(REPORT, [env.runDir, '--worktree', env.wt, '--summary', SUMMARY], { cwd: env.root });
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    const report = fs.readFileSync(env.report(), 'utf8');
    assert.ok(verifyText.length > 200);
    assert.ok(report.includes(`## Integrity\n\n\`\`\`\n${verifyText}\`\`\`\n`), 'the verify output is not in the report as printed');
    assert.ok(report.includes(`\n\n\`\`\`\n${costText}\`\`\`\n`), 'the cost output is not in the report as printed');
    for (const heading of ['## Summary', '## Criteria evidence', '## QA verdict', '## Decisions', '## Assumptions', '## Known gaps', '## Manual actions']) {
      assert.ok(report.includes(`\n${heading}\n`), `no ${heading}`);
    }
    assert.match(report, /\| C1 \| behaviour holds \| test \| PASS \| command \| yes \| `node .* exited 0 \|/);
    assert.match(report, /^Verdict: APPROVE/m);
  } finally {
    rmDir(env.parent);
  }
});

const REPORT_INPUT = {
  ticket: 'QK-9',
  branch: 'ticket/QK-9',
  worktree: '/w/ticket-QK-9',
  duration: '4 min',
  profile: { stack: 'node', ticketSource: 'manual', designSource: 'none', verify: { test: 'node tests.js', analyze: null } },
  verify: {
    intact: true,
    problems: [],
    counters: { verdict: 'APPROVE_WITH_COMMENTS', findings: [{ severity: 'COMMENT', anchor: 'C1', text: 'the name could say cents', origin: 'criterion' }] },
    completeness: {
      passed: false,
      quick: false,
      quickEnded: 'the fix needs a schema change',
      criteria: [
        { id: 'C1', result: 'PASS', by: 'command', atHead: true },
        { id: 'C2', result: 'SKIPPED', by: 'asserted' },
      ],
      wholeSuite: { required: true, test: 'already-red', analyze: 'none' },
    },
  },
  verifyText: '{ "intact": true }\n',
  costText: '{ "tokens": 1 }\n',
  criteria: [{ id: 'C1', kind: 'test' }, { id: 'C2', kind: 'analyzer', note: 'the analyzer is not installed here' }],
  skips: [{ stage: 'survey', reason: 'quick: one function' }, { stage: 'design', reason: 'quick: one function' }],
  assumptions: '- Q: half-cents? → default: round up (risk: low)\n',
  decisions: '- C1: half-cents round up | why: the ticket says nearest\n',
  summary: 'Rounds the tax line.',
};

test('the report names every skipped criterion, non-clean suite part and skipped stage under Known gaps', () => {
  const report = buildReport(REPORT_INPUT);
  const gaps = report.slice(report.indexOf('## Known gaps'), report.indexOf('## Cost'));
  for (const said of [/C2 .*SKIPPED.*the analyzer is not installed here/, /whole suite, test: already-red/, /survey .*skipped.*quick: one function/, /design .*skipped/, /started quick, escalated: the fix needs a schema change/]) {
    assert.match(gaps, said);
  }
  assert.doesNotMatch(gaps, /C1/);
  assert.match(report, /^Status: INCOMPLETE/m, 'COMPLETE is only what verify calls passed');
  assert.match(report, /\[COMMENT\] C1 — the name could say cents \(criterion\)/);
  assert.ok(report.includes(REPORT_INPUT.assumptions) && report.includes(REPORT_INPUT.decisions), 'assumptions and decisions are echoed as written');
  assert.match(buildReport({ ...REPORT_INPUT, verify: { ...REPORT_INPUT.verify, intact: false, problems: ['seq 4 was edited'] } }), /^Integrity: TAMPERED/m);
});

test('finish refuses without a passing verdict and writes no report', async (t) => {
  for (const verdict of ['BLOCK', null]) {
    await t.test(verdict || 'no verdict', () => {
      const env = judged({ verdict });
      try {
        const before = env.kinds();
        const res = env.finish();
        assert.strictEqual(res.status, 1, res.stdout + res.stderr);
        assert.match(res.stderr, verdict ? /BLOCK[\s\S]*fixture finding/ : /no verdict/);
        assert.strictEqual(fs.existsSync(env.report()), false);
        assert.deepStrictEqual(env.kinds(), before);
      } finally {
        rmDir(env.parent);
      }
    });
  }
});

test('finish on a run that outgrew a bound after the verdict writes no report and names escalate', () => {
  const env = judged();
  try {
    for (let i = 0; i < 7; i++) env.edit('module.exports = 1;\n', `src/extra${i}.js`);
    const before = env.kinds();
    const res = env.finish();
    assert.strictEqual(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stderr, /files.*6/);
    assert.match(res.stderr, /quick\.js escalate/);
    assert.strictEqual(fs.existsSync(env.report()), false);
    assert.deepStrictEqual(env.kinds(), before);
  } finally {
    rmDir(env.parent);
  }
});

test('finish needs a summary, and the judge\'s figures while they are owed', () => {
  const env = judged();
  try {
    const before = env.kinds();
    for (const args of [['--tokens', '900', '--ms', '2100'], ['--summary', SUMMARY], ['--tokens', '900', '--summary', SUMMARY]]) {
      const res = env.finish(args);
      assert.strictEqual(res.status, 1, `${args.join(' ')}: ${res.stdout}${res.stderr}`);
      assert.match(res.stderr, args.includes('--summary') ? /pass --tokens <n> --ms <n>/ : /finish needs --summary/);
    }
    assert.deepStrictEqual(env.kinds(), before);
    assert.strictEqual(fs.existsSync(env.report()), false);
  } finally {
    rmDir(env.parent);
  }
});

test('with commits: false finish writes the patch and commits nothing', () => {
  const env = judged({ profile: profileOf({ commits: false }) });
  try {
    const res = env.finish();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.strictEqual(git(env.wt, ['rev-parse', 'HEAD']), env.base);
    const patch = fs.readFileSync(path.join(env.runDir, `${TICKET}.patch`), 'utf8');
    assert.ok(patch.includes(`+${FIX.trim()}`));
    assert.match(res.stdout, /git apply/);
    assert.ok(chain.first(env.runDir, 'close'));
  } finally {
    rmDir(env.parent);
  }
});

test('with a signing key finish exports the attestation and commits it alone', () => {
  const env = judged();
  const keys = mkTmpDir('tl-qkey');
  try {
    const signing = { TICKET_LOOP_SIGNING_KEY: path.join(keys, 'ed25519.pem') };
    assert.strictEqual(runScript(path.join(SCRIPTS_DIR, 'ledger.js'), ['keygen'], { cwd: env.root, env: signing }).status, 0);
    const res = env.finish(undefined, { env: signing });
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.strictEqual(git(env.wt, ['log', '-1', '--format=%s']), `chore(${TICKET}): attest`);
    assert.strictEqual(git(env.wt, ['show', '--name-only', '--format=', 'HEAD']), `.agents/attestations/${TICKET}.bundle.json`);
    assert.strictEqual(git(env.wt, ['status', '--porcelain']), '');
  } finally {
    rmDir(env.parent);
    rmDir(keys);
  }
});

test('finish prints the publish command for each act the person said yes to, and runs none', () => {
  const env = judged({
    profile: profileOf({ publish: { allowed: ['push', 'pr'] } }),
    beginArgs: ['--push', 'yes', '--pr', 'no', '--who', 'the person, in chat'],
  });
  try {
    const res = env.finish();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /publish\.js.* --act push/);
    assert.doesNotMatch(res.stdout.split('\n').find((l) => l.includes('publish.js')), /\\/);
    assert.doesNotMatch(res.stdout, /--act pr\b/);
    assert.strictEqual(git(env.root, ['remote']), '', 'nothing was given a remote to reach');
  } finally {
    rmDir(env.parent);
  }
});

test('finish run again on a closed run records nothing more', () => {
  const env = judged();
  try {
    assert.strictEqual(env.finish().status, 0);
    const before = env.kinds();
    const report = fs.readFileSync(env.report(), 'utf8');
    const again = env.finish();
    assert.strictEqual(again.status, 0, again.stdout + again.stderr);
    assert.deepStrictEqual(env.kinds(), before);
    assert.strictEqual(fs.readFileSync(env.report(), 'utf8'), report, 'the gated report is not rewritten');
    const direct = runScript(REPORT, [env.runDir, '--worktree', env.wt, '--summary', 'another story'], { cwd: env.root });
    assert.strictEqual(direct.status, 1, direct.stdout + direct.stderr);
    assert.match(direct.stderr, /already gated/);
    assert.strictEqual(fs.readFileSync(env.report(), 'utf8'), report);
  } finally {
    rmDir(env.parent);
  }
});

test('finish refuses a change checked after the verdict until a judge rules on it', () => {
  const env = judged({ verdict: 'APPROVE_WITH_COMMENTS' });
  try {
    env.edit(`${FIX}// the name says cents\n`);
    const checked = env.check(['--decision', 'C1: renamed for the comment | why: the judge asked', '--tokens', '900', '--ms', '2100']);
    assert.strictEqual(checked.status, 0, checked.stdout + checked.stderr);
    assert.match(checked.stdout, /\nprompt: Your whole task is the judge brief at /, 'the change still goes to a judge');
    assert.match(checked.stderr, /not recorded/);
    assert.strictEqual(env.count('decision'), 1, 'the ledger takes no decision after a passing verdict');

    const before = env.kinds();
    const early = env.finish();
    assert.strictEqual(early.status, 1, early.stdout + early.stderr);
    assert.match(early.stderr, /after the verdict/);
    assert.deepStrictEqual(env.kinds(), before);
    assert.strictEqual(fs.existsSync(env.report()), false);

    assert.strictEqual(judge(env.root, env.runDir, 'APPROVE').status, 0);
    const res = env.finish();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  } finally {
    rmDir(env.parent);
  }
});

test('finish refuses while a dispatch has no outcome, before anything is recorded', () => {
  const { JUDGE_TASK } = require('./helpers.js');
  const env = judged({ verdict: null });
  try {
    const lost = ledger(env.root, ['dispatch', env.runDir, 'ticket-loop:ticket-loop-qa: contract [full]', '--source', 'hook', ...JUDGE_TASK]);
    assert.strictEqual(lost.status, 0, lost.stderr);
    assert.strictEqual(judge(env.root, env.runDir, 'APPROVE').status, 0);
    const before = env.kinds();
    const res = env.finish();
    assert.strictEqual(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stderr, /no outcome/);
    assert.match(res.stderr, /ledger\.js outcome/);
    assert.deepStrictEqual(env.kinds(), before);
    assert.strictEqual(fs.existsSync(env.report()), false);
  } finally {
    rmDir(env.parent);
  }
});

test('finish run again after the attestation commit is not held to the bounds of an open run', () => {
  const env = judged();
  const keys = mkTmpDir('tl-qkey');
  try {
    const signing = { TICKET_LOOP_SIGNING_KEY: path.join(keys, 'ed25519.pem') };
    assert.strictEqual(runScript(path.join(SCRIPTS_DIR, 'ledger.js'), ['keygen'], { cwd: env.root, env: signing }).status, 0);
    assert.strictEqual(env.finish(undefined, { env: signing }).status, 0);
    const before = env.kinds();
    const again = env.finish(undefined, { env: signing });
    assert.strictEqual(again.status, 0, again.stdout + again.stderr);
    assert.deepStrictEqual(env.kinds(), before);
    assert.strictEqual(git(env.wt, ['log', '--format=%s', '-2']).split('\n').filter((s) => /attest/.test(s)).length, 1, 'one attestation commit');
  } finally {
    rmDir(env.parent);
    rmDir(keys);
  }
});
