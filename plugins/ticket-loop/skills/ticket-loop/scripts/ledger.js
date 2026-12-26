#!/usr/bin/env node
// Mechanical budget + stage-receipt enforcement (zero deps).
//
// The counters are derived from the HMAC-sealed receipt chain in <gitdir>/ticket-loop/,
// NOT from budget.json. budget.json is a human-readable MIRROR: editing it changes
// nothing, and `verify` reports the disagreement. The caps themselves are recorded in the
// chain's init receipt, so raising them by editing a file no longer works.
//
//   ledger.js init <runDir> [baseSha] [--restart] [--off-base "<why>" | --stack-on <branch>] [--keep-context "<why>"] [--follow-up-of <TICKET>]  create the chain (refuses to reset)
//   ledger.js dispatch <runDir> [label]            +1 dispatch; exit 2 at the cap
//   ledger.js replan <runDir> [reason]             +1 re-plan;  exit 2 at the cap
//   ledger.js gate <runDir> <stage> [--evidence f] record that a stage completed
//   ledger.js require <runDir> <stage>             exit 3 unless that stage was recorded
//   ledger.js check <runDir> <id> <result> --by <m> [--cwd <dir>] [--timeout-ms <n>]
//                                                  record a result AND how it was reached;
//                                                  --by command runs the criterion's frozen run:
//   ledger.js baseline <runDir> --cwd <wt>         whole suite + analyzer on the untouched base
//   ledger.js suite <runDir> --cwd <wt>            the same at the tip, compared with the baseline
//   ledger.js verdict <runDir> <v> [--inputs f] [--finding x] [--scope x]  record the QA verdict, what it judged, its findings, its ruling on each out-of-scope line
//   ledger.js close <runDir>                       end the run (needs a report receipt)
//   ledger.js archive <runDir>                     sanctioned CLEAN-RESTART move
//   ledger.js status <runDir>                      counters as JSON
//   ledger.js cost <runDir> [--worktree <path>]    what the run spent
//   ledger.js qascope <runDir> [--worktree <path>] how widely the QA judge should read
//   ledger.js qascope --base <ref> [--worktree <path>]  same, with no run behind it
//   ledger.js clear <runDir> <glob> <reason>       record a human's GATE A/C risk clearance
//   ledger.js revise <runDir> <file> --reason ".."  account for an edit to a sealed document
//   ledger.js outcome <runDir> <seq> <ok|died>     what a dispatch actually produced
//   ledger.js returned <runDir>                    the subagent tool returned (SubagentStop hook)
//   ledger.js verify <runDir>                      chain integrity + tamper report
//   ledger.js keygen                               create this machine's Ed25519 signing key
//   ledger.js approval <runDir> --question .. --choice n ..   a person's answer from a notify channel
//   ledger.js raise <runDir> --tokens <n>|--qa-rounds <n> <reason> [--approval <seq>]  a person lifts the token ceiling or the judge cap
//   ledger.js consent <runDir> --push yes|no --pr yes|no --ticket yes|no "<who said so>"  per-run publish answers
//   ledger.js explain <runDir> full|short|no "<who said so>"  per-run walkthrough answer
//   ledger.js export <runDir> --out <file>         signed bundle of a closed run, for verify_bundle.js
//   ledger.js protocol                             compatibility probe for the hooks
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const chain = require('./chain.js');
const papercuts = require('./papercuts.js');
const regression = require('./regression.js');
const {
  closedPath,
  isClosed,
  sealedFile,
  caps,
  requireChain,
  requireOpen,
  readConfig,
  samePath,
  UNREVISABLE,
} = require('./run_core.js');
const { runCriterion } = require('./criterion_runner.js');
const { cmdInit } = require('./init_run.js');
const { VERDICTS, cmdVerdict, cmdClose, cmdArchive } = require('./verdict_close.js');
const { cmdDecision, parseDecision } = require('./decisions.js');
const { cmdRed, cmdCheck, cmdCheckAll, cmdBaseline, cmdSuite, cmdPatch } = require('./checks.js');
const { cmdKeygen, cmdExport } = require('./export_run.js');
const { cmdKeepContext } = require('./run_context.js');
const { boundsProblem, riskProblem, cmdQuick, cmdEscalate } = require('./quick_bounds.js');
const {
  PASSING_VERDICTS,
  STAGE_PROOF,
  judgePromptPath,
  regressionFor,
  integrityReport,
  completeness,
  cmdVerify,
} = require('./integrity.js');
const {
  cmdApproval,
  PUBLISH_ACTS,
  publishAllowed,
  cmdConsent,
  cmdRaise,
  cmdClear,
} = require('./approvals.js');
const { dispatchCount, counters, tokenStats, mirrorBudget, cmdCost } = require('./budget.js');
const { cmdQaScope } = require('./qa_scope.js');
const { sameAgentType, dispatchPairs, openDispatches } = require('./dispatches.js');
const walkthrough = require('./walkthrough.js');
const { reportProblem } = require('./report.js');
const { cmdBrief } = require('./judge_prompt.js');

// Bumped when the contract between the hooks and this script changes (chain-backed counters,
// --source de-duplication, the closed.json end-of-run marker). dispatch_guard refuses to trust
// an older script rather than silently writing old-format state and leaving the budget
// unenforced.
const LEDGER_PROTOCOL = 3;

const STAGES = ['intake', 'survey', 'design', 'approach', 'validate', 'freeze', 'implement', 'verify', 'qa', 'explain', 'report'];
const DISPATCH_OUTCOMES = ['ok', 'died'];
const MIN_REVISION_REASON = 8;


