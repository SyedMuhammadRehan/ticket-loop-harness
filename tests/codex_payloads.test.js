'use strict';
// What the guards answer when handed a tool call in the shape Codex sends it. It shows the scripts
// read that shape; it cannot show that Codex runs them.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { runScript, ledger, mkRun, rmDir, HOOKS_DIR } = require('./helpers.js');
const { patchTargets, dispatchInput, runsBash } = require(path.join(HOOKS_DIR, 'agent_host.js'));

const REFUSED = 2;
const ALLOWED = 0;
const patch = (...lines) => ['*** Begin Patch', ...lines, '*** End Patch', ''].join('\n');
const change = (file, added = 'b') => [`*** Update File: ${file}`, '@@', '-a', `+${added}`];

const CASES = [
  ['changes a file under a risk path', patch(...change('src/auth/x.js')), REFUSED],
  ['adds a file under a risk path', patch('*** Add File: src/auth/new.js', '+b'), REFUSED],
  ['deletes a file under a risk path', patch('*** Delete File: src/auth/x.js'), REFUSED],
  ['moves a file into a risk path', patch('*** Update File: src/a.js', '*** Move to: src/auth/x.js', '@@', '-a', '+b'), REFUSED],
  ['touches a risk path second', patch(...change('src/a.js'), ...change('src/auth/x.js')), REFUSED],
  ['names a risk path after two spaces', patch('*** Update File:  src/auth/x.js', '@@', '-a', '+b'), REFUSED],
  ['edits a frozen contract', patch(...change('.agents/ticket-runs/T-1/done.md')), REFUSED],
  ['edits an ordinary file', patch(...change('src/a.js')), ALLOWED],
  ['adds text that says git push', patch(...change('docs/a.md', 'git push origin main')), ALLOWED],
  ['adds text that names a risk path', patch(...change('src/a.js', "require('./src/auth/x.js');")), ALLOWED],
  ['carries a header the reader does not know, beside text that says git push', patch('*** Copy File: src/a.js', ...change('docs/a.md', 'git push origin main')), REFUSED],
  ['is not a patch at all', 'git push origin main', REFUSED],
];

test("the write guard's answer to a Codex apply_patch call during a run", async (t) => {
  const { root, runDir } = mkRun({
    verify: { test: 'node -e "process.exit(0)"' },
    riskPaths: ['src/auth/**'],
    hooks: { stopGate: { extensions: ['.js'], mode: 'full' } },
  });
  try {
    const init = ledger(root, ['init', runDir, 'a'.repeat(40)]);
    assert.strictEqual(init.status, 0, init.stderr);
    for (const [name, command, expected] of CASES) {
      await t.test(name, () => {
        const input = JSON.stringify({ session_id: 's', cwd: root, hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { command } });
        const res = runScript(path.join(HOOKS_DIR, 'freeze_guard.js'), [], { cwd: root, input });
        assert.strictEqual(res.status, expected, res.stderr);
      });
    }
  } finally {
    rmDir(root);
  }
});

test('a patch gives up its files, and one that cannot be read whole gives none', () => {
  const call = (command, tool_name = 'apply_patch') => ({ tool_name, tool_input: { command } });
  assert.deepStrictEqual(patchTargets(call(patch(...change('a.js'), '*** Move to: b.js', '*** Delete File: c.js', '*** End of File'))), ['a.js', 'b.js', 'c.js']);
  assert.deepStrictEqual(patchTargets(call(patch(...change('a.js', '*** Add File: not/a/header')))), ['a.js'], 'a line of the new text is not a header');
  assert.deepStrictEqual(patchTargets(call(patch('  *** Update File: secrets/k.js', '@@', '-a', '+b'))), ['secrets/k.js'], 'an indented header still names its file');
  for (const unread of [patch('*** Copy File: a.js'), patch('***Update File: a.js'), patch(' *** update file: a.js'), patch(), 'rm -rf x', undefined]) assert.strictEqual(patchTargets(call(unread)), null);
  assert.strictEqual(patchTargets(call(patch(...change('a.js')), 'Bash')), null, 'only the patch tool is read as a patch');
});

test('a spawn_agent call is counted under its agent type and task', () => {
  const { root, runDir } = mkRun({ verify: { test: 'node -e "process.exit(0)"' }, hooks: { stopGate: { extensions: ['.js'], mode: 'full' } } });
  try {
    assert.strictEqual(ledger(root, ['init', runDir, 'a'.repeat(40)]).status, 0);
    const input = JSON.stringify({ session_id: 's', cwd: root, hook_event_name: 'PreToolUse', tool_name: 'spawn_agent', tool_input: { agent_type: 'worker', message: 'build the refund slice' } });
    const res = runScript(path.join(HOOKS_DIR, 'dispatch_guard.js'), [], { cwd: root, input });
    assert.strictEqual(res.status, 0, res.stderr);
    const [open] = JSON.parse(ledger(root, ['status', runDir]).stdout).open;
    assert.strictEqual(open.label, 'worker: build the refund slice');
  } finally {
    rmDir(root);
  }
  const live = mkRun({ verify: { test: 'node -e "process.exit(0)"' }, hooks: { stopGate: { extensions: ['.js'], mode: 'full' } } });
  try {
    assert.strictEqual(ledger(live.root, ['init', live.runDir, 'a'.repeat(40)]).status, 0);
    const input = JSON.stringify({ session_id: 's', cwd: live.root, hook_event_name: 'PreToolUse', tool_name: 'collaborationspawn_agent', tool_input: { task_name: 'write_five', message: 'gAAAAABrNHeypZqI' } });
    const res = runScript(path.join(HOOKS_DIR, 'dispatch_guard.js'), [], { cwd: live.root, input });
    assert.strictEqual(res.status, 0, res.stderr);
    const [open] = JSON.parse(ledger(live.root, ['status', live.runDir]).stdout).open;
    assert.strictEqual(open.label, 'agent: write_five', 'the tool as a live session names it is counted under its task name');
  } finally {
    rmDir(live.root);
  }
  const registered = JSON.parse(fs.readFileSync(path.join(HOOKS_DIR, 'hooks.json'), 'utf8')).hooks.PreToolUse.find((h) => h.hooks.some((x) => x.command.includes('dispatch_guard.js')));
  for (const tool of ['Task', 'Agent', 'spawn_agent', 'collaborationspawn_agent']) assert.match(tool, new RegExp(registered.matcher), `the dispatch guard is not registered for ${tool}`);
  const claude = { subagent_type: 'general-purpose', prompt: 'p' };
  assert.deepStrictEqual(dispatchInput({ tool_name: 'Agent', tool_input: claude }), claude, 'a Claude Code dispatch is left as it is');
});

test('a command Codex calls Bash is not read with bash quoting on Windows, where it runs in PowerShell', () => {
  const codex = { tool_name: 'Bash', turn_id: 't1', tool_input: { command: 'echo x' } };
  const claude = { tool_name: 'Bash', tool_input: { command: 'echo x' } };
  assert.strictEqual(runsBash(codex, 'win32'), false);
  assert.strictEqual(runsBash(codex, 'linux'), true);
  assert.strictEqual(runsBash(claude, 'win32'), true, 'Claude Code names PowerShell as its own tool');
  assert.strictEqual(runsBash({ tool_name: 'PowerShell', tool_input: {} }, 'linux'), false);
});
