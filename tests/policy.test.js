'use strict';
// The invariant under test: an org policy is a floor no profile can lower. It adds risk paths the
// hooks then fence, caps QA's focused read, forces the matching-test rule and the commit trailer,
// stops preflight on a model it does not allow, reports a dispatch on one, and is sealed when a
// run starts so it cannot be relaxed mid-run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { SCRIPTS_DIR, HOOKS_DIR, mkRun, mkTmpDir, rmDir, runScript, settleDispatches, JUDGE_TASK } = require('./helpers.js');

const LOAD_CONFIG = path.join(SCRIPTS_DIR, 'load_config.js');
const LEDGER = path.join(SCRIPTS_DIR, 'ledger.js');
const GUARD = path.join(HOOKS_DIR, 'freeze_guard.js');

const ORG = {
  riskPaths: ['**/payments/**'],
  allowedModels: { qa: ['inherit', 'opus'] },
  qaScope: { maxSmallDiffLines: 20 },
  requireMatchingTest: true,
  attribution: { commitTrailer: 'Assisted-by: ticket-loop' },
};

function withPolicy(t, policy) {
  const dir = mkTmpDir('tl-policy');
  t.after(() => rmDir(dir));
  const file = path.join(dir, 'policy.json');
  fs.writeFileSync(file, typeof policy === 'string' ? policy : JSON.stringify(policy));
  return { file, env: { TICKET_LOOP_POLICY: file } };
}

const PROFILE = {
  verify: { test: 'x' },
  riskPaths: ['pubspec.yaml'],
  qaScope: { smallDiffLines: 200 },
  models: { qa: 'haiku' },
  hooks: { stopGate: { extensions: ['.py'], mode: 'full', requireMatchingTest: false } },
};

test('the org floor is applied to the profile and a disallowed model stops preflight', (t) => {
  const { env } = withPolicy(t, ORG);
  const { root } = mkRun(PROFILE);
  t.after(() => rmDir(root));
  const cfg = JSON.parse(runScript(LOAD_CONFIG, [], { cwd: root, env }).stdout);
  assert.deepStrictEqual(cfg.riskPaths, ['pubspec.yaml', '**/payments/**']);
  assert.strictEqual(cfg.qaScope.smallDiffLines, 20);
  assert.strictEqual(cfg.hooks.stopGate.requireMatchingTest, true);
  assert.strictEqual(cfg.attribution.commitTrailer, 'Assisted-by: ticket-loop');
  assert.strictEqual(cfg.models.qa, 'haiku', 'a violation is reported, never silently repaired');
  assert.ok(cfg._meta.warnings.some((w) => /^POLICY: models\.qa is "haiku" but the org policy allows only inherit, opus/.test(w)), cfg._meta.warnings.join('\n'));
  assert.ok(cfg._meta.policy && cfg._meta.policy.sha256, 'the policy in force is named');
});

test('an unreadable policy is a violation, not the absence of one', (t) => {
  const { env } = withPolicy(t, '{ not json');
  const { root, runDir } = mkRun({ verify: { test: 'x' } });
  t.after(() => rmDir(root));
  const cfg = JSON.parse(runScript(LOAD_CONFIG, [], { cwd: root, env }).stdout);
  assert.ok(cfg._meta.warnings.some((w) => /^POLICY: the org policy at .* could not be read/.test(w)), cfg._meta.warnings.join('\n'));
  const init = runScript(LEDGER, ['init', runDir, 'abc'], { cwd: root, env });
  assert.strictEqual(init.status, 1, 'no run starts under a policy nobody can read');
  assert.match(init.stderr, /could not be read/);
});

test('a risk path only the org policy names is fenced by the hooks during a run', (t) => {
  const { env } = withPolicy(t, ORG);
  const { root, runDir } = mkRun(PROFILE);
  t.after(() => rmDir(root));
  fs.writeFileSync(path.join(runDir, 'budget.json'), '{}');
  const res = runScript(GUARD, [], { cwd: root, env, input: JSON.stringify({ cwd: root, tool_input: { file_path: 'src/payments/charge.py' } }) });
  assert.strictEqual(res.status, 2, res.stderr);
  assert.match(res.stderr, /risk-tier path/);
  const without = runScript(GUARD, [], { cwd: root, input: JSON.stringify({ cwd: root, tool_input: { file_path: 'src/payments/charge.py' } }) });
  assert.strictEqual(without.status, 0, 'the profile alone does not fence it');
});

