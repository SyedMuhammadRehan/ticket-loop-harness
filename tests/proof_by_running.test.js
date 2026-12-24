'use strict';
// A pass is worth what its test can catch. When no red run stands for a criterion's tests as they
// are now, `check` runs them on the base code and again with the change, in the same scratch copy:
// failing without it and passing with it is the proof, and nobody has to ask for it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { SCRIPTS_DIR, mkTmpDir, rmDir, runScript, ledger, judge } = require('./helpers.js');
const Q = require('./quick_helpers.js');
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));

const TAX_TEST = "process.exit(require('./src/tax.js')(1.234) === 1.23 ? 0 : 1);\n";
const VACUOUS = 'process.exit(0);\n';
const CONTRACT = '- [ ] C2 (analyzer): clean | run: node lint.js\n## Tokens\n- none\n## Out of scope\n- the offline banner\n';

function contracted({ requireTestFirst = true, files = {}, deps, more = '' } = {}) {
  const env = Q.setupRepo({
    profile: Q.profileOf({ verify: { test: 'node tests.js', analyze: 'node lint.js' }, requireTestFirst, ...(deps ? { deps } : {}) }),
    files: { 'tests.js': VACUOUS, 'lint.js': VACUOUS, ...files },
  });
  assert.strictEqual(env.begin().status, 0);
  fs.writeFileSync(path.join(env.runDir, 'ticket-brief.md'), Q.BRIEF);
  fs.writeFileSync(path.join(env.runDir, 'done.draft.md'), `# Done\n## Criteria\n- [ ] C1 (test): tax is rounded | run: node tests.js\n${more}${CONTRACT}`);
  const res = env.quick('contract', [env.runDir, '--files', 'src/**,tests.js']);
  assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  const write = (rel, text) => fs.writeFileSync(path.join(env.wt, rel), text);
  const all = () => ledger(env.root, ['check', env.runDir, '--all', '--cwd', env.wt]);
  const verified = () => JSON.parse(ledger(env.root, ['verify', env.runDir]).stdout).completeness;
  const c1 = () => verified().criteria.find((c) => c.id === 'C1');
  const reds = () => chain.ofKind(env.runDir, 'red');
  return { ...env, write, all, verified, c1, reds };
}

function each(fn, opts) {
  const env = contracted(opts);
  try {
    fn(env);
  } finally {
    rmDir(env.parent);
  }
}

test('check --all proves a test nobody ran before the code, and seals the run that proves it', () => {
  each((env) => {
    env.write('tests.js', TAX_TEST);
    env.write('src/tax.js', Q.FIX);
    const res = env.all();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /C1's test fails without the change and passes with it/);
    assert.strictEqual(env.c1().testFirst, 'proven');
    assert.deepStrictEqual(env.reds().map((r) => [r.payload.id, r.payload.atBase]), [['C1', true]]);
    assert.strictEqual(fs.readFileSync(path.join(env.wt, 'src', 'tax.js'), 'utf8'), Q.FIX, 'the worktree is not touched');
    env.all();
    assert.strictEqual(env.reds().length, 1, 'a proof that stands is not run again');
  });
});

test('a test edited after its red run is proven again by the next check', () => {
  each((env) => {
    env.write('tests.js', TAX_TEST);
    assert.strictEqual(ledger(env.root, ['red', env.runDir, 'C1', '--cwd', env.wt]).status, 0);
    env.write('src/tax.js', Q.FIX);
    env.write('tests.js', `${TAX_TEST}// one more case\n`);
    assert.strictEqual(env.all().status, 0);
    assert.strictEqual(env.c1().testFirst, 'proven');
  }, { requireTestFirst: false });
});

