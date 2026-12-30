'use strict';
// The approval, consent, raise and clear commands.
const chain = require('./chain.js');
const policy = require('./policy.js');
const { caps, requireChain, requireOpen, readConfig, riskPathsFromConfig, mirrorClearances } = require('./run_core.js');
const { tokenCeiling, orgTokenCap } = require('./budget.js');

// A phone answer backs one clearance or raise, and only while it is fresh; `approvalMinutes` in
// the profile overrides.
const DEFAULT_APPROVAL_MINUTES = 60;
// A person's answer, as notify.js received it: the question, the option chosen, the channel and
// sender it came from, and the one-time code it carried. `forgeable` marks a channel the agent
// itself could have posted on; such an answer is recorded but cannot back a clearance.
function cmdApproval(runDir, a) {
  requireChain(runDir);
  requireOpen(runDir, 'approval');
  const choice = Number(a.choice);
  const missing = ['question', 'channel', 'sender', 'nonce'].filter((k) => !a[k] || !String(a[k]).trim());
  if (missing.length || !Number.isInteger(choice) || choice < 1) {
    console.error(`ledger approval: need --question, --choice <n>, --channel, --sender and --nonce${missing.length ? ` (missing ${missing.join(', ')})` : ''}`);
    process.exit(1);
  }
  chain.append(runDir, 'approval', {
    question: a.question,
    choice,
    choiceText: a.choiceText || null,
    channel: a.channel,
    sender: a.sender,
    nonce: a.nonce,
    forgeable: !!a.forgeable,
  });
  console.log(`ledger: approval recorded (seq ${chain.last(runDir, 'approval').seq}) — choice ${choice} from ${a.channel}`);
}

// The approval a clearance or raise cites: recorded, from a channel the agent could not post on,
// still fresh, and not already spent on another act.
function usableApproval(runDir, approvalSeq, what) {
  const approval = chain.ofKind(runDir, 'approval').find((r) => r.seq === Number(approvalSeq));
  const fail = (msg) => {
    console.error(`ledger ${what}: ${msg}`);
    process.exit(1);
  };
  if (!approval) fail(`seq ${approvalSeq} is not a recorded approval`);
  if (approval.payload.forgeable) {
    fail(`the approval at seq ${approvalSeq} came on ${approval.payload.channel}, which the agent itself could have posted on; it cannot back a ${what}`);
  }
  const limit = Number(readConfig(runDir).approvalMinutes);
  const minutes = Number.isInteger(limit) && limit >= 0 ? limit : DEFAULT_APPROVAL_MINUTES;
  if (Date.now() - Date.parse(approval.at) > minutes * 60000) {
    fail(`the approval at seq ${approvalSeq} is older than ${minutes} min; ask again`);
  }
  const spent = [...chain.ofKind(runDir, 'clearance'), ...chain.ofKind(runDir, 'raise'), ...chain.ofKind(runDir, 'consent')].find((r) => r.payload.approvalSeq === approval.seq);
  if (spent) fail(`the approval at seq ${approvalSeq} already backed the ${spent.kind} at seq ${spent.seq}; one answer, one act`);
  return approval;
}

const PUBLISH_ACTS = ['push', 'pr', 'ticket'];

// What the profile, under the org policy, lets a run publish. An act missing here cannot be
// consented to, so no answer given mid-run can widen what the repo allows.
function publishAllowed(runDir) {
  const list = ((readConfig(runDir).publish || {}).allowed) || [];
  return PUBLISH_ACTS.filter((a) => Array.isArray(list) && list.includes(a));
}

// The person's answers to the three publish questions, asked once at the start of a run. Each act
// is answered on its own; anything not answered yes is a no.
function cmdConsent(runDir, answers, reason, approvalSeq) {
  requireChain(runDir);
  requireOpen(runDir, 'consent');
  if (chain.ofKind(runDir, 'consent').length) {
    console.error('ledger consent: this run already recorded its publish answers; they are asked once, at the start');
    process.exit(1);
  }
  if (chain.ofKind(runDir, 'gate').some((r) => r.payload.stage === 'freeze')) {
    console.error('ledger consent: the contract is frozen; the publish questions are asked at the start of a run, before the work is known');
    process.exit(1);
  }
  if (!reason || !reason.trim()) {
    console.error('ledger consent: need a reason — who answered, and where');
    process.exit(1);
  }
  const allowed = publishAllowed(runDir);
  const acts = {};
  for (const act of PUBLISH_ACTS) {
    const raw = String(answers[act] || 'no').toLowerCase();
    if (!['yes', 'no'].includes(raw)) {
      console.error(`ledger consent: --${act} must be yes or no`);
      process.exit(1);
    }
    if (raw === 'yes' && !allowed.includes(act)) {
      console.error(`ledger consent: the profile does not allow "${act}" (publish.allowed is [${allowed.join(', ')}]); a run cannot be given more than the repo allows`);
      process.exit(1);
    }
    acts[act] = raw === 'yes';
  }
  const approval = approvalSeq !== undefined ? usableApproval(runDir, approvalSeq, 'consent') : null;
  chain.append(runDir, 'consent', { acts, reason: reason.trim(), ...(approval ? { approvalSeq: approval.seq, approvedVia: approval.payload.channel } : {}) });
  console.log(`ledger: publish consent recorded — ${PUBLISH_ACTS.map((a) => `${a} ${acts[a] ? 'yes' : 'no'}`).join(', ')}`);
}

