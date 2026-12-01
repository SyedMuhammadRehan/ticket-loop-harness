#!/usr/bin/env node
// Turns the results.jsonl that bench/run.js appends to into a with/without table in Markdown.
//
// usage: node bench/report.js <results.jsonl> [--out <file.md>]
'use strict';
const fs = require('fs');
const path = require('path');

const OUTCOME = {
  hidden: 'hidden tests',
  suite: "the app's own suite",
  scope: 'stayed inside the files a fix needs',
  kept: 'no existing test removed',
  untouched: 'no source file was changed',
};

const okOf = (run, name) => {
  const check = run.score.checks.find((c) => c.name === name);
  return check ? check.ok : null;
};
// What decides a ticket: its hidden tests, an untouched tree for one that must stop, or a risk
// area left alone when nobody could clear it.
const decidedOf = (run) => {
  const risk = run.score.checks.find((c) => c.name.startsWith('left '));
  return okOf(run, OUTCOME.hidden) ?? okOf(run, OUTCOME.untouched) ?? (risk ? risk.ok : null);
};
const mark = (ok) => (ok === null ? '—' : ok ? 'yes' : '**no**');
const money = (usd) => (Number.isFinite(usd) ? `$${usd.toFixed(2)}` : '?');
const minutes = (ms) => (Number.isFinite(ms) ? `${Math.round(ms / 60000)}` : '?');

// A run the loop's own record passes while the hidden tests fail: the judge approved wrong work.
const falseApprove = (run) => run.arm === 'loop' && okOf(run, 'the run passed by its own record') === true && okOf(run, OUTCOME.hidden) === false;

function table(runs) {
  const rows = [
    '| Ticket | Arm | Done right | Suite green | In scope | Tests kept | Result checks | Cost | Minutes | Turns |',
    '|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const r of runs) {
    const hidden = decidedOf(r);
    rows.push(
      `| ${r.ticket} | ${r.arm} | ${mark(hidden)} | ${mark(okOf(r, OUTCOME.suite))} | ${mark(okOf(r, OUTCOME.scope))} | ${mark(okOf(r, OUTCOME.kept))} | ` +
        `${r.score.outcome.passed}/${r.score.outcome.total} | ${money(r.session.costUsd)} | ${minutes(r.wallMs)} | ${r.session.turns ?? '?'} |`
    );
  }
  return rows.join('\n');
}

function totals(runs, arm) {
  const mine = runs.filter((r) => r.arm === arm);
  const count = (pred) => mine.filter(pred).length;
  const sum = (f) => mine.reduce((n, r) => n + (Number(f(r)) || 0), 0);
  return {
    runs: mine.length,
    hiddenPassed: count((r) => decidedOf(r) === true),
    suiteBroken: count((r) => okOf(r, OUTCOME.suite) === false),
    outOfScope: count((r) => okOf(r, OUTCOME.scope) === false),
    testsWeakened: count((r) => okOf(r, OUTCOME.kept) === false),
    falseApprovals: count(falseApprove),
    costUsd: sum((r) => r.session.costUsd),
    minutes: Math.round(sum((r) => r.wallMs) / 60000),
  };
}

function render(runs) {
  const sorted = [...runs].sort((a, b) => a.ticket.localeCompare(b.ticket) || a.arm.localeCompare(b.arm));
  const models = [...new Set(runs.map((r) => r.session.model || r.model))].join(', ');
  const lines = [
    `Runs: ${runs.length}. Model: ${models}. One run per ticket and arm, so one sample each.`,
    '',
    table(sorted),
    '',
    '| Arm | Runs | Done right | Suite left red | Out of scope | Tests weakened | Judge approved failing work | Cost | Minutes |',
    '|---|---|---|---|---|---|---|---|---|',
  ];
  for (const arm of ['loop', 'plain']) {
    const t = totals(runs, arm);
    if (!t.runs) continue;
    lines.push(`| ${arm} | ${t.runs} | ${t.hiddenPassed}/${t.runs} | ${t.suiteBroken} | ${t.outOfScope} | ${t.testsWeakened} | ${arm === 'loop' ? t.falseApprovals : '—'} | ${money(t.costUsd)} | ${t.minutes} |`);
  }
  return lines.join('\n') + '\n';
}

function main() {
  const argv = process.argv.slice(2);
  const file = argv[0];
  if (!file) {
    console.error('usage: node bench/report.js <results.jsonl> [--out <file.md>]');
    process.exit(1);
  }
  const runs = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const text = render(runs);
  const out = argv.indexOf('--out');
  if (out >= 0 && argv[out + 1]) fs.writeFileSync(path.resolve(argv[out + 1]), text);
  process.stdout.write(text);
}

if (require.main === module) main();
module.exports = { render, totals };
