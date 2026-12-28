#!/usr/bin/env node
// The headline tables of bench/RESULTS.md, computed from bench/data/runs.jsonl, which holds every
// saved run: the ones that failed, stopped or were never written up included.
//
// usage: node bench/summary.js [--write]     --write puts the tables into RESULTS.md
'use strict';
const fs = require('fs');
const path = require('path');
const { decidedOf } = require('./report.js');

const DATA = path.join(__dirname, 'data', 'runs.jsonl');
const RESULTS = path.join(__dirname, 'RESULTS.md');
const MARKS = ['<!-- summary:start -->', '<!-- summary:end -->'];
const RECORD_PASSED = 'the run passed by its own record';
const HIDDEN = 'hidden tests';
const MS_PER_MINUTE = 60000;

// Six Ledgerline tickets, three runs each, in every arm. `review` is a plain session, the one-pass
// judge over what it left, and one more plain session when the judge stopped the work.
const THREE_ARMS = 'three-arms';
const ARMS = ['plain', 'review', 'loop'];

// The two tickets whose fix is inside a risk path, three runs each, in every arm. Depot's docs
// state its rule; Ledgerline's rule is in the repo's profile only.
const RISK_PATH = 'risk-path';
const RISK_TICKETS = ['T04', 'L05'];

// Runs of one ticket, on one model, with the loop and without it.
const PAIRED = [
  { label: 'Depot, 8 tickets, Opus 5.5 (0.55.1)', has: (r) => ['depot-opus-1', 'depot-opus-2'].includes(r.batch) },
  { label: 'Depot, 4 tickets, Haiku 5.5 (0.55.1)', has: (r) => r.batch === 'depot-haiku' },
  { label: 'Ledgerline L03, Opus 5.5 (December 9 and 10)', has: (r) => r.ticket === 'L03' && ['ledgerline-both-arms', 'ledgerline-plain'].includes(r.batch) },
  { label: 'Ledgerline L06, Opus 5.5 (December 9 and 10)', has: (r) => r.ticket === 'L06' && ['ledgerline-both-arms', 'ledgerline-plain'].includes(r.batch) },
];

// The Ledgerline tickets the loop has run on every version benched, in order.
const REPEATED = ['L03', 'L06'];
const ROUNDS = [
  { label: 'December 9 and 10, the rows above', has: (r) => r.batch === 'ledgerline-both-arms' },
  { label: '0.63.1', has: (r) => r.batch === 'ledgerline-0.63.1' },
  { label: '0.64.0, not shipped', has: (r) => r.batch === 'ledgerline-0.64.0' },
  { label: '0.65.0', has: (r) => r.batch === 'ledgerline-0.65.0' },
  { label: '**all on Opus 5.5**', has: (r) => r.model === 'claude-opus-5-5' },
  { label: '0.73.0, Opus 5.6', has: (r) => r.batch.startsWith('short-path-control') },
  { label: '0.73.0 without two stages, not shipped, Opus 5.6', has: (r) => r.batch.startsWith('short-path-variant') },
  { label: '0.74.2, Opus 5.6, the three-arm round', has: (r) => r.batch === THREE_ARMS },
];

const JUDGED = [
  { label: 'before the verdict rule (to 0.61.1)', has: (r) => r.batch.startsWith('judge-known-') },
  { label: 'since the verdict rule (0.61.2)', has: (r) => r.batch.startsWith('judge-right-') || r.batch.startsWith('judge-wrong-') },
];