function cmdRaise(runDir, tokensArg, reason, approvalSeq, qaRoundsArg) {
  requireChain(runDir);
  requireOpen(runDir, 'raise');
  if (!reason || !reason.trim()) {
    console.error('ledger raise: need a reason — who agreed to spend more, and on what');
    process.exit(1);
  }
  if (qaRoundsArg !== undefined) return raiseQaRounds(runDir, qaRoundsArg, reason, approvalSeq);
  const tokens = Number(tokensArg);
  if (!Number.isInteger(tokens) || tokens <= 0) {
    console.error('ledger raise: --tokens must be a whole number above zero');
    process.exit(1);
  }
  const orgCap = orgTokenCap(runDir);
  const before = tokenCeiling(runDir).maxRunTokens;
  if (orgCap !== null && before !== null && before + tokens > orgCap) {
    console.error(
      `ledger raise: the org policy caps a run at ${orgCap} tokens and this run's ceiling is ${before}; ` +
        `a raise of ${tokens} would pass it. ${orgCap - before > 0 ? `At most ${orgCap - before} more can be raised.` : 'Nothing more can be raised.'}`
    );
    process.exit(1);
  }
  const approval = approvalSeq !== undefined ? usableApproval(runDir, approvalSeq, 'raise') : null;
  chain.append(runDir, 'raise', { tokens, reason: reason.trim(), ...(approval ? { approvalSeq: approval.seq, approvedVia: approval.payload.channel } : {}) });
  const { tokensUsed, maxRunTokens } = tokenCeiling(runDir);
  console.log(`ledger: token ceiling raised by ${tokens} — ${tokensUsed} of ${maxRunTokens === null ? 'no ceiling' : maxRunTokens} used`);
}

// Each round lets one more judge past the BLOCK cap.
function raiseQaRounds(runDir, roundsArg, reason, approvalSeq) {
  const qaRounds = Number(roundsArg);
  if (!Number.isInteger(qaRounds) || qaRounds <= 0) {
    console.error('ledger raise: --qa-rounds must be a whole number above zero');
    process.exit(1);
  }
  const approval = approvalSeq !== undefined ? usableApproval(runDir, approvalSeq, 'raise') : null;
  chain.append(runDir, 'raise', { qaRounds, reason: reason.trim(), ...(approval ? { approvalSeq: approval.seq, approvedVia: approval.payload.channel } : {}) });
  console.log(`ledger: ${qaRounds} more judge round(s) allowed past the BLOCK cap`);
}

// GATE A/C clearance for a risk-tier area. freeze_guard denies edits under riskPaths until one
// of these exists, so this is the recorded act that unlocks it — and it lands in the sealed
// chain, so the report shows exactly what was cleared and why. The orchestrator is told never
// to run this without asking a human; that part is not mechanical, and the receipt is what
// makes skipping it visible afterwards.
// Anything but the lenient word asks for the approval, so a misspelt setting is not a way round it.
function clearanceNeedsApproval(runDir) {
  const setting = readConfig(runDir).riskClearance;
  return setting !== undefined && setting !== 'recorded';
}

function cmdClear(runDir, glob, reason, approvalSeq) {
  requireChain(runDir);
  requireOpen(runDir, 'clear');
  if (!glob) {
    console.error('ledger clear: need the riskPaths glob to clear, e.g. "lib/ui/auth/**"');
    process.exit(1);
  }
  // Only a glob the profile actually declares may be cleared. Without this, `clear "**"`
  // would grant one blanket exemption over every risk area, and the per-glob guarantee would
  // hold for the literals in the README and nothing else.
  const declared = riskPathsFromConfig(runDir);
  if (!declared.includes(glob)) {
    console.error(
      `ledger clear: "${glob}" is not one of the profile's riskPaths, so there is nothing to ` +
        `clear.\n  Declared: ${declared.length ? declared.map((g) => `"${g}"`).join(', ') : '(none)'}\n` +
        `  Clear an area exactly as the profile spells it — a broader pattern would open the rest.`
    );
    process.exit(1);
  }
  if (!reason || !reason.trim()) {
    console.error('ledger clear: need a reason — what did the human approve, and why is it safe?');
    process.exit(1);
  }
  let approval = null;
  if (approvalSeq === undefined && clearanceNeedsApproval(runDir)) {
    console.error(
      'ledger clear: this repo\'s profile sets riskClearance to "approval", so a clearance needs --approval <seq>: ' +
        'the sealed answer of a person asked with `notify.js ask ... --run <runDir>`. Nothing typed here stands in for it.'
    );
    process.exit(1);
  }
  if (approvalSeq !== undefined) {
    approval = usableApproval(runDir, approvalSeq, 'clearance');
    if (!String(approval.payload.question).includes(glob)) {
      console.error(`ledger clear: the approval at seq ${approvalSeq} asked "${approval.payload.question}", which does not name ${glob}`);
      process.exit(1);
    }
  }
  chain.append(runDir, 'clearance', { glob, reason: reason.trim(), ...(approval ? { approvalSeq: approval.seq, approvedVia: approval.payload.channel } : {}) });
  mirrorClearances(runDir);
  console.log(`ledger: cleared "${glob}" — recorded in the chain and mirrored for the hooks`);
}

module.exports = {
  cmdApproval,
  usableApproval,
  PUBLISH_ACTS,
  publishAllowed,
  cmdConsent,
  cmdRaise,
  cmdClear,
};
