'use strict';
// A runtime criterion a command decides passes only on the files that run left behind: cleared
// before it runs, copied into the run dir and sealed with the check. A pass without them, however
// it was recorded, does not count.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { SCRIPTS_DIR, mkTmpDir, rmDir, runScript, ledger, judge, settleDispatches } = require('./helpers.js');
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));

const PROFILE = { explain: { default: 'no' }, requireTestFirst: false, requireWholeSuite: false, verify: { test: 'node tests.js', analyze: 'node lint.js' } };
// Writes shots/home.png unless shot.mode says to leave nothing or an empty file.
const SHOT =
  "const fs = require('fs');\n" +
  "const mode = fs.existsSync('shot.mode') ? fs.readFileSync('shot.mode', 'utf8').trim() : 'png';\n" +
  "fs.mkdirSync('shots', { recursive: true });\n" +
  "if (mode === 'png') fs.writeFileSync('shots/home.png', 'PNG-bytes');\n" +
  "if (mode === 'empty') fs.writeFileSync('shots/home.png', '');\n";
const draft = (c1 = '- [ ] C1 (runtime): the home screen renders | run: node shot.js | evidence: shots/*.png') =>
  `# Done\n## Criteria\n${c1}\n- [ ] C2 (analyzer): clean | run: node lint.js\n## Tokens\n- none\n## Out of scope\n- the offline banner\n`;

function git(root, args) {
  const res = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  assert.strictEqual(res.status, 0, res.stderr);
}

