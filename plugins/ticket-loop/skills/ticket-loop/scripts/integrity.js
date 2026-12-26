'use strict';
// The ledger.js verify command: integrity problems and completeness.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const chain = require('./chain.js');
const regression = require('./regression.js');
const { shippedTree, budgetPath, closedPath, sealedFile, caps, readConfig, samePath, clearancesPath, closedRunControlPlane, frozenCriteria, repoRootOf, UNREVISABLE } = require('./run_core.js');
const { isTestFile, namedIn, changedBetween } = require('./test_files.js');
const { modelProblems, openDispatches, describeOpen } = require('./dispatches.js');
const { counters } = require('./budget.js');
const { decisionProblems } = require('./decisions.js');
const { quickState, watchedFiles } = require('./quick_bounds.js');
const walkthrough = require('./walkthrough.js');

const PASSING_VERDICTS = ['APPROVE', 'APPROVE_WITH_COMMENTS'];
// Criteria whose command is a test that can be seen failing before the change.
const RED_KINDS = ['test', 'token'];

// What each stage must show before its receipt is recorded. Evidence cannot be optional: ten
// gates plus an APPROVE verdict would otherwise be eleven free commands, leaving `verify`
// reporting `intact: true, problems: []` over a run in which nothing happened, and
// `require <stage>` proving only that someone typed `ledger.js gate`.
//
// `artifact` = the file the stage cannot have happened without: <runDir>/<artifact>, non-empty,
// among --evidence. A file of the same name elsewhere is not this run's product. `receipt` = a
// stage whose product is another sealed record rather than a file, bound to that record instead.
// `validated` = the artifact must hash to what a validate receipt sealed.
const STAGE_PROOF = {
  intake: { artifact: 'ticket-brief.md' },
  survey: { artifact: 'codebase-map.md' },
  design: { artifact: 'design-spec.md' },
  approach: { artifact: 'approach.md' },
  validate: { receipt: 'validate', how: 'run validate_done.js against the draft — it seals the receipt' },
  freeze: { artifact: 'done.md', validated: true, how: 'freeze with freeze_done.js, which seals the draft validate_done.js accepted' },
  implement: {
    anyEvidence: true,
    how: 'seal the diff or the files the slices touched — ledger.md keeps growing after this gate, so sealing it costs a "revise" receipt per attempt',
  },
  verify: { receipt: 'check', how: 'record each criterion result with "ledger.js check" first' },
  qa: { receipt: 'verdict', how: 'the judge records its own verdict with "ledger.js verdict"' },
  explain: { receipt: 'verdict', how: 'write the walkthrough (stages/explain.md), then walkthrough.js fill and check; the gate runs the check again' },
  report: { artifact: 'report.md', how: 'write it with report.js <runDir> --worktree <wt> --summary "<what changed>"' },
};

// Kept outside the chain file, so only the hash sealed in the dispatch shows the text is unchanged.
function judgePromptPath(runDir, sha256) {
  return path.join(chain.resolveChainDir(runDir).dir, 'judge-prompts', `${sha256}.md`);
}

// Proven when a red run for the criterion precedes its latest PASS by command, code other than
// tests changed in between, and the tests that red run failed did not: the tests the change
// brought in before it and the files the criterion's command names. Editing the failing test
// until it passes changes the tree as much as fixing the code does.
function redToPass(runDir, criterion, redTree, passTree) {
  const seen = sinceRed(runDir, criterion, redTree, passTree);
  if (!seen) return 'missing';
  if (seen.edited.length) return 'test-changed';
  return seen.between.some((f) => !isTestFile(f, namedIn(criterion.run))) ? 'proven' : 'no-code-change';
}

// The files that changed between a red run and a pass, and which of them are the tests it failed.
function sinceRed(runDir, criterion, redTree, passTree) {
  const repo = repoRootOf(runDir);
  const between = changedBetween(repo, redTree, passTree);
  if (!between) return null;
  const base = caps(runDir).baseSha;
  const named = namedIn(criterion.run);
  const before = base ? changedBetween(repo, base, redTree) : [];
  if (!before) return null;
  const sealed = new Set([...before.filter((f) => isTestFile(f, named)), ...named]);
  return { between, edited: between.filter((f) => sealed.has(f)) };
}

