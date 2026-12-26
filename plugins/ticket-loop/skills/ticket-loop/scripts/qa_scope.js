'use strict';
// The ledger.js qascope command: FULL, or DELTA since the last verdict.
const path = require('path');
const chain = require('./chain.js');
const { importersOf } = require('./importers.js');

// Source the import graph cannot read. A focused read lists the importers of what changed; for
// these it would list none and say so as if there were none.
const UNTRACED_SOURCE = /\.(rs|java|kt|kts|scala|groovy|cs|fs|vb|rb|php|ex|exs|swift|m|mm|c|cc|cpp|cxx|h|hpp|tf|sql|vue|svelte|lua|r|jl|zig|sh|ps1)$/i;
const { escalatedAfterVerdict } = require('./quick_bounds.js');
const { caps, requireChain, requireOpen, readConfig, gitLines, riskPathsFromConfig, watchPathsFromConfig, globToRegExp } = require('./run_core.js');

const DEFAULT_SMALL_DIFF_LINES = 60;
// A verdict with no scope receipt before it yields nothing; the next review is sized from scratch.
function deltaSinceVerdict(runDir, tree, riskPaths) {
  const verdict = chain.last(runDir, 'verdict');
  if (!verdict) return null;
  const judged = chain.ofKind(runDir, 'scope').filter((r) => r.seq < verdict.seq).pop();
  if (!judged || !judged.payload.head) return null;
  const changed = gitLines(tree, ['diff', '--name-only', judged.payload.head]);
  if (changed === null) return null;
  const files = changed.map((f) => f.replace(/\\/g, '/'));
  const judgedFiles = new Set(judged.payload.files || []);
  return {
    since: judged.payload.head,
    priorVerdictSeq: verdict.seq,
    judgedCount: judgedFiles.size,
    files,
    outside: files.filter((f) => !judgedFiles.has(f)),
    risk: files.filter((f) => riskPaths.some((g) => globToRegExp(g).test(f))),
  };
}

