'use strict';
// Mid-run, a stop re-verifies only what changed since the gate last passed. On a real run the gate
// re-tested the ticket's whole 75-file change at every turn end: 35 minutes, most of it on files
// untouched since the previous green stop. The ledger's checks at verify still cover the final tree.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { HOOKS_DIR, mkTmpDir, rmDir, runScript, ledger } = require('./helpers.js');

const GATE = path.join(HOOKS_DIR, 'stop_gate.js');

function git(cwd, args) {
  const res = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
  assert.strictEqual(res.status, 0, res.stderr);
  return res.stdout.trim();
}

// A repo whose test command logs every target it was handed to ../ran.log, outside the tree, and
// fails when a target's source says "broken". A run is open with its worktree on ticket/T-1.
function setup(stopGate) {
  const base = mkTmpDir('tl-sginc');
  const main = path.join(base, 'main');
  fs.mkdirSync(path.join(main, 'src'), { recursive: true });
  fs.mkdirSync(path.join(main, 'test'), { recursive: true });
  spawnSync('git', ['init', '-q', '-b', 'main', main]);
  const runner =
    "const fs=require('fs'),path=require('path');const t=process.argv.slice(2);" +
    "fs.appendFileSync(path.join('..','ran.log'),(t.join(' ')||'FULL')+'\\n');" +
    "const srcs=t.length?t.map(x=>x.replace(/^test/,'src').replace(/_test\\.py$/,'.py')):fs.readdirSync('src').map(f=>'src/'+f);" +
    "process.exit(srcs.some(s=>fs.existsSync(s)&&fs.readFileSync(s,'utf8').includes('broken'))?1:0);";
  fs.writeFileSync(path.join(main, 'run.js'), runner);
  for (const name of ['a', 'b']) {
    fs.writeFileSync(path.join(main, 'src', `${name}.py`), `${name} = 1\n`);
    fs.writeFileSync(path.join(main, 'test', `${name}_test.py`), `# test ${name}\n`);
  }
  fs.mkdirSync(path.join(main, '.agents'));
  fs.writeFileSync(path.join(main, '.gitignore'), '.agents/ticket-runs/\n.claude/hooks/state/\n');
  fs.writeFileSync(
    path.join(main, '.agents', 'ticket-loop.config.json'),
    JSON.stringify({
      verify: { test: 'node run.js' },
      hooks: { stopGate: { extensions: ['.py'], baseRef: 'main', worktrees: 'run', testDir: 'test', testSuffix: '_test.py', testCommand: 'node run.js {targets}', ...stopGate } },
    })
  );
  git(main, ['add', '-A']);
  git(main, ['commit', '-qm', 'init']);
  const runDir = path.join(main, '.agents', 'ticket-runs', 'T-1');
  fs.mkdirSync(runDir, { recursive: true });
  assert.strictEqual(ledger(main, ['init', runDir]).status, 0);
  const wt = path.join(base, 'wt-T-1');
  git(main, ['worktree', 'add', '-q', wt, '-b', 'ticket/T-1']);
  const ran = () => (fs.existsSync(path.join(base, 'ran.log')) ? fs.readFileSync(path.join(base, 'ran.log'), 'utf8').trim().split('\n') : []);
  // Each stop runs git and the test command; three in a row outlast the default limit on a busy machine.
  const stop = () => runScript(GATE, [], { cwd: main, input: JSON.stringify({ session_id: 's1' }), timeoutMs: 120000 });
  const write = (rel, text) => fs.writeFileSync(path.join(wt, rel), text);
  return { base, main, wt, runDir, ran, stop, write, done: () => { spawnSync('git', ['-C', main, 'worktree', 'remove', '--force', wt]); rmDir(base); } };
}

test('a stop re-runs nothing when no file changed since the last green pass', () => {
  const env = setup({ mode: 'targeted' });
  try {
    env.write('src/a.py', 'a = 2\n');
    assert.strictEqual(env.stop().status, 0);
    assert.deepStrictEqual(env.ran(), ['test/a_test.py']);
    const again = env.stop();
    assert.strictEqual(again.status, 0, again.stderr);
    assert.deepStrictEqual(env.ran(), ['test/a_test.py'], 'nothing changed, so nothing ran again');
    assert.match(again.stderr, /unchanged since the last green pass/);
  } finally {
    env.done();
  }
});

