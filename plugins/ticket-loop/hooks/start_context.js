'use strict';
// A run should start in a session that is not already carrying earlier work. Every later call
// re-sends that context, which makes it the largest cost a run can carry, and everything the run
// needs is in its files. Fresh sessions reached `init` at 78,000–155,000 tokens; one carrying a
// day of other tickets reached it at 378,000.
//
// This is a cost check, not a safety gate: an unreadable log, an unknown size or a malformed
// payload lets the run start.
const fs = require('fs');
const path = require('path');

const DEFAULT_LIMIT = 200000;
const TAIL_BYTES = 4 * 1024 * 1024;
const RUN_START = /\bledger\.js["']?\s+init\b/;
const KEEP = /--keep-context\b/;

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

const DEFAULT_RUN_LIMIT = 250000;

// The refusal for a main-session call once the open run's session is past maxRunContext, or null.
// A subagent's call is never refused here: its context is its own.
function runContextVerdict(input, config, runDirs) {
  if (!input || input.agent_id || input.agentId) return null;
  const v = config && config.maxRunContext;
  const limit = typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : DEFAULT_RUN_LIMIT;
  if (limit === 0) return null;
  const context = currentContext(input.transcript_path);
  if (context === null || context <= limit) return null;
  const runDir = (runDirs || [])[0] || '<runDir>';
  const ticket = path.basename(runDir);
  return (
    `this session carries ${context.toLocaleString('en-US')} tokens, over the ${limit.toLocaleString('en-US')} a run's ` +
    `session may reach (maxRunContext in the profile); every further call re-sends all of it.\n` +
    `  Hand the run off: node <scripts>/ledger.js pause ${runDir} --note "<what is in flight and what comes next>"\n` +
    `  Then tell the person to start a new session and run /ticket-loop ${ticket} there, choosing RESUME.\n` +
    `  The new session reads ${path.join(runDir, 'resume.md')} first; the run's state is in its files, so nothing is lost.`
  );
}

module.exports = { startVerdict, runContextVerdict, currentContext, DEFAULT_LIMIT, DEFAULT_RUN_LIMIT };
