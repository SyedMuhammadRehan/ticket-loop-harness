'use strict';
// A run the person asked to explain cannot close until its walkthrough exists, every excerpt in
// it is the file's own lines inside the run's change, every changed file is named, and nothing
// it excerpts has moved since the gate. Each test names the mechanism it would catch removed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { rmDir, runScript, ledger, judge, draftOf, FLIPS, PASSES, SCRIPTS_DIR } = require('./helpers.js');
const helpers = require('./quick_helpers.js');
const { TICKET, profileOf, git } = helpers;
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));
const { decide } = require(path.join(SCRIPTS_DIR, 'next.js'));

const WALKTHROUGH = path.join(SCRIPTS_DIR, 'walkthrough.js');
const ATTESTATIONS = path.join('.agents', 'attestations');
const LONG = Array.from({ length: 10 }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n') + '\n';
const LONG_CHANGED = LONG.replace('const line9 = 9;', 'const line9 = 90;');

function doc({ tax = 'File: src/tax.js:1-1', long = 'File: src/long.js:9-9', flag = 'pass.flag marks the check as passing.', sections = true, extra = '' } = {}) {
  return [
    `# ${TICKET} walkthrough`,
    '## What this change does',
    '- C1: the tax line is rounded to two places.',
    '## How it works',
    '1. The rounding lives in src/tax.js:1.',
    tax,
    '```',
    '```',
    'It multiplies by 100, rounds, and divides back.',
    long,
    '```',
    '```',
    flag,
    ...(sections ? ['## Try it yourself', 'Put a breakpoint on src/tax.js:1 and run the tests.'] : []),
    '## Known limits',
    '- None.',
    extra,
    '',
  ].join('\n');
}

function ruled(env, { verdict = 'APPROVE' } = {}) {
  env.edit('made\n', 'pass.flag');
  env.edit(LONG_CHANGED, 'src/long.js');
  const checked = env.check();
  assert.strictEqual(checked.status, 0, checked.stdout + checked.stderr);
  const ruling = judge(env.root, env.runDir, verdict);
  assert.strictEqual(ruling.status, 0, ruling.stdout + ruling.stderr);
  const file = path.join(env.runDir, 'walkthrough.md');
  const write = (text) => fs.writeFileSync(file, text);
  const tool = (cmd) => runScript(WALKTHROUGH, [cmd, env.runDir], { cwd: env.root });
  const checkDoc = () => {
    const res = tool('check');
    return { status: res.status, problems: JSON.parse(res.stdout).problems };
  };
  return { ...env, file, write, tool, checkDoc };
}

// Every fixture below starts from a repo whose base already holds src/long.js.
function fixture(opts = {}) {
  const env = helpers.setupRepo({ profile: profileOf({ explain: opts.explain || { default: 'full' } }), files: { 'src/long.js': LONG } });
  const res = env.begin([TICKET, '--why', 'round the tax line to two places, one function in one module', ...(opts.beginArgs || [])]);
  assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  fs.writeFileSync(path.join(env.runDir, 'ticket-brief.md'), helpers.BRIEF);
  fs.writeFileSync(path.join(env.runDir, 'done.draft.md'), draftOf(FLIPS, PASSES));
  const contract = env.quick('contract', [env.runDir, '--files', 'src/**']);
  assert.strictEqual(contract.status, 0, contract.stdout + contract.stderr);
  const red = ledger(env.root, ['red', env.runDir, 'C1', '--cwd', env.wt]);
  assert.strictEqual(red.status, 0, red.stdout + red.stderr);
  const edit = (text, rel) => fs.writeFileSync(path.join(env.wt, rel), text);
  edit(helpers.FIX, 'src/tax.js');
  const check = () => env.quick('check', [env.runDir, '--decision', 'none']);
  const finish = () => env.quick('finish', [env.runDir, '--tokens', '900', '--ms', '2100', '--summary', 'The tax line is rounded to two places.']);
  return ruled({ ...env, edit, check, finish }, { verdict: opts.verdict });
}

test('a run that owes a walkthrough cannot finish until one passes its check and is gated, and the report links it', () => {
  const env = fixture();
  try {
    const early = env.finish();
    assert.notStrictEqual(early.status, 0, 'finish refused with no walkthrough');
    assert.match(early.stderr, /short walkthrough and it is not gated/, 'a quick run owes the short form, even with full as the default');
    assert.ok(!env.gates().includes('qa'), 'finish refused before it sealed anything');
    assert.strictEqual(JSON.parse(ledger(env.root, ['verify', env.runDir]).stdout).completeness.passed, false, 'not passed while the walkthrough is owed');

    const noDoc = ledger(env.root, ['gate', env.runDir, 'explain']);
    assert.notStrictEqual(noDoc.status, 0);
    assert.match(noDoc.stderr, /does not exist or is empty/);

    env.write(doc());
    assert.strictEqual(env.tool('fill').status, 0);
    assert.match(fs.readFileSync(env.file, 'utf8'), /File: src\/tax.js:1-1\n```js\nmodule\.exports = \(n\) => Math\.round/);
    assert.deepStrictEqual(env.checkDoc(), { status: 0, problems: [] });

    const gated = ledger(env.root, ['gate', env.runDir, 'explain']);
    assert.strictEqual(gated.status, 0, gated.stderr);
    const sealed = chain.ofKind(env.runDir, 'gate').find((r) => r.payload.stage === 'explain').payload.walkthrough;
    assert.deepStrictEqual(sealed.excerpts.map((e) => e.file).sort(), ['src/long.js', 'src/tax.js']);

    const done = env.finish();
    assert.strictEqual(done.status, 0, done.stdout + done.stderr);
    const verified = JSON.parse(ledger(env.root, ['verify', env.runDir]).stdout);
    assert.strictEqual(verified.completeness.explain.ok, true);
    assert.strictEqual(verified.completeness.passed, true);
    assert.match(fs.readFileSync(path.join(env.runDir, 'report.md'), 'utf8'), /^Walkthrough: .*walkthrough\.md \(short, check passed\)$/m);
  } finally {
    rmDir(env.parent);
  }
});

test('the check refuses drift, a shifted range, an unnamed file, a missing section, a placeholder, a long excerpt and one outside the change; CRLF passes', () => {
  const env = fixture({ explain: { default: 'short', maxExcerptLines: 3 } });
  try {
    const filled = (text) => {
      env.write(text);
      assert.strictEqual(env.tool('fill').status, 0);
      return fs.readFileSync(env.file, 'utf8');
    };
    const good = filled(doc());
    assert.deepStrictEqual(env.checkDoc(), { status: 0, problems: [] });
    const fails = (text, pattern, why) => {
      env.write(text);
      const res = env.checkDoc();
      assert.strictEqual(res.status, 1, `${why}: the check passed`);
      assert.ok(res.problems.some((p) => pattern.test(p)), `${why}: ${JSON.stringify(res.problems)}`);
    };

    fails(good.replace('Math.round(n * 100)', 'Math.round(n * 10)'), /is not those lines of the file/, 'one character of drift');
    fails(good.replace('File: src/long.js:9-9', 'File: src/long.js:8-8'), /is not those lines of the file/, 'a range off by one');
    fails(good.replace('pass.flag marks the check as passing.', 'A flag file marks the check as passing.'), /never mentions: pass\.flag/, 'a changed file left out');
    fails(good.replace('pass.flag marks', 'pass.flagged marks'), /never mentions: pass\.flag/, 'a changed file named only inside a longer name');
    const bundleDir = path.join(env.wt, ATTESTATIONS);
    fs.mkdirSync(bundleDir, { recursive: true });
    fs.writeFileSync(path.join(bundleDir, `${TICKET}.bundle.json`), '{}\n');
    env.write(good);
    assert.deepStrictEqual(env.checkDoc(), { status: 0, problems: [] }, "the run's own attestation bundle is not part of the change");
    fs.rmSync(path.dirname(bundleDir), { recursive: true, force: true });
    fails(good.replace('## Try it yourself', '## Try it'), /needs a "## Try it yourself" section/, 'a missing section');
    fails(good.replace('- None.', '- TODO'), /"TODO" is a placeholder/, 'a placeholder');
    fails(good.replace('- None.', '- <what is left>'), /placeholder/, 'a template token');
    fails(filled(doc({ long: 'File: src/long.js:6-10' })), /more than explain\.maxExcerptLines \(3\)/, 'an excerpt past the cap');
    fails(filled(doc({ long: 'File: src/long.js:1-2' })), /none of these lines changed in this run/, 'an excerpt outside the change');
    fails(good.replace('File: src/long.js:9-9', 'File: src/long.js:9-8'), /is empty/, 'an empty range');
    fails(filled(doc({ extra: 'File: .gitignore:1-1\n```\n```' })), /this run did not change \.gitignore/, 'an excerpt of a file the run did not touch');
    fails(good.replace('src/tax.js:1 and run', 'src/tax.js:7 and run'), /past the end of src\/tax\.js/, 'a reference past the end of its file');

    filled(doc({ long: 'File: src/long.js:1-2 (unchanged)', flag: 'pass.flag marks the check as passing; src/long.js line 9 changed too.' }));
    assert.deepStrictEqual(env.checkDoc(), { status: 0, problems: [] }, 'context marked unchanged is allowed');

    env.write(good.replace(/\n/g, '\r\n'));
    assert.deepStrictEqual(env.checkDoc(), { status: 0, problems: [] }, 'line endings alone are not drift');
  } finally {
    rmDir(env.parent);
  }
});

test('an edit to the walkthrough or to a file it excerpts after the gate makes close refuse until it is gated again', () => {
  const env = fixture();
  try {
    env.write(doc());
    env.tool('fill');
    assert.strictEqual(ledger(env.root, ['gate', env.runDir, 'explain']).status, 0);
    assert.strictEqual(ledger(env.root, ['gate', env.runDir, 'qa']).status, 0);
    const report = path.join(env.runDir, 'report.md');
    fs.writeFileSync(report, '# Report\n');
    const reportGate = ledger(env.root, ['gate', env.runDir, 'report', '--evidence', report]);
    assert.strictEqual(reportGate.status, 0, reportGate.stderr);

    fs.appendFileSync(env.file, '\nOne more note for the reader.\n');
    const docMoved = ledger(env.root, ['close', env.runDir]);
    assert.notStrictEqual(docMoved.status, 0, 'close refuses even with the report gated');
    assert.match(docMoved.stderr, /stale[\s\S]*changed since the explain gate .*walkthrough\.md/);
    const regated = ledger(env.root, ['gate', env.runDir, 'report', '--evidence', report]);
    assert.notStrictEqual(regated.status, 0, 'the report gate refuses a stale walkthrough too');
    assert.match(regated.stderr, /walkthrough/);
    assert.notStrictEqual(env.finish().status, 0);

    assert.strictEqual(ledger(env.root, ['gate', env.runDir, 'explain']).status, 0, 'gated again over the new text');
    fs.writeFileSync(path.join(env.wt, 'src', 'long.js'), LONG_CHANGED + '// moved\n');
    const codeMoved = ledger(env.root, ['close', env.runDir]);
    assert.notStrictEqual(codeMoved.status, 0);
    assert.match(codeMoved.stderr, /changed since the explain gate .*src\/long\.js/);

    fs.writeFileSync(path.join(env.wt, 'src', 'long.js'), LONG_CHANGED);
    assert.strictEqual(ledger(env.root, ['gate', env.runDir, 'explain']).status, 0);
    fs.writeFileSync(path.join(env.wt, 'pass.flag'), 'made again\n');
    const unexcerpted = ledger(env.root, ['close', env.runDir]);
    assert.notStrictEqual(unexcerpted.status, 0, 'a change to a file the walkthrough names but does not excerpt is a change too');
    assert.match(unexcerpted.stderr, /the code changed since the explain gate/);

    fs.writeFileSync(path.join(env.wt, 'pass.flag'), 'made\n');
    assert.strictEqual(ledger(env.root, ['gate', env.runDir, 'explain']).status, 0);
    assert.strictEqual(judge(env.root, env.runDir, 'APPROVE').status, 0);
    const reruled = ledger(env.root, ['close', env.runDir]);
    assert.notStrictEqual(reruled.status, 0);
    assert.match(reruled.stderr, /a judge ruled again .* after the explain gate/);
    const { readinessProblems } = require(path.join(SCRIPTS_DIR, 'publish.js'));
    assert.ok(readinessProblems(env.runDir).some((p) => /walkthrough the person asked for is not current/.test(p)), 'publish refuses it too');
  } finally {
    rmDir(env.parent);
  }
});

test('the walkthrough answer is the person\'s, given once at the start; no means no walkthrough is owed', () => {
  const env = fixture({ beginArgs: ['--explain', 'no', '--who', 'the person, in this session'] });
  try {
    assert.strictEqual(chain.first(env.runDir, 'explain').payload.mode, 'no');
    const again = ledger(env.root, ['explain', env.runDir, 'full', 'changed my mind']);
    assert.notStrictEqual(again.status, 0);
    assert.match(again.stderr, /asked once/);
    const gate = ledger(env.root, ['gate', env.runDir, 'explain']);
    assert.notStrictEqual(gate.status, 0, 'nothing is owed, so there is nothing to gate');
    assert.match(gate.stderr, /owes no walkthrough/);
    const done = env.finish();
    assert.strictEqual(done.status, 0, done.stdout + done.stderr);
    assert.match(fs.readFileSync(path.join(env.runDir, 'report.md'), 'utf8'), /^Walkthrough: not asked for$/m);
  } finally {
    rmDir(env.parent);
  }
});

test('the answer is refused once the contract is frozen, and needs who gave it', () => {
  const env = fixture({ explain: { default: 'no' } });
  try {
    const late = ledger(env.root, ['explain', env.runDir, 'no', 'the person']);
    assert.notStrictEqual(late.status, 0);
    assert.match(late.stderr, /contract is frozen/);
    assert.strictEqual(chain.ofKind(env.runDir, 'explain').length, 0);
  } finally {
    rmDir(env.parent);
  }
});

test('a walkthrough kept in the worktree must be ignored by git, and archive keeps one in the run dir', () => {
  const env = fixture({ explain: { default: 'short', path: 'docs/local/<TICKET>-how-it-works.md' } });
  try {
    const inTree = path.join(env.wt, 'docs', 'local', `${TICKET}-how-it-works.md`);
    fs.mkdirSync(path.dirname(inTree), { recursive: true });
    fs.writeFileSync(inTree, doc());
    assert.strictEqual(env.tool('fill').status, 0);
    const tracked = env.checkDoc();
    assert.strictEqual(tracked.status, 1);
    assert.ok(tracked.problems.some((p) => /not ignored by git/.test(p)), JSON.stringify(tracked.problems));
    fs.appendFileSync(path.join(env.wt, '.gitignore'), 'docs/local/\n');
    git(env.wt, ['add', '.gitignore']);
    git(env.wt, ['commit', '-qm', 'ignore local docs']);
    const ignored = env.checkDoc();
    assert.ok(!ignored.problems.some((p) => /not ignored by git/.test(p)), JSON.stringify(ignored.problems));
  } finally {
    rmDir(env.parent);
  }
});

test('archive moves the walkthrough with the run dir, so a restart keeps it', () => {
  const env = fixture();
  try {
    env.write(doc());
    const res = ledger(env.root, ['archive', env.runDir]);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.ok(fs.existsSync(path.join(`${env.runDir}._old_1`, 'walkthrough.md')));
  } finally {
    rmDir(env.parent);
  }
});

test('a run that is no longer quick owes the full form, and the short one fails its check', () => {
  const env = fixture();
  try {
    env.write(doc());
    env.tool('fill');
    assert.strictEqual(env.checkDoc().status, 0, 'the short form is enough while the run is quick');
    assert.strictEqual(env.quick('escalate', [env.runDir, 'the change reaches a second module after all']).status, 0);
    const full = env.checkDoc();
    assert.strictEqual(full.status, 1);
    for (const name of ['Where it lives', 'State and data', 'Why it is built this way', 'Tests']) {
      assert.ok(full.problems.some((p) => p.includes(`"## ${name}"`)), `the full form needs ${name}: ${JSON.stringify(full.problems)}`);
    }
  } finally {
    rmDir(env.parent);
  }
});

test('next sends a passed run to the walkthrough before the report, and to the report once it is gated', () => {
  const base = { gates: ['intake', 'survey', 'design', 'approach', 'validate', 'freeze', 'verify', 'qa'], skipped: [], criteria: [{ id: 'C1', result: 'PASS' }], verdict: 'APPROVE', verdictAfterLastCheck: true };
  const owed = decide({ ...base, explain: { required: 'full', gated: false, ok: false } });
  assert.strictEqual(owed.stage, 11);
  assert.deepStrictEqual(owed.read.map((f) => path.basename(f)), ['explain.md', '11-report-and-close.md']);
  assert.match(owed.why, /full walkthrough and it is not written and gated yet/);
  const stale = decide({ ...base, explain: { required: 'short', gated: true, stale: true, ok: false } });
  assert.match(stale.why, /short walkthrough and it is stale/);
  const done = decide({ ...base, explain: { required: 'full', gated: true, stale: false, ok: true } });
  assert.deepStrictEqual(done.read.map((f) => path.basename(f)), ['11-report-and-close.md']);
  assert.match(done.why, /report is not written/);
});

test('the walkthrough is gated only over a change a judge has passed', () => {
  const env = fixture({ verdict: 'BLOCK' });
  try {
    env.write(doc());
    env.tool('fill');
    assert.strictEqual(env.checkDoc().status, 0);
    const gate = ledger(env.root, ['gate', env.runDir, 'explain']);
    assert.notStrictEqual(gate.status, 0);
    assert.match(gate.stderr, /last verdict is not a pass/);
  } finally {
    rmDir(env.parent);
  }
});
