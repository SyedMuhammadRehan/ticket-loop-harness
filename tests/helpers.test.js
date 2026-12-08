'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpDir, rmDir, runScript } = require('./helpers.js');

const KILL_AFTER_MS = 300;
const OUTLASTS_THE_KILL_MS = 20000;

test('a script the helper killed for running too long says so in its stderr', () => {
  const dir = mkTmpDir('tl-helper');
  try {
    const slow = path.join(dir, 'slow.js');
    fs.writeFileSync(slow, `setTimeout(() => {}, ${OUTLASTS_THE_KILL_MS});\n`);
    const res = runScript(slow, [], { cwd: dir, timeoutMs: KILL_AFTER_MS });
    assert.strictEqual(res.status, null);
    assert.match(res.stderr, new RegExp(`slow\\.js was killed after ${KILL_AFTER_MS} ms`));
  } finally {
    rmDir(dir);
  }
});

test('a script that exits in time has nothing added to its stderr', () => {
  const dir = mkTmpDir('tl-helper');
  try {
    const quick = path.join(dir, 'quick.js');
    fs.writeFileSync(quick, 'process.exit(3);\n');
    const res = runScript(quick, [], { cwd: dir });
    assert.strictEqual(res.status, 3);
    assert.strictEqual(res.stderr, '');
  } finally {
    rmDir(dir);
  }
});
