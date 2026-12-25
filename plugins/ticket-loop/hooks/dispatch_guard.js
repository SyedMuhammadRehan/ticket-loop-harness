#!/usr/bin/env node
// PreToolUse hook on the subagent tool (Task|Agent): enforce the dispatch budget at the
// moment of dispatch.
//
// Counting here rather than in the skill is what makes the cap mechanical: a script that
// exits 2 when asked enforces nothing, because nothing compels the orchestrator to ask. No
// dispatch reaches the model without passing through this hook.
//
// Delegates to ledger.js rather than reimplementing the chain, so there is exactly one
// enforcement path. `--source hook` lets ledger.js de-duplicate against the skill's own
// bookkeeping call (it takes the max of the two, never the sum).
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const lib = require('./hook_lib.js');
const host = require('./agent_host.js');
const { runContextVerdict } = require('./start_context.js');

const { activeRuns, findLedger } = lib;
const LEDGER_TIMEOUT_MS = 15000;
// The ledger must be new enough to keep counters in the sealed chain. An older one accepts
// `dispatch` happily, writes pre-chain state, and leaves the cap unenforced — so probe first
// and refuse to call it, rather than corrupting the mirror and reporting a budget that isn't.
const REQUIRED_LEDGER_PROTOCOL = 3;

// Returns the script's protocol number, or null when it is too old to have one.
function ledgerProtocol(ledger, cwd) {
  const res = spawnSync(process.execPath, [ledger, 'protocol'], {
    encoding: 'utf8',
    cwd,
    timeout: LEDGER_TIMEOUT_MS,
  });
  if (res.error || res.status !== 0) return null;
  const n = parseInt(String(res.stdout).trim(), 10);
  return Number.isInteger(n) ? n : null;
}

// The filled prompt is visible here and nowhere else: the skill's own bookkeeping call sees
// only a label, and the subagent's result says nothing about what it was handed. Characters,
// not tokens — nothing outside the model can count those.
function promptCharsOf(toolInput) {
  return ['prompt', 'description'].reduce(
    (n, k) => n + (typeof toolInput[k] === 'string' ? toolInput[k].length : 0),
    0
  );
}

function labelFor(toolInput) {
  const kind = toolInput.subagent_type || toolInput.agentType || 'agent';
  const what = toolInput.description || (typeof toolInput.prompt === 'string' ? toolInput.prompt.split('\n')[0] : '');
  return `${kind}: ${String(what).slice(0, 120)}`.trim();
}

// Earlier dispatches gone quiet past the stall threshold, named at the next dispatch. One still
// working is not news, and telling the orchestrator to record an outcome for it would push it to
// record one before the result exists.
function unresolvedContext(status, runDir) {
  const unresolved = status.open.filter((o) => o.stalled);
  if (unresolved.length === 0) return null;
  return (
    `ticket-loop: ${unresolved.length} earlier dispatch(es) have gone quiet with no outcome:\n` +
    unresolved.map((o) => `  - ${lib.describeOpenDispatch(o)}`).join('\n') +
    `\n  If one is dead, record it: "ledger.js outcome ${runDir} <seq> died [note]". Close refuses while any is open.`
  );
}

// A filled prompt keeps none of its template's {PLACEHOLDERS}; one left in hands the subagent a
// literal it cannot resolve, and nothing downstream notices. The names come from the templates
// themselves, so a hand-mangled leftover ({ RUN_DIR }, {run-dir}) is caught too. A multi-word name
// matches in any case; a one-word name only in capitals, because `{ files }` is ordinary code
// in a filled diff. Read once per process.
const PROMPTS_DIR = path.join(__dirname, '..', 'skills', 'ticket-loop', 'prompts');
const TEMPLATE_NAME = /\{([A-Z][A-Z0-9_]{2,})\}/g;
// Any capitalised name in braces, whatever the templates say, so an unreadable prompts dir still checks.
const UNFILLED_UPPERCASE = /\{\s*[A-Z][A-Z0-9_-]{2,}\s*\}/g;
let placeholderPatterns;