function sealJudgePrompt(runDir, text) {
  const sha256 = crypto.createHash('sha256').update(text).digest('hex');
  const file = judgePromptPath(runDir, sha256);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, text);
  return sha256;
}

function cmdDispatch(runDir, label, opts) {
  requireChain(runDir);
  requireOpen(runDir, 'dispatch');
  const { maxDispatches } = caps(runDir);
  const promptChars = Number(opts && opts.promptChars);
  // Another session's agent, seen by the hook in this repo: on the record, outside the budget.
  if (opts && opts.foreign) {
    if (opts.source !== 'hook') {
      console.error('ledger dispatch: --foreign is recorded only by the dispatch hook');
      process.exit(1);
    }
    chain.append(runDir, 'foreign-dispatch', {
      label: label || null,
      session: opts.session || null,
      promptChars: Number.isFinite(promptChars) && promptChars >= 0 ? promptChars : null,
    });
    console.log(`ledger: another session's dispatch recorded, not counted against ${path.basename(path.resolve(runDir))}`);
    return;
  }
  const payload = {
    label: label || null,
    source: opts && opts.source ? opts.source : 'script',
    session: (opts && opts.session) || null,
    // Only the hook sees the filled prompt, so a script-recorded dispatch leaves this null
    // rather than guessing — an invented zero would read as a free dispatch.
    promptChars: Number.isFinite(promptChars) && promptChars >= 0 ? promptChars : null,
    // The model the Agent tool was handed, as the hook saw it; null is the session model.
    model: (opts && opts.model) || null,
    ...(opts && opts.promptFile ? { promptSha256: sealJudgePrompt(runDir, fs.readFileSync(opts.promptFile === '-' ? 0 : opts.promptFile, 'utf8')) } : {}),
  };
  // Count and append under one lock: parallel dispatches that each read the count first would
  // all see room under the cap and all append.
  const counted = chain.withLock(runDir, () => {
    const { count } = dispatchCount(runDir);
    if (count >= maxDispatches) return { refused: count };
    const { seq } = chain.appendUnlocked(runDir, 'dispatch', payload);
    return { seq, used: dispatchCount(runDir).count };
  });
  if (counted.refused !== undefined) {
    console.error(
      `HARD BUDGET: ${counted.refused}/${maxDispatches} dispatches used — do NOT dispatch. Go to Stage 7 with status INCOMPLETE.`
    );
    process.exit(2);
  }
  mirrorBudget(runDir);
  console.log(`ledger: dispatch OK at seq ${counted.seq} — ${counted.used}/${maxDispatches} used`);
}

function cmdReplan(runDir, reason) {
  requireChain(runDir);
  requireOpen(runDir, 'replan');
  const { maxReplans } = caps(runDir);
  const used = chain.ofKind(runDir, 'replan').length;
  if (used >= maxReplans) {
    console.error(
      `CIRCUIT BREAKER: ${used}/${maxReplans} re-plans used — do NOT re-plan again. Go to Stage 7 with status INCOMPLETE.`
    );
    process.exit(2);
  }
  chain.append(runDir, 'replan', { reason: reason || null });
  mirrorBudget(runDir);
  console.log(`ledger: replan OK — ${used + 1}/${maxReplans} used`);
}

function cmdGate(runDir, stage, evidence) {
  requireChain(runDir);
  requireOpen(runDir, 'gate');
  if (!STAGES.includes(stage)) {
    console.error(`ledger gate: unknown stage "${stage}" — one of ${STAGES.join(', ')}`);
    process.exit(1);
  }
  const hashed = chain.hashEvidence(evidence);
  const missing = hashed.filter((e) => e.missing);
  if (missing.length) {
    console.error(
      `ledger gate: refusing to record "${stage}" — evidence not found: ${missing.map((m) => m.file).join(', ')}. ` +
        `A receipt must reference real files.`
    );
    process.exit(1);
  }

  const proof = STAGE_PROOF[stage] || {};
  const refuse = (why) => {
    console.error(`ledger gate: refusing to record "${stage}" — ${why}${proof.how ? `\n  ${proof.how}` : ''}`);
    process.exit(1);
  };
  if (proof.artifact) {
    const want = path.join(path.resolve(runDir), proof.artifact);
    const hit = hashed.find((e) => samePath(e.file, want));
    if (!hit) {
      refuse(
        `no ${proof.artifact} from this run dir among the sealed evidence. Pass it: ` +
          `--evidence ${want}. A stage receipt with nothing attached, or a file of that name from ` +
          `elsewhere, attests only that this command ran.`
      );
    }
    if (fs.statSync(want).size === 0) refuse(`${want} is empty, so the stage produced nothing`);
    if (proof.validated && !chain.ofKind(runDir, 'validate').some((r) => r.payload && r.payload.sha256 === hit.sha256)) {
      refuse(`${want} matches no validate receipt — only the draft validate_done.js accepted may be frozen`);
    }
  }
  if (proof.anyEvidence && hashed.length === 0) {
    refuse('no --evidence at all, so the receipt proves nothing happened');
  }
  if (proof.receipt && chain.ofKind(runDir, proof.receipt).length === 0) {
    refuse(`there is no sealed "${proof.receipt}" record in the chain yet`);
  }
  if (stage === 'verify') {
    const whole = regressionFor(runDir);
    const unrun = whole.required ? ['test', 'analyze'].filter((part) => ['missing', 'stale'].includes(whole[part])) : [];
    if (unrun.length) refuse(regression.explain(unrun[0], whole[unrun[0]]));
    const outgrown = boundsProblem(runDir) || riskProblem(runDir);
    if (outgrown) refuse(outgrown);
  }
  if (stage === 'verify' && !chain.ofKind(runDir, 'decision').length) {
    console.error(
      `ledger gate: refusing to record "verify" — no decision is recorded. Record each choice the build made that the ` +
        `contract did not fix (a default, a scope cut, a requirement read one way) with ` +
        `"ledger.js decision ${runDir} \\"C<n>: <choice> | why: <reason>\\"", or "ledger.js decision ${runDir} none".`
    );
    process.exit(1);
  }

  if (stage === 'report') {
    const owed = walkthrough.closeProblem(runDir) || reportProblem(runDir);
    if (owed) refuse(owed);
  }
  let explained = null;
  if (stage === 'explain') {
    if (!walkthrough.requiredMode(runDir)) refuse('this run owes no walkthrough: the person answered no, or the profile defaults to no');
    const verdict = chain.last(runDir, 'verdict');
    if (!verdict || !PASSING_VERDICTS.includes(verdict.payload.verdict)) refuse('the walkthrough describes code a judge passed, and the last verdict is not a pass');
    const checked = walkthrough.check(runDir);
    if (!checked.passed) refuse(`walkthrough.js check fails on ${checked.file}:\n${checked.problems.map((p) => `  - ${p}`).join('\n')}`);
    explained = { file: checked.file, sha256: checked.sha256, tree: checked.tree, mode: checked.mode, excerpts: checked.excerpts };
  }

  chain.append(runDir, 'gate', { stage, evidence: hashed, ...(explained ? { walkthrough: explained } : {}) });
  console.log(`ledger: gate "${stage}" recorded${hashed.length ? ` (${hashed.length} evidence file(s) sealed)` : ''}`);
  if (stage === 'survey') skipDesignWithoutSource(runDir);
}

