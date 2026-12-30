#!/usr/bin/env node
// Resolve the per-repo ticket-loop profile (zero deps). Reads
// <repoRoot>/.agents/ticket-loop.config.json, merges over defaults, prints JSON (or --get key).
'use strict';
const fs = require('fs');
const policy = require('./policy.js');
const notify = require('./notify.js');
const path = require('path');
const { verifyTestWarnings } = require('./verify_falsifiable.js');
const trust = require('./trust.js');

const DEFAULTS = {
  stack: 'unknown',
  ticketSource: 'manual', // jira | github | gitlab | trello | manual
  designSource: 'none', // none | figma | openapi
  verify: {
    analyze: null,
    test: null,
    pubGet: null,
    codegen: null,
  },
  riskPaths: [],
  // When the risk paths are fenced: "run" only while a ticket run is open; "always" in every
  // session in the repo, where they change only inside a run.
  guard: 'run',
  // What opens a risk path: "recorded" takes the loop's word that a person agreed; "approval"
  // takes only a sealed answer from a channel the agent cannot post on.
  riskClearance: 'recorded',
  // Areas that are not fenced but are named in the record when a change touches them.
  watchPaths: [],
  worktreePrefix: '../ticket-',
  buildResolverAgent: null,
  memoryFile: null,
  attribution: {
    // Commit trailer for repos that require AI disclosure; null = clean commits.
    commitTrailer: null,
  },
  // Model per dispatch role; 'inherit' = the session model.
  models: {
    survey: 'inherit',
    implementer: 'inherit',
    fixer: 'inherit',
    qa: 'inherit',
    explainer: 'inherit',
  },
  // Changed-line count at or under which the QA judge reads focused; 0 = always sweep.
  qaScope: {
    smallDiffLines: 60,
  },
  // Where installed dependencies live, so a fresh worktree can reuse the main repo's copy
  // instead of installing again. Reuse happens only when `lockfile` is byte-identical in both,
  // so the verified tree is the one this branch actually resolves to. Both null = always
  // install (`node_modules`/`package-lock.json`, `.venv`/`requirements.txt`).
  deps: {
    dir: null,
    lockfile: null,
  },
  // A dispatch costs its whole prompt before it does any work, so small jobs are cheaper
  // done inline. Both are advisory to the orchestrator and reported afterwards, not enforced
  // at the dispatch — nothing at that moment can know how large the change will turn out.
  dispatchPolicy: {
    minSliceLines: 50,
    promptBudgetChars: 32000,
    stallMinutes: 30,
    // Tokens a run may spend before the next dispatch is refused; null = no ceiling.
    maxRunTokens: null,
  },
  // How long a phone answer stays usable to back a clearance or a raise.
  approvalMinutes: 60,
  // What a finished run may publish, and only on the person's per-run consent: push the ticket
  // branch, open the PR/MR, update the ticket. Empty = the loop hands off and publishes nothing.
  publish: {
    allowed: [],
  },
  // A run untouched for this long, by a session that never wrote to it, is named as abandoned
  // by the hooks it still arms. They keep enforcing; the number only decides when they say so.
  staleRunHours: 24,
  // Context a session may already carry when a run starts; 0 = no check.
  maxStartContext: 200000,
  // Context the run's main session may reach before it must hand the run to a new session with
  // `ledger.js pause`; 0 = no check.
  maxRunContext: 250000,
  // false: the person commits by hand. The loop never commits, and checks are held against the
  // worktree's files, new ones included, instead of the ticket branch's tip.
  commits: true,
  // What a run on the quick path may change before it must be escalated; false = no quick path.
  quick: { maxFiles: 6, maxLines: 200 },
  // The walkthrough a run leaves: the answer the person is offered at the start (full, short or
  // no), where it is written (null = the run dir; else a gitignored path in the worktree, with
  // <TICKET> filled in), and the longest excerpt the check accepts.
  explain: { default: 'full', path: null, maxExcerptLines: 60 },
};

