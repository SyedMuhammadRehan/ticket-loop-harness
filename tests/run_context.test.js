'use strict';
// A run's main session re-sends its whole history on every call, so the cost of a long run grows
// with the square of its length. CON-1454 ran three plan parts in one session: 251 calls at
// 365,000 tokens each, 92 million in all. Past maxRunContext the session hands the run off with
// `ledger.js pause` and a new session resumes it from its files.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { HOOKS_DIR, SCRIPTS_DIR, runScript, mkRun, rmDir, ledger, freezeRun, JUDGE_TASK, findingsFor } = require('./helpers.js');
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));
const { resolve } = require(path.join(SCRIPTS_DIR, 'load_config.js'));

const GUARD = path.join(HOOKS_DIR, 'freeze_guard.js');
const DISPATCH = path.join(HOOKS_DIR, 'dispatch_guard.js');

function sessionLog(dir, context) {
  const file = path.join(dir, `session-${context}.jsonl`);
  const call = (id, ctx, sidechain) =>
    JSON.stringify({ type: 'assistant', isSidechain: sidechain, message: { id, usage: { input_tokens: 3, cache_read_input_tokens: ctx - 3, cache_creation_input_tokens: 0 } } });
  fs.writeFileSync(file, [call('m1', 90000, false), call('m2', context, false), call('a1', 5000, true)].join('\n'));
  return file;
}

function activeRun(config = {}) {
  const made = mkRun({ verify: { test: 'node -e "process.exit(0)"' }, ...config });
  assert.strictEqual(ledger(made.root, ['init', made.runDir, 'abc']).status, 0);
  fs.mkdirSync(path.join(made.root, 'src'), { recursive: true });
  return made;
}

const hook = (script, root, toolName, toolInput, transcript, extra = {}) =>
  runScript(script, [], {
    input: JSON.stringify({ tool_name: toolName, tool_input: toolInput, cwd: root, session_id: 's1', transcript_path: transcript, ...extra }),
    cwd: root,
  });

test('past maxRunContext the main session may not edit, run commands or dispatch, and is told to pause', () => {
  const { root, runDir } = activeRun();
  try {
    const log = sessionLog(root, 300000);
    const edit = hook(GUARD, root, 'Edit', { file_path: path.join(root, 'src', 'a.js'), old_string: 'a', new_string: 'b' }, log);
    assert.strictEqual(edit.status, 2);
    assert.match(edit.stderr, /300,000 tokens/);
    assert.match(edit.stderr, /ledger\.js pause/);
    assert.match(edit.stderr, /RESUME/);
    assert.strictEqual(hook(GUARD, root, 'Bash', { command: 'npm test' }, log).status, 2);
    const dispatch = hook(DISPATCH, root, 'Agent', { subagent_type: 'general-purpose', prompt: 'implement C1' }, log);
    assert.strictEqual(dispatch.status, 2);
    assert.match(dispatch.stderr, /ledger\.js pause/);
    assert.strictEqual(JSON.parse(ledger(root, ['status', runDir]).stdout).dispatches, 0, 'the refused dispatch is not counted');
  } finally {
    rmDir(root);
  }
});

test('past the limit, the harness commands that hand the run off still run', () => {
  const { root, runDir } = activeRun();
  try {
    const log = sessionLog(root, 300000);
    const pause = hook(GUARD, root, 'Bash', { command: `node ${path.join(SCRIPTS_DIR, 'ledger.js')} pause ${runDir} --note "C3 half done"` }, log);
    assert.strictEqual(pause.status, 0, pause.stderr);
  } finally {
    rmDir(root);
  }
});

test('under the limit, in a subagent, with no run, or with the check off, nothing is refused', () => {
  const { root } = activeRun();
  const off = activeRun({ maxRunContext: 0 });
  const plain = mkRun({ verify: { test: 'x' } });
  try {
    const edit = { file_path: path.join(root, 'src', 'a.js'), old_string: 'a', new_string: 'b' };
    assert.strictEqual(hook(GUARD, root, 'Edit', edit, sessionLog(root, 200000)).status, 0, 'under the default 250,000');
    assert.strictEqual(hook(GUARD, root, 'Edit', edit, sessionLog(root, 300000), { agent_id: 'sub-1' }).status, 0, 'a subagent has its own context');
    assert.strictEqual(hook(GUARD, off.root, 'Edit', { ...edit, file_path: path.join(off.root, 'src', 'a.js') }, sessionLog(off.root, 900000)).status, 0);
    assert.strictEqual(hook(GUARD, plain.root, 'Bash', { command: 'npm test' }, sessionLog(plain.root, 900000)).status, 0, 'no run is active');
    assert.strictEqual(hook(GUARD, root, 'Edit', edit, path.join(root, 'missing.jsonl')).status, 0, 'an unreadable log never stops work');
  } finally {
    rmDir(root);
    rmDir(off.root);
    rmDir(plain.root);
  }
});

test('the limit comes from the profile', () => {
  const { root } = activeRun({ maxRunContext: 150000 });
  try {
    const edit = { file_path: path.join(root, 'src', 'a.js'), old_string: 'a', new_string: 'b' };
    assert.strictEqual(hook(GUARD, root, 'Edit', edit, sessionLog(root, 160000)).status, 2);
    assert.strictEqual(hook(GUARD, root, 'Edit', edit, sessionLog(root, 140000)).status, 0);
  } finally {
    rmDir(root);
  }
});

test('ledger pause writes where the run stands and what is in flight, and seals it', () => {
  const { root, runDir } = activeRun();
  try {
    freezeRun(root, runDir);
    assert.strictEqual(ledger(root, ['decision', runDir, 'C1: kept the old route | why: AC3']).status, 0);
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'ticket-loop:ticket-loop-qa: contract [full]', '--source', 'hook', ...JUDGE_TASK]).status, 0);
    const inputs = ['done.approved.md', 'done-additions.md', 'decisions.md'].flatMap((f) => ['--inputs', path.join(runDir, f)]);
    assert.strictEqual(ledger(root, ['verdict', runDir, 'BLOCK', ...inputs, ...findingsFor('BLOCK')]).status, 0);

    assert.notStrictEqual(ledger(root, ['pause', runDir]).status, 0, 'a pause says what was in flight');
    const res = ledger(root, ['pause', runDir, '--note', 'C2 test written, implementation not started']);
    assert.strictEqual(res.status, 0, res.stderr);
    const note = fs.readFileSync(path.join(runDir, 'resume.md'), 'utf8');
    assert.match(note, /Stage \d+/);
    assert.match(note, /C2 test written, implementation not started/);
    assert.match(note, /C1: kept the old route/);
    assert.match(note, /\[BLOCK\] C1 — fixture finding/);
    assert.match(note, /\/ticket-loop T-1/);
    const rec = chain.last(runDir, 'pause');
    assert.strictEqual(rec.payload.sha256, chain.sha256File(path.join(runDir, 'resume.md')));
  } finally {
    rmDir(root);
  }
});

test('maxRunContext must be a whole number of zero or more', () => {
  const { root } = mkRun({ verify: { test: 'x' }, maxRunContext: -5 });
  try {
    const cfg = resolve(root);
    assert.strictEqual(cfg.maxRunContext, 250000);
    assert.ok(cfg._meta.warnings.some((w) => /maxRunContext/.test(w)));
  } finally {
    rmDir(root);
  }
});