// Per proven criterion whose tests were edited after an earlier red run: the two trees and the
// files. Running a test shows it catches the change, not that the value it now expects is right.
function editedAfterRed(runDir) {
  const reds = chain.ofKind(runDir, 'red');
  const checks = chain.ofKind(runDir, 'check');
  return frozenCriteria(runDir).flatMap((criterion) => {
    const last = checks.filter((r) => r.payload.id === criterion.id).pop();
    if (!last || !last.payload.snapshot || testFirstOf(criterion, last, reds, runDir) !== 'proven') return [];
    for (const red of reds.filter((r) => r.payload.id === criterion.id && r.seq < last.seq && r.payload.snapshot)) {
      const seen = sinceRed(runDir, criterion, red.payload.snapshot, last.payload.snapshot);
      if (seen && seen.edited.length) return [{ id: criterion.id, from: red.payload.snapshot, to: last.payload.snapshot, files: seen.edited }];
    }
    return [];
  });
}

function testFirstOf(criterion, lastCheck, reds, runDir) {
  if (!RED_KINDS.includes(criterion.kind)) return null;
  const passed = lastCheck && lastCheck.payload.result === 'PASS' && lastCheck.payload.tree;
  if (!passed) return 'missing';
  const candidates = reds.filter((r) => r.payload.id === criterion.id && r.seq < lastCheck.seq && r.payload.tree && r.payload.tree !== lastCheck.payload.tree);
  if (!candidates.length) return 'missing';
  // Records sealed before snapshots were kept hold no git tree to compare, and are judged as they were.
  const found = candidates.map((r) => (r.payload.snapshot && lastCheck.payload.snapshot ? redToPass(runDir, criterion, r.payload.snapshot, lastCheck.payload.snapshot) : 'proven'));
  return ['proven', 'test-changed', 'no-code-change'].find((s) => found.includes(s)) || 'missing';
}

// What `completeness` and the verify gate read: whether this run is held to the whole-suite
// comparison, and where its latest suite record stands against the branch tip. A run initialised
// before the rule existed carries no marker and is judged as it was.
function regressionFor(runDir, head = shippedTree(runDir)) {
  const init = chain.first(runDir, 'init');
  const cfg = readConfig(runDir);
  const verify = cfg.verify || {};
  const commands = { test: verify.test || null, analyze: verify.analyze || null };
  const required = !!(init && init.payload.wholeSuite === true) && cfg.requireWholeSuite !== false && !!(commands.test || commands.analyze);
  return regression.regressionOf({ required, commands, suite: chain.last(runDir, 'suite'), headTree: head ? head.tree : null });
}

// A run whose init lacks `judgePrompt` began before the rule and is judged as it was.
function judgePromptProblems(runDir) {
  const init = chain.first(runDir, 'init');
  if (!init || init.payload.judgePrompt !== true) return [];
  const out = [];
  for (const v of chain.ofKind(runDir, 'verdict')) {
    const sha256 = v.payload.promptSha256;
    if (!sha256) {
      out.push(`the verdict at seq ${v.seq} rests on a judge whose task text was not sealed with its dispatch (seq ${v.payload.dispatchSeq}); what the judge was asked is not on the record`);
      continue;
    }
    let text = null;
    try {
      text = fs.readFileSync(judgePromptPath(runDir, sha256), 'utf8');
    } catch {
      text = null;
    }
    if (text === null) out.push(`TAMPERED: the judge's task text for the verdict at seq ${v.seq} is missing from ${judgePromptPath(runDir, sha256)}`);
    else if (crypto.createHash('sha256').update(text).digest('hex') !== sha256) out.push(`TAMPERED: the judge's task text for the verdict at seq ${v.seq} changed after it was sealed`);
  }
  return out;
}