// The profile already answers whether there is a design to read.
function skipDesignWithoutSource(runDir) {
  const settled = [...chain.ofKind(runDir, 'gate'), ...chain.ofKind(runDir, 'skip')].some((r) => r.payload.stage === 'design');
  if (settled || readConfig(runDir).designSource !== 'none') return;
  const reason = 'LOGIC-ONLY: the profile sets designSource to none';
  chain.append(runDir, 'skip', { stage: 'design', reason });
  console.log(`ledger: stage "design" skipped — ${reason}`);
}

// Asked once, before the freeze, so the answer cannot become "no" once the work is known.
function cmdExplain(runDir, mode, reason) {
  requireChain(runDir);
  requireOpen(runDir, 'explain');
  const refuse = (why) => {
    console.error(`ledger explain: ${why}`);
    process.exit(1);
  };
  if (!walkthrough.MODES.includes(mode)) refuse(`the answer must be one of ${walkthrough.MODES.join(', ')}`);
  if (chain.ofKind(runDir, 'explain').length) refuse('this run already recorded its walkthrough answer; it is asked once, at the start');
  if (chain.ofKind(runDir, 'gate').some((r) => r.payload.stage === 'freeze')) refuse('the contract is frozen; the walkthrough question is asked at the start of a run, not once the work is known');
  if (!reason || !reason.trim()) refuse('need who answered, and where');
  chain.append(runDir, 'explain', { mode, reason: reason.trim() });
  console.log(`ledger: walkthrough answer recorded — ${mode}`);
}

// Receipts that sealed this file, oldest first.
function sealsOf(runDir, records, file) {
  const out = [];
  for (const r of records) {
    for (const e of (r.payload && (r.payload.evidence || r.payload.inputs)) || []) {
      if (samePath(sealedFile(runDir, e.file), file)) out.push({ record: r, evidence: e });
    }
  }
  return out;
}

// Record that a sealed document legitimately changed: several files a gate seals keep growing
// afterwards (ledger.md per attempt, approach.md under "## Revisions"). The receipt covers the
// ONE content hash it was recorded against, so a later edit is TAMPERED again.
function cmdRevise(runDir, file, reason) {
  requireChain(runDir);
  requireOpen(runDir, 'revise');
  if (!file) {
    console.error('ledger revise: need the file that changed, e.g. "ledger.js revise <runDir> <runDir>/approach.md --reason \\"...\\""');
    process.exit(1);
  }
  // Every document a gate seals lives in the run dir, so a bare name means the one there.
  const inRunDir = path.resolve(runDir, file);
  const abs = !path.isAbsolute(file) && fs.existsSync(inRunDir) ? inRunDir : path.resolve(file);
  if (!fs.existsSync(abs)) {
    console.error(`ledger revise: ${file} does not exist — a revision must describe a real file.`);
    process.exit(1);
  }
  if (UNREVISABLE.some((re) => re.test(abs.replace(/\\/g, '/')))) {
    console.error(
      `ledger revise: ${file} is frozen — it may not be revised at all.\n` +
        `  The frozen contract cannot be restated after the freeze, and control-plane state has its own ` +
        `checks in "verify" that a reason string would launder. New criteria are appended with ` +
        `"ledger.js addition ${runDir} \\"- [ ] C<n> (kind): ... | run: ...\\"".`
    );
    process.exit(1);
  }
  if (!reason || reason.trim().replace(/[^a-z0-9]/gi, '').length < MIN_REVISION_REASON) {
    console.error(
      `ledger revise: need a reason a human can act on — what changed in ${path.basename(abs)}, and why.\n` +
        `  "wip" or "fix" is the absence of one wearing the syntax.`
    );
    process.exit(1);
  }

  const records = chain.records(runDir);
  const seals = sealsOf(runDir, records, abs);
  if (seals.length === 0) {
    console.error(
      `ledger revise: no receipt ever sealed ${file}, so there is nothing to revise.\n` +
        `  Only a file a gate committed to can drift, and only that drift needs accounting for.`
    );
    process.exit(1);
  }

  const now = chain.sha256File(abs);
  const prior = records.filter((r) => r.kind === 'revise' && samePath(sealedFile(runDir, r.payload.file), abs)).pop();
  const expected = prior ? prior.payload.sha256 : seals[seals.length - 1].evidence.sha256;
  if (now === expected) {
    console.error(
      `ledger revise: ${path.basename(abs)} is unchanged since it was last sealed — nothing to record.\n` +
        `  Make the edit first; a receipt recorded ahead of the change would not cover it.`
    );
    process.exit(1);
  }

  chain.append(runDir, 'revise', {
    file: abs.replace(/\\/g, '/'),
    sha256: now,
    reason: reason.trim(),
    supersedes: (prior || seals[seals.length - 1].record).seq,
  });
  console.log(`ledger: revision of ${path.basename(abs)} recorded — it will show in the report's Integrity section`);
}

