'use strict';
// Whether a run broke what already worked: the repo's whole suite and analyzer, run once on the
// base before any change (`ledger.js baseline`) and again at the tip (`ledger.js suite`). The
// criteria run only the tests a ticket names, so a break elsewhere passes every one of them.

const crypto = require('crypto');

// Output kept per command. An analyzer on an old repo can print thousands of findings, and a
// comparison cut at different points on each side would read the cut as new findings.
const SUITE_OUTPUT_KEEP_CHARS = 8 * 1024 * 1024;
const SUITE_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_LISTED = 30;

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// One finding, the same on both sides of the change: the checkout's own path, line and column
// numbers, counts and timings all move when unrelated code moves, so every number is one token.
function normalizeLine(line, roots) {
  let s = String(line).replace(ANSI, '');
  // Longest first: a worktree named after its repo (app, app-ticket-T-1) starts with the repo's path.
  for (const root of [...roots].sort((a, b) => b.length - a.length)) {
    const forms = [root, root.replace(/\//g, '\\'), root.replace(/\\/g, '/')];
    for (const form of new Set(forms)) s = s.replace(new RegExp(escapeRegExp(form), 'gi'), '<root>');
  }
  return s.replace(/\\/g, '/').replace(/\d+(?:\.\d+)?/g, '#').replace(/\s+/g, ' ').trim();
}

function keyOf(normalized) {
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

function linesOf(output) {
  return String(output || '').split(/\r?\n/);
}

// A count per distinct finding, so a second copy of an existing warning still counts as new.
function issueCounts(output, roots) {
  const counts = {};
  for (const line of linesOf(output)) {
    const n = normalizeLine(line, roots);
    if (!n) continue;
    const k = keyOf(n);
    counts[k] = (counts[k] || 0) + 1;
  }
  return counts;
}

// The tip's output lines beyond what the baseline printed, as the tip printed them.
function newIssues(output, baselineCounts, roots) {
  const left = { ...(baselineCounts || {}) };
  const lines = [];
  let count = 0;
  for (const line of linesOf(output)) {
    const n = normalizeLine(line, roots);
    if (!n) continue;
    const k = keyOf(n);
    if (left[k] > 0) {
      left[k]--;
      continue;
    }
    count++;
    if (lines.length < MAX_LISTED) lines.push(line.replace(ANSI, '').trim());
  }
  return { count, lines };
}

// clean: green at the tip. regression: green on the base, red at the tip. already-red: red on
// both, so the run cannot show it broke nothing. red: red at the tip with no baseline to say why.
function testStatus(tipExit, baselineTest) {
  if (tipExit === 0) return 'clean';
  if (!baselineTest) return 'red';
  return baselineTest.exitCode === 0 ? 'regression' : 'already-red';
}

// An analyzer that fails at the tip passes only when everything it printed was printed on the
// base as well, and only when it was failing on the base too: failing where it passed before is
// new whatever the output says.
function analyzeStatus(tipExit, baselineAnalyze, fresh, truncated) {
  if (tipExit === 0) return 'clean';
  if (!baselineAnalyze) return 'red';
  if (truncated || baselineAnalyze.truncated) return 'unmeasured';
  if (baselineAnalyze.exitCode === 0 || fresh.count > 0) return 'new-issues';
  return 'clean';
}

const PASSING = ['clean', 'none'];

// The regression result a run's completeness reads: from the latest suite record, which counts
// only while it ran on the files at the branch tip.
function regressionOf({ required, commands, suite, headTree }) {
  if (!required) return { required: false };
  const status = (part, command) => {
    if (!command) return 'none';
    if (!suite) return 'missing';
    if (headTree && suite.payload.content !== headTree) return 'stale';
    return (suite.payload[part] && suite.payload[part].status) || 'missing';
  };
  const test = status('test', commands.test);
  const analyze = status('analyze', commands.analyze);
  return {
    required: true,
    test,
    analyze,
    ...(suite ? { seq: suite.seq } : {}),
    passed: PASSING.includes(test) && PASSING.includes(analyze),
  };
}

const EXPLAIN = {
  missing: 'has not been run at the tip: run "ledger.js suite <runDir> --cwd <worktree>"',
  stale: 'ran on files the branch tip has moved past: commit, then run "ledger.js suite" again',
  regression: 'passed on the base and fails at the tip: this change broke it',
  'already-red': 'was already failing on the base, so this run cannot show it broke nothing',
  red: 'fails at the tip, and no baseline was sealed to say whether it failed before',
  'new-issues': 'reports findings the base did not have',
  unmeasured: 'printed more than can be compared, so new findings cannot be told from old ones',
  'tests-removed': 'passes, with fewer tests than the base declared in the files this change touched: a removed test passes by not running',
};

function explain(part, status) {
  return EXPLAIN[status] ? `the whole ${part === 'test' ? 'suite' : 'analyzer'} ${EXPLAIN[status]}` : null;
}

// Why a completeness record's whole-suite comparison did not pass, one line per part.
function wholeSuiteProblems(wholeSuite) {
  if (!wholeSuite || !wholeSuite.required || wholeSuite.passed) return [];
  return ['test', 'analyze'].map((part) => explain(part, wholeSuite[part])).filter(Boolean);
}

module.exports = {
  wholeSuiteProblems,
  SUITE_OUTPUT_KEEP_CHARS,
  SUITE_TIMEOUT_MS,
  normalizeLine,
  issueCounts,
  newIssues,
  testStatus,
  analyzeStatus,
  regressionOf,
  explain,
};