// The Stage-7 integrity report: chain intact? mirror in step? frozen artifacts unchanged
// since their receipts? This is what makes "no tampering" checkable instead of asserted.
function integrityReport(runDir) {
  const v = chain.verify(runDir);
  const problems = [...v.problems];
  const revisions = [];

  if (v.ok) {
    const c = counters(runDir);
    try {
      const mirror = JSON.parse(fs.readFileSync(budgetPath(runDir), 'utf8'));
      if (mirror.dispatches !== c.dispatches || mirror.replans !== c.replans) {
        problems.push(
          `budget.json disagrees with the sealed chain (mirror says ${mirror.dispatches}/${mirror.replans}, ` +
            `chain says ${c.dispatches}/${c.replans}) — the mirror was edited; the chain governs`
        );
      }
      if (mirror.maxDispatches !== c.maxDispatches || mirror.maxReplans !== c.maxReplans) {
        problems.push(`budget.json caps were edited (chain caps are ${c.maxDispatches}/${c.maxReplans})`);
      }
    } catch {
      problems.push('budget.json missing or unreadable (mirror only — not fatal)');
    }

    // Records added after the run ended seal and link perfectly, so nothing else notices them.
    // The close marker is the only record of where the chain stood when the gates were lifted.
    try {
      const marker = JSON.parse(fs.readFileSync(closedPath(runDir), 'utf8'));
      const last = v.records.length ? v.records[v.records.length - 1].hmac : null;
      if (marker.chainRecords !== v.records.length || (marker.lastSeal || null) !== last) {
        problems.push(
          `records were appended after the run was closed: the close marker recorded ` +
            `${marker.chainRecords} record(s) ending ${(marker.lastSeal || 'none').toString().slice(0, 12)}…, ` +
            `the chain now holds ${v.records.length} ending ${(last || 'none').toString().slice(0, 12)}…`
        );
      }
    } catch {
      // No marker means the run is still open; freeze_guard protects it from ordinary writes.
    }
    const closeRec = v.records.find((r) => r.kind === 'close');
    if (closeRec) {
      if (!fs.existsSync(closedPath(runDir))) {
        problems.push(
          `close marker removed: the chain closed this run at seq ${closeRec.seq}, but closed.json is gone, so the hooks read it as open again`
        );
      }
      const after = v.records.filter((r) => r.seq > closeRec.seq);
      if (after.length) {
        problems.push(
          `records after the close record (seq ${closeRec.seq}): ${after.map((r) => `${r.kind} seq ${r.seq}`).join(', ')}`
        );
      }
    }

    // freeze_guard trusts the clearance mirror without consulting the chain, because it runs on
    // every edit. So verify does what the hook cannot: confirm every glob the mirror grants is
    // backed by a sealed record. A mirror written around ledger.js forges a human's GATE A/C
    // approval, and this is the only place that becomes evident. Only over-granting matters —
    // a missing entry just makes the hook deny.
    const sealedClearances = new Set(chain.ofKind(runDir, 'clearance').map((r) => r.payload.glob));
    try {
      const cm = JSON.parse(fs.readFileSync(clearancesPath(runDir), 'utf8'));
      for (const entry of cm.cleared || []) {
        if (!sealedClearances.has(entry.glob)) {
          problems.push(
            `FORGED CLEARANCE: clearances.json grants "${entry.glob}", which no sealed clearance record backs — ` +
              `the mirror was written around ledger.js. Risk-tier edits under it were let through on a clearance that never happened`
          );
        }
      }
    } catch {
      // No mirror, or an unreadable one, grants nothing: the hook denies without it, so there
      // is no forged exemption to report.
    }

    // Claims that carry no weight. These are not tampering — they are a run whose receipts do
    // not support what the report will say, which reads identically unless verify says so.
    const verdictRec = chain.last(runDir, 'verdict');
    if (verdictRec) {
      if (verdictRec.payload.dispatchSource !== 'hook') {
        problems.push(
          `the QA verdict is backed by a SCRIPT-recorded dispatch (seq ${verdictRec.payload.dispatchSeq || '?'}), ` +
            `not one counted by the dispatch_guard hook — the judge's independence is unverified for this run`
        );
      }
    } else if (chain.ofKind(runDir, 'gate').some((r) => r.payload.stage === 'qa')) {
      problems.push('a "qa" stage receipt exists but no verdict was ever sealed — the QA pass did not happen');
    }
    problems.push(...judgePromptProblems(runDir));
    problems.push(...decisionProblems(runDir));
    for (const o of openDispatches(runDir)) problems.push(describeOpen(o));
    problems.push(...modelProblems(runDir));
    const verdictsBySeq = new Map();
    for (const r of chain.ofKind(runDir, 'verdict')) {
      const list = verdictsBySeq.get(r.payload.dispatchSeq) || [];
      list.push(r.payload.verdict);
      verdictsBySeq.set(r.payload.dispatchSeq, list);
    }
    for (const [seq, list] of verdictsBySeq) {
      if (list.length > 1) {
        problems.push(
          `the dispatch at seq ${seq} sealed ${list.length} verdicts (${list.join(', ')}) — one judge, one verdict; ` +
            `which of these the judge meant is not in the record`
        );
      }
    }
    for (const r of chain.ofKind(runDir, 'gate')) {
      if (!(r.payload.evidence || []).length && !(STAGE_PROOF[r.payload.stage] || {}).receipt) {
        problems.push(`gate "${r.payload.stage}" (seq ${r.seq}) sealed no evidence — recorded before this was required`);
      }
    }

    // Every sealed evidence file must still hash to what its receipt recorded, unless a later
    // `revise` or `addition` receipt names exactly the content now on disk.
    // Each kind may account only for the file its command writes, read here as well as where the
    // record is written, so a record appended by other means cannot launder a frozen file.
    const accounts = {
      revise: (file) => !UNREVISABLE.some((re) => re.test(file)),
      addition: (file) => /(^|\/)done-additions\.md$/.test(file),
      decision: (file) => /(^|\/)decisions\.md$/.test(file),
      report: (file) => /(^|\/)report\.md$/.test(file),
    };
    const reviseRecords = v.records.filter((r) => accounts[r.kind] && accounts[r.kind](String(r.payload.file || '').replace(/\\/g, '/')));
    const counted = new Set();
    for (const r of v.records) {
      for (const e of (r.payload && (r.payload.evidence || r.payload.inputs)) || []) {
        const abs = sealedFile(runDir, e.file);
        if (r.kind === 'init') {
          const judged = closedRunControlPlane(runDir, e, abs);
          if (judged === 'unchanged') continue;
          if (judged) {
            problems.push(judged);
            continue;
          }
        }
        let now = null;
        try {
          now = chain.sha256File(abs);
        } catch {
          problems.push(`TAMPERED: ${e.file}, sealed by the ${r.kind}${r.payload.stage ? ` "${r.payload.stage}"` : ''} receipt (seq ${r.seq}), is now missing`);
          continue;
        }
        if (now === e.sha256) continue;

        const accounted = reviseRecords
          .filter((rv) => rv.seq > r.seq && rv.payload.sha256 === now && samePath(sealedFile(runDir, rv.payload.file), abs))
          .pop();
        if (!accounted) {
          problems.push(`TAMPERED: ${e.file} changed after it was sealed by the ${r.kind} receipt (seq ${r.seq})`);
          continue;
        }
        const key = `${accounted.seq}|${e.file}`;
        if (counted.has(key)) continue;
        counted.add(key);
        revisions.push({
          file: e.file,
          reason: accounted.payload.reason,
          seq: accounted.seq,
          sealedBy: `${r.kind}${r.payload.stage ? ` "${r.payload.stage}"` : ''} (seq ${r.seq})`,
        });
      }
    }
  }

  const report = {
    runDir,
    chainDir: chain.resolveChainDir(runDir).dir,
    records: v.records.length,
    intact: problems.length === 0,
    problems,
    // Accounted-for edits to sealed documents — not problems, but the report prints them.
    revisions,
    // A restart zeroes the counters, so the report says this run is not a first pass.
    restartedFrom: v.ok ? restartOf(runDir) : null,
    counters: v.ok ? counters(runDir) : null,
    completeness: v.ok ? completeness(runDir) : null,
  };
  return report;
}