// Additive by construction: the only write this command makes is an append, and the receipt
// seals the result, so a verdict-sealed additions file can grow without becoming TAMPERED
// while any other change to it still is.
const CRITERION_LINE = /^- \[ \] (C\d+) \((test|analyzer|runtime|token|manual)\):.+\|\s*run:\s*\S/;
const CRITERION_ID = (id) => new RegExp(`^- \\[[ x]\\] ${id} `, 'm');

function cmdAddition(runDir, line) {
  requireChain(runDir);
  requireOpen(runDir, 'addition');
  const text = String(line || '').trim();
  // One criterion per call: a second line would ride into the contract unchecked.
  const m = /[\r\n]/.test(text) ? null : CRITERION_LINE.exec(text);
  if (!m) {
    console.error(
      'ledger addition: the line must be one criterion, on one line, in the done-list shape:\n' +
        '  "- [ ] C<n> (test|analyzer|runtime|token|manual): when <trigger>, the system shall <response> | run: <command>"'
    );
    process.exit(1);
  }
  const file = path.join(runDir, 'done-additions.md');
  if (!fs.existsSync(file)) {
    console.error(`ledger addition: ${file} does not exist — the freeze creates it, so nothing is frozen yet.`);
    process.exit(1);
  }
  const abs = path.resolve(file);
  const records = chain.records(runDir);
  const seals = sealsOf(runDir, records, abs);
  const priorAdd = records.filter((r) => r.kind === 'addition').pop();
  const expected = priorAdd ? priorAdd.payload.sha256 : seals.length ? seals[seals.length - 1].evidence.sha256 : null;
  const current = fs.readFileSync(abs, 'utf8');
  if (expected && chain.sha256File(abs) !== expected) {
    console.error(
      `ledger addition: done-additions.md differs from what was last sealed — it was hand-edited. ` +
        `That edit is TAMPERED and appending cannot re-seal it; restore the sealed content first.`
    );
    process.exit(1);
  }
  const approvedPath = path.join(runDir, 'done.approved.md');
  const approved = fs.existsSync(approvedPath) ? fs.readFileSync(approvedPath, 'utf8') : '';
  if (CRITERION_ID(m[1]).test(approved) || CRITERION_ID(m[1]).test(current)) {
    console.error(`ledger addition: ${m[1]} already exists in the contract — a new criterion needs a new id.`);
    process.exit(1);
  }
  fs.appendFileSync(abs, `${current.endsWith('\n') || current === '' ? '' : '\n'}${text}\n`);
  const sealedBy = priorAdd ? `addition (seq ${priorAdd.seq})` : seals.length ? `${seals[seals.length - 1].record.kind} (seq ${seals[seals.length - 1].record.seq})` : 'nothing yet';
  chain.append(runDir, 'addition', {
    file: abs.replace(/\\/g, '/'),
    id: m[1],
    line: text,
    sha256: chain.sha256File(abs),
    reason: `criterion ${m[1]} appended after ${sealedBy}`,
  });
  console.log(`ledger: ${m[1]} appended to done-additions.md and sealed — the next judge reads it from disk`);
}

// Known only after the dispatch returns, so it is a separate record. It never changes the
// count — refunding a spent slot would make the budget negotiable after the fact.
// Refused rather than stored as null: null means "not measured".
function wholeNumberFlag(value, flag) {
  if (value === undefined) return null;
  if (!/^\d+$/.test(String(value))) {
    console.error(`ledger outcome: ${flag} must be a whole number as the tool reported it, got "${value}"`);
    process.exit(1);
  }
  return Number(value);
}

