'use strict';
// Caps, token use and the ledger.js cost command.
const fs = require('fs');
const { spawnSync } = require('child_process');
const chain = require('./chain.js');
const policy = require('./policy.js');
const { usageOf } = require('./transcript_cost.js');
const papercuts = require('./papercuts.js');
const { CHECK_METHODS, budgetPath, caps, requireChain, runPolicy, readConfig, runWorktree } = require('./run_core.js');
const { roleOf, dispatchPairs, openDispatches } = require('./dispatches.js');

// Mirrors load_config's dispatchPolicy default, for a run whose profile does not set one.
const DEFAULT_PROMPT_BUDGET = 32000;
// A dispatch spends at least the prompt it was handed, whatever was reported for it.
const CHARS_PER_TOKEN = 4;
// The dispatch guard hook and this script both record dispatches. Counting the MAX of the
// two (rather than the sum) means: the hook is authoritative when installed, the script
// still enforces when it is not, and neither double-counts the other.
function dispatchCount(runDir) {
  const all = chain.ofKind(runDir, 'dispatch');
  const byHook = all.filter((r) => r.payload && r.payload.source === 'hook').length;
  const byScript = all.filter((r) => !r.payload || r.payload.source !== 'hook').length;
  return { count: Math.max(byHook, byScript), byHook, byScript };
}

// Dispatches that produced nothing. They still spent their slot, so this never reduces the
// count — it only lets the report say how much of the budget bought nothing.
function diedCount(runDir) {
  const died = new Set(
    chain.ofKind(runDir, 'outcome').filter((r) => r.payload && r.payload.outcome === 'died').map((r) => r.payload.dispatchSeq)
  );
  return dispatchPairs(runDir).filter((d) => d.seqs.some((seq) => died.has(seq))).length;
}

// Which sessions have written to this run, and when it was last touched. A run nobody in the
// current session started is still enforced, but the hooks can say whose it is.
function sessionStats(runDir) {
  const records = chain.records(runDir);
  // A foreign dispatch names a session that is not this run's; counting it here would make that
  // session the run's own at its next dispatch and charge its log to the run's cost.
  const sessions = [...new Set(records.filter((r) => r.kind !== 'foreign-dispatch').map((r) => r.payload && r.payload.session).filter(Boolean))];
  const lastRecordAt = records.length ? records[records.length - 1].at : null;
  const idleMinutes = lastRecordAt ? Math.max(0, Math.round((Date.now() - Date.parse(lastRecordAt)) / 60000)) : null;
  return { sessions, lastRecordAt, idleMinutes };
}

// How the run's results were reached, so a report can say "eight by command, one by a person"
// rather than nine indistinguishable passes.
function evidenceStats(runDir) {
  const out = Object.fromEntries(CHECK_METHODS.map((m) => [m, 0]));
  for (const r of chain.ofKind(runDir, 'check')) {
    const by = r.payload && r.payload.by;
    if (by in out) out[by] += 1;
  }
  return out;
}

function counters(runDir) {
  const { maxDispatches, maxReplans, baseSha } = caps(runDir);
  const d = dispatchCount(runDir);
  const open = openDispatches(runDir);
  return {
    dispatches: d.count,
    dispatchesDied: diedCount(runDir),
    foreignDispatches: chain.ofKind(runDir, 'foreign-dispatch').length,
    open,
    stalled: open.filter((o) => o.stalled).length,
    ...sessionStats(runDir),
    replans: chain.ofKind(runDir, 'replan').length,
    maxDispatches,
    maxReplans,
    baseSha,
    dispatchesByHook: d.byHook,
    dispatchesByScript: d.byScript,
    gates: chain.ofKind(runDir, 'gate').map((r) => r.payload.stage),
    verdict: (chain.last(runDir, 'verdict') || { payload: {} }).payload.verdict || null,
    findings: (chain.last(runDir, 'verdict') || { payload: {} }).payload.findings || [],
    blockVerdicts: chain.ofKind(runDir, 'verdict').filter((r) => r.payload.verdict === 'BLOCK').length,
    qaRoundsRaised: chain.ofKind(runDir, 'raise').reduce((n, r) => n + (Number(r.payload.qaRounds) || 0), 0),
    ...tokenCeiling(runDir),
  };
}

