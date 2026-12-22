'use strict';
// A small ticket may take the quick path. "Small" is held by the ledger, at the verify gate and
// at close: a run sealed as quick may change only so many files and lines, no risk path and no
// lockfile, until it is escalated to a full run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpDir, rmDir, ledger, settleDispatches, freezeRun, judge, SCRIPTS_DIR, writeReport } = require('./helpers.js');
const { resolve } = require(path.join(SCRIPTS_DIR, 'load_config.js'));

function git(cwd, args) {
  const res = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
  assert.strictEqual(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
}

const PASSES = 'node -e "process.exit(0)"';
const DRAFT =
  `# Done\n## Criteria\n- [ ] C1 (test): the feature answers | run: ${PASSES}\n` +
  `- [ ] C2 (analyzer): clean | run: ${PASSES}\n## Tokens\n- none\n## Out of scope\n- the offline banner\n`;

// A repo on ticket/T-1 with a run frozen and its baseline sealed. `quick: null` leaves the run full.
function setup({ config = {}, quick = 'one-line rounding fix in one module' } = {}) {
  const root = mkTmpDir('tl-quick');
  git(root, ['init', '-q']);
  fs.mkdirSync(path.join(root, '.agents'), { recursive: true });
  fs.mkdirSync(path.join(root, 'src', 'auth'), { recursive: true });
  fs.writeFileSync(path.join(root, '.agents', 'ticket-loop.config.json'), JSON.stringify({ explain: { default: 'no' }, requireTestFirst: false, verify: { test: PASSES, analyze: PASSES }, commits: false, ...config }));
  fs.writeFileSync(path.join(root, '.gitignore'), '.agents/ticket-runs/\n');
  fs.writeFileSync(path.join(root, 'src', 'app.js'), 'const a = 1;\n');
  fs.writeFileSync(path.join(root, 'src', 'auth', 'session.js'), 'module.exports = 30;\n');
  fs.writeFileSync(path.join(root, 'package-lock.json'), '{}\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'base']);
  const base = git(root, ['rev-parse', 'HEAD']);
  git(root, ['checkout', '-q', '-b', 'ticket/T-1']);
  const runDir = path.join(root, '.agents', 'ticket-runs', 'T-1');
  fs.mkdirSync(runDir, { recursive: true });
  assert.strictEqual(ledger(root, ['init', runDir, base]).status, 0);
  if (quick) assert.strictEqual(ledger(root, ['quick', runDir, quick]).status, 0);
  freezeRun(root, runDir, DRAFT);
  assert.strictEqual(ledger(root, ['decision', runDir, 'none']).status, 0);
  assert.strictEqual(ledger(root, ['baseline', runDir, '--cwd', root]).status, 0);
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  const check = () => {
    for (const id of ['C1', 'C2']) assert.strictEqual(ledger(root, ['check', runDir, id, 'PASS', '--by', 'command', '--cwd', root]).status, 0);
    assert.strictEqual(ledger(root, ['suite', runDir, '--cwd', root]).status, 0);
  };
  const verifyGate = () => {
    check();
    return ledger(root, ['gate', runDir, 'verify']);
  };
  const close = () => {
    writeReport(root, runDir);
    const gate = ledger(root, ['gate', runDir, 'report', '--evidence', path.join(runDir, 'report.md')]);
    assert.strictEqual(gate.status, 0, gate.stderr);
    return ledger(root, ['close', runDir]);
  };
  return { root, runDir, write, verifyGate, close };
}

const lines = (n) => Array.from({ length: n }, (_, i) => `const v${i} = ${i};`).join('\n') + '\n';

test('a quick run past the file bound is refused at the verify gate and at close', () => {
  const env = setup();
  const roomy = setup({ config: { quick: { maxFiles: 7, maxLines: 200 } } });
  try {
    for (const e of [env, roomy]) for (let i = 0; i < 7; i++) e.write(`src/f${i}.js`, 'module.exports = 1;\n');
    const gate = env.verifyGate();
    assert.strictEqual(gate.status, 1);
    assert.match(gate.stderr, /7 files.*6/);
    assert.match(gate.stderr, /quick\.js escalate/);
    const closed = env.close();
    assert.notStrictEqual(closed.status, 0);
    assert.match(closed.stderr, /7 files.*6/);
    assert.strictEqual(roomy.verifyGate().status, 0, 'the bound comes from the profile');
  } finally {
    rmDir(env.root);
    rmDir(roomy.root);
  }
});

test('a quick run past the line bound is refused', () => {
  const env = setup();
  try {
    env.write('src/big.js', lines(201));
    const gate = env.verifyGate();
    assert.strictEqual(gate.status, 1);
    assert.match(gate.stderr, /201 lines.*200/);
  } finally {
    rmDir(env.root);
  }
});

test('a quick run that touches a risk path is refused even when cleared', () => {
  const env = setup({ config: { riskPaths: ['src/auth/**'] } });
  try {
    assert.strictEqual(ledger(env.root, ['clear', env.runDir, 'src/auth/**', 'the owner agreed to the timeout change']).status, 0);
    env.write('src/auth/session.js', 'module.exports = 60;\n');
    const gate = env.verifyGate();
    assert.strictEqual(gate.status, 1);
    assert.match(gate.stderr, /src\/auth\/session\.js/);
    assert.match(gate.stderr, /risk/);
  } finally {
    rmDir(env.root);
  }
});

test('a quick run that changes the lockfile is refused', () => {
  const env = setup({ config: { deps: { dir: 'node_modules', lockfile: 'package-lock.json' } } });
  try {
    env.write('package-lock.json', '{"lockfileVersion":3}\n');
    const gate = env.verifyGate();
    assert.strictEqual(gate.status, 1);
    assert.match(gate.stderr, /package-lock\.json/);
  } finally {
    rmDir(env.root);
  }
});

test('new untracked files count, and a binary file counts as one file and no lines', () => {
  const env = setup({ config: { quick: { maxFiles: 2, maxLines: 5 } } });
  try {
    env.write('src/new.js', lines(5));
    env.write('src/logo.bin', Buffer.from([0, 1, 2, 0, 255, 0, 7]));
    assert.strictEqual(env.verifyGate().status, 0, 'two files, five lines');
    env.write('src/third.js', 'module.exports = 1;\n');
    const gate = env.verifyGate();
    assert.strictEqual(gate.status, 1, 'the untracked third file is counted');
    assert.match(gate.stderr, /3 files.*2/);
  } finally {
    rmDir(env.root);
  }
});

test('a quick run whose worktree cannot be found is refused', () => {
  const env = setup();
  try {
    env.write('src/app.js', 'const a = 2;\n');
    assert.strictEqual(env.verifyGate().status, 0);
    git(env.root, ['checkout', '-q', '--detach']);
    const closed = env.close();
    assert.notStrictEqual(closed.status, 0);
    assert.match(closed.stderr, /worktree/);
  } finally {
    rmDir(env.root);
  }
});

test('after escalate the bounds no longer apply, and close refuses until a judge rules again', () => {
  const env = setup();
  try {
    env.write('src/app.js', 'const a = 2;\n');
    assert.strictEqual(env.verifyGate().status, 0);
    assert.strictEqual(judge(env.root, env.runDir).status, 0);
    settleDispatches(env.root, env.runDir);
    for (let i = 0; i < 7; i++) env.write(`src/f${i}.js`, 'module.exports = 1;\n');
    assert.notStrictEqual(ledger(env.root, ['escalate', env.runDir]).status, 0, 'escalating needs a reason');
    assert.strictEqual(ledger(env.root, ['escalate', env.runDir, 'the fix needed seven more modules']).status, 0);
    const early = env.close();
    assert.notStrictEqual(early.status, 0);
    assert.match(early.stderr, /escalated after its last verdict/);
    assert.strictEqual(env.verifyGate().status, 0, 'no bound holds an escalated run');
    assert.strictEqual(judge(env.root, env.runDir).status, 0);
    settleDispatches(env.root, env.runDir);
    writeReport(env.root, env.runDir);
    const closed = ledger(env.root, ['close', env.runDir]);
    assert.strictEqual(closed.status, 0, closed.stderr);
  } finally {
    rmDir(env.root);
  }
});

test('a run that is not quick is held to no bound', () => {
  const env = setup({ quick: null });
  try {
    for (let i = 0; i < 20; i++) env.write(`src/f${i}.js`, lines(30));
    assert.strictEqual(env.verifyGate().status, 0);
    assert.notStrictEqual(ledger(env.root, ['escalate', env.runDir, 'nothing to escalate']).status, 0, 'only a quick run escalates');
    assert.strictEqual('quick' in JSON.parse(ledger(env.root, ['verify', env.runDir]).stdout).completeness, false);
  } finally {
    rmDir(env.root);
  }
});

test('quick cannot be declared after the freeze, and verify says whether a run is quick', () => {
  const env = setup({ quick: null });
  const fresh = setup();
  try {
    const late = ledger(env.root, ['quick', env.runDir, 'declared after the contract froze']);
    assert.notStrictEqual(late.status, 0);
    assert.match(late.stderr, /freeze/);
    const done = JSON.parse(ledger(fresh.root, ['verify', fresh.runDir]).stdout).completeness;
    assert.strictEqual(done.quick, true);
    assert.strictEqual(done.quickEnded, null);
  } finally {
    rmDir(env.root);
    rmDir(fresh.root);
  }
});

test('a quick record with no reason is refused, and a run is sealed as quick once', () => {
  const root = mkTmpDir('tl-quick-why');
  try {
    git(root, ['init', '-q']);
    fs.mkdirSync(path.join(root, '.agents'), { recursive: true });
    fs.writeFileSync(path.join(root, '.agents', 'ticket-loop.config.json'), JSON.stringify({ explain: { default: 'no' }, requireTestFirst: false, verify: { test: PASSES } }));
    fs.writeFileSync(path.join(root, 'a.js'), '1;\n');
    git(root, ['add', '-A']);
    git(root, ['commit', '-qm', 'base']);
    const runDir = path.join(root, '.agents', 'ticket-runs', 'T-1');
    fs.mkdirSync(runDir, { recursive: true });
    assert.strictEqual(ledger(root, ['init', runDir, git(root, ['rev-parse', 'HEAD'])]).status, 0);
    assert.notStrictEqual(ledger(root, ['quick', runDir]).status, 0);
    assert.notStrictEqual(ledger(root, ['quick', runDir, '   ']).status, 0);
    assert.strictEqual(ledger(root, ['quick', runDir, 'a one-line fix']).status, 0);
    const again = ledger(root, ['quick', runDir, 'a second declaration']);
    assert.notStrictEqual(again.status, 0);
    assert.match(again.stderr, /already sealed as quick/);
  } finally {
    rmDir(root);
  }
});

test('quick.maxFiles and quick.maxLines must be whole numbers of one or more', () => {
  const bad = mkTmpDir('tl-quick-cfg');
  const off = mkTmpDir('tl-quick-off');
  try {
    for (const [dir, quick] of [[bad, { maxFiles: 0, maxLines: 'many' }], [off, false]]) {
      fs.mkdirSync(path.join(dir, '.git'));
      fs.mkdirSync(path.join(dir, '.agents'));
      fs.writeFileSync(path.join(dir, '.agents', 'ticket-loop.config.json'), JSON.stringify({ explain: { default: 'no' }, requireTestFirst: false, verify: { test: 'x' }, quick }));
    }
    const cfg = resolve(bad);
    assert.deepStrictEqual(cfg.quick, { maxFiles: 6, maxLines: 200 });
    assert.strictEqual(cfg._meta.warnings.filter((w) => /quick\.max/.test(w)).length, 2);
    assert.strictEqual(resolve(off).quick, false);
  } finally {
    rmDir(bad);
    rmDir(off);
  }
});

test('a risk path or lockfile whose name git would quote is still seen', () => {
  const env = setup({ config: { riskPaths: ['src/auth/**'] } });
  try {
    env.write('src/auth/cl\u00e9 x.js', 'module.exports = 60;\n');
    const gate = env.verifyGate();
    assert.strictEqual(gate.status, 1, gate.stdout + gate.stderr);
    assert.match(gate.stderr, /src\/auth\/cl\u00e9/);
    assert.match(gate.stderr, /risk/);
  } finally {
    rmDir(env.root);
  }
});
