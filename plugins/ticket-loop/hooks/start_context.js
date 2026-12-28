'use strict';
// A run should start in a session that is not already carrying earlier work. Every later call
// re-sends that context, which makes it the largest cost a run can carry, and everything the run
// needs is in its files. Fresh sessions reached `init` at 78,000–155,000 tokens; one carrying a
// day of other tickets reached it at 378,000.
//
// This is a cost check, not a safety gate: an unreadable log, an unknown size or a malformed
// payload lets the run start.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
// A hand-copied hook set without the scripts has no keep-context records: the base limit holds.
let runContext = null;
try {
  runContext = require(path.join(__dirname, '..', 'skills', 'ticket-loop', 'scripts', 'run_context.js'));
} catch {
  runContext = null;
}
const DEFAULT_RUN_LIMIT = runContext ? runContext.DEFAULT_RUN_LIMIT : 250000;
const STEP = runContext ? runContext.RUN_CONTEXT_STEP : 0;

const DEFAULT_LIMIT = 200000;
const TAIL_BYTES = 4 * 1024 * 1024;
const RUN_START = /\b(?:ledger\.js["']?\s+init|quick\.js["']?\s+begin)\b/;
const STARTED = /^\s*(?:&\s*)?["']?node(?:\.exe)?["']?\s[^|;&]*?(?:ledger\.js["']?\s+init|quick\.js["']?\s+begin)\s+((?:"[^"]*"|'[^']*'|[^|;&"'])+)/i;
const ARGUMENT = /"[^"]*"|'[^']*'|\S+/g;
// The one flag of a run start that takes no value; every other is followed by one.
const BARE_FLAG = '--restart';
const SEEN_NAME_CHARS = 16;
const KEEP = /--keep-context\b/;

// Where a hook leaves word that it saw a run start, for the run's first record to find. A
// session whose hooks never run (a cloud thread, hooks not trusted, a skill copied without them)
// leaves none.
const SEEN_REL = path.join('.claude', 'ticket-loop', 'hook-seen');

// The ticket a command starts: the last part of the run dir or the ticket id it names.
function startedTicket(command) {
  const m = typeof command === 'string' ? STARTED.exec(command) : null;
  const args = m ? m[1].match(ARGUMENT) || [] : [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      if (args[i] !== BARE_FLAG) i++;
      continue;
    }
    return args[i].replace(/^["']|["']$/g, '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || null;
  }
  return null;
}

function seenFile(ticket, home = os.homedir()) {
  return path.join(home, SEEN_REL, `${crypto.createHash('sha256').update(String(ticket)).digest('hex').slice(0, SEEN_NAME_CHARS)}.json`);
}

function noteRunStart(command, home = os.homedir()) {
  const ticket = startedTicket(command);
  if (!ticket) return;
  try {
    const file = seenFile(ticket, home);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ at: Date.now() }));
  } catch {
    // A home that cannot be written leaves the run reported as started without hooks.
  }
}

function isRunStart(command) {
  return typeof command === 'string' && RUN_START.test(command) && !KEEP.test(command);
}

// The context the session's latest main-session call carried. Read from the end of the log, so
// a long session costs one bounded read.
function currentContext(transcriptPath) {
  if (typeof transcriptPath !== 'string' || !transcriptPath) return null;
  let text;
  try {
    const fd = fs.openSync(transcriptPath, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const length = Math.min(size, TAIL_BYTES);
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, size - length);
      text = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"usage"')) continue;
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    const usage = entry.type === 'assistant' && !entry.isSidechain && entry.message && entry.message.usage;
    if (!usage) continue;
    return (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0);
  }
  return null;
}

function limitOf(config) {
  const v = config && config.maxStartContext;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : DEFAULT_LIMIT;
}

// The refusal for a run start in a session over the limit, or null.
function startVerdict(command, transcriptPath, config) {
  if (!isRunStart(command)) return null;
  const limit = limitOf(config);
  if (limit === 0) return null;
  const context = currentContext(transcriptPath);
  if (context === null || context <= limit) return null;
  return (
    `this session already carries ${context.toLocaleString('en-US')} tokens of context from earlier work, ` +
    `over the ${limit.toLocaleString('en-US')} a run starts with (maxStartContext in the profile).\n` +
    `  Every call in the run would re-send it. Stop and tell the person to start a new session (or /clear),\n` +
    `  then run the ticket again there: the run's state lives in its files, so nothing is lost.\n` +
    `  Only if the person says to keep this context: add --keep-context "<their reason>" to the init call.`
  );
}

const WARN_AT = 0.8;

function runLimitOf(config, runDir) {
  return runContext ? runContext.runLimit(config, runDir) : DEFAULT_RUN_LIMIT;
}

function choice(runDir) {
  const ticket = path.basename(runDir);
  return (
    `  Ask the person which they want, and wait for the answer; do not choose for them:\n` +
    `    hand off (cheaper): node <scripts>/ledger.js pause ${runDir} --note "<what is in flight and what comes next>"\n` +
    `      then they start a new session and run /ticket-loop ${ticket} there, choosing RESUME; it reads ${path.join(runDir, 'resume.md')} first.\n` +
    `    keep going here: node <scripts>/ledger.js keep-context ${runDir} --reason "<what the person said>"\n` +
    `      which raises this run's limit by ${STEP.toLocaleString('en-US')} tokens; past that they are asked again.\n` +
    `  "maxRunContext": 0 in the profile, set by the person, turns the check off.`
  );
}

// The refusal for a main-session call once the open run's session is past its limit, or null.
// A subagent's call is never refused here: its context is its own.
function runContextVerdict(input, config, runDirs) {
  if (!input || input.agent_id || input.agentId) return null;
  const runDir = (runDirs || [])[0] || '<runDir>';
  const limit = runLimitOf(config, runDir);
  if (limit === 0) return null;
  const context = currentContext(input.transcript_path);
  if (context === null || context <= limit) return null;
  return (
    `this session carries ${context.toLocaleString('en-US')} tokens, over the ${limit.toLocaleString('en-US')} this run's ` +
    `session may reach (maxRunContext in the profile); every further call re-sends all of it.\n` +
    choice(runDir)
  );
}

// The note for a main session nearing its limit, given once per session, run and limit; a marker
// that cannot be written suppresses the note rather than repeat it on every call.
function runContextWarning(input, config, runDirs) {
  if (!input || input.agent_id || input.agentId) return null;
  const runDir = (runDirs || [])[0];
  if (!runDir) return null;
  const limit = runLimitOf(config, runDir);
  if (limit === 0) return null;
  const context = currentContext(input.transcript_path);
  if (context === null || context < limit * WARN_AT || context > limit) return null;
  const key = crypto.createHash('sha256').update([input.session_id, path.resolve(runDir), limit].join('\0')).digest('hex').slice(0, 24);
  try {
    fs.writeFileSync(path.join(os.tmpdir(), `ticket-loop-context-${key}`), '', { flag: 'wx' });
  } catch {
    return null;
  }
  return (
    `ticket-loop: this session carries ${context.toLocaleString('en-US')} of the ${limit.toLocaleString('en-US')} tokens this run's session may reach; ` +
    `past it the hooks stop the session. At the next natural break, ask the person: hand off to a new session ` +
    `(ledger.js pause, then /ticket-loop ${path.basename(runDir)} and RESUME), or keep going here (ledger.js keep-context).`
  );
}

module.exports = { noteRunStart, startedTicket, seenFile, startVerdict, runContextVerdict, runContextWarning, currentContext, DEFAULT_LIMIT, DEFAULT_RUN_LIMIT };
