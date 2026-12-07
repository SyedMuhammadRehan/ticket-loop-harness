'use strict';
// How much context a run's main session may carry. Past the limit the hooks stop the session
// and the person chooses: hand the run to a new session, or keep going here. Each keep-context
// record is that choice, and raises this run's limit by one step.
const path = require('path');
const chain = require('./chain.js');
const { requireChain, requireOpen } = require('./run_core.js');

const DEFAULT_RUN_LIMIT = 250000;
const RUN_CONTEXT_STEP = 100000;

function baseLimit(config) {
  const v = config && config.maxRunContext;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : DEFAULT_RUN_LIMIT;
}

// The run's limit after every keep-context it has sealed; 0 means no limit. An unreadable chain
// counts no keep-context, so the limit never grows without a sealed record.
function runLimit(config, runDir) {
  const base = baseLimit(config);
  if (base === 0) return 0;
  let kept = 0;
  try {
    kept = chain.ofKind(runDir, 'keep-context').length;
  } catch {
    kept = 0;
  }
  return base + kept * RUN_CONTEXT_STEP;
}

function cmdKeepContext(runDir, reason) {
  requireChain(runDir);
  requireOpen(runDir, 'keep-context');
  const said = String(reason || '').trim();
  if (!said) {
    console.error('ledger keep-context: give the person\'s answer with --reason "<what they said>"; only they choose to keep the context.');
    process.exit(1);
  }
  const rec = chain.append(runDir, 'keep-context', { reason: said, step: RUN_CONTEXT_STEP });
  const { resolve } = require('./load_config.js');
  const limit = runLimit(resolve(path.resolve(runDir)), runDir);
  const shown = limit === 0 ? 'no limit (maxRunContext is 0)' : `${limit.toLocaleString('en-US')} tokens`;
  console.log(`ledger: context kept at seq ${rec.seq}; this run's session may now reach ${shown}. Past it, ask the person again.`);
}

module.exports = { DEFAULT_RUN_LIMIT, RUN_CONTEXT_STEP, baseLimit, runLimit, cmdKeepContext };
