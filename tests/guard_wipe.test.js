'use strict';
// A recursive delete of the whole folder, or of everything in it, takes the run directory and the
// receipt chain with it without naming either, so it is refused during a run in every shell's spelling.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { HOOKS_DIR } = require('./helpers.js');

const policy = require(path.join(HOOKS_DIR, 'guard_policy.js'));
const RM = 'rm -r' + 'f';
const during = (cmd) => policy.commandVerdict(cmd, { runActive: true });

test('a recursive delete of the whole folder is refused during a run, in PowerShell, cmd and bash spellings', () => {
  for (const cmd of ['Remove-Item -Recurse -Force .', 'remove-item . -recurse -force', 'ri -r -fo .', 'rm -r -fo *', 'rd /s /q .', `${RM} .`, `${RM} *`, `${RM} ./*`, `${RM} ..`, `git status ; ${RM} .`]) {
    assert.notStrictEqual(during(cmd), null, cmd);
  }
});

test('deleting a named folder or file is not a delete of the whole folder', () => {
  for (const cmd of [`${RM} ./dist`, `${RM} node_modules`, 'Remove-Item -Recurse -Force build', 'rm -f *.log', 'del *.tmp', 'git rm -r --cached .', 'grep -r . src', 'rd /s /q build']) {
    assert.strictEqual(during(cmd), null, cmd);
  }
});
