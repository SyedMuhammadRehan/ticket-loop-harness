'use strict';
// Dispatches paired with their outcomes; which are open, stalled or on the wrong model.
const chain = require('./chain.js');
const policy = require('./policy.js');
const { runPolicy, readConfig } = require('./run_core.js');

// An unreturned dispatch older than this is reported as STALLED; dispatchPolicy.stallMinutes overrides.
const DEFAULT_STALL_MINUTES = 30;
function roleOf(label) {
  const m = /^\s*([a-z][\w-]*)\s*(?::|$)/i.exec(String(label || ''));
  return m ? m[1].toLowerCase() : 'unlabelled';
}

// The hook labels a dispatch `<subagent_type>: <description>`, and a plugin agent's type
// carries its own colon (`ticket-loop:ticket-loop-qa`), so the type ends at the first colon
// followed by a space.
function agentTypeOf(label) {
  const text = String(label || '');
  const m = /^\s*(.*?):(?:\s|$)/.exec(text);
  return (m ? m[1] : text).trim();
}

// SubagentStop may name an agent with or without its plugin prefix.
function sameAgentType(a, b) {
  if (!a || !b) return false;
  const bare = (t) => String(t).split(':').pop();
  return a === b || bare(a) === bare(b);
}

// One subagent call reaches the chain twice: the playbook's labelled `dispatch` before the
// call, then the hook's record at the tool call. A hook record pairs with the nearest earlier
// unpaired script record; the label comes from the script side, the prompt size from the hook.
// `model` is what the hook saw the Agent tool handed over: null for the session model, and
// absent entirely when no hook record exists to say.
function dispatchPairs(runDir) {
  const pairs = [];
  const unpairedScripts = [];
  for (const r of chain.ofKind(runDir, 'dispatch')) {
    const p = r.payload || {};
    if (p.source === 'hook') {
      const mate = unpairedScripts.pop();
      if (mate) {
        mate.seqs.push(r.seq);
        if (Number.isFinite(p.promptChars) && mate.promptChars == null) mate.promptChars = p.promptChars;
        mate.model = p.model || null;
        mate.agentType = agentTypeOf(p.label);
      } else {
        pairs.push({
          seqs: [r.seq],
          label: p.label,
          promptChars: Number.isFinite(p.promptChars) ? p.promptChars : null,
          model: p.model || null,
          agentType: agentTypeOf(p.label),
        });
      }
    } else {
      const entry = { seqs: [r.seq], label: p.label, promptChars: Number.isFinite(p.promptChars) ? p.promptChars : null };
      pairs.push(entry);
      unpairedScripts.push(entry);
    }
  }
  return pairs;
}

// An alias and the id it resolves to name one model (`haiku`, `claude-haiku-4-5-20251001`).
function sameModel(a, b) {
  return a === b || a.includes(b) || b.includes(a);
}

// The profile names a model per role; the hook records what the Agent tool was handed. A tier
// the profile did not choose, cheaper or dearer, is reported. Pairs with no hook record are
// skipped here: their independence is already reported on its own.
function modelProblems(runDir) {
  const models = readConfig(runDir).models || {};
  const loaded = runPolicy(runDir);
  const org = loaded && !loaded.error ? loaded.policy : null;
  const out = [];
  for (const d of dispatchPairs(runDir)) {
    if (d.model === undefined) continue;
    const role = roleOf(d.label);
    if (org && !policy.modelAllowed(org, role, d.model)) {
      out.push(
        `dispatch seq ${d.seqs[0]} (${role}) ran on ${d.model || 'the session model'} but the org policy allows only ` +
          `${policy.allowedFor(org, role).join(', ')} for ${role}`
      );
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(models, role)) continue;
    const expected = String(models[role] || '').trim().toLowerCase() || 'inherit';
    const actual = d.model ? String(d.model).toLowerCase() : null;
    const matches = expected === 'inherit' ? actual === null : actual !== null && sameModel(actual, expected);
    if (matches) continue;
    out.push(
      `dispatch seq ${d.seqs[0]} (${role}) ran on ${actual || 'the session model'} but the profile names ${expected} for ${role} — ` +
        `the tier was changed at dispatch`
    );
  }
  return out;
}

function stallMinutes(runDir) {
  const v = (readConfig(runDir).dispatchPolicy || {}).stallMinutes;
  return Number.isInteger(v) && v >= 0 ? v : DEFAULT_STALL_MINUTES;
}

// Dispatches with no outcome. `returned` is the SubagentStop hook's mark that the tool call
// came back; a dispatch that has neither returned nor been recorded past the stall threshold
// is STALLED. Only the orchestrator can say what a returned dispatch produced, so a return
// without an outcome stays open until it does.
// A `returned` record is a sign of life, not a finish: SubagentStop fires for a background
// agent shortly after it starts, long before its result arrives. So an open dispatch is
// judged by how long it has gone without one, from its last mark or, with none, its launch.
function openDispatches(runDir, now = Date.now()) {
  const atOf = new Map(chain.records(runDir).map((r) => [r.seq, r.at]));
  // A judge's sealed verdict is its outcome: it seals before it returns, and may stay in the
  // session talking to the person long after.
  const outcomes = new Set([...chain.ofKind(runDir, 'outcome'), ...chain.ofKind(runDir, 'verdict')].map((r) => r.payload.dispatchSeq));
  const lastSeen = new Map();
  for (const r of chain.ofKind(runDir, 'returned')) lastSeen.set(r.payload.dispatchSeq, r.at);
  const stallMs = stallMinutes(runDir) * 60000;
  return dispatchPairs(runDir)
    .filter((d) => !d.seqs.some((seq) => outcomes.has(seq)))
    .map((d) => {
      const at = atOf.get(d.seqs[0]);
      const seenAt = d.seqs.map((seq) => lastSeen.get(seq)).filter(Boolean).sort().pop() || null;
      const quietMs = Math.max(0, now - Date.parse(seenAt || at));
      return {
        seqs: d.seqs,
        label: d.label,
        agentType: d.agentType || null,
        at,
        minutesOpen: Math.round(Math.max(0, now - Date.parse(at)) / 60000),
        seenAt,
        minutesQuiet: Math.round(quietMs / 60000),
        stalled: quietMs >= stallMs,
      };
    });
}

function describeOpen(o) {
  const seq = o.seqs[0];
  const label = o.label || 'unlabelled';
  if (o.stalled) return `dispatch seq ${seq} (${label}) has no outcome and no sign of life for ${o.minutesQuiet} min — STALLED; record it as died if it is dead`;
  return `dispatch seq ${seq} (${label}) has no outcome recorded (out ${o.minutesOpen} min) — wait for it, or record what it produced`;
}

module.exports = {
  roleOf,
  agentTypeOf,
  sameAgentType,
  dispatchPairs,
  modelProblems,
  openDispatches,
  describeOpen,
};