const GUARDS = ['run', 'always'];
const RISK_CLEARANCES = ['recorded', 'approval'];
const VALID_DESIGN_SOURCES = ['none', 'figma', 'openapi'];
const VALID_TICKET_SOURCES = ['jira', 'github', 'gitlab', 'trello', 'manual'];
const MODEL_ROLES = Object.keys(DEFAULTS.models);

// A skill binds at session start; the hooks reload from disk on every call. So after a
// `plugin update` a session can run an old playbook against new enforcement, which fails late
// and reads as a harness bug. Compare this file's own plugin version against the newest one
// installed beside it. Silent outside the versioned cache layout (a checkout has no siblings).
function pluginVersionSkew() {
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    const manifest = [path.join(dir, 'plugin.json'), path.join(dir, '.claude-plugin', 'plugin.json')].find((p) =>
      fs.existsSync(p)
    );
    if (manifest) {
      try {
        const running = JSON.parse(fs.readFileSync(manifest, 'utf8')).version;
        if (!running) return null;
        const parts = (v) => v.split('.').map(Number);
        const newer = (a, b) => {
          const [x, y] = [parts(a), parts(b)];
          for (let k = 0; k < 3; k++) if ((x[k] || 0) !== (y[k] || 0)) return (x[k] || 0) > (y[k] || 0);
          return false;
        };
        const siblings = fs
          .readdirSync(path.dirname(dir), { withFileTypes: true })
          .filter((d) => d.isDirectory() && /^\d+\.\d+\.\d+$/.test(d.name) && newer(d.name, running))
          .map((d) => d.name);
        return { running, newest: siblings.sort((a, b) => (newer(a, b) ? 1 : -1)).pop() || null };
      } catch {
        return null;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

// Preflight for the stop gate's own parameters, all of which are only fixable BEFORE a run
// starts: mid-run, stop_gate blocks every turn-end without a usable block and freeze_guard
// holds this file frozen, so the only exit is archiving the run.
function stopGateWarnings(cfg) {
  const sg = cfg.hooks && cfg.hooks.stopGate;
  if (!sg || typeof sg !== 'object') {
    return [
      'no hooks.stopGate block — while a run is active the stop gate refuses every turn-end ' +
        'without one, and the profile is frozen for that window, so the run would have to be ' +
        'archived to add it. Add the block now, before starting.',
    ];
  }
  const warnings = [];
  if (!Array.isArray(sg.extensions) || sg.extensions.length === 0) {
    warnings.push(
      'hooks.stopGate.extensions is empty — no changed file can match it, so every turn-end ' +
        'reports "NOTHING was verified" while looking configured.'
    );
  }
  if ((sg.mode || 'full') === 'targeted' && !sg.testCommand) {
    warnings.push('hooks.stopGate.mode is "targeted" but there is no hooks.stopGate.testCommand — nothing would ever run.');
  }
  if ((sg.mode || 'full') === 'full' && !(cfg.verify && cfg.verify.test)) {
    warnings.push('hooks.stopGate.mode is "full" but verify.test is null — the gate has no suite to run.');
  }
  if (sg.exclude) {
    try {
      new RegExp(sg.exclude);
    } catch (e) {
      // stop_gate drops an unparsable exclude and filters nothing, so a typo silently widens
      // what gets tested.
      warnings.push(`hooks.stopGate.exclude is not a valid regex (${e.message}) — it would be ignored, excluding nothing.`);
    }
  }
  return warnings;
}

function findRepoRoot(start) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return start;
    dir = parent;
  }
}

function deepMerge(base, over) {
  if (over == null) return base;
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const k of Object.keys(over)) {
    const b = base ? base[k] : undefined;
    const o = over[k];
    out[k] =
      o && typeof o === 'object' && !Array.isArray(o) && b && typeof b === 'object'
        ? deepMerge(b, o)
        : o;
  }
  return out;
}

