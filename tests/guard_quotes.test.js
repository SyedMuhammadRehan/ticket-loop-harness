'use strict';
// A sanctioned call whose argument holds an escaped quote, or whose lesson names a script, is
// allowed. Bash reads `\"` inside double quotes as a quote character and PowerShell does not, so
// only a Bash command is read that way.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const { HOOKS_DIR, SCRIPTS_DIR, mkFakeRepo, rmDir, runScript } = require('./helpers.js');

const policy = require(path.join(HOOKS_DIR, 'guard_policy.js'));
const RUN = ['.agents', 'ticket-runs', 'T-1'].join('/');
const RM = 'rm -r' + 'f';
const tool = (name, rest) => `node "${path.join(SCRIPTS_DIR, name)}" ${rest}`;
const verdict = (cmd, shell) => policy.commandVerdict(cmd, { runActive: true, harnessDirs: [SCRIPTS_DIR], cwd: path.dirname(SCRIPTS_DIR), shell });
const decision = (text) => tool('ledger.js', `decision ${RUN} --decision ${text}`);

test('a sanctioned Bash call whose quoted argument holds an escaped double quote is allowed', () => {
  const cmd = decision(`"C3: a name like \\"'=SUM(A1,B1)\\" gets an apostrophe | why: AC3"`);
  assert.strictEqual(verdict(cmd, 'bash'), null);
  assert.notStrictEqual(verdict(cmd, 'other'), null, 'PowerShell does not escape with a backslash, so it stays refused there');
});

test('an escaped quote does not hide a command that runs after the string ends', () => {
  assert.notStrictEqual(verdict(decision(`"a\\"" ; ${RM} ${RUN}`), 'bash'), null, 'the second quote ends the string in bash');
  assert.notStrictEqual(verdict(decision(`"a\\" ; ${RM} ${RUN} ; \\"b"`), 'other'), null, 'in PowerShell the backslash ends nothing');
  assert.notStrictEqual(verdict(decision('"cost $(whoami)"'), 'bash'), null, 'an unescaped substitution still runs inside double quotes');
  assert.strictEqual(verdict(decision('"cost \\$(whoami)"'), 'bash'), null, 'an escaped one is text');
});

test('a lesson whose text names a harness script is allowed, and memory.js aimed at a protected file is not', () => {
  assert.strictEqual(verdict(tool('memory.js', 'add .agents/ticket-loop-memory.md gotcha T7 "Run ledger.js verify after each slice"'), 'bash'), null);
  assert.notStrictEqual(verdict(tool('memory.js', `add ${RUN}/done.approved.md gotcha T7 "x"`), 'bash'), null);
});

test('the hook reads a Bash command with Bash quoting and a PowerShell one with PowerShell quoting', () => {
  const root = mkFakeRepo({ verify: { test: 'node tests.js' } });
  try {
    fs.mkdirSync(path.join(root, RUN), { recursive: true });
    fs.writeFileSync(path.join(root, RUN, 'budget.json'), '{}');
    const cmd = decision(`"C3: a name like \\"'=SUM(A1,B1)\\" gets an apostrophe | why: AC3"`);
    const send = (tool_name) => runScript(path.join(HOOKS_DIR, 'freeze_guard.js'), [], { input: JSON.stringify({ tool_name, tool_input: { command: cmd }, cwd: root }), cwd: root });
    assert.strictEqual(send('Bash').status, 0, send('Bash').stderr);
    assert.strictEqual(send('PowerShell').status, 2);
  } finally {
    rmDir(root);
  }
});

test('a dollar sign no shell expands is text in a sanctioned call, and one that expands is refused', () => {
  for (const shell of ['bash', 'other']) {
    for (const text of ['"C7: pages matching ^tools/[^/]+/index.html$; the rest stay | why: AC3"', '"C7: ends with $ | why: AC3"', '"C7: ends with x$"']) {
      assert.strictEqual(verdict(decision(text), shell), null, `${shell}: ${text}`);
    }
    for (const text of ['"C7: $(whoami)"', '"C7: $HOME"', '"C7: ${HOME}"', '"C7: x$" $(whoami)', `"C7: x$" ; ${RM} ${RUN}`]) {
      assert.notStrictEqual(verdict(decision(text), shell), null, `${shell}: ${text}`);
    }
  }
});