function restartOf(runDir) {
  const p = (chain.first(runDir, 'init') || { payload: {} }).payload;
  return p.restartedFrom ? { retired: p.restartedFrom, retiredRecords: p.retiredRecords ?? null, retiredSeal: p.retiredSeal ?? null } : null;
}

// Whether the run did what it set out to, which `intact` does not say: a run that closed with
// every criterion FAILED, or with only a report gate, has an intact record of not passing.
// Close stays permissive — an unfinished run must still be closable — so this is read by
// whatever acts on a pass (export's attestation, publish, CI).
function requiresTestFirst(runDir) {
  const asked = readConfig(runDir).requireTestFirst;
  const init = chain.first(runDir, 'init');
  return asked === true || (asked !== false && !!(init && init.payload.testFirstByDefault));
}

function completeness(runDir) {
  const verdict = (chain.last(runDir, 'verdict') || { payload: {} }).payload.verdict || null;
  const checks = chain.ofKind(runDir, 'check');
  const reds = chain.ofKind(runDir, 'red');
  const head = shippedTree(runDir);
  const edited = new Set(editedAfterRed(runDir).map((e) => e.id));
  const criteria = frozenCriteria(runDir).map((c) => {
    const last = checks.filter((r) => r.payload.id === c.id).pop();
    const testFirst = testFirstOf(c, last, reds, runDir);
    // Only a pass by command saw files; one recorded before content was sealed has nothing to compare.
    const bound = head && last && last.payload.result === 'PASS' && last.payload.by === 'command' && last.payload.content;
    return {
      id: c.id,
      result: last ? last.payload.result : 'unchecked',
      by: last ? last.payload.by : null,
      ...(testFirst ? { testFirst } : {}),
      ...(edited.has(c.id) ? { testEdited: true } : {}),
      ...(testFirst && testFirst !== 'proven' && last && last.payload.passesOnBase ? { passesOnBase: true } : {}),
      ...(bound ? { atHead: last.payload.content === head.tree } : {}),
      // A pass of a criterion the contract gave evidence to counts only with that evidence sealed.
      ...(c.evidence ? { evidence: last && last.payload.result === 'PASS' ? ((last.payload.evidence || []).length) : 0 } : {}),
    };
  });
  const requireTestFirst = requiresTestFirst(runDir);
  const wholeSuite = regressionFor(runDir, head);
  const explain = walkthrough.state(runDir);
  const passed =
    PASSING_VERDICTS.includes(verdict) &&
    (!wholeSuite.required || wholeSuite.passed) &&
    explain.ok &&
    criteria.length > 0 &&
    criteria.every((c) => c.result === 'PASS' && c.by !== 'asserted' && c.atHead !== false && c.evidence !== 0) &&
    criteria.every((c) => c.testFirst !== 'test-changed') &&
    (!requireTestFirst || criteria.every((c) => !c.testFirst || c.testFirst === 'proven'));
  const watched = watchedFiles(runDir);
  return { verdict, frozenCriteria: criteria.length, criteria, requireTestFirst, wholeSuite, explain, head, ...(watched.length ? { watched } : {}), ...quickState(runDir), passed };
}

function cmdVerify(runDir) {
  const report = integrityReport(runDir);
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  // process.exit() here would drop whatever a macOS pipe has not taken yet.
  process.exitCode = report.intact ? 0 : 4;
}

module.exports = {
  PASSING_VERDICTS,
  STAGE_PROOF,
  RED_KINDS,
  judgePromptPath,
  judgePromptProblems,
  regressionFor,
  testFirstOf,
  restartOf,
  integrityReport,
  completeness,
  requiresTestFirst,
  editedAfterRed,
  cmdVerify,
};
