'use strict';
// The verdict, close and archive commands.
const fs = require('fs');
const path = require('path');
const chain = require('./chain.js');
const { closedPath, sealedFile, requireChain, requireOpen, samePath, caps, runWorktree, FROZEN_CONTRACT } = require('./run_core.js');
const { judgeFindings } = require('./findings.js');
const { scopeLines, scopeRulings } = require('./scope_rulings.js');
const { decisionsPath } = require('./decisions.js');
const { agentTypeOf, dispatchPairs, openDispatches, describeOpen } = require('./dispatches.js');
const { boundsProblem, riskProblem, escalatedAfterVerdict } = require('./quick_bounds.js');
const walkthrough = require('./walkthrough.js');
const { reportProblem } = require('./report.js');

const VERDICTS = ['BLOCK', 'APPROVE_WITH_COMMENTS', 'APPROVE'];
// The judge's subagent type, as the dispatch hook records it at the head of the label.
const JUDGE_ROLE = /ticket-loop-qa/;
// A verdict is a claim that an independent judge read the frozen contract. Two things have to
// hold: this run's frozen contract, by path, is among the sealed inputs, and a QA judge was
// dispatched through the hook after the freeze and has neither sealed a verdict nor been given
// an outcome — a judge seals its verdict before it returns. Neither proves WHICH process typed
// the verdict — process identity is not available here — but a dispatch of any other agent
// does not back one.
function judgeDispatch(runDir, freeze) {
  const judged = new Set(chain.ofKind(runDir, 'verdict').map((r) => r.payload.dispatchSeq));
  const settledSeqs = new Set(chain.ofKind(runDir, 'outcome').map((r) => r.payload.dispatchSeq));
  const settled = new Set(dispatchPairs(runDir).filter((d) => d.seqs.some((s) => settledSeqs.has(s))).flatMap((d) => d.seqs));
  const judges = chain
    .ofKind(runDir, 'dispatch')
    .filter((r) => r.seq > freeze.seq && r.payload && r.payload.source === 'hook' && JUDGE_ROLE.test(agentTypeOf(r.payload.label)));
  return { judges, judge: judges.filter((r) => !judged.has(r.seq) && !settled.has(r.seq)).pop() || null };
}

function cmdVerdict(runDir, verdict, inputs, findingArgs = [], scopeArgs = []) {
  requireChain(runDir);
  requireOpen(runDir, 'verdict');
  const normalized = String(verdict || '').toUpperCase().replace(/[\s-]+/g, '_');
  if (!VERDICTS.includes(normalized)) {
    console.error(`ledger verdict: must be one of ${VERDICTS.join(', ')}`);
    process.exit(1);
  }
  const hashed = chain.hashEvidence(inputs);
  const missing = hashed.filter((e) => e.missing);
  if (missing.length) {
    console.error(`ledger verdict: judged-input files not found: ${missing.map((m) => m.file).join(', ')}`);
    process.exit(1);
  }
  const contract = FROZEN_CONTRACT.map((name) => path.join(path.resolve(runDir), name)).filter(
    (f, i) => i === 0 || fs.existsSync(f)
  );
  if (fs.existsSync(decisionsPath(runDir))) contract.push(decisionsPath(runDir));
  const unsealed = contract.filter((f) => !hashed.some((e) => samePath(e.file, f)));
  if (unsealed.length) {
    console.error(
      `ledger verdict: refusing to record a verdict that does not seal the frozen contract.\n` +
        `  Pass --inputs ${unsealed.join(' --inputs ')}. ` +
        `A verdict over nothing, or over a copy from elsewhere, cannot show which contract was judged.`
    );
    process.exit(1);
  }

  const freeze = chain.ofKind(runDir, 'gate').find((r) => r.payload.stage === 'freeze');
  if (!freeze) {
    console.error(`ledger verdict: refusing — nothing has been frozen yet, so there is no contract to judge.`);
    process.exit(1);
  }
  const { judges, judge } = judgeDispatch(runDir, freeze);
  if (!judge && judges.length) {
    const last = judges[judges.length - 1];
    const prior = chain.ofKind(runDir, 'verdict').find((r) => r.payload.dispatchSeq === last.seq);
    console.error(
      `ledger verdict: every QA judge dispatched since the freeze has already sealed a verdict or been given an outcome` +
        `${prior ? ` (seq ${last.seq} already sealed ${prior.payload.verdict} at seq ${prior.seq})` : ''} — ` +
        `a judge's verdict is recorded once. A re-review is a new dispatch, not a second seal.`
    );
    process.exit(1);
  }
  if (!judge) {
    console.error(
      `ledger verdict: refusing — no ticket-loop-qa judge was dispatched through the hook after the freeze ` +
        `(seq ${freeze.seq}), so no fresh-context judge can have run.\n` +
        `  Dispatch the QA agent (subagent_type ticket-loop-qa) and let it record the verdict itself.`
    );
    process.exit(3);
  }

  const judged = judgeFindings(normalized, findingArgs, { tree: runWorktree(runDir), baseSha: caps(runDir).baseSha, runDir });
  if (judged.error) {
    console.error(`ledger verdict: refusing — ${judged.error}`);
    process.exit(1);
  }

  const ruled = scopeRulings(scopeLines(runDir), scopeArgs, normalized !== 'BLOCK');
  if (ruled.error) {
    console.error(`ledger verdict: refusing — ${ruled.error}`);
    process.exit(1);
  }

  chain.append(runDir, 'verdict', {
    verdict: normalized,
    findings: judged.findings,
    scope: ruled.rulings,
    inputs: hashed,
    dispatchSeq: judge.seq,
    dispatchSource: judge.payload.source,
    promptSha256: judge.payload.promptSha256 || null,
  });
  console.log(
    `ledger: verdict ${normalized} recorded (${hashed.length} judged input(s) sealed, backed by the judge dispatched at seq ${judge.seq})`
  );
}

