'use strict';
// The bench's headline numbers are computed from the committed runs, so a table edited by hand, or
// data changed without its table, fails here.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { REPO_ROOT } = require('./helpers.js');
const { readRuns, render, withSummary } = require(path.join(REPO_ROOT, 'bench', 'summary.js'));

const read = (...rel) => fs.readFileSync(path.join(REPO_ROOT, ...rel), 'utf8').replace(/\r\n/g, '\n');

test("RESULTS.md's headline tables are what bench/summary.js computes from the committed runs", () => {
  const results = read('bench', 'RESULTS.md');
  assert.strictEqual(results, withSummary(results, render(readRuns())), 'run: node bench/summary.js --write');
});

test('every committed run is one of a kind and carries what the tables read', () => {
  const runs = readRuns();
  assert.strictEqual(new Set(runs.map((r) => r.run)).size, runs.length, 'a run is listed twice');
  for (const r of runs) {
    assert.ok(['loop', 'plain', 'review', 'judge'].includes(r.arm), r.run);
    assert.ok(Number.isFinite(r.costUsd) && Number.isFinite(r.wallMs) && r.model, r.run);
    assert.ok(r.arm === 'judge' ? r.judge : r.score.checks.length > 0, r.run);
    if (r.arm === 'review' && r.review.built) assert.strictEqual(typeof r.review.blocked, 'boolean', r.run);
  }
});

test('the committed runs carry no machine path, session id or account', () => {
  assert.doesNotMatch(read('bench', 'data', 'runs.jsonl'), /[A-Z]:\\|\/Users\/|\/home\/|sessionId|@/);
});

test("the README's bench figures are in the headline tables", () => {
  const readme = read('README.md');
  const block = /<!-- bench:start -->([\s\S]*?)<!-- bench:end -->/.exec(readme);
  assert.ok(block, 'README.md has no bench block');
  const summary = render(readRuns());
  const rows = block[1].split('\n').filter((line) => /\d of \d/.test(line));
  assert.ok(rows.length >= 6, 'the README block shows both arms');
  for (const row of rows) assert.ok(summary.includes(row), `not what the runs say: ${row}`);
});
