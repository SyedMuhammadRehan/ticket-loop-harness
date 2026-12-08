'use strict';
// `ledger.js next` sends a ticket with no run to stages/quick.md first, and walks an open quick
// run through its steps from the sealed chain. A full run, and a quick run after it is escalated,
// read the stage files.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { rmDir, ledger, judge, draftOf, mkRun, PASSES, FLIPS, SCRIPTS_DIR, RUNNABLE_CONFIG } = require('./helpers.js');
const { built } = require('./quick_helpers.js');

const STAGES_DIR = path.join(SCRIPTS_DIR, '..', 'stages');
const QUICK_MD = path.join(STAGES_DIR, 'quick.md');
const MAX_STAGE_LINES = 60;
const named = (files) => files.map((f) => path.basename(f));

function next(root, runDir, flags = []) {
  const res = ledger(root, ['next', runDir, '--json', ...flags]);
  assert.strictEqual(res.status, 0, res.stderr);
  return JSON.parse(res.stdout);
}

test('next names quick.md first for a ticket with no run, and only the stage files with --full or quick: false', () => {
  const small = mkRun(RUNNABLE_CONFIG);
  const off = mkRun({ ...RUNNABLE_CONFIG, quick: false });
  try {
    const state = next(small.root, small.runDir);
    assert.deepStrictEqual(named(state.read), ['quick.md', '00-preflight.md']);
    assert.match(state.why, /no run has been started; quick\.md decides whether this is a small ticket/);
    assert.match(ledger(small.root, ['next', small.runDir]).stdout, /read: .*quick\.md\nread: .*00-preflight\.md/);
    assert.deepStrictEqual(named(next(small.root, small.runDir, ['--full']).read), ['00-preflight.md']);
    assert.deepStrictEqual(named(next(off.root, off.runDir).read), ['00-preflight.md']);
  } finally {
    rmDir(small.root);
    rmDir(off.root);
  }
});

test('next names quick.md and the step for an open quick run', () => {
  const env = built({ draft: draftOf(FLIPS, PASSES), red: 'C1', edit: false });
  try {
    const at = (step) => {
      const state = next(env.root, env.runDir);
      assert.deepStrictEqual(named(state.read), ['quick.md'], `at ${step}`);
      assert.strictEqual(state.quickStep, step);
      assert.match(ledger(env.root, ['next', env.runDir]).stdout, new RegExp(`^quick step: ${step}$`, 'm'));
    };
    at('build');
    env.edit();
    env.edit('made\n', 'pass.flag');
    at('build');
    assert.strictEqual(env.check().status, 0);
    at('judge');
    assert.strictEqual(judge(env.root, env.runDir, 'BLOCK').status, 0);
    at('check');
    env.edit('made twice\n', 'pass.flag');
    assert.strictEqual(env.check(['--decision', 'none', '--tokens', '900', '--ms', '2100']).status, 0);
    at('judge');
    assert.strictEqual(judge(env.root, env.runDir, 'APPROVE').status, 0);
    at('finish');
  } finally {
    rmDir(env.parent);
  }
});

test('a quick run with no contract yet is at the contract step', () => {
  const { begun } = require('./quick_helpers.js');
  const env = begun();
  try {
    const state = next(env.root, env.runDir);
    assert.strictEqual(state.quickStep, 'contract');
    assert.deepStrictEqual(named(state.read), ['quick.md']);
  } finally {
    rmDir(env.parent);
  }
});

test('after escalate next names the stage files', () => {
  const env = built();
  try {
    assert.strictEqual(env.quick('escalate', [env.runDir, 'the fix needs a schema change']).status, 0);
    const state = next(env.root, env.runDir);
    assert.ok(!named(state.read).includes('quick.md'), named(state.read).join(', '));
    assert.strictEqual(state.quickStep, undefined);
    assert.doesNotMatch(ledger(env.root, ['next', env.runDir]).stdout, /quick step/);
  } finally {
    rmDir(env.parent);
  }
});

test('quick.md fits in 60 lines and every quick.js subcommand it names exists', () => {
  const text = fs.readFileSync(QUICK_MD, 'utf8');
  const lines = text.split('\n').length;
  assert.ok(lines <= MAX_STAGE_LINES, `quick.md is ${lines} lines; the budget is ${MAX_STAGE_LINES}`);
  const implemented = new Set([...fs.readFileSync(path.join(SCRIPTS_DIR, 'quick.js'), 'utf8').matchAll(/case '([a-z]+)':/g)].map((m) => m[1]));
  const cited = new Set([...text.matchAll(/quick\.js ([a-z]+)\b/g)].map((m) => m[1]));
  assert.deepStrictEqual([...cited].sort(), ['begin', 'check', 'contract', 'escalate', 'finish']);
  assert.ok(text.includes('**Summary:**'), 'handoff.js takes the pull request title from the brief\'s Summary line');
  for (const step of cited) assert.ok(implemented.has(step), `quick.md runs "quick.js ${step}", which quick.js does not implement`);
});

test('a quick run whose begin did not finish is sent back to begin', () => {
  const { setupRepo, BRANCH, WHY, git } = require('./quick_helpers.js');
  const env = setupRepo();
  try {
    git(env.root, ['worktree', 'add', '-q', env.wt, '-b', BRANCH, 'main']);
    for (const args of [['init', env.runDir, env.base], ['quick', env.runDir, WHY], ['skip', env.runDir, 'survey', `quick: ${WHY}`]]) {
      assert.strictEqual(ledger(env.root, args).status, 0);
    }
    const state = next(env.root, env.runDir);
    assert.strictEqual(state.quickStep, 'begin');
    assert.deepStrictEqual(named(state.read), ['quick.md']);
    assert.strictEqual(env.begin().status, 0);
    assert.strictEqual(next(env.root, env.runDir).quickStep, 'contract');
  } finally {
    rmDir(env.parent);
  }
});