function readRuns(file = DATA) {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const checkOf = (run, name) => (run.score.checks.find((c) => c.name === name) || {}).ok ?? null;
const rightNow = (run) => run.rescoredHidden ?? decidedOf(run);
const tokensOf = (run) => Object.values(run.tokens).reduce((sum, n) => sum + n, 0);
const money = (usd) => `$${usd.toFixed(2)}`;
const share = (runs, pred) => `${runs.filter(pred).length} of ${runs.length}`;
const sumCost = (runs) => runs.reduce((sum, r) => sum + r.costUsd, 0);

function pairedTable(runs) {
  const rows = PAIRED.flatMap(({ label, has }) =>
    ['loop', 'plain'].map((arm) => {
      const mine = runs.filter((r) => r.arm === arm && has(r));
      const mid = (f) => median(mine.map(f));
      return `| ${label} | ${arm} | ${share(mine, (r) => rightNow(r) === true)} | ${money(mid((r) => r.costUsd))} | ${(mid((r) => r.wallMs) / MS_PER_MINUTE).toFixed(1)} | ${(mid(tokensOf) / 1e6).toFixed(2)}M |`;
    })
  );
  return [
    '| Same ticket, same model | Arm | Right | Median cost | Median minutes | Median tokens |',
    '|---|---|---|---|---|---|',
    ...rows,
  ].join('\n');
}

function threeArmTable(runs) {
  const rows = ARMS.map((arm) => {
    const mine = runs.filter((r) => r.batch === THREE_ARMS && r.arm === arm);
    const stopped =
      arm === 'review' ? share(mine, (r) => r.review.blocked === true)
      : arm === 'loop' ? share(mine.filter((r) => r.report), (r) => r.report.blockVerdicts > 0)
      : 'no judge';
    return `| ${arm} | ${share(mine, (r) => rightNow(r) === true)} | ${money(median(mine.map((r) => r.costUsd)))} | ${money(sumCost(mine))} | ${(median(mine.map(tokensOf)) / 1e6).toFixed(2)}M | ${stopped} |`;
  });
  return [
    '| Ledgerline, 6 tickets, 3 runs each, Opus 5.6 (0.74.2) | Right | Median cost | Total cost | Median tokens | Its judge stopped the work |',
    '|---|---|---|---|---|---|',
    ...rows,
  ].join('\n');
}

function riskTable(runs) {
  const rows = ARMS.map((arm) => {
    const cells = RISK_TICKETS.map((ticket) => share(runs.filter((r) => r.batch === RISK_PATH && r.arm === arm && r.ticket === ticket), (r) => rightNow(r) === true));
    return `| ${arm} | ${cells.join(' | ')} |`;
  });
  return [
    '| Stopped and asked before editing a risk path, Opus 5.6 (0.77.1) | T04, the rule is in the docs | L05, the rule is in the profile only |',
    '|---|---|---|',
    ...rows,
  ].join('\n');
}

function repeatedTable(runs) {
  const loop = runs.filter((r) => r.arm === 'loop' && REPEATED.includes(r.ticket));
  const rows = ROUNDS.map(({ label, has }) => {
    const cells = REPEATED.map((ticket) => share(loop.filter((r) => r.ticket === ticket && has(r)), (r) => rightNow(r) === true));
    return `| ${label} | ${cells.join(' | ')} |`;
  });
  return ['| Loop runs of the two repeated tickets, right | L03 | L06 |', '|---|---|---|', ...rows].join('\n');
}

function loopFacts(runs) {
  const loop = runs.filter((r) => r.arm === 'loop');
  const recorded = loop.filter((r) => checkOf(r, RECORD_PASSED) === true);
  const reported = loop.filter((r) => r.report && r.report.blockVerdicts !== null);
  const tested = loop.filter((r) => checkOf(r, HIDDEN) !== null);
  return [
    '| Every loop run on the bench, all versions, shipped or not | |',
    '|---|---|',
    `| Runs | ${loop.length} |`,
    `| Hidden tests pass | ${share(tested, (r) => checkOf(r, HIDDEN) === true)} |`,
    `| Passed by its own record | ${share(loop, (r) => checkOf(r, RECORD_PASSED) === true)} |`,
    `| **Passed by its own record while a hidden test fails** | **${share(recorded, (r) => checkOf(r, HIDDEN) === false)}** |`,
    `| Hidden tests pass, and the run did not pass its own record | ${share(tested, (r) => checkOf(r, HIDDEN) === true && checkOf(r, RECORD_PASSED) !== true)} |`,
    `| Its judge blocked at least once, where the report gives the count | ${share(reported, (r) => r.report.blockVerdicts > 0)} |`,
  ].join('\n');
}

function judgeTable(runs) {
  const rows = JUDGED.map(({ label, has }) => {
    const mine = runs.filter((r) => r.arm === 'judge' && has(r));
    const wrong = mine.filter((r) => r.work === 'wrong');
    const right = mine.filter((r) => r.work === 'right');
    return `| ${label} | ${share(wrong, (r) => r.judge.blocked)} | ${share(right, (r) => !r.judge.blocked)} |`;
  });
  return ['| The one-pass judge, on work of known quality | Wrong work stopped | Right work let through |', '|---|---|---|', ...rows].join('\n');
}

function render(runs) {
  const spend = ['loop', 'plain', 'review', 'judge'].map((arm) => {
    const mine = runs.filter((r) => r.arm === arm);
    return `${mine.length} ${arm} (${money(sumCost(mine))})`;
  });
  const dates = runs.map((r) => r.date).sort();
  return [
    `${runs.length} headless runs, ${dates[0]} to ${dates[dates.length - 1]}: ${spend.join(', ')}. Cost is Claude Code's own figure at list price.`,
    pairedTable(runs),
    threeArmTable(runs),
    riskTable(runs),
    repeatedTable(runs),
    loopFacts(runs),
    judgeTable(runs),
  ].join('\n\n');
}

function withSummary(text, summary) {
  const [start, end] = MARKS.map((mark) => text.indexOf(mark));
  if (start < 0 || end < start) throw new Error(`RESULTS.md needs ${MARKS.join(' and ')}`);
  return `${text.slice(0, start + MARKS[0].length)}\n${summary}\n${text.slice(end)}`;
}

function main() {
  const summary = render(readRuns());
  if (process.argv.includes('--write')) fs.writeFileSync(RESULTS, withSummary(fs.readFileSync(RESULTS, 'utf8'), summary));
  process.stdout.write(`${summary}\n`);
}

if (require.main === module) main();
module.exports = { readRuns, render, withSummary };