// What the QA judge should READ, decided here rather than eyeballed. Two rules, and the second
// is the one prose got wrong: a diff is sized by what it ADDED. Deleting a 68-line component is
// not 68 lines of new surface to review, but a line count that sums insertions and deletions
// says it is, so every removal bought a full-codebase sweep it did not need. A risk path still
// forces FULL at any size, because there the question is never "how much".
// `--base <ref>` judges a diff with no run behind it, for the standalone review. Everything
// else is identical, deliberately: a review outside a run should size and fence a change the
// same way one inside it does.
function cmdQaScope(runDir, worktree, baseRef) {
  const withRun = !baseRef;
  if (withRun) {
    requireChain(runDir);
    requireOpen(runDir, 'qascope');
  }
  const cfg = readConfig(withRun ? runDir : null);
  const limit = Number((cfg.qaScope || {}).smallDiffLines);
  const threshold = Number.isInteger(limit) && limit >= 0 ? limit : DEFAULT_SMALL_DIFF_LINES;
  const baseSha = baseRef || caps(runDir).baseSha;
  const tree = worktree || '.';

  const ranges = [];
  if (baseSha) ranges.push(gitLines(tree, ['diff', '--numstat', `${baseSha}..HEAD`]));
  ranges.push(gitLines(tree, ['diff', '--numstat', 'HEAD']));

  let added = 0;
  let removed = 0;
  const files = new Set();
  let readable = false;
  for (const lines of ranges) {
    if (lines === null) continue;
    readable = true;
    for (const line of lines) {
      const [a, r, file] = line.split('\t');
      if (a !== '-') added += Number(a) || 0;
      if (r !== '-') removed += Number(r) || 0;
      if (file) files.add(file.replace(/\\/g, '/'));
    }
  }
  const headLines = gitLines(tree, ['rev-parse', 'HEAD']);
  const head = headLines && headLines[0] ? headLines[0].trim() : null;

  const riskPaths = riskPathsFromConfig(withRun ? runDir : null);
  const touchedRiskPaths = [...files].filter((f) => riskPaths.some((g) => globToRegExp(g).test(f)));

  // The files a focused read must include beyond the diff itself.
  const graph = importersOf(tree, [...files]);
  const consumers = Object.fromEntries(Object.entries(graph.importers).filter(([, list]) => list.length));
  const consumerFiles = [...new Set(Object.values(consumers).flat())].filter((f) => !files.has(f)).sort();

  let declaredScope = null;
  let outsideScope = null;
  if (withRun) {
    const globs = [...new Set(chain.ofKind(runDir, 'slice').flatMap((r) => r.payload.files || []))];
    if (globs.length) {
      declaredScope = globs;
      outsideScope = [...files].filter((f) => !globs.some((g) => globToRegExp(g).test(f))).sort();
    }
  }

  // An unreadable diff is not a small one. Nothing about the change is known, so the judge
  // reads widely rather than narrowly.
  const reasons = [];
  if (!readable) reasons.push('the diff could not be read, so its size is unknown');
  if (touchedRiskPaths.length) reasons.push(`risk paths touched: ${touchedRiskPaths.join(', ')}`);
  const watchPaths = withRun ? watchPathsFromConfig(runDir) : [];
  const touchedWatchPaths = [...files].filter((f) => watchPaths.some((g) => globToRegExp(g).test(f)));
  if (touchedWatchPaths.length) reasons.push(`watched paths touched: ${touchedWatchPaths.join(', ')}`);
  if (added > threshold) reasons.push(`${added} inserted line(s) exceeds qaScope.smallDiffLines (${threshold})`);
  const untraced = [...files].filter((f) => UNTRACED_SOURCE.test(f));
  if (untraced.length) reasons.push(`who else uses ${untraced.join(', ')} cannot be traced for that language, so a focused read would name no consumer`);

  // Risk is judged since the verdict, not since base.
  // The last judge read a quick run; one that has left the quick path is read whole.
  const leftQuick = withRun && escalatedAfterVerdict(runDir);
  if (leftQuick) reasons.push('the run left the quick path after its last verdict, so this judge reads the whole change');
  const delta = withRun && readable && !leftQuick ? deltaSinceVerdict(runDir, tree, riskPaths) : null;
  let scope;
  let why;
  if (delta && !delta.outside.length && !delta.risk.length) {
    scope = 'DELTA';
    why = [
      `re-review after verdict seq ${delta.priorVerdictSeq}: ${delta.files.length} file(s) changed since the judged tree ` +
        `${delta.since.slice(0, 12)}, all inside the ${delta.judgedCount} file(s) that judge read`,
    ];
  } else {
    scope = reasons.length ? 'FULL' : 'FOCUSED';
    why = reasons.length ? reasons : [`${added} inserted line(s) is within qaScope.smallDiffLines (${threshold}), no risk path touched`];
    if (delta && delta.outside.length) {
      why.push(`re-review after verdict seq ${delta.priorVerdictSeq} escalated: ${delta.outside.join(', ')} were not in the judged set`);
    }
    if (delta && delta.risk.length) {
      why.push(`re-review after verdict seq ${delta.priorVerdictSeq} escalated: risk paths changed since that judge read them: ${delta.risk.join(', ')}`);
    }
  }

  const out = {
    scope,
    why,
    insertions: added,
    deletions: removed,
    filesChanged: files.size,
    threshold,
    touchedRiskPaths,
    head,
    declaredScope,
    outsideScope,
    since: scope === 'DELTA' ? delta.since : null,
    deltaFiles: scope === 'DELTA' ? delta.files : null,
    priorVerdictSeq: delta ? delta.priorVerdictSeq : null,
    consumers,
    consumerFiles,
    consumersTruncated: graph.truncated,
    label: `qa: contract [${scope.toLowerCase()}]`,
  };
  if (withRun) {
    chain.append(runDir, 'scope', {
      scope,
      head,
      files: [...files].sort(),
      insertions: added,
      deletions: removed,
      touchedRiskPaths,
      outsideScope,
      consumerFiles,
      since: out.since,
      priorVerdictSeq: out.priorVerdictSeq,
    });
  }
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
}

module.exports = {
  DEFAULT_SMALL_DIFF_LINES,
  deltaSinceVerdict,
  cmdQaScope,
};