function cmdOutcome(runDir, seqArg, outcome, note, opts) {
  requireChain(runDir);
  requireOpen(runDir, 'outcome');
  const normalized = String(outcome || '').toLowerCase();
  if (!DISPATCH_OUTCOMES.includes(normalized)) {
    console.error(`ledger outcome: outcome must be one of ${DISPATCH_OUTCOMES.join(', ')}`);
    process.exit(1);
  }
  const tokens = wholeNumberFlag(opts && opts.tokens, '--tokens');
  // A dispatch that ran spent something; zero would undercount the ceiling as an explicit claim.
  if (tokens === 0) {
    console.error('ledger outcome: --tokens must be above zero; leave it out when the tool reported no figure');
    process.exit(1);
  }
  const ms = wholeNumberFlag(opts && opts.ms, '--ms');
  const seq = Number(seqArg);
  const target = chain.records(runDir).find((r) => r.seq === seq);
  if (!target || target.kind !== 'dispatch') {
    const settled = new Set(chain.ofKind(runDir, 'outcome').map((r) => r.payload.dispatchSeq));
    const owed = dispatchPairs(runDir).filter((d) => !d.seqs.some((s) => settled.has(s)));
    console.error(
      `ledger outcome: seq ${seqArg} is ${target ? `a "${target.kind}" record` : 'not in the chain'}, not a dispatch.\n` +
        `  Dispatches with no outcome: ${owed.map((d) => `${d.seqs[0]} (${d.label || 'unlabelled'})`).join(', ') || 'none'}.`
    );
    process.exit(1);
  }
  // The playbook's labelled record and the hook's record are one dispatch, so an outcome on
  // either seq settles both.
  const pair = dispatchPairs(runDir).find((d) => d.seqs.includes(seq)) || { seqs: [seq] };
  const prior = chain.ofKind(runDir, 'outcome').find((r) => pair.seqs.includes(r.payload.dispatchSeq));
  if (prior) {
    const same = prior.payload.dispatchSeq === seq ? '' : ` (seq ${prior.payload.dispatchSeq} is the same dispatch's other record)`;
    console.error(
      `ledger outcome: the dispatch at seq ${seq} already has an outcome${same} — it is recorded once and not revised.`
    );
    process.exit(1);
  }
  chain.append(runDir, 'outcome', { dispatchSeq: seq, outcome: normalized, note: note || null, tokens, ms });
  console.log(
    `ledger: dispatch seq ${seq} recorded as ${normalized}` +
      `${tokens != null ? ` (${tokens} tokens${ms != null ? `, ${ms} ms` : ''})` : ''}` +
      `${normalized === 'died' ? ' (it still spent its budget slot)' : ''}`
  );
}

// Marks the dispatch an agent belongs to: the one an earlier mark from the same agent named;
// else the oldest never-marked dispatch of the agent's own type; else the oldest never marked.
// Parallel launches of one type can swap labels, never counts; the outcome the orchestrator
// records names its seq itself.
function cmdReturned(runDir, opts) {
  requireChain(runDir);
  requireOpen(runDir, 'returned');
  const open = openDispatches(runDir);
  const agentId = opts && opts.agentId;
  const agentType = opts && opts.agentType;
  const known = agentId ? chain.ofKind(runDir, 'returned').find((r) => r.payload.agentId === agentId) : null;
  const unmarked = open.filter((o) => !o.seenAt);
  const target = known
    ? open.find((o) => o.seqs.includes(known.payload.dispatchSeq))
    : unmarked.find((o) => sameAgentType(o.agentType, agentType)) || unmarked[0];
  if (!target) {
    console.log('ledger: no dispatch is out — nothing to mark');
    return;
  }
  const messageChars = Number(opts && opts.messageChars);
  chain.append(runDir, 'returned', {
    dispatchSeq: target.seqs[0],
    session: (opts && opts.session) || null,
    agentId: (opts && opts.agentId) || null,
    agentType: (opts && opts.agentType) || null,
    messageChars: Number.isFinite(messageChars) && messageChars >= 0 ? messageChars : null,
  });
  console.log(`ledger: dispatch seq ${target.seqs[0]} seen — its outcome is recorded when its result arrives`);
}

function cmdRequire(runDir, stage) {
  requireChain(runDir);
  const hit = chain.ofKind(runDir, 'gate').find((r) => r.payload.stage === stage);
  if (!hit) {
    console.error(
      `ledger: stage "${stage}" has no receipt — it did not happen (or was not recorded). ` +
        `Complete it and run "ledger.js gate ${runDir} ${stage}" before continuing.`
    );
    process.exit(3);
  }
  console.log(`ledger: stage "${stage}" receipt present (seq ${hit.seq}, ${hit.at})`);
}

// A stage passed over leaves a sealed reason, so the record shows a decision where a gate would
// have been and `next` can tell "skipped" from "not reached".
const MIN_SKIP_REASON = 8;
// Every stage is checked before any is recorded, so a refused one leaves none half-skipped.
function cmdSkip(runDir, stageArg, reason) {
  requireChain(runDir);
  requireOpen(runDir, 'skip');
  const refuse = (why) => {
    console.error(`ledger skip: ${why}`);
    process.exit(1);
  };
  const skippable = Object.keys(require('./next.js').SKIPPABLE);
  const stages = [...new Set(String(stageArg).split(','))];
  for (const stage of stages) {
    if (!skippable.includes(stage)) refuse(`"${stage}" cannot be skipped; only ${skippable.join(', ')} can`);
    if (chain.ofKind(runDir, 'gate').some((r) => r.payload.stage === stage)) refuse(`"${stage}" already has a gate receipt; it happened`);
    if (chain.ofKind(runDir, 'skip').some((r) => r.payload.stage === stage)) refuse(`"${stage}" is already recorded as skipped`);
  }
  const why = String(reason || '').trim();
  if (why.replace(/[^a-z0-9]/gi, '').length < MIN_SKIP_REASON) refuse(`need the reason "${stageArg}" does not apply to this ticket`);
  for (const stage of stages) {
    chain.append(runDir, 'skip', { stage, reason: why });
    console.log(`ledger: stage "${stage}" skipped — ${why}`);
  }
  if (stages.includes('survey')) skipDesignWithoutSource(runDir);
}

// Read-only, and never an error for an ordinary state: the playbook asks this before every stage.
function cmdNext(runDir, asJson, full) {
  const next = require('./next.js');
  const missing = next.stageFilesMissing();
  if (missing.length) {
    console.error(`ledger next: the playbook's stage files are missing (${missing.join(', ')}); reinstall the plugin.`);
    process.exit(1);
  }
  if (chain.exists(runDir)) requireChain(runDir);
  const state = next.nextStep(runDir, { isClosed, counters, completeness, readConfig }, { full });
  process.stdout.write(asJson ? JSON.stringify(state, null, 2) + '\n' : next.render(state));
}