function repo(text = draft()) {
  const root = mkTmpDir('tl-evidence');
  git(root, ['init', '-q']);
  git(root, ['config', 'user.email', 't@t']);
  git(root, ['config', 'user.name', 't']);
  fs.mkdirSync(path.join(root, '.agents'), { recursive: true });
  fs.writeFileSync(path.join(root, '.agents', 'ticket-loop.config.json'), JSON.stringify(PROFILE));
  fs.writeFileSync(path.join(root, '.gitignore'), '.agents/ticket-runs/\nshots/\nshot.mode\n');
  fs.writeFileSync(path.join(root, 'shot.js'), SHOT);
  fs.writeFileSync(path.join(root, 'lint.js'), 'process.exit(0);\n');
  fs.writeFileSync(path.join(root, 'tests.js'), 'process.exit(0);\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'base']);
  const runDir = path.join(root, '.agents', 'ticket-runs', 'T-1');
  fs.mkdirSync(runDir, { recursive: true });
  assert.strictEqual(ledger(root, ['init', runDir]).status, 0);
  fs.writeFileSync(path.join(runDir, 'done.draft.md'), text);
  const validate = () => runScript(path.join(SCRIPTS_DIR, 'validate_done.js'), [runDir], { cwd: root });
  const freeze = () => {
    assert.strictEqual(validate().status, 0, validate().stdout + validate().stderr);
    assert.strictEqual(runScript(path.join(SCRIPTS_DIR, 'freeze_done.js'), [runDir], { cwd: root }).status, 0);
  };
  const mode = (m) => fs.writeFileSync(path.join(root, 'shot.mode'), m);
  const check = (id, result = 'PASS') => ledger(root, ['check', runDir, id, result, '--by', 'command', '--cwd', root]);
  return { root, runDir, validate, freeze, mode, check };
}

test('a runtime criterion run by a command must name its evidence, and only a runtime criterion may', () => {
  const cases = [
    ['- [ ] C1 (runtime): the home screen renders | run: node shot.js', /names the files that command leaves as proof/],
    ['- [ ] C1 (test): it renders | run: node tests.js | evidence: shots/*.png', /only a \(runtime\) criterion carries/],
    ['- [ ] C1 (runtime): the home screen renders | run: node shot.js | evidence: ../shots/*.png', /must be a path inside the worktree/],
  ];
  for (const [line, why] of cases) {
    const env = repo(draft(line));
    try {
      const res = env.validate();
      assert.notStrictEqual(res.status, 0, line);
      assert.match(res.stdout + res.stderr, why);
    } finally {
      rmDir(env.root);
    }
  }
  const ok = repo();
  try {
    assert.strictEqual(ok.validate().status, 0);
  } finally {
    rmDir(ok.root);
  }
});

test('a pass seals copies of the evidence in the run dir, and verify reports one changed after', () => {
  const env = repo();
  try {
    env.freeze();
    const res = env.check('C1');
    assert.strictEqual(res.status, 0, res.stderr);
    const sealed = chain.last(env.runDir, 'check').payload.evidence;
    assert.strictEqual(sealed.length, 1);
    assert.strictEqual(sealed[0].source, 'shots/home.png');
    assert.ok(sealed[0].file.startsWith(env.runDir.replace(/\\/g, '/')), sealed[0].file);
    assert.strictEqual(fs.readFileSync(sealed[0].file, 'utf8'), 'PNG-bytes');
    assert.strictEqual(JSON.parse(ledger(env.root, ['verify', env.runDir]).stdout).intact, true);
    fs.writeFileSync(sealed[0].file, 'another picture');
    const after = JSON.parse(ledger(env.root, ['verify', env.runDir]).stdout);
    assert.strictEqual(after.intact, false);
    assert.ok(after.problems.some((p) => /TAMPERED: .*home\.png/.test(p)), JSON.stringify(after.problems));
  } finally {
    rmDir(env.root);
  }
});

test('a leftover file is cleared before the run, so a command that leaves nothing cannot pass', () => {
  const env = repo();
  try {
    env.freeze();
    fs.mkdirSync(path.join(env.root, 'shots'));
    fs.writeFileSync(path.join(env.root, 'shots', 'home.png'), 'from an earlier run');
    env.mode('none');
    const res = env.check('C1');
    assert.notStrictEqual(res.status, 0);
    assert.match(res.stderr, /left no evidence/);
    assert.ok(!fs.existsSync(path.join(env.root, 'shots', 'home.png')), 'the leftover was cleared');
    assert.strictEqual(chain.ofKind(env.runDir, 'check').length, 0);
    assert.strictEqual(env.check('C1', 'FAIL').status, 0, 'a FAIL is what it was');
  } finally {
    rmDir(env.root);
  }
});

test('an empty evidence file is no evidence', () => {
  const env = repo();
  try {
    env.freeze();
    env.mode('empty');
    const res = env.check('C1');
    assert.notStrictEqual(res.status, 0);
    assert.match(res.stderr, /left no evidence/);
  } finally {
    rmDir(env.root);
  }
});

test('check --all records a criterion whose command left no evidence as a FAIL, and says why', () => {
  const env = repo();
  try {
    env.freeze();
    env.mode('none');
    const res = ledger(env.root, ['check', env.runDir, '--all', '--cwd', env.root]);
    assert.strictEqual(res.status, 1);
    assert.match(res.stdout, /check C1 FAIL/);
    assert.match(res.stdout, /left no evidence/);
    const c1 = chain.ofKind(env.runDir, 'check').find((r) => r.payload.id === 'C1').payload;
    assert.strictEqual(c1.result, 'FAIL');
    assert.match(c1.note, /left no evidence/);
  } finally {
    rmDir(env.root);
  }
});

test('a runtime pass with no evidence sealed does not count, however it was recorded; the real one does', () => {
  const env = repo();
  try {
    env.freeze();
    assert.strictEqual(env.check('C2').status, 0);
    chain.append(env.runDir, 'check', { id: 'C1', result: 'PASS', by: 'command', kind: 'runtime', note: null, command: 'node shot.js', exitCode: 0 });
    assert.strictEqual(ledger(env.root, ['decision', env.runDir, 'none']).status, 0);
    assert.strictEqual(judge(env.root, env.runDir, 'APPROVE').status, 0);
    settleDispatches(env.root, env.runDir);
    const forged = JSON.parse(ledger(env.root, ['verify', env.runDir]).stdout).completeness;
    assert.strictEqual(forged.criteria.find((c) => c.id === 'C1').evidence, 0);
    assert.strictEqual(forged.passed, false);

    assert.strictEqual(env.check('C1').status, 0);
    const real = JSON.parse(ledger(env.root, ['verify', env.runDir]).stdout).completeness;
    assert.strictEqual(real.criteria.find((c) => c.id === 'C1').evidence, 1);
    assert.strictEqual(real.passed, true);
  } finally {
    rmDir(env.root);
  }
});
