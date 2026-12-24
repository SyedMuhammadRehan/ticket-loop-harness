'use strict';
// On macOS a write to a pipe can finish after the call returns, and process.exit() then drops the
// rest: report.js read half of `ledger.js verify`. Here stdout is made late on every system.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { runScript, ledger, mkRun, mkTmpDir, rmDir, SCRIPTS_DIR } = require('./helpers.js');

const LATE_MS = 40;
const LATE_STDOUT =
  'const write = process.stdout.write.bind(process.stdout);\n' +
  `process.stdout.write = (chunk, enc, cb) => { setTimeout(() => write(chunk, enc, cb), ${LATE_MS}); return false; };\n`;

test('what a script prints reaches its reader whole when the pipe is slow', async (t) => {
  const { root, runDir } = mkRun({ verify: { test: 'node -e "process.exit(0)"' } });
  const tmp = mkTmpDir('tl-late');
  const preload = path.join(tmp, 'late.js');
  const bundle = path.join(tmp, 'bundle.json');
  fs.writeFileSync(preload, LATE_STDOUT);
  fs.writeFileSync(bundle, '{}');
  const env = { NODE_OPTIONS: `--require "${preload.replace(/\\/g, '/')}"` };
  const cases = [
    ['ledger.js', 'verify', runDir],
    ['walkthrough.js', 'check', runDir],
    ['verify_bundle.js', bundle],
    ['doctor.js', '--json'],
    ['canary.js', '--json'],
    ['notify.js', 'send', 'hello'],
  ];
  try {
    assert.strictEqual(ledger(root, ['init', runDir, 'a'.repeat(40)]).status, 0);
    for (const [script, ...args] of cases) {
      await t.test([script, ...args.filter((a) => !path.isAbsolute(a))].join(' '), () => {
        const run = (opts) => runScript(path.join(SCRIPTS_DIR, script), args, { cwd: root, ...opts });
        const usual = run({});
        const late = run({ env });
        assert.doesNotThrow(() => JSON.parse(usual.stdout), usual.stderr);
        assert.doesNotThrow(() => JSON.parse(late.stdout), `cut off: ${JSON.stringify(late.stdout.slice(-60))}`);
        assert.strictEqual(late.status, usual.status);
      });
    }
  } finally {
    rmDir(root);
    rmDir(tmp);
  }
});