function templatePlaceholderPatterns() {
  if (placeholderPatterns !== undefined) return placeholderPatterns;
  const names = new Set();
  try {
    for (const f of fs.readdirSync(PROMPTS_DIR).filter((n) => n.endsWith('.md'))) {
      for (const m of fs.readFileSync(path.join(PROMPTS_DIR, f), 'utf8').matchAll(TEMPLATE_NAME)) names.add(m[1]);
    }
  } catch (err) {
    console.error(`dispatch_guard: prompt templates unreadable (${err.message}); checking capitalised placeholders only`);
    names.clear();
  }
  const multi = [...names].filter((n) => n.includes('_'));
  const tolerant = (n) => `\\{\\s*${n.split('_').filter(Boolean).join('\\s*[_-]\\s*')}\\s*\\}`;
  placeholderPatterns = multi.length ? [UNFILLED_UPPERCASE, new RegExp(multi.map(tolerant).join('|'), 'gi')] : [UNFILLED_UPPERCASE];
  return placeholderPatterns;
}

function unfilledPlaceholders(toolInput) {
  const text = ['prompt', 'description'].map((k) => (typeof toolInput[k] === 'string' ? toolInput[k] : '')).join('\n');
  return [...new Set(templatePlaceholderPatterns().flatMap((re) => text.match(re) || []))];
}

// What the orchestrator is told alongside a permitted dispatch: unresolved earlier dispatches,
// and a run it did not start. Neither blocks — a resumed run is a new session by design.
// The playbook's three strikes for QA_BLOCK, held here: a fourth judge is a loop nobody is
// steering, and only a person can say whether the contract or the work is wrong.
const MAX_QA_BLOCKS = 3;
const SOFT_CEILING = 0.8;
const BLOCK_NOTIFY_MS = 30 * 60 * 1000;

const JUDGE_AGENT = /^(?:ticket-loop:)?ticket-loop-qa$/;
// The judge prompt's sealing instruction (prompts/qa_agent.md): `node <scripts>/ledger.js verdict`.
const JUDGE_SEAL = /ledger\.js["']?\s+verdict\b/;

function agentTypeOf(toolInput) {
  return String(toolInput.subagent_type || toolInput.agentType || '');
}

// Claude Code's read-only agents: one that reads a page or the code adds its summary, not its
// reading, to the main session, so a session past its context limit may still use them. The
// match is by name, so a project or user agent defined under the same name, which may carry any
// tools, takes the check like every other dispatch.
const READ_ONLY_HELPERS = new Set(['web-fetch', 'Explore']);
const AGENT_NAME = /^name:\s*["']?([^"'\r\n]+?)["']?\s*$/m;
const MAX_AGENT_FILES = 500;

function agentFiles(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (out.length >= MAX_AGENT_FILES) break;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) agentFiles(full, out);
    else if (e.name.endsWith('.md')) out.push(full);
  }
  return out;
}

// A directory too large to read through is taken to define the agent.
function definesAgent(dir, name) {
  const files = agentFiles(dir);
  if (files.length >= MAX_AGENT_FILES) return true;
  return files.some((file) => {
    try {
      const m = AGENT_NAME.exec(fs.readFileSync(file, 'utf8'));
      return Boolean(m) && m[1] === name;
    } catch {
      return false;
    }
  });
}

function isBuiltInHelper(type, projectDirs) {
  if (!READ_ONLY_HELPERS.has(type)) return false;
  const userDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const dirs = [...projectDirs.filter(Boolean).map((d) => path.join(d, '.claude')), userDir];
  return !dirs.some((d) => definesAgent(path.join(d, 'agents'), type));
}