function writeCloseMarker(runDir, closeRec) {
  const marker = {
    '//': 'END-OF-RUN MARKER — written only by ledger.js close. The chain\'s close record is the authority; this file is how the hooks see it.',
    closedAt: closeRec.at,
    reportGateSeq: closeRec.payload.reportGateSeq,
    closeSeq: closeRec.seq,
    chainRecords: closeRec.seq,
    lastSeal: closeRec.hmac,
  };
  fs.writeFileSync(closedPath(runDir), JSON.stringify(marker, null, 2) + '\n');
}

// Ending the run has to cost a receipt, or it is just another file the orchestrator can write
// to get out from under the gates. The close is itself a chain record, so deleting the marker
// re-opens nothing: the ledger still refuses records, close rewrites the marker from the
// chain, and verify reports the removal.
function cmdClose(runDir) {
  requireChain(runDir);
  const sealedClose = chain.first(runDir, 'close');
  if (sealedClose && !fs.existsSync(closedPath(runDir))) {
    writeCloseMarker(runDir, sealedClose);
    console.log(
      `ledger: ${runDir} was closed in the chain (seq ${sealedClose.seq}) but its close marker was missing — ` +
        `marker rewritten from the chain. verify reports the removal.`
    );
    return;
  }
  if (sealedClose || fs.existsSync(closedPath(runDir))) {
    console.error(`ledger close: ${runDir} is already closed.`);
    process.exit(1);
  }
  const reportGate = chain.ofKind(runDir, 'gate').find((r) => r.payload.stage === 'report');
  if (!reportGate) {
    console.error(
      `ledger close: refusing to close ${runDir} — there is no sealed "report" gate receipt.\n` +
        `  Write report.md with report.js, then "ledger.js gate ${runDir} report --evidence ${path.join(runDir, 'report.md')}", ` +
        `then close.\n` +
        `  If this run is being abandoned rather than reported, use "ledger.js archive ${runDir}" instead.`
    );
    process.exit(3);
  }
  const outgrown = boundsProblem(runDir) || riskProblem(runDir);
  if (outgrown) {
    console.error(`ledger close: refusing to close ${runDir} — ${outgrown}`);
    process.exit(3);
  }
  const owed = walkthrough.closeProblem(runDir);
  if (owed) {
    console.error(`ledger close: refusing to close ${runDir} — ${owed}`);
    process.exit(3);
  }
  // A report gated by an earlier version has no `report` record to compare with.
  const outdated = chain.last(runDir, 'report') ? reportProblem(runDir) : null;
  if (outdated) {
    console.error(`ledger close: refusing to close ${runDir} — ${outdated}`);
    process.exit(3);
  }
  if (escalatedAfterVerdict(runDir)) {
    console.error(
      `ledger close: refusing to close ${runDir} — the run was escalated after its last verdict, so no judge has ruled on it as a full run.\n` +
        `  Check again and dispatch the judge (Stage 9), then report and close.`
    );
    process.exit(3);
  }
  const open = openDispatches(runDir);
  if (open.length) {
    console.error(
      `ledger close: refusing to close ${runDir} — ${open.length} dispatch(es) have no outcome:\n` +
        open.map((o) => `  - ${describeOpen(o)}`).join('\n') +
        `\n  Record each with "ledger.js outcome ${runDir} <seq> ok|died [note]" — died if it produced nothing — then close.`
    );
    process.exit(3);
  }
  const records = chain.records(runDir);
  // What the init receipt's files hash to as the run ends, so a later edit to the repo's profile
  // or policy is told apart from one made while the run was open.
  const initEvidence = ((chain.first(runDir, 'init') || { payload: {} }).payload.evidence || []).map((e) => sealedFile(runDir, e.file));
  const closeRec = chain.append(runDir, 'close', {
    reportGateSeq: reportGate.seq,
    verdict: (chain.last(runDir, 'verdict') || { payload: {} }).payload.verdict || null,
    records: records.length,
    controlPlane: chain.hashEvidence(initEvidence),
  });
  writeCloseMarker(runDir, closeRec);
  console.log(
    `ledger: closed ${runDir} (report receipt seq ${reportGate.seq}, close record seq ${closeRec.seq}). ` +
      `The dispatch budget and the control-plane freeze are released.`
  );
}

function cmdArchive(runDir) {
  if (!fs.existsSync(runDir)) {
    console.error(`ledger archive: ${runDir} does not exist`);
    process.exit(1);
  }
  let n = 1;
  while (fs.existsSync(`${runDir}._old_${n}`)) n++;
  const dest = `${runDir}._old_${n}`;
  fs.renameSync(runDir, dest);
  console.log(
    `ledger: archived ${runDir} → ${dest}. The receipt chain was NOT moved — ` +
      `"ledger.js init ${runDir} <baseSha> --restart" is required, and the restart is recorded.`
  );
}

module.exports = {
  VERDICTS,
  JUDGE_ROLE,
  judgeDispatch,
  cmdVerdict,
  writeCloseMarker,
  cmdClose,
  cmdArchive,
};