// Reported tokens arrive only with an outcome, and an outcome need not report any, so each
// dispatch counts at least its prompt as the hook measured it. The ceiling is checked before each
// dispatch: a run can overshoot by at most what the ones in flight spend beyond their prompts.
function tokenCeiling(runDir) {
  const stats = tokenStats(runDir);
  const used = stats.counted;
  const base = Number((readConfig(runDir).dispatchPolicy || {}).maxRunTokens);
  if (!Number.isInteger(base) || base <= 0) return { tokensUsed: used, tokensFloor: stats.floor, maxRunTokens: null };
  const raised = chain.ofKind(runDir, 'raise').reduce((n, r) => n + (Number(r.payload.tokens) || 0), 0);
  const orgCap = orgTokenCap(runDir);
  return { tokensUsed: used, tokensFloor: stats.floor, maxRunTokens: orgCap === null ? base + raised : Math.min(base + raised, orgCap) };
}

// The most the org policy lets one run spend, or null. A raise never lifts it.
function orgTokenCap(runDir) {
  const loaded = chain.exists(runDir) ? runPolicy(runDir) : policy.readPolicy();
  const cap = loaded && loaded.policy && loaded.policy.dispatchPolicy && loaded.policy.dispatchPolicy.maxRunTokens;
  return Number.isInteger(cap) && cap > 0 ? cap : null;
}

// budget.json exists so a human can read the state without a tool. It is never read back.
function mirrorBudget(runDir) {
  const c = counters(runDir);
  try {
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      budgetPath(runDir),
      JSON.stringify(
        {
          '//': 'MIRROR ONLY — derived from the sealed receipt chain. Editing this file changes nothing; run "ledger.js verify" to see it reported as drift.',
          dispatches: c.dispatches,
          replans: c.replans,
          maxDispatches: c.maxDispatches,
          maxReplans: c.maxReplans,
        },
        null,
        2
      ) + '\n'
    );
  } catch {
    // A read-only mirror failing to write must not break enforcement.
  }
}

function tokenStats(runDir) {
  const outcomes = new Map(chain.ofKind(runDir, 'outcome').map((r) => [r.payload.dispatchSeq, r.payload]));
  const byRole = {};
  let measured = 0;
  let total = 0;
  // `floor` is what the prompts alone cost; `counted` is what the ceiling charges: per dispatch,
  // the reported figure or the prompt's floor, whichever is larger.
  let floor = 0;
  let counted = 0;
  const pairs = dispatchPairs(runDir);
  for (const d of pairs) {
    const role = roleOf(d.label);
    const entry = byRole[role] || (byRole[role] = { dispatches: 0, measured: 0, tokens: 0, ms: 0 });
    entry.dispatches++;
    const promptFloor = Number.isFinite(d.promptChars) ? Math.ceil(d.promptChars / CHARS_PER_TOKEN) : 0;
    floor += promptFloor;
    const o = d.seqs.map((s) => outcomes.get(s)).find((x) => x && Number.isInteger(x.tokens));
    counted += Math.max(o ? o.tokens : 0, promptFloor);
    if (o) {
      entry.measured++;
      entry.tokens += o.tokens;
      if (Number.isInteger(o.ms)) entry.ms += o.ms;
      measured++;
      total += o.tokens;
    }
  }
  return { measured, unmeasured: pairs.length - measured, total: measured ? total : null, floor, counted, byRole };
}

// What the subagents were handed, from the sizes the hook recorded. Dispatches with no
// recorded size are counted separately rather than folded in as zero.
function promptStats(runDir) {
  const budget = Number((readConfig(runDir).dispatchPolicy || {}).promptBudgetChars) || DEFAULT_PROMPT_BUDGET;
  const pairs = dispatchPairs(runDir);
  const sizes = pairs.map((d) => d.promptChars).filter((n) => Number.isFinite(n));
  if (sizes.length === 0) return { measured: 0, unmeasured: pairs.length, total: null, max: null, avg: null, overBudget: 0, budget };
  const total = sizes.reduce((a, b) => a + b, 0);
  return {
    measured: sizes.length,
    unmeasured: pairs.length - sizes.length,
    total,
    max: Math.max(...sizes),
    avg: Math.round(total / sizes.length),
    overBudget: sizes.filter((n) => n > budget).length,
    budget,
  };
}