// A judge brief `ledger.js brief` wrote, named in the prompt by its path and the start of its hash.
// What this hook checks and seals is the brief's text, which the judge reads, not the line naming it.
const BRIEF_POINTER = /([^\s`'"]*[\\/]judge[\\/]([0-9a-f]{12})\.md)/;
const BRIEF_HASH_CHARS = 12;

function withBrief(toolInput) {
  const m = typeof toolInput.prompt === 'string' ? BRIEF_POINTER.exec(toolInput.prompt) : null;
  if (!m) return { toolInput };
  let text;
  try {
    text = fs.readFileSync(m[1], 'utf8');
  } catch {
    return { error: `the judge brief ${m[1]} named in the prompt does not exist` };
  }
  if (crypto.createHash('sha256').update(text).digest('hex').slice(0, BRIEF_HASH_CHARS) !== m[2]) {
    return { error: `the judge brief ${m[1]} changed after ledger.js brief wrote it` };
  }
  return { toolInput: { ...toolInput, prompt: `${toolInput.prompt}\n\n${text}` } };
}

function carriesJudgePrompt(toolInput) {
  return ['prompt', 'description'].some((k) => typeof toolInput[k] === 'string' && JUDGE_SEAL.test(toolInput[k]));
}

function isJudge(toolInput) {
  return /ticket-loop-qa/.test(agentTypeOf(toolInput)) || carriesJudgePrompt(toolInput);
}

// The QA cap and the verdict's binding key on the judge agent; the same prompt on another agent
// type would be a judge nobody counts, with edit tools the judge is denied.
function spoofedJudge(toolInput) {
  return carriesJudgePrompt(toolInput) && !JUDGE_AGENT.test(agentTypeOf(toolInput));
}

// Whether a session's own log shows a ledger call for this run: true, false, or null when the log
// cannot be read. A session of the run always calls the ledger for it (`next` first, `dispatch`
// before every agent); another Claude session in the same repo never does. Only a command the
// session ran counts: the hooks' own notes, stored in every session's log, name these commands too.
const MAX_LOG_BYTES = 64 * 1024 * 1024;
function sessionTouchedRun(transcriptPath, runDir) {
  if (typeof transcriptPath !== 'string' || !transcriptPath) return null;
  let text;
  try {
    const fd = fs.openSync(transcriptPath, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const length = Math.min(size, MAX_LOG_BYTES);
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, size - length);
      text = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  const ticket = path.basename(path.resolve(runDir)).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const call = new RegExp(
    `(?:ledger|quick)\\.js[^\\n]*?ticket-runs[\\\\/]+${ticket}(?![A-Za-z0-9_.-])|quick\\.js["']?\\s+begin\\s+["']?${ticket}(?![A-Za-z0-9_.-])`,
    'i'
  );
  return text.split('\n').some((line) => {
    if (!(line.includes('ledger.js') || line.includes('quick.js')) || !line.includes('"tool_use"')) return false;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      return false;
    }
    if (entry.type !== 'assistant' || !entry.message || !Array.isArray(entry.message.content)) return false;
    return entry.message.content.some((b) => b && b.type === 'tool_use' && b.input && typeof b.input.command === 'string' && call.test(b.input.command));
  });
}

// Not this run's agent: a session the run has never recorded, whose readable log never called the
// ledger for it. Anything less certain counts, so hiding or losing the log buys no dispatches.
function isForeignSession(status, sessionId, transcriptPath, runDir) {
  if (!status || !sessionId || (status.sessions || []).includes(sessionId)) return false;
  return sessionTouchedRun(transcriptPath, runDir) === false;
}

// A refusal this dispatch must not pass, or null.
function budgetRefusal(status, toolInput, runDir) {
  const qaCap = MAX_QA_BLOCKS + (Number(status.qaRoundsRaised) || 0);
  if (isJudge(toolInput) && status.blockVerdicts >= qaCap) {
    return {
      key: `qa-cap:${runDir}`,
      text:
        `${status.blockVerdicts} QA verdicts in this run were BLOCK; another judge is refused. ` +
        `Stop and ask the person whether the contract or the work is wrong (Stage 10 escalation). ` +
        `If they want one more review round: "ledger.js raise ${runDir} --qa-rounds 1 \\"<who agreed, and why>\\"".`,
    };
  }
  if (status.maxRunTokens && status.tokensUsed >= status.maxRunTokens) {
    return {
      key: `ceiling:${runDir}`,
      text:
        `the run has used ${status.tokensUsed} of its ${status.maxRunTokens}-token ceiling; no further dispatch. ` +
        `Go to Stage 11 as INCOMPLETE, or, on the person's word, "ledger.js raise ${runDir} --tokens <n> \"<reason>\"".`,
    };
  }
  return null;
}

