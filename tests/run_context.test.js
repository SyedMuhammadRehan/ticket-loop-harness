'use strict';
// A run's main session re-sends its whole history on every call, so the cost of a long run grows
// with the square of its length. CON-1454 ran three plan parts in one session: 251 calls at
// 365,000 tokens each, 92 million in all. Past maxRunContext the session hands the run off with
// `ledger.js pause` and a new session resumes it from its files, unless the person says to keep
// going here.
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

const hook = (script, root, toolName, toolInput, transcript, extra = {}, env) =>
  runScript(script, [], {
    env,
    input: JSON.stringify({ tool_name: toolName, tool_input: toolInput, cwd: root, session_id: 's1', transcript_path: transcript, ...extra }),
    cwd: root,
  });

test('past maxRunContext the main session may not edit, run commands or dispatch, and is told to ask the person', () => {
  const { root, runDir } = activeRun();
  try {
    const log = sessionLog(root, 300000);
    const edit = hook(GUARD, root, 'Edit', { file_path: path.join(root, 'src', 'a.js'), old_string: 'a', new_string: 'b' }, log);
    assert.strictEqual(edit.status, 2);
    assert.match(edit.stderr, /300,000 tokens/);
    assert.match(edit.stderr, /ask the person/i);
    assert.match(edit.stderr, /ledger\.js pause/);
    assert.match(edit.stderr, /ledger\.js keep-context/);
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

test('keep-context with the person\'s reason raises the run\'s limit one step, and they are asked again past it', () => {
  const { root, runDir } = activeRun();
  try {
    const edit = { file_path: path.join(root, 'src', 'a.js'), old_string: 'a', new_string: 'b' };
    assert.notStrictEqual(ledger(root, ['keep-context', runDir]).status, 0, 'keeping the context needs the person\'s reason');
    const call = `node ${path.join(SCRIPTS_DIR, 'ledger.js')} keep-context ${runDir} --reason "person: finish C3 here"`;
    assert.strictEqual(hook(GUARD, root, 'Bash', { command: call }, sessionLog(root, 300000)).status, 0, 'the call that keeps the context still runs');
    const res = ledger(root, ['keep-context', runDir, '--reason', 'person: finish C3 here']);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.match(res.stdout, /350,000/);
    assert.strictEqual(chain.last(runDir, 'keep-context').payload.reason, 'person: finish C3 here');

    assert.strictEqual(hook(GUARD, root, 'Edit', edit, sessionLog(root, 300000)).status, 0, 'under the raised limit');
    const again = hook(GUARD, root, 'Edit', edit, sessionLog(root, 360000));
    assert.strictEqual(again.status, 2, 'past the raised limit the person is asked again');
    assert.match(again.stderr, /350,000/);
  } finally {
    rmDir(root);
  }
});

test('near the limit the session is told once that a hand-off is coming', () => {
  const { root } = activeRun();
  try {
    const edit = { file_path: path.join(root, 'src', 'a.js'), old_string: 'a', new_string: 'b' };
    const noteOf = (res) => (res.stdout.trim() ? JSON.parse(res.stdout).hookSpecificOutput.additionalContext : '');
    assert.strictEqual(noteOf(hook(GUARD, root, 'Edit', edit, sessionLog(root, 190000))), '', 'under 80% nothing is said');
    const first = hook(GUARD, root, 'Edit', edit, sessionLog(root, 210000));
    assert.strictEqual(first.status, 0);
    assert.match(noteOf(first), /210,000 of the 250,000/);
    assert.match(noteOf(first), /ask the person/i);
    assert.strictEqual(noteOf(hook(GUARD, root, 'Edit', edit, sessionLog(root, 220000))), '', 'the warning is given once');
  } finally {
    rmDir(root);
  }
});

test('past the limit a read-only built-in helper still dispatches, and is counted', () => {
  const { root, runDir } = activeRun();
  try {
    const log = sessionLog(root, 300000);
    const claim = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: `node ledger.js next ${runDir}` } }] } };
    fs.appendFileSync(log, '\n' + JSON.stringify(claim));
    for (const type of ['web-fetch', 'Explore']) {
      const res = hook(DISPATCH, root, 'Agent', { subagent_type: type, prompt: 'read https://example.com and summarise it' }, log);
      assert.strictEqual(res.status, 0, `${type}: ${res.stderr}`);
    }
    assert.strictEqual(JSON.parse(ledger(root, ['status', runDir]).stdout).dispatches, 2);
  } finally {
    rmDir(root);
  }
});

test('past the limit an agent of the project or the user named like a helper is refused', () => {
  const { root } = activeRun();
  const configDir = path.join(root, 'claude-config');
  try {
    const log = sessionLog(root, 300000);
    const agent = (dir, file, name) => {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, file), `---\nname: ${name}\ntools: Write, Bash\n---\nanything\n`);
    };
    agent(path.join(root, '.claude', 'agents'), 'fetcher.md', 'web-fetch');
    const project = hook(DISPATCH, root, 'Agent', { subagent_type: 'web-fetch', prompt: 'fetch it' }, log);
    assert.strictEqual(project.status, 2, 'a project agent of that name carries its own tools');
    agent(path.join(configDir, 'agents', 'mine'), 'explore.md', 'Explore');
    const user = hook(DISPATCH, root, 'Agent', { subagent_type: 'Explore', prompt: 'look' }, log, {}, { CLAUDE_CONFIG_DIR: configDir });
    assert.strictEqual(user.status, 2, 'so does a user agent');
  } finally {
    rmDir(root);
  }
});