test('a test that passes without the change proves nothing: check says so, the run does not pass, and the report says why', () => {
  each((env) => {
    env.write('src/tax.js', Q.FIX);
    const checked = env.quick('check', [env.runDir, '--decision', 'none']);
    assert.strictEqual(checked.status, 0, checked.stdout + checked.stderr);
    assert.match(checked.stdout, /C1's test passes without the change/, 'the quick path shows it too');
    assert.strictEqual(env.reds().length, 0);
    assert.strictEqual(env.c1().passesOnBase, true);
    assert.strictEqual(judge(env.root, env.runDir, 'APPROVE').status, 0);
    env.quick('finish', [env.runDir, '--tokens', '9', '--ms', '9', '--summary', 'The tax line is rounded.']);
    assert.match(fs.readFileSync(path.join(env.runDir, 'report.md'), 'utf8'), /^Status: INCOMPLETE — C1's test passes without the change, so it does not catch it$/m);
  });
});

test('a failure the scratch copy itself causes is not taken for a proof', () => {
  each((env) => {
    env.write('local.txt', 'here');
    env.write('tests.js', "require('fs').readFileSync('local.txt');\nprocess.exit(0);\n");
    env.write('src/tax.js', Q.FIX);
    const res = env.all();
    assert.strictEqual(res.status, 0, 'the check itself passed');
    assert.match(res.stdout, /C1 is not proven: .*fails with the change in place too/);
    assert.strictEqual(env.reds().length, 0);
    assert.notStrictEqual(env.c1().testFirst, 'proven');
  }, { files: { '.gitignore': '.agents/ticket-runs/\nlocal.txt\n' } });
});

test('nothing extra runs where the profile does not ask for test-first and no red run was broken', () => {
  each((env) => {
    env.write('src/tax.js', Q.FIX);
    const res = env.all();
    assert.doesNotMatch(res.stdout, /without the change|not proven/);
    assert.strictEqual(env.reds().length, 0);
    assert.strictEqual(env.verified().criteria.find((c) => c.id === 'C1').passesOnBase, undefined);
  }, { requireTestFirst: false });
});

// Each run of the suite leaves a line here, wherever it ran.
function counted(text) {
  const log = path.join(require('node:os').tmpdir(), `tl-proof-runs-${process.pid}-${Math.random().toString(36).slice(2)}`);
  const runs = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').length : 0);
  return { text: `require('fs').appendFileSync(${JSON.stringify(log)}, '.');\n${text}`, runs, clear: () => fs.rmSync(log, { force: true }) };
}

test('criteria that share a command share its proof, on the quick path too, and an answer is not asked for twice on the same files', () => {
  const caught = counted(TAX_TEST);
  const missed = counted(VACUOUS);
  const more = '- [ ] C3 (test): and stays rounded | run: node tests.js\n';
  try {
    each((env) => {
      env.write('tests.js', caught.text);
      env.write('src/tax.js', Q.FIX);
      const res = env.quick('check', [env.runDir, '--decision', 'none']);
      assert.strictEqual(res.status, 0, res.stdout + res.stderr);
      assert.strictEqual(caught.runs(), 3, 'the suite, then once without the change and once with it');
      assert.deepStrictEqual(env.verified().criteria.filter((c) => c.testFirst).map((c) => c.testFirst), ['proven', 'proven']);
    }, { more });
    each((env) => {
      env.write('tests.js', missed.text);
      env.write('src/tax.js', Q.FIX);
      env.all();
      assert.strictEqual(missed.runs(), 3, 'two checks and one run without the change');
      const again = env.all();
      assert.strictEqual(missed.runs(), 5, 'the second time only the checks run');
      assert.match(again.stdout, /C1's test passes without the change/, 'and it is still said');
    }, { more });
  } finally {
    caught.clear();
    missed.clear();
  }
});

test('a change that moves a submodule can still be checked and proven', () => {
  each((env) => {
    const sub = path.join(env.wt, 'sub');
    fs.mkdirSync(sub);
    fs.writeFileSync(path.join(sub, 'a.txt'), 'a');
    for (const args of [['init', '-q'], ['add', '-A'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'a']]) {
      assert.strictEqual(spawnSync('git', ['-C', sub, ...args]).status, 0);
    }
    env.write('tests.js', TAX_TEST);
    env.write('src/tax.js', Q.FIX);
    const res = env.all();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.strictEqual(env.c1().testFirst, 'proven');
  });
});

test('the copied change is newer than anything built from the base, as a build that compares times needs', () => {
  each((env) => {
    env.write('tests.js', "const fs = require('fs');\nconst at = (f) => fs.statSync(f).mtimeMs;\n" +
      "if (!fs.existsSync('built.js') || at('src/tax.js') > at('built.js')) fs.copyFileSync('src/tax.js', 'built.js');\n" +
      "if (at('built.js') < Date.now() - 60000) fs.utimesSync('built.js', new Date(), new Date());\n" +
      "process.exit(require('./built.js')(1.234) === 1.23 ? 0 : 1);\n");
    env.write('src/tax.js', Q.FIX);
    const old = new Date('2020-01-01');
    fs.utimesSync(path.join(env.wt, 'src', 'tax.js'), old, old);
    assert.strictEqual(env.all().status, 0);
    assert.strictEqual(env.c1().testFirst, 'proven');
  }, { files: { '.gitignore': '.agents/ticket-runs/\nbuilt.js\n' } });
});

test("a change inside the linked dependency folder leaves the run's own files as they are", () => {
  each((env) => {
    fs.mkdirSync(path.join(env.wt, 'vendor'));
    env.write('vendor/round.js', 'module.exports = 1.23;\n');
    env.write('tests.js', "process.exit(require('./src/tax.js')(1.234) === require('./vendor/round.js') ? 0 : 1);\n");
    env.write('src/tax.js', Q.FIX);
    const res = env.all();
    assert.strictEqual(fs.readFileSync(path.join(env.wt, 'vendor', 'round.js'), 'utf8'), 'module.exports = 1.23;\n');
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.strictEqual(env.c1().testFirst, 'proven');
  }, { deps: { dir: 'vendor', lockfile: null } });
});

test('a test that only reads a fixture the change adds is not proven by its absence', () => {
  each((env) => {
    fs.mkdirSync(path.join(env.wt, 'fixtures'));
    env.write('fixtures/order.json', '{}');
    env.write('tests.js', "require('./fixtures/order.json');\nprocess.exit(0);\n");
    env.write('src/tax.js', Q.FIX);
    assert.match(env.all().stdout, /C1's test passes without the change/);
    assert.notStrictEqual(env.c1().testFirst, 'proven');
  });
});

test('a criterion that runs the whole suite is given the time the suite is given', () => {
  const { proofTimeout } = require(path.join(SCRIPTS_DIR, 'checks.js'));
  const { SUITE_TIMEOUT_MS } = require(path.join(SCRIPTS_DIR, 'regression.js'));
  each((env) => {
    assert.strictEqual(proofTimeout(env.runDir, 'node tests.js', 1000), SUITE_TIMEOUT_MS);
    assert.strictEqual(proofTimeout(env.runDir, 'node tests.js one', 1000), 1000);
  });
});

test('an expected value moved to match the code is proven by running, so the judge and the report are shown the edit', () => {
  each((env) => {
    const wrong = 'module.exports = (n) => Math.ceil(n * 100) / 100;\n';
    env.write('tests.js', TAX_TEST);
    assert.strictEqual(ledger(env.root, ['red', env.runDir, 'C1', '--cwd', env.wt]).status, 0);
    env.write('src/tax.js', wrong);
    env.write('tests.js', TAX_TEST.replace('1.23 ', '1.24 '));
    const checked = env.quick('check', [env.runDir, '--decision', 'none']);
    assert.strictEqual(checked.status, 0, checked.stdout + checked.stderr);
    assert.strictEqual(env.c1().testFirst, 'proven', 'running it cannot tell a wrong value from a right one');
    assert.strictEqual(env.c1().testEdited, true);

    const briefs = path.join(env.runDir, 'judge');
    const brief = fs.readFileSync(path.join(briefs, fs.readdirSync(briefs)[0]), 'utf8');
    const command = /C1's tests were edited after they were seen to fail[^\n]*`git (-C [^`]+)`/.exec(brief);
    assert.ok(command, 'the judge is told, and given the command that shows the edit');
    const shown = spawnSync('git', command[1].split(' '), { encoding: 'utf8' }).stdout;
    assert.match(shown, /-process\.exit.*1\.23[\s\S]*\+process\.exit.*1\.24/);

    assert.strictEqual(judge(env.root, env.runDir, 'APPROVE').status, 0);
    env.quick('finish', [env.runDir, '--tokens', '9', '--ms', '9', '--summary', 'The tax line is rounded.']);
    assert.match(fs.readFileSync(path.join(env.runDir, 'report.md'), 'utf8'), /^- C1's test was edited after it was seen to fail, then proven again by running it; read that edit$/m);
  });
});

test('a test left as it was is not called edited', () => {
  each((env) => {
    env.write('tests.js', TAX_TEST);
    assert.strictEqual(ledger(env.root, ['red', env.runDir, 'C1', '--cwd', env.wt]).status, 0);
    env.write('src/tax.js', Q.FIX);
    env.all();
    assert.strictEqual(env.c1().testFirst, 'proven');
    assert.strictEqual(env.c1().testEdited, undefined);
  });
});

test('a whole-suite criterion takes the proof of a narrower one, so a slow suite is not run again for it', () => {
  const suite = counted("if (require('fs').existsSync('./one.test.js')) require('./one.test.js');\n");
  try {
    for (const path_ of ['full', 'quick']) {
      each((env) => {
        env.write('one.test.js', TAX_TEST);
        env.write('src/tax.js', Q.FIX);
        const before = suite.runs();
        const res = path_ === 'full' ? env.all() : env.quick('check', [env.runDir, '--decision', 'none']);
        assert.strictEqual(res.status, 0, res.stdout + res.stderr);
        assert.strictEqual(suite.runs() - before, 1, `${path_}: the check's own run, or the suite's that it reuses`);
        assert.deepStrictEqual(env.verified().criteria.filter((c) => c.testFirst).map((c) => [c.id, c.testFirst]), [['C1', 'proven'], ['C3', 'proven']]);
        assert.strictEqual(env.reds().find((r) => r.payload.id === 'C1').payload.provedBy, 'C3', 'and the record says whose it was');
      }, { files: { 'tests.js': suite.text }, more: '- [ ] C3 (test): rounded to two places | run: node one.test.js\n' });
    }
  } finally {
    suite.clear();
  }
});

// Vite and Vitest resolve modules to the real path and look files up by the one they were started with.
test('the scratch copy is at its real path, whatever spelling the temp folder has', () => {
  const real = mkTmpDir('tl-proof-tmp');
  const link = `${real}-link`;
  fs.symlinkSync(real, link, 'junction');
  try {
    each((env) => {
      env.write('tests.js', "const here = process.cwd();\nif (require('fs').realpathSync.native(here) !== here && here.includes('tl-red-')) process.exit(1);\n" + TAX_TEST);
      env.write('src/tax.js', Q.FIX);
      const res = runScript(path.join(SCRIPTS_DIR, 'ledger.js'), ['check', env.runDir, '--all', '--cwd', env.wt], { cwd: env.root, env: { TEMP: link, TMP: link, TMPDIR: link } });
      assert.strictEqual(res.status, 0, res.stdout + res.stderr);
      assert.match(res.stdout, /C1's test fails without the change and passes with it/);
    });
  } finally {
    fs.rmSync(link, { force: true, recursive: true });
    rmDir(real);
  }
});

test('a proof that could not be made shows what failed in the scratch copy, on both paths', () => {
  const files = { '.gitignore': '.agents/ticket-runs/\nlocal.txt\n' };
  const text = "if (!require('fs').existsSync('local.txt')) { console.error('the local file is missing'); process.exit(1); }\n";
  for (const quick of [false, true]) {
    each((env) => {
      env.write('local.txt', 'here');
      env.write('tests.js', text);
      env.write('src/tax.js', Q.FIX);
      const res = quick ? env.quick('check', [env.runDir, '--decision', 'none']) : env.all();
      assert.strictEqual(res.status, 0, res.stdout + res.stderr);
      assert.match(res.stdout, /not proven[\s\S]*the local file is missing/);
    }, { files });
  }
});