// Which channels can reach the person, never their tokens.
function notifyStatus() {
  const cfg = notify.readConfig();
  if (!cfg) return { configured: false, channels: [], canReply: false };
  const types = (cfg.channels || []).map((c) => c && c.type);
  const replies = (cfg.channels || []).some((c) => c && (c.type === 'telegram' || c.type === 'ntfy' || ((c.type === 'slack' || c.type === 'discord') && c.botToken)));
  return { configured: !cfg.error, error: cfg.error || null, channels: types, canReply: replies };
}

const BYTE_ORDER_MARK = 0xfeff;
function withoutBom(text) {
  return text.charCodeAt(0) === BYTE_ORDER_MARK ? text.slice(1) : text;
}

function resolve(start = process.cwd()) {
  const root = findRepoRoot(start);
  const configPath = path.join(root, '.agents', 'ticket-loop.config.json');
  const warnings = [];
  let userConfig = {};
  if (fs.existsSync(configPath)) {
    try {
      // Windows editors and PowerShell 5 write a byte-order mark that JSON.parse rejects.
      userConfig = JSON.parse(withoutBom(fs.readFileSync(configPath, 'utf8')));
    } catch (e) {
      warnings.push(`config parse error at ${configPath}: ${e.message} — using defaults`);
    }
  } else {
    warnings.push(
      `no .agents/ticket-loop.config.json found — using conservative defaults ` +
        `(designSource=none, no verify commands). Add a config to enable a stack.`
    );
  }
  const cfg = deepMerge(DEFAULTS, userConfig);

  if (!VALID_TICKET_SOURCES.includes(cfg.ticketSource)) {
    warnings.push(
      `invalid ticketSource "${cfg.ticketSource}" — must be one of ${VALID_TICKET_SOURCES.join(', ')}; forcing "manual"`
    );
    cfg.ticketSource = 'manual';
  }
  if (!VALID_DESIGN_SOURCES.includes(cfg.designSource)) {
    warnings.push(
      `invalid designSource "${cfg.designSource}" — must be one of ${VALID_DESIGN_SOURCES.join(', ')}; forcing "none"`
    );
    cfg.designSource = 'none';
  }
  if (!cfg.verify || cfg.verify.test == null) {
    warnings.push('no verify.test command configured — Stage 5 cannot run the suite; skill must ask.');
  }
  for (const role of Object.keys(cfg.models)) {
    if (!MODEL_ROLES.includes(role)) {
      warnings.push(`unknown models role "${role}" — ignored (valid: ${MODEL_ROLES.join(', ')})`);
      delete cfg.models[role];
    } else if (typeof cfg.models[role] !== 'string' || !cfg.models[role].trim()) {
      warnings.push(`invalid models.${role} — must be a model name or "inherit"; forcing "inherit"`);
      cfg.models[role] = 'inherit';
    }
  }
  // Every step the loop runs is the plugin's own code; a build failure goes to the plugin's
  // build-fix prompt on a general-purpose agent, never to another plugin's agent.
  if (cfg.buildResolverAgent != null) {
    warnings.push(
      `buildResolverAgent "${cfg.buildResolverAgent}" is ignored — the loop fixes builds with its own prompts/fixer_build.md; remove the key`
    );
    cfg.buildResolverAgent = null;
  }
  if (!Array.isArray(cfg.watchPaths) || cfg.watchPaths.some((g) => typeof g !== 'string' || !g.trim())) {
    warnings.push(`invalid watchPaths ${JSON.stringify(cfg.watchPaths)} — must be a list of globs; forcing none`);
    cfg.watchPaths = [];
  }
  if (!Number.isInteger(cfg.qaScope.smallDiffLines) || cfg.qaScope.smallDiffLines < 0) {
    warnings.push(
      `invalid qaScope.smallDiffLines "${cfg.qaScope.smallDiffLines}" — must be an integer >= 0; forcing ${DEFAULTS.qaScope.smallDiffLines}`
    );
    cfg.qaScope.smallDiffLines = DEFAULTS.qaScope.smallDiffLines;
  }
  for (const [key, min] of [['minSliceLines', 0], ['promptBudgetChars', 1], ['stallMinutes', 0]]) {
    const v = cfg.dispatchPolicy[key];
    if (!Number.isInteger(v) || v < min) {
      warnings.push(`invalid dispatchPolicy.${key} "${v}" — must be an integer >= ${min}; forcing ${DEFAULTS.dispatchPolicy[key]}`);
      cfg.dispatchPolicy[key] = DEFAULTS.dispatchPolicy[key];
    }
  }
  const ceiling = cfg.dispatchPolicy.maxRunTokens;
  if (ceiling !== null && (!Number.isInteger(ceiling) || ceiling < 1)) {
    warnings.push(`invalid dispatchPolicy.maxRunTokens "${ceiling}" — must be a whole number above zero or null; forcing null (no ceiling)`);
    cfg.dispatchPolicy.maxRunTokens = null;
  }
  if (!Number.isInteger(cfg.maxRunContext) || cfg.maxRunContext < 0) {
    warnings.push(`invalid maxRunContext "${cfg.maxRunContext}" — must be an integer >= 0; forcing ${DEFAULTS.maxRunContext}`);
    cfg.maxRunContext = DEFAULTS.maxRunContext;
  }
  if (cfg.quick !== false) {
    if (!cfg.quick || typeof cfg.quick !== 'object' || Array.isArray(cfg.quick)) cfg.quick = { ...DEFAULTS.quick };
    for (const key of ['maxFiles', 'maxLines']) {
      if (Number.isInteger(cfg.quick[key]) && cfg.quick[key] >= 1) continue;
      warnings.push(`invalid quick.${key} "${cfg.quick[key]}" — must be a whole number of one or more; forcing ${DEFAULTS.quick[key]}`);
      cfg.quick[key] = DEFAULTS.quick[key];
    }
  }
  if (!cfg.explain || typeof cfg.explain !== 'object' || Array.isArray(cfg.explain)) cfg.explain = { ...DEFAULTS.explain };
  if (!['full', 'short', 'no'].includes(cfg.explain.default)) {
    warnings.push(`invalid explain.default "${cfg.explain.default}" — must be full, short or no; forcing ${DEFAULTS.explain.default}`);
    cfg.explain.default = DEFAULTS.explain.default;
  }
  if (!Number.isInteger(cfg.explain.maxExcerptLines) || cfg.explain.maxExcerptLines < 1) {
    warnings.push(`invalid explain.maxExcerptLines "${cfg.explain.maxExcerptLines}" — must be a whole number of one or more; forcing ${DEFAULTS.explain.maxExcerptLines}`);
    cfg.explain.maxExcerptLines = DEFAULTS.explain.maxExcerptLines;
  }
  const explainPath = cfg.explain.path;
  if (explainPath !== null && (typeof explainPath !== 'string' || path.isAbsolute(explainPath) || explainPath.split(/[\\/]/).includes('..'))) {
    warnings.push(`invalid explain.path ${JSON.stringify(explainPath)} — must be a path inside the worktree, or null for the run dir; forcing null`);
    cfg.explain.path = null;
  }
  if (typeof cfg.commits !== 'boolean') {
    warnings.push(`invalid commits "${cfg.commits}" — must be true or false; forcing true (the loop commits in its worktree)`);
    cfg.commits = true;
  }
  const acts = Array.isArray(cfg.publish.allowed) ? cfg.publish.allowed : [];
  const unknown = acts.filter((a) => !['push', 'pr', 'ticket'].includes(a));
  if (!Array.isArray(cfg.publish.allowed) || unknown.length) {
    warnings.push(`invalid publish.allowed ${JSON.stringify(cfg.publish.allowed)} — only "push", "pr" and "ticket" are acts; unknown ones are dropped`);
    cfg.publish.allowed = acts.filter((a) => ['push', 'pr', 'ticket'].includes(a));
  }
  if (cfg.publish.allowed.includes('pr') && !cfg.publish.allowed.includes('push')) {
    warnings.push('publish.allowed has "pr" without "push": a PR needs the branch on the remote, so "pr" can never be used');
  }
  if (!Number.isInteger(cfg.approvalMinutes) || cfg.approvalMinutes < 0) {
    warnings.push(`invalid approvalMinutes "${cfg.approvalMinutes}" — must be an integer >= 0; forcing ${DEFAULTS.approvalMinutes}`);
    cfg.approvalMinutes = DEFAULTS.approvalMinutes;
  }
  if (!GUARDS.includes(cfg.guard)) {
    warnings.push(`invalid guard "${cfg.guard}" — must be ${GUARDS.map((g) => `"${g}"`).join(' or ')}; forcing "run"`);
    cfg.guard = 'run';
  }
  if (!RISK_CLEARANCES.includes(cfg.riskClearance)) {
    warnings.push(`invalid riskClearance "${cfg.riskClearance}" — must be ${RISK_CLEARANCES.map((c) => `"${c}"`).join(' or ')}; forcing "approval", the stricter`);
    cfg.riskClearance = 'approval';
  }
  if (!Number.isInteger(cfg.staleRunHours) || cfg.staleRunHours < 0) {
    warnings.push(`invalid staleRunHours "${cfg.staleRunHours}" — must be an integer >= 0; forcing ${DEFAULTS.staleRunHours}`);
    cfg.staleRunHours = DEFAULTS.staleRunHours;
  }
  if (!Number.isInteger(cfg.maxStartContext) || cfg.maxStartContext < 0) {
    warnings.push(`invalid maxStartContext "${cfg.maxStartContext}" — must be an integer >= 0; forcing ${DEFAULTS.maxStartContext}`);
    cfg.maxStartContext = DEFAULTS.maxStartContext;
  }
  warnings.push(...stopGateWarnings(cfg));
  warnings.push(...verifyTestWarnings(cfg));
  const approval = fs.existsSync(configPath) ? trust.trustOf(root) : null;
  if (approval && !approval.trusted) {
    warnings.push(`UNAPPROVED PROFILE: ${approval.reason}; no run starts and no hook runs its commands until the person approves it: ${trust.approveCommand(root)}`);
  }
  const skew = pluginVersionSkew();
  if (skew && skew.newest) {
    warnings.push(
      `STALE SKILL: this playbook is v${skew.running} but v${skew.newest} is installed. Skills bind ` +
        `at session start, so an update mid-session leaves the playbook old while the hooks run new — ` +
        `the run will fail late in ways that look like harness bugs. STOP and start a new session.`
    );
  }
  const loadedPolicy = policy.readPolicy();
  const governed = policy.applyPolicy(cfg, loadedPolicy);
  for (const v of governed.violations) warnings.push(`POLICY: ${v}`);
  const result = governed.cfg;
  result._meta = {
    repoRoot: root,
    configPath,
    configFound: fs.existsSync(configPath),
    skillVersion: skew ? skew.running : null,
    newerVersionInstalled: skew ? skew.newest : null,
    policy: loadedPolicy ? { path: loadedPolicy.path, sha256: loadedPolicy.sha256 || null, applied: governed.applied } : null,
    notify: notifyStatus(),
    warnings,
  };
  return result;
}

function main() {
  const cfg = resolve();
  const getIdx = process.argv.indexOf('--get');
  if (getIdx !== -1 && process.argv[getIdx + 1]) {
    const val = process.argv[getIdx + 1]
      .split('.')
      .reduce((o, k) => (o == null ? undefined : o[k]), cfg);
    process.stdout.write(val == null ? '' : typeof val === 'string' ? val : JSON.stringify(val));
    process.stdout.write('\n');
    return;
  }
  process.stdout.write(JSON.stringify(cfg, null, 2) + '\n');
}

if (require.main === module) main();
module.exports = { resolve, DEFAULTS, findRepoRoot, deepMerge, withoutBom };
