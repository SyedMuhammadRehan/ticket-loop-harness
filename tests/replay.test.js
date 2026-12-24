'use strict';
// The demo in examples/metered-billing quotes a judge's finding and prints what the code does. This
// holds the quote to the sealed verdict beside it and the figures to a fresh run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { REPO_ROOT } = require('./helpers.js');

const DEMO = path.join(REPO_ROOT, 'examples', 'metered-billing');
const read = (name) => fs.readFileSync(path.join(DEMO, name), 'utf8').replace(/\r\n/g, '\n');

test('the replay shows the blocked bill, the refusal after the fix, and tests that catch the bug', () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const res = spawnSync(process.execPath, [path.join(DEMO, 'replay.js')], { encoding: 'utf8', env, timeout: 300000 });
  assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /change plan and back \$0\.66 for the same calls/);
  assert.match(res.stdout, /hidden tests +7 pass, 1 fail/);
  assert.match(res.stdout, /refused: 422 METERED_PLAN_CHANGE; billed \$1523\.00/);
  assert.match(res.stdout, /hidden tests +8 pass, 0 fail/);
  assert.match(res.stdout, /its new tests +3 fail when run on the blocked code/);
  assert.ok(read('README.md').includes(res.stdout.trim()), 'README.md shows other output than the replay prints');
});

test("the judge's words in the replay are the sealed verdict's", () => {
  const verdict = read('verdicts.md').replace(/\s+/g, ' ');
  for (const part of ['customer-reachable billing bypass', 'Net 66 cents instead of the 152300 an honest metered renewal drafts']) {
    assert.ok(verdict.includes(part), part);
  }
});