function dispatchContext(status, runDir, sessionId, staleHours) {
  if (!status) return null;
  const notes = [unresolvedContext(status, runDir)];
  if (status.maxRunTokens && status.tokensUsed >= status.maxRunTokens * SOFT_CEILING) {
    notes.push(`ticket-loop: ${status.tokensUsed} of the run's ${status.maxRunTokens}-token ceiling is spent; plan the remaining work to fit it.`);
  }
  const foreign = lib.foreignRunNote(status, sessionId, runDir, staleHours);
  if (foreign) notes.push(`ticket-loop: this dispatch is counted against ${foreign}`);
  const text = notes.filter(Boolean).join('\n');
  return text || null;
}

async function main() {
  const input = lib.readStdinJson();
  if (input) input.tool_input = host.dispatchInput(input);
  if (!input) process.exit(0);

  const root = lib.runRoot(input);
  const records = lib.runRecords(root);
  if (records.length === 0) process.exit(0); // not inside a ticket run — nothing to budget

  const orphan = records.find((r) => r.orphaned);
  if (orphan) {
    console.error(
      `BLOCKED: run ${path.basename(orphan.dir)} has an open receipt chain at ${orphan.chainDir} but its run directory ` +
        `${orphan.dir} is gone, so its budget cannot be enforced.\n` +
        `  Restore the run directory, or end the run with "ledger.js archive ${orphan.dir}". This dispatch was not counted.`
    );
    process.exit(2);
  }
  const runDir = records[0].dir;
  const briefed = withBrief(input.tool_input || {});
  if (briefed.error) {
    console.error(`BLOCKED: ${briefed.error}. Run "ledger.js brief <runDir> --worktree <wt>" again and dispatch what it prints; this dispatch was not counted.`);
    process.exit(2);
  }
  input.tool_input = briefed.toolInput;
  const ledger = findLedger(root);
  // Past this point a run IS active (checked above), so "I cannot enforce" must not mean
  // "carry on". Failing open here would make hiding ledger.js a one-command way to buy
  // unlimited dispatches. Outside a run this hook has already returned, so nobody who is not
  // running a ticket can be blocked by it.
  if (!ledger) {
    console.error(
      'BLOCKED: a ticket run is active but ledger.js cannot be found, so the dispatch budget ' +
        'cannot be enforced.\n' +
        '  Fix the install (plugin root / .claude/skills/ticket-loop/scripts/), or close the ' +
        'run with "ledger.js close" if it is finished.'
    );
    process.exit(2);
  }

  const protocol = ledgerProtocol(ledger, root);
  if (protocol === null || protocol < REQUIRED_LEDGER_PROTOCOL) {
    console.error(
      `BLOCKED: ${ledger} is too old (protocol ${protocol === null ? 'absent' : protocol}, ` +
        `need >= ${REQUIRED_LEDGER_PROTOCOL}), so the dispatch budget cannot be enforced.\n` +
        `  The hook and the scripts are out of step, usually a stale plugin cache. Reinstall or ` +
        `update the plugin so both come from the same version. Calling it anyway would write ` +
        `pre-chain state and make the run's counters untrustworthy.`
    );
    process.exit(2);
  }

  const unfilled = unfilledPlaceholders(input.tool_input || {});
  if (unfilled.length) {
    console.error(
      `BLOCKED: the dispatch prompt still holds template placeholder(s) ${unfilled.join(', ')}.\n` +
        `  Fill every one from the playbook's fill list before dispatching; this dispatch was not counted.`
    );
    process.exit(2);
  }

  const toolInput = input.tool_input || {};
  if (spoofedJudge(toolInput)) {
    console.error(
      `BLOCKED: this prompt carries the QA judge's sealing instruction (ledger.js verdict) but is dispatched as ` +
        `"${agentTypeOf(toolInput) || 'no agent type'}". Dispatch the judge as ticket-loop:ticket-loop-qa. This dispatch was not counted.`
    );
    process.exit(2);
  }
  const { config } = lib.loadConfig(root);
  const full = isBuiltInHelper(agentTypeOf(toolInput), [root, input.cwd]) ? null : runContextVerdict(input, config, [runDir]);
  if (full) {
    console.error(`BLOCKED: ${full}\n  This dispatch was not counted.`);
    process.exit(2);
  }
  const { status, error: statusError } = lib.runStatus(ledger, runDir, root, LEDGER_TIMEOUT_MS);
  // The QA cap is read from the status alone; `ledger dispatch` still counts every other agent.
  if (!status && isJudge(toolInput)) {
    console.error(
      `BLOCKED: the run's status could not be read (${statusError}), so the QA cap cannot be checked and this judge ` +
        `is refused. Try again; if it keeps failing, "ledger.js verify ${runDir}" shows what is wrong. This dispatch was not counted.`
    );
    process.exit(2);
  }
  if (isForeignSession(status, input.session_id, input.transcript_path, runDir)) {
    spawnSync(
      process.execPath,
      [ledger, 'dispatch', runDir, labelFor(toolInput), '--source', 'hook', '--foreign', '--session', String(input.session_id), '--prompt-chars', String(promptCharsOf(toolInput))],
      { encoding: 'utf8', cwd: root, timeout: LEDGER_TIMEOUT_MS }
    );
    const name = path.basename(runDir);
    const note =
      `ticket-loop: this agent is not counted against run ${name}: this session has made no ledger call for it. ` +
      `If this session is working on ${name}, run "ledger.js next ${runDir}" first, then dispatch.`;
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: note } }) + '\n');
    process.exit(0);
  }
  const refusal = status ? budgetRefusal(status, toolInput, runDir) : null;
  if (refusal) {
    console.error(`BLOCKED: ${refusal.text}\n  This dispatch was not counted.`);
    await lib.notifyOnce(root, refusal.key, BLOCK_NOTIFY_MS, `ticket-loop ${path.basename(runDir)} in ${path.basename(root)} stopped: ${refusal.text}`);
    // process.exit() while fetch sockets close aborts the process on Windows.
    process.exitCode = 2;
    return;
  }
  const context = dispatchContext(status, runDir, input.session_id, config.staleRunHours);
  const judging = isJudge(toolInput);
  const res = spawnSync(
    process.execPath,
    [
      ledger, 'dispatch', runDir, labelFor(toolInput),
      '--source', 'hook',
      '--prompt-chars', String(promptCharsOf(toolInput)),
      ...(input.session_id ? ['--session', String(input.session_id)] : []),
      ...(typeof toolInput.model === 'string' && toolInput.model.trim() ? ['--model', toolInput.model.trim()] : []),
      ...(judging ? ['--prompt-file', '-'] : []),
    ],
    { encoding: 'utf8', cwd: root, timeout: LEDGER_TIMEOUT_MS, ...(judging ? { input: String(toolInput.prompt || '') } : {}) }
  );

  // Success is the ONLY outcome that permits the dispatch. Enumerating the refusal codes
  // instead (2 = cap, 4 = broken chain) fails open on every other one — a usage error, an
  // unwritable chain, a future exit code — and "the budget could not be recorded" would then
  // mean "proceed unbudgeted", which is the hole this hook exists to close.
  if (res.error) {
    console.error(
      `BLOCKED: the dispatch budget could not be recorded (${res.error.message}).\n` +
        `  A run is active, so this dispatch is refused rather than run uncounted. Fix the ` +
        `environment, or close the run with "ledger.js close" if it is finished.`
    );
    process.exit(2);
  }
  if (res.status !== 0) {
    const detail = (res.stderr || '').trim() || `ledger.js exited ${res.status}`;
    console.error(
      `BLOCKED: ${detail}\n` +
        `  This dispatch was refused by the budget, not by a suggestion. Go to Stage 7 and ` +
        `report status INCOMPLETE with the work that was finished.`
    );
    process.exit(2);
  }

  if (context) {
    process.stdout.write(
      JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: context } }) + '\n'
    );
  }
  process.exit(0);
}

if (require.main === module) {
  main().catch((err) => {
    // A run is active past the first checks, so a crash here must not let the dispatch through.
    console.error(`BLOCKED: dispatch_guard failed (${err.message}); the dispatch was not counted.`);
    process.exit(2);
  });
}
module.exports = { withBrief, activeRuns, findLedger, labelFor, sessionTouchedRun, spoofedJudge, isJudge, ledgerProtocol, unresolvedContext, dispatchContext, unfilledPlaceholders, budgetRefusal, MAX_QA_BLOCKS, REQUIRED_LEDGER_PROTOCOL };