function cmdCost(runDir, worktree) {
  // The command whose whole purpose is making claims checkable must not report numbers off an
  // unverified history: on a missing chain the counts would read as a confident zero.
  requireChain(runDir);
  const { baseSha } = caps(runDir);
  const recs = chain.records(runDir);
  const stamp = (r) => Date.parse(r.at);
  const first = recs.length ? stamp(recs[0]) : null;
  const last = recs.length ? stamp(recs[recs.length - 1]) : null;

  const byKind = {};
  for (const r of recs) byKind[r.kind] = (byKind[r.kind] || 0) + 1;

  // Wall-clock between consecutive receipts, attributed to the receipt that ends the span.
  const spans = [];
  for (let i = 1; i < recs.length; i++) {
    const label = recs[i].kind === 'gate' ? `gate:${recs[i].payload.stage}` : recs[i].kind;
    spans.push({ label, ms: stamp(recs[i]) - stamp(recs[i - 1]) });
  }
  const slowest = [...spans].sort((a, b) => b.ms - a.ms).slice(0, 5);

  let diff = null;
  if (baseSha) {
    const res = spawnSync('git', ['-C', worktree || runWorktree(runDir) || '.', 'diff', '--numstat', `${baseSha}..HEAD`], {
      encoding: 'utf8',
      timeout: 30000,
    });
    if (res.status === 0) {
      let added = 0;
      let removed = 0;
      let files = 0;
      for (const line of (res.stdout || '').split('\n').filter((l) => l.trim())) {
        const [a, r] = line.split('\t');
        if (a !== '-') added += Number(a) || 0;
        if (r !== '-') removed += Number(r) || 0;
        files++;
      }
      diff = { files, added, removed, net: added - removed };
    }
  }

  const dispatches = dispatchCount(runDir).count;
  const tokens = tokenStats(runDir);
  const closeRec = chain.first(runDir, 'close');
  const sessionLogs = recs.length
    ? usageOf(sessionStats(runDir).sessions, { from: recs[0].at, to: closeRec ? closeRec.at : null })
    : null;
  process.stdout.write(
    JSON.stringify(
      {
        note:
          'sessionLogs is what the run cost: every model call of the sessions sealed in the chain, inside the run window, ' +
          'read from Claude Code\'s own logs, main session and agents apart; contextAvg is what each call sent in. ' +
          'A session listed under missing has no log on this machine and is not counted. tokens are the subagent totals ' +
          'the orchestrator typed on dispatch outcomes, which the dispatch ceiling uses. Everything else is a proxy from the chain and git',
        sessionLogs,
        papercuts: (({ count, malformed }) => ({ count, malformed: malformed.length }))(papercuts.readRun(runDir)),
        dispatches,
        dispatchesDied: diedCount(runDir),
        tokensFloor: tokens.floor,
        tokens,
        subagentPrompts: promptStats(runDir),
        evidence: evidenceStats(runDir),
        replans: byKind.replan || 0,
        receiptsByKind: byKind,
        wallClockMs: first != null && last != null ? last - first : null,
        slowestSpans: slowest,
        diffVsBase: diff,
        linesPerDispatch: diff && dispatches ? Math.round((diff.added + diff.removed) / dispatches) : null,
      },
      null,
      2
    ) + '\n'
  );
}

module.exports = {
  CHARS_PER_TOKEN,
  DEFAULT_PROMPT_BUDGET,
  dispatchCount,
  diedCount,
  sessionStats,
  evidenceStats,
  counters,
  tokenStats,
  tokenCeiling,
  orgTokenCap,
  mirrorBudget,
  promptStats,
  cmdCost,
};