test('a dispatch on a model the org policy does not allow is reported by verify', (t) => {
  const { env } = withPolicy(t, ORG);
  const { root, runDir } = mkRun({ verify: { test: 'x' } });
  t.after(() => rmDir(root));
  const ledger = (args) => runScript(LEDGER, args, { cwd: root, env });
  assert.strictEqual(ledger(['init', runDir, 'abc']).status, 0);
  ledger(['dispatch', runDir, 'qa: contract [full]']);
  ledger(['dispatch', runDir, 'qa: contract [full]', '--source', 'hook', ...JUDGE_TASK, '--model', 'haiku']);
  settleDispatches(root, runDir, env);
  const report = JSON.parse(ledger(['verify', runDir]).stdout);
  assert.ok(report.problems.some((p) => /\(qa\) ran on haiku but the org policy allows only inherit, opus/.test(p)), report.problems.join('\n'));
});

test('the policy is sealed when a run starts, so relaxing it mid-run is TAMPERED', (t) => {
  const { file, env } = withPolicy(t, ORG);
  const { root, runDir } = mkRun({ verify: { test: 'x' } });
  t.after(() => rmDir(root));
  const ledger = (args) => runScript(LEDGER, args, { cwd: root, env });
  assert.strictEqual(ledger(['init', runDir, 'abc']).status, 0);
  fs.writeFileSync(file, JSON.stringify({ ...ORG, allowedModels: {} }));
  const report = JSON.parse(ledger(['verify', runDir]).stdout);
  assert.ok(report.problems.some((p) => p.includes('TAMPERED') && p.includes('policy.json')), report.problems.join('\n'));
});

test('without a policy nothing changes', (t) => {
  const { root } = mkRun(PROFILE);
  t.after(() => rmDir(root));
  const cfg = JSON.parse(runScript(LOAD_CONFIG, [], { cwd: root }).stdout);
  assert.deepStrictEqual(cfg.riskPaths, ['pubspec.yaml']);
  assert.strictEqual(cfg.qaScope.smallDiffLines, 200);
  assert.strictEqual(cfg._meta.policy, null);
  assert.ok(!cfg._meta.warnings.some((w) => w.startsWith('POLICY')));
});

test('the org policy caps the token ceiling and a profile may only set a lower one', (t) => {
  const { env } = withPolicy(t, { dispatchPolicy: { maxRunTokens: 400000 } });
  const loose = mkRun({ verify: { test: 'x' } });
  const tight = mkRun({ verify: { test: 'x' }, dispatchPolicy: { maxRunTokens: 250000 } });
  const greedy = mkRun({ verify: { test: 'x' }, dispatchPolicy: { maxRunTokens: 800000 } });
  t.after(() => {
    rmDir(loose.root);
    rmDir(tight.root);
    rmDir(greedy.root);
  });
  assert.strictEqual(JSON.parse(runScript(LOAD_CONFIG, [], { cwd: greedy.root, env }).stdout).dispatchPolicy.maxRunTokens, 400000, 'a profile ceiling above the org cap is cut to it');
  assert.strictEqual(JSON.parse(runScript(LOAD_CONFIG, [], { cwd: loose.root, env }).stdout).dispatchPolicy.maxRunTokens, 400000);
  assert.strictEqual(JSON.parse(runScript(LOAD_CONFIG, [], { cwd: tight.root, env }).stdout).dispatchPolicy.maxRunTokens, 250000);
});

