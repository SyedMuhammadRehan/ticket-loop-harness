'use strict';
// docs/codex-plan.md says what the write guard, built for Claude Code, does with Codex's file
// edits. This keeps that table true. It is not a claim that Codex is supported.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { runScript, ledger, mkRun, rmDir, HOOKS_DIR } = require('./helpers.js');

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
  ['edits a frozen contract', patch(...change('.agents/ticket-runs/T-1/done.md')), REFUSED],
  ['edits an ordinary file', patch(...change('src/a.js')), ALLOWED],
  ['adds text that says git push, a false refusal', patch(...change('docs/a.md', 'git push origin main')), REFUSED],
  ['adds text that names a risk path, a false refusal', patch(...change('src/a.js', "require('./src/auth/x.js');")), REFUSED],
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