// Hands an open run to a new session: where it stands, what the build decided, what the last judge
// found, and what was in flight, in one file the next session reads first.
function cmdPause(runDir, note) {
  requireChain(runDir);
  requireOpen(runDir, 'pause');
  const said = String(note || '').trim();
  if (!said) {
    console.error('ledger pause: say what is in flight and what comes next, with --note "<text>"; the next session starts from it.');
    process.exit(1);
  }
  const next = require('./next.js');
  const state = next.nextStep(runDir, { isClosed, counters, completeness, readConfig });
  const ticket = path.basename(path.resolve(runDir));
  const decisionsFile = path.join(runDir, 'decisions.md');
  const verdict = chain.last(runDir, 'verdict');
  const findings = ((verdict && verdict.payload.findings) || []).map((f) => `- [${f.severity}] ${f.anchor} — ${f.text} (${f.origin})`);
  const text = [
    `# Resume ${ticket}`,
    '',
    `Paused ${new Date().toISOString()}. Start a new session, run /ticket-loop ${ticket}, choose RESUME, and read this first.`,
    '',
    '## In flight',
    '',
    said,
    '',
    '## Where the run stands',
    '',
    next.render(state).trimEnd(),
    '',
    '## Decisions so far',
    '',
    fs.existsSync(decisionsFile) ? fs.readFileSync(decisionsFile, 'utf8').replace(/^# Decisions\s*/, '').trimEnd() || '- none' : '- none recorded yet',
    '',
    `## Last verdict${verdict ? ` (${verdict.payload.verdict}, seq ${verdict.seq})` : ''}`,
    '',
    findings.length ? findings.join('\n') : '- none',
    '',
  ].join('\n');
  const file = path.join(runDir, 'resume.md');
  fs.writeFileSync(file, text);
  const rec = chain.append(runDir, 'pause', { file: file.replace(/\\/g, '/'), sha256: chain.sha256File(file), note: said });
  console.log(`ledger: run paused at seq ${rec.seq}; ${file} written. Tell the person: start a new session and run /ticket-loop ${ticket}, choosing RESUME.`);
}

function cmdSlice(runDir, id, globs) {
  requireChain(runDir);
  requireOpen(runDir, 'slice');
  const sliceId = String(id || '').trim();
  const files = [
    ...new Set(
      (globs || [])
        .flatMap((g) => String(g).split(','))
        .map((g) => g.trim().replace(/\\/g, '/'))
        .filter(Boolean)
    ),
  ];
  if (!sliceId) {
    console.error('ledger slice: a slice needs an id — the criterion it implements, e.g. C3');
    process.exit(1);
  }
  if (!files.length) {
    console.error('ledger slice: name the files or globs the slice is expected to touch with --files');
    process.exit(1);
  }
  chain.append(runDir, 'slice', { id: sliceId, files });
  console.log(`ledger: slice ${sliceId} declared over ${files.join(', ')}`);
}

function cmdStatus(runDir) {
  requireChain(runDir);
  process.stdout.write(JSON.stringify(counters(runDir), null, 2) + '\n');
}

// Several criteria in one call, `C1,C3` or `C1 C3`: one model turn instead of one per criterion.
// Each is recorded exactly as a call of its own would record it, in order, stopping at the first refused.
function idsOf(rest) {
  const ids = rest.flatMap((r) => String(r).split(',')).map((s) => s.trim()).filter(Boolean);
  return ids.length ? ids : [undefined];
}

// Every line is checked before any is written, so a bad one leaves none of them half-recorded.
function decide(runDir, lines, byPerson) {
  const bad = lines.find((l) => !parseDecision(l));
  if (bad !== undefined && lines.length > 1) {
    console.error(`ledger decision: "${bad}" is not one decision on one line ("C<n>|AC#<n>: <choice> | why: <reason>", or "none"); nothing was recorded`);
    process.exit(1);
  }
  for (const line of lines) cmdDecision(runDir, line, byPerson);
}

// Collect repeated "--flag value" pairs and strip them from the positional args.
function takeFlag(argv, flag) {
  const values = [];
  for (let i = argv.length - 1; i >= 0; i--) {
    if (argv[i] === flag && argv[i + 1] !== undefined) {
      values.unshift(argv[i + 1]);
      argv.splice(i, 2);
    }
  }
  return values;
}

function main() {
  const argv = process.argv.slice(2);
  const restart = argv.includes('--restart');
  if (restart) argv.splice(argv.indexOf('--restart'), 1);
  const offBase = takeFlag(argv, '--off-base')[0];
  const stackOn = takeFlag(argv, '--stack-on')[0];
  const keepContext = takeFlag(argv, '--keep-context')[0];
  const followUpOf = takeFlag(argv, '--follow-up-of')[0];
  const foreign = argv.includes('--foreign');
  if (foreign) argv.splice(argv.indexOf('--foreign'), 1);
  const promptFile = takeFlag(argv, '--prompt-file')[0];
  const source = takeFlag(argv, '--source')[0];
  const promptChars = takeFlag(argv, '--prompt-chars')[0];
  const checkMethod = takeFlag(argv, '--by')[0];
  const checkCwd = takeFlag(argv, '--cwd')[0];
  const timeoutMs = takeFlag(argv, '--timeout-ms')[0];
  const atBase = argv.includes('--at-base');
  if (atBase) argv.splice(argv.indexOf('--at-base'), 1);
  const worktree = takeFlag(argv, '--worktree')[0];
  const baseRef = takeFlag(argv, '--base')[0];
  const evidence = takeFlag(argv, '--evidence');
  const inputs = takeFlag(argv, '--inputs');
  const findingArgs = takeFlag(argv, '--finding');
  const scopeArgs = takeFlag(argv, '--scope');
  const byPerson = takeFlag(argv, '--by-person')[0];
  const pauseNote = takeFlag(argv, '--note')[0];
  const revisionReason = takeFlag(argv, '--reason')[0];
  const tokens = takeFlag(argv, '--tokens')[0];
  const qaRounds = takeFlag(argv, '--qa-rounds')[0];
  const ms = takeFlag(argv, '--ms')[0];
  const agentId = takeFlag(argv, '--agent')[0];
  const agentType = takeFlag(argv, '--type')[0];
  const messageChars = takeFlag(argv, '--message-chars')[0];
  const session = takeFlag(argv, '--session')[0];
  const forgeable = argv.includes('--forgeable');
  if (forgeable) argv.splice(argv.indexOf('--forgeable'), 1);
  const approvalArgs = {
    question: takeFlag(argv, '--question')[0],
    choice: takeFlag(argv, '--choice')[0],
    choiceText: takeFlag(argv, '--choice-text')[0],
    channel: takeFlag(argv, '--channel')[0],
    sender: takeFlag(argv, '--sender')[0],
    nonce: takeFlag(argv, '--nonce')[0],
    forgeable,
  };
  const approvalSeq = takeFlag(argv, '--approval')[0];
  const consentAnswers = { push: takeFlag(argv, '--push')[0], pr: takeFlag(argv, '--pr')[0], ticket: takeFlag(argv, '--ticket')[0] };
  const model = takeFlag(argv, '--model')[0];
  const outFile = takeFlag(argv, '--out')[0];
  const sliceFiles = takeFlag(argv, '--files');
  const repoRoot = takeFlag(argv, '--repo')[0];
  const decisionLines = takeFlag(argv, '--decision');
  const asJson = argv.includes('--json');
  if (asJson) argv.splice(argv.indexOf('--json'), 1);
  const [cmd, runDir, ...rest] = argv;

  // Takes no runDir: it is the compatibility probe the hooks run before trusting this script.
  if (cmd === 'protocol') {
    process.stdout.write(`${LEDGER_PROTOCOL}\n`);
    return;
  }
  if (cmd === 'keygen') return cmdKeygen();
  // Read-only, and with --repo it spans every run, so it needs no chain and no single runDir.
  if (cmd === 'papercuts') {
    if (!repoRoot && !runDir) {
      console.error('usage: ledger.js papercuts <runDir> | papercuts --repo <repoRoot>');
      process.exit(1);
    }
    const listed = repoRoot ? papercuts.readRepo(path.resolve(repoRoot)) : { runDir, ...papercuts.readRun(runDir) };
    process.stdout.write(JSON.stringify(listed, null, 2) + '\n');
    return;
  }

  // `qascope --base <ref>` reviews a diff with no run behind it, so it takes no runDir.
  if (!cmd || (!runDir && !(cmd === 'qascope' && baseRef))) {
    console.error(
      'usage: ledger.js init <runDir> [baseSha] [--restart] | dispatch <runDir> [label] | replan <runDir> [reason]\n' +
        '       ledger.js qascope <runDir> | qascope --base <ref> [--worktree <path>]\n' +
        '       ledger.js brief <runDir> [--worktree <path>]  (writes the judge\'s brief and prints the dispatch)\n' +
        '       ledger.js next <runDir> [--json]  (the stage the run is at and the stage file to read)\n' +
        '       ledger.js gate <runDir> <stage> [--evidence <file>]... | require <runDir> <stage>\n' +
        '       ledger.js skip <runDir> <survey|design|approach> "<why it does not apply>"\n' +
        '       ledger.js red <runDir> <id>[,<id>...] --cwd <worktree> [--at-base]  (the test must fail; --at-base runs it on the base code)\n' +
        '       ledger.js check <runDir> <id> <PASS|FAIL|SKIPPED> --by <command|observed|human|asserted> [note]\n' +
        '                 --by command also takes --cwd <dir> [--timeout-ms <n>]: the ledger runs the frozen run: command\n' +
        '       ledger.js baseline <runDir> --cwd <worktree>  (before any change: the whole suite and analyzer on the base)\n' +
        '       ledger.js suite <runDir> --cwd <worktree>  (at the tip: the same, compared with the baseline)\n' +
        '       ledger.js verdict <runDir> <verdict> [--inputs <file>]... [--finding "[BLOCK|COMMENT] <file:line|C<n>> — <text>"]...\n' +
        '                 [--scope "<n> — <ruling on out-of-scope line n>"]...  (a passing verdict rules on every line)\n' +
        '       ledger.js close <runDir> | archive <runDir> | status <runDir> | verify <runDir> | protocol\n' +
        '       ledger.js keygen | export <runDir> --out <file> [--worktree <path>]\n' +
        '       ledger.js pause <runDir> --note "<what is in flight>"  (hand the run to a new session; writes resume.md)\n' +
        '       ledger.js keep-context <runDir> --reason "<what the person said>"  (the person chose to keep this session past its limit)\n' +
        '       ledger.js quick <runDir> "<the change, and why it is small>" | escalate <runDir> "<why it is not>"\n' +
        '       ledger.js patch <runDir> --out <file>  (the change, base to the worktree, for a person to apply and commit)\n' +
        '       ledger.js approval <runDir> --question <q> --choice <n> --channel <c> --sender <s> --nonce <x> [--forgeable]\n' +
        '       ledger.js raise <runDir> --tokens <n>|--qa-rounds <n> "<reason>" [--approval <seq>]\n' +
        '       ledger.js consent <runDir> --push yes|no --pr yes|no --ticket yes|no "<who answered>" [--approval <seq>]\n' +
        '       ledger.js explain <runDir> full|short|no "<who answered>"  (the walkthrough question, asked at the start)\n' +
        '       ledger.js cost <runDir> [--worktree <path>] | clear <runDir> <glob> <reason>\n' +
        '       ledger.js revise <runDir> <file> --reason "<why>"\n' +
        '       ledger.js outcome <runDir> <dispatchSeq> <ok|died> [note] [--tokens <n>] [--ms <n>]\n' +
        '       ledger.js returned <runDir> [--agent <id>] [--type <agentType>] [--message-chars <n>] [--session <id>]\n' +
        '       ledger.js slice <runDir> <id>[,<id>...] --files <glob>[,<glob>]...\n' +
        '       ledger.js addition <runDir> "- [ ] C<n> (kind): <criterion> | run: <command>"\n' +
        '       ledger.js decision <runDir> "C<n>|AC#<n>: <what was chosen> | why: <reason>" [--by-person "<who answered>"] | decision <runDir> none\n' +
        '       ledger.js decision <runDir> --decision "<line>" --decision "<line>"...  (several in one call)'
    );
    process.exit(1);
  }

  switch (cmd) {
    case 'init':
      return cmdInit(runDir, rest[0], { restart, offBase, stackOn, keepContext, followUpOf });
    case 'dispatch':
      return cmdDispatch(runDir, rest.join(' '), { source, promptChars, session, model, foreign, promptFile });
    case 'replan':
      return cmdReplan(runDir, rest.join(' '));
    case 'gate':
      cmdGate(runDir, rest[0], evidence);
      return cmdNext(runDir, false, false);
    case 'require':
      return cmdRequire(runDir, rest[0]);
    case 'skip':
      cmdSkip(runDir, rest[0], rest.slice(1).join(' '));
      return cmdNext(runDir, false, false);
    case 'next':
      return cmdNext(runDir, asJson, argv.includes('--full'));
    case 'red':
      for (const id of idsOf(rest)) cmdRed(runDir, id, { cwd: checkCwd, timeoutMs, atBase });
      return;
    case 'baseline':
      return cmdBaseline(runDir, { cwd: checkCwd, timeoutMs });
    case 'suite':
      return cmdSuite(runDir, { cwd: checkCwd, timeoutMs });
    case 'check':
      if (rest[0] === '--all') return cmdCheckAll(runDir, rest.slice(1), { cwd: checkCwd, timeoutMs, method: checkMethod });
      return cmdCheck(runDir, rest[0], rest[1], checkMethod, rest.slice(2).join(' '), { cwd: checkCwd, timeoutMs });
    case 'verdict':
      return cmdVerdict(runDir, rest[0], inputs, findingArgs, scopeArgs);
    case 'close':
      return cmdClose(runDir);
    case 'archive':
      return cmdArchive(runDir);
    case 'status':
      return cmdStatus(runDir);
    case 'cost':
      return cmdCost(runDir, worktree);
    case 'qascope':
      return cmdQaScope(runDir, worktree, baseRef);
    case 'brief':
      return cmdBrief(runDir, worktree);
    case 'clear':
      return cmdClear(runDir, rest[0], rest.slice(1).join(' '), approvalSeq);
    case 'approval':
      return cmdApproval(runDir, approvalArgs);
    case 'consent':
      return cmdConsent(runDir, consentAnswers, rest.join(' '), approvalSeq);
    case 'explain':
      return cmdExplain(runDir, rest[0], rest.slice(1).join(' '));
    case 'raise':
      return cmdRaise(runDir, tokens, rest.join(' '), approvalSeq, qaRounds);
    case 'revise':
      return cmdRevise(runDir, rest[0], revisionReason);
    case 'outcome':
      return cmdOutcome(runDir, rest[0], rest[1], rest.slice(2).join(' '), { tokens, ms });
    case 'returned':
      return cmdReturned(runDir, { agentId, agentType, messageChars, session });
    case 'slice':
      for (const id of idsOf(rest)) cmdSlice(runDir, id, sliceFiles);
      return;
    case 'decision':
      return decide(runDir, decisionLines.length ? decisionLines : [rest.join(' ')], byPerson);
    case 'addition':
      return cmdAddition(runDir, rest.join(' '));
    case 'verify':
      return cmdVerify(runDir);
    case 'export':
      return cmdExport(runDir, outFile, worktree);
    case 'pause':
      return cmdPause(runDir, pauseNote);
    case 'keep-context':
      return cmdKeepContext(runDir, revisionReason);
    case 'quick':
      return cmdQuick(runDir, rest.join(' '));
    case 'escalate':
      return cmdEscalate(runDir, rest.join(' '));
    case 'patch':
      return cmdPatch(runDir, outFile);
    default:
      console.error(`ledger.js: unknown command "${cmd}"`);
      process.exit(1);
  }
}

if (require.main === module) main();
module.exports = {
  counters,
  caps,
  dispatchCount,
  openDispatches,
  closedPath,
  isClosed,
  integrityReport,
  completeness,
  tokenStats,
  dispatchPairs,
  readConfig,
  regressionFor,
  runCriterion,
  publishAllowed,
  PUBLISH_ACTS,
  PASSING_VERDICTS,
  STAGES,
  VERDICTS,
  LEDGER_PROTOCOL,
};