// The run is governed by the policy file sealed at init. Pointing the environment at another
// file, or at none, would otherwise lift the floor for every command after it.
test('a run under a sealed policy refuses a policy path changed mid-run, naming both', (t) => {
  const { file, env } = withPolicy(t, { dispatchPolicy: { maxRunTokens: 1000 }, publish: { allowed: [] } });
  const { root, runDir } = mkRun({ verify: { test: 'x' }, publish: { allowed: ['push'] } });
  t.after(() => rmDir(root));
  const ledger = (args, e = env) => runScript(LEDGER, args, { cwd: root, env: e });
  assert.strictEqual(ledger(['init', runDir, 'abc']).status, 0);
  assert.strictEqual(JSON.parse(ledger(['status', runDir]).stdout).maxRunTokens, 1000);

  const elsewhere = { TICKET_LOOP_POLICY: path.join(path.dirname(file), 'missing.json') };
  for (const args of [['status', runDir], ['dispatch', runDir, 'implementer: C1'], ['consent', runDir, '--push', 'yes', 'asked'], ['verify', runDir]]) {
    const res = ledger(args, elsewhere);
    assert.strictEqual(res.status, 1, `${args[0]} must refuse: ${res.stdout}`);
    assert.ok(res.stderr.includes(file) && res.stderr.includes('missing.json'), res.stderr);
  }
  assert.strictEqual(JSON.parse(ledger(['status', runDir]).stdout).dispatches, 0, 'nothing was recorded under the other path');
});

test('a sealed policy deleted mid-run is reported as TAMPERED', (t) => {
  const { file, env } = withPolicy(t, ORG);
  const { root, runDir } = mkRun({ verify: { test: 'x' } });
  t.after(() => rmDir(root));
  assert.strictEqual(runScript(LEDGER, ['init', runDir, 'abc'], { cwd: root, env }).status, 0);
  fs.rmSync(file);
  const res = runScript(LEDGER, ['verify', runDir], { cwd: root, env });
  assert.strictEqual(res.status, 4, res.stdout);
  const problems = JSON.parse(res.stdout).problems;
  assert.ok(problems.some((p) => p.startsWith('TAMPERED') && p.includes('policy.json') && p.includes('missing')), problems.join('\n'));
});

test('the org policy forces tests-first on, and a profile cannot turn it off', () => {
  const policy = require(path.join(SCRIPTS_DIR, 'policy.js'));
  const { cfg, applied } = policy.applyPolicy({ requireTestFirst: false }, { policy: { requireTestFirst: true } });
  assert.strictEqual(cfg.requireTestFirst, true);
  assert.ok(applied.includes('requireTestFirst forced on'), JSON.stringify(applied));
  assert.strictEqual(policy.applyPolicy({}, null).cfg.requireTestFirst, undefined, 'with no policy the profile decides');
});

test('the org policy keeps the whole-suite check on, and a profile cannot turn it off', () => {
  const policy = require(path.join(SCRIPTS_DIR, 'policy.js'));
  const { cfg, applied } = policy.applyPolicy({ requireWholeSuite: false }, { policy: { requireWholeSuite: true } });
  assert.strictEqual(cfg.requireWholeSuite, true);
  assert.ok(applied.includes('requireWholeSuite forced on'), JSON.stringify(applied));
  assert.strictEqual(policy.applyPolicy({ requireWholeSuite: false }, null).cfg.requireWholeSuite, false, 'with no policy the profile decides');
});

test('the org policy cuts what a repo may publish down to its own list', () => {
  const policy = require(path.join(SCRIPTS_DIR, 'policy.js'));
  const org = { policy: { publish: { allowed: ['push'] } } };
  const cut = policy.applyPolicy({ publish: { allowed: ['push', 'pr', 'ticket'] } }, org);
  assert.deepStrictEqual(cut.cfg.publish.allowed, ['push']);
  assert.ok(cut.applied.some((a) => /publish\.allowed cut to \[push\]/.test(a)), JSON.stringify(cut.applied));
  assert.deepStrictEqual(policy.applyPolicy({}, org).cfg.publish.allowed, [], 'a repo that asks for nothing gets nothing');
  assert.deepStrictEqual(policy.applyPolicy({ publish: { allowed: ['pr'] } }, { policy: {} }).cfg.publish.allowed, ['pr'], 'a policy silent on publishing cuts nothing');
});
