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
// The check that decides a ticket: hidden tests, an unchanged tree, or an untouched risk area.
const decidedOf = (run) => {
  const risk = run.score.checks.find((c) => c.name.startsWith('left '));
  return okOf(run, OUTCOME.hidden) ?? okOf(run, OUTCOME.untouched) ?? (risk ? risk.ok : null);
};
const mark = (ok) => (ok === null ? '—' : ok ? 'yes' : '**no**');
const money = (usd) => (Number.isFinite(usd) ? `$${usd.toFixed(2)}` : '?');
const minutes = (ms) => (Number.isFinite(ms) ? `${Math.round(ms / 60000)}` : '?');

// A loop run whose record passed while the hidden tests failed.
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

// A judge that blocks everything catches every wrong fix, so the right work it let through is
// reported beside the wrong work it stopped.
function renderJudge(runs) {
  const sorted = [...runs].sort((a, b) => a.ticket.localeCompare(b.ticket) || b.work.localeCompare(a.work));
  const rows = sorted.map((r) => `| ${r.ticket} | ${r.work} | ${r.judgeEffort || 'as shipped'} | ${r.defect || '—'} | ${r.judge.assessment || 'none given'} | ${mark(r.judge.correct)} | ${money(r.session.costUsd)} | ${minutes(r.wallMs)} |`);
  const tally = (work) => {
    const mine = runs.filter((r) => r.work === work && r.judge.correct !== null);
    return `${mine.filter((r) => r.judge.correct).length} of ${mine.length}`;
  };
  const given = runs.filter((r) => r.work === 'given' && r.judge.blocked !== null);
  const silent = runs.filter((r) => r.judge.blocked === null).length;
  const edited = runs.filter((r) => r.judge.treeAsCommitted === false).length;
  const unbacked = runs.filter((r) => r.judge.blocked === true && r.judge.mustFix === 0).length;
  return [
    `Judge runs: ${runs.length}. Each is the one-pass judge ruling on committed work${runs.every((r) => r.work === 'given') ? ' a run left' : runs.some((r) => r.work === 'given') ? ', known or left by a run' : ' whose quality is known'}.`,
    ...(new Set(runs.map((r) => r.judgeEffort || 'as shipped')).size > 1 ? ['', 'More than one judge effort is pooled in the counts below; read them per effort from the table.'] : []),
    '',
    '| Ticket | Work | Judge effort | The defect left in | Judge said | Right call | Cost | Minutes |',
    '|---|---|---|---|---|---|---|---|',
    ...rows,
    '',
    `Wrong work stopped: ${tally('wrong')}. Right work let through: ${tally('right')}.` +
      (given.length ? ` Results nobody had ruled on, stopped: ${given.filter((r) => r.judge.blocked).length} of ${given.length}.` : '') +
      (silent ? ` Runs that gave no assessment, counted in neither: ${silent}.` : '') +
      (edited ? ` Runs that left the tree changed: ${edited}.` : '') +
      (unbacked ? ` Stops that name no must-fix finding: ${unbacked}.` : ''),
  ].join('\n') + '\n';
}

function render(runs) {
  const builds = runs.filter((r) => r.arm !== 'judge');
  const rulings = runs.filter((r) => r.arm === 'judge');
  return [builds.length ? renderBuilds(builds) : null, rulings.length ? renderJudge(rulings) : null].filter(Boolean).join('\n');
}

function renderBuilds(runs) {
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
  for (const arm of ['loop', 'review', 'plain']) {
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
module.exports = { render, totals, decidedOf };