test('a stop tests only the files that changed since the last green pass', () => {
  const env = setup({ mode: 'targeted' });
  try {
    env.write('src/a.py', 'a = 2\n');
    env.write('src/b.py', 'b = 2\n');
    assert.strictEqual(env.stop().status, 0);
    assert.deepStrictEqual(env.ran(), ['test/a_test.py test/b_test.py']);
    env.write('src/b.py', 'b = 3\n');
    assert.strictEqual(env.stop().status, 0);
    assert.deepStrictEqual(env.ran().slice(1), ['test/b_test.py'], 'a is as it was when it passed');
  } finally {
    env.done();
  }
});

// A test can read a fixture, a config or an asset the source filter does not list. When such a
// file changes, the narrowed set cannot say which tests it affects, so the whole change runs.
test('a change outside the source files tests the whole change again, as before', () => {
  const env = setup({ mode: 'targeted' });
  try {
    env.write('src/a.py', 'a = 2\n');
    env.write('src/b.py', 'b = 2\n');
    assert.strictEqual(env.stop().status, 0);
    env.write('fixture.json', '{"rows": 3}\n');
    assert.strictEqual(env.stop().status, 0);
    assert.deepStrictEqual(env.ran(), ['test/a_test.py test/b_test.py', 'test/a_test.py test/b_test.py']);
    assert.strictEqual(env.stop().status, 0);
    assert.strictEqual(env.ran().length, 2, 'and once that passes, an unchanged tree is not re-run');
  } finally {
    env.done();
  }
});

test('a red stop records nothing, so the next stop tests the same files again', () => {
  const env = setup({ mode: 'targeted' });
  try {
    env.write('src/a.py', 'a = "broken"\n');
    assert.strictEqual(env.stop().status, 2);
    assert.strictEqual(env.stop().status, 2, 'still red: a failing file is never remembered as passed');
    assert.deepStrictEqual(env.ran(), ['test/a_test.py', 'test/a_test.py']);
    env.write('src/a.py', 'a = 4\n');
    assert.strictEqual(env.stop().status, 0);
  } finally {
    env.done();
  }
});

test('full mode skips only a tree identical to the one that passed, and runs whole otherwise', () => {
  const env = setup({ mode: 'full' });
  try {
    env.write('src/a.py', 'a = 2\n');
    assert.strictEqual(env.stop().status, 0);
    assert.strictEqual(env.stop().status, 0);
    assert.deepStrictEqual(env.ran(), ['FULL']);
    env.write('src/b.py', 'b = "broken"\n');
    assert.strictEqual(env.stop().status, 2, 'any change runs the whole suite, which sees b');
    assert.deepStrictEqual(env.ran(), ['FULL', 'FULL']);
  } finally {
    env.done();
  }
});

test('incremental: false tests the whole change at every stop, as before', () => {
  const env = setup({ mode: 'targeted', incremental: false });
  try {
    env.write('src/a.py', 'a = 2\n');
    assert.strictEqual(env.stop().status, 0);
    assert.strictEqual(env.stop().status, 0);
    assert.deepStrictEqual(env.ran(), ['test/a_test.py', 'test/a_test.py']);
  } finally {
    env.done();
  }
});

test('the record of what passed lives in the run and cannot be written by the session', () => {
  const env = setup({ mode: 'targeted' });
  try {
    env.write('src/a.py', 'a = 2\n');
    assert.strictEqual(env.stop().status, 0);
    const record = path.join(env.runDir, 'stop-greens.json');
    assert.ok(fs.existsSync(record), 'the gate keeps its memory in the run directory');
    const res = runScript(path.join(HOOKS_DIR, 'freeze_guard.js'), [], {
      input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: record }, cwd: env.main }),
      cwd: env.main,
    });
    assert.strictEqual(res.status, 2, 'a planted "already passed" would skip real tests');
  } finally {
    env.done();
  }
});
