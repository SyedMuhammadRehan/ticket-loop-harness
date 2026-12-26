'use strict';
// Run files, caps, profile and frozen contract, shared by the ledger commands.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const chain = require('./chain.js');
const policy = require('./policy.js');
const { withoutBom } = require('./load_config.js');
const trust = require('./trust.js');
const { contentOf, treeWithout } = require('./criterion_runner.js');

const MAX_DISPATCHES = 25;
const MAX_REPLANS = 2;
// The riskPaths globs, matched the way the guard matches them. Kept here rather than imported
// from the hooks: scripts and hooks install to different places, and a require across that
// boundary breaks the by-hand install.
function globToRegExp(glob) {
  const g = String(glob).replace(/\\/g, '/');
  let out = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        out += '.*';
        i++;
        if (g[i + 1] === '/') i++; // `**/` also matches zero directories
      } else {
        out += '[^/]*';
      }
    } else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}
function budgetPath(runDir) {
  return path.join(runDir, 'budget.json');
}

// The end-of-run marker. The hooks treat a run as ACTIVE from `init` until this file exists,
// so it is what releases the dispatch budget and the control-plane freeze.
//
// It is deliberately NOT report.md. If the hooks read that as "the run is over", the one file
// Stage 7 tells the orchestrator to write first would also switch off the budget, unlock the
// hook sources and make the stop gate's missing-config block inert — reachable with an
// ordinary Write, uncounted, and invisible to `verify`. Ending a run is an explicit act that
// requires a report receipt in the sealed chain, and the
// marker itself is write-protected by freeze_guard.
function closedPath(runDir) {
  return path.join(runDir, 'closed.json');
}

// The marker is a file in the run dir, so deleting it must not re-open the run: the chain's own
// `close` record says so too, and either one is enough.
function isClosed(runDir) {
  return fs.existsSync(closedPath(runDir)) || !!chain.first(runDir, 'close');
}

// The repo a run belongs to is the directory holding its `.agents`, wherever the command was
// started from.
function repoRootOf(runDir) {
  let dir = path.resolve(runDir);
  for (;;) {
    if (path.basename(dir) === '.agents') return path.dirname(dir);
    const parent = path.dirname(dir);
    if (parent === dir) return process.cwd();
    dir = parent;
  }
}

// Evidence is sealed absolute; a receipt from before that is resolved against the run's repo,
// never against the cwd of whoever is verifying.
function sealedFile(runDir, file) {
  return path.isAbsolute(String(file)) ? path.resolve(String(file)) : path.resolve(repoRootOf(runDir), String(file));
}

function caps(runDir) {
  const init = chain.first(runDir, 'init');
  const p = (init && init.payload) || {};
  return {
    maxDispatches: Number.isInteger(p.maxDispatches) ? p.maxDispatches : MAX_DISPATCHES,
    maxReplans: Number.isInteger(p.maxReplans) ? p.maxReplans : MAX_REPLANS,
    baseSha: p.baseSha || null,
  };
}

function requireChain(runDir) {
  if (!chain.exists(runDir)) {
    console.error(`ledger: no receipt chain for ${runDir} — run "ledger.js init ${runDir} <baseSha>" first.`);
    process.exit(1);
  }
  const v = chain.verify(runDir);
  if (!v.ok) {
    console.error(
      `ledger: RECEIPT CHAIN BROKEN for ${runDir}:\n- ${v.problems.join('\n- ')}\n` +
        `The run's history has been altered. Stop and escalate to a human; do not report COMPLETE.`
    );
    process.exit(4);
  }
  runPolicy(runDir);
  return v;
}

// The org policy a run is governed by is the file sealed at its init, by path as well as by
// hash: pointing TICKET_LOOP_POLICY at a missing file would otherwise lift the floor mid-run.
// A run that started under no policy has no floor to lift, so a different path is refused only
// when a policy was sealed. A run initialised before the path was sealed reads the policy the
// environment names.
function runPolicy(runDir) {
  const init = chain.first(runDir, 'init');
  const sealed = init && init.payload && init.payload.policy;
  if (!sealed || !sealed.path) return policy.readPolicy();
  const now = policy.policyPath();
  if (sealed.sha256 && path.resolve(sealed.path) !== now) {
    console.error(
      `ledger: this run's org policy was sealed at ${path.resolve(sealed.path)}, but ${policy.ENV_POLICY} now resolves to ${now}.\n` +
        `  A run is governed by the policy it started under; restore the environment, or archive and restart the run.`
    );
    process.exit(1);
  }
  return policy.readPolicy(sealed.path);
}

// `close` released the dispatch budget and the control-plane freeze against the receipts as
// they stood; collecting more afterwards leaves the report describing a different run. Reads
// and `archive` stay available.
function requireOpen(runDir, what) {
  if (!isClosed(runDir)) return;
  console.error(
    `ledger ${what}: ${runDir} is CLOSED — refusing to record anything more.\n` +
      `  Closing released the budget and the control-plane freeze against the receipts as they were; ` +
      `appending now would leave the report describing a different run.\n` +
      `  A new pass over this ticket is "ledger.js archive ${runDir}" then a fresh "init ... --restart".`
  );
  process.exit(1);
}

// Every path that compares a sealed file against the one on disk resolves it the same way,
// or an absolute receipt and a relative argument would name the same file and never match.
// By real path where the file exists: a working directory reports its real path while an
// argument keeps the spelling it was given, and on macOS the temp dir is itself a symlink.
function samePath(a, b) {
  return realOrResolved(a) === realOrResolved(b);
}

function realOrResolved(p) {
  const abs = path.resolve(String(p));
  try {
    return fs.realpathSync.native(abs);
  } catch {
    return abs;
  }
}

// The frozen contract's criteria: done.approved.md, then what the harness appended to
// done-additions.md. A wrapped bullet is one criterion, as validate_done reads it, since the
// `| run:` tag often lands on a continuation line.
const FROZEN_CONTRACT = ['done.approved.md', 'done-additions.md'];

// Files a revision receipt may never cover: the frozen contract, and control-plane state whose
// own checks in `verify` a reason string would launder. Everything else a gate seals is a
// document the playbook goes on writing.
const UNREVISABLE = [
  /(^|\/)done\.md$/,
  /\.approved\.md$/,
  // Writable on purpose (criteria may be ADDED mid-run), but the verdict seals it, so a
  // revision over it would launder a criterion removed after the judge read it.
  /(^|\/)done-additions\.md$/,
  /(^|\/)budget\.json$/,
  /(^|\/)closed\.json$/,
  /(^|\/)clearances\.json$/,
  /(^|\/)ticket-loop\.config\.json$/,
];
const CRITERION_HEAD = /^-\s*\[[ xX]\]\s*(C\d+)\b/i;
// `| run: <command>`, and for a runtime criterion `| evidence: <glob>` after it.
const RUN_TAG = /\|\s*run:\s*(.+?)(?:\s*\|\s*evidence:\s*(.+))?$/;

function frozenCriteria(runDir) {
  const out = [];
  for (const name of FROZEN_CONTRACT) {
    let text;
    try {
      text = fs.readFileSync(path.join(runDir, name), 'utf8');
    } catch {
      continue;
    }
    let open = null;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (line.startsWith('- ')) {
        open = CRITERION_HEAD.test(line) ? { text: line } : null;
        if (open) out.push(open);
      } else if (!line) {
        continue;
      } else if (!/^\s/.test(raw)) {
        open = null;
      } else if (open) {
        open.text += ` ${line}`;
      }
    }
  }
  return out.map(({ text }) => {
    const kind = /\((test|analyzer|runtime|token|manual)\)/i.exec(text);
    const run = RUN_TAG.exec(text);
    return {
      id: CRITERION_HEAD.exec(text)[1].toUpperCase(),
      text,
      kind: kind ? kind[1].toLowerCase() : null,
      run: run ? run[1].trim().replace(/^`(.+)`$/, '$1') : null,
      evidence: run && run[2] ? run[2].trim().replace(/^`(.+)`$/, '$1') : null,
    };
  });
}

function frozenCriterion(runDir, id) {
  return frozenCriteria(runDir).find((c) => c.id === String(id || '').toUpperCase()) || null;
}

// The kind the FROZEN contract gave this criterion, so the rules below key off the contract
// itself rather than a second list that could disagree with it.
function frozenKindOf(runDir, id) {
  const c = frozenCriterion(runDir, id);
  return c ? c.kind : null;
}

function gitLines(tree, args) {
  const res = spawnSync('git', ['-C', tree, ...args], { encoding: 'utf8', timeout: 30000 });
  if (res.status !== 0) return null;
  return (res.stdout || '').split('\n').filter((l) => l.trim());
}

// The profile a run is governed by, under the policy sealed at its init. With no run, the profile
// in the working directory under the policy the environment names.
function readConfig(runDir) {
  const raw = runDir ? runProfile(runDir).raw : readJson(PROFILE_REL);
  const loaded = runDir && chain.exists(runDir) ? runPolicy(runDir) : policy.readPolicy();
  return policy.applyPolicy(raw, loaded).cfg;
}

const PROFILE_REL = path.join('.agents', 'ticket-loop.config.json');

function readJson(file) {
  try {
    return JSON.parse(withoutBom(fs.readFileSync(file, 'utf8')));
  } catch {
    return {};
  }
}

// The profile a run ran under. Init seals it whole. A run sealed before that carries only its hash,
// so a closed one is given the copy committed as of its close, when that copy hashes to the seal;
// anything else falls back to the file on disk, whose drift `verify` reports.
const recoveredProfiles = new Map();
function runProfile(runDir) {
  const init = chain.exists(runDir) ? chain.first(runDir, 'init') : null;
  const p = (init && init.payload) || {};
  if (p.profile && typeof p.profile === 'object') return { raw: p.profile, source: 'sealed' };
  const disk = { raw: readJson(path.join(repoRootOf(runDir), PROFILE_REL)), source: 'disk' };
  if (!init || !isClosed(runDir)) return disk;
  const key = path.resolve(runDir);
  if (!recoveredProfiles.has(key)) recoveredProfiles.set(key, committedProfileAtClose(runDir, p));
  return recoveredProfiles.get(key) || disk;
}

// A closed run's profile and policy are judged as they stood at its close: what the repo did with
// them afterwards is not part of the run. Null when the run is open or nothing settles it, so the
// file on disk is checked as usual.
function closedRunControlPlane(runDir, sealed, abs) {
  if (!isClosed(runDir)) return null;
  const close = chain.first(runDir, 'close');
  const atClose = close && (close.payload.controlPlane || []).find((c) => samePath(sealedFile(runDir, c.file), abs));
  if (atClose) {
    if (atClose.sha256 === sealed.sha256) return 'unchanged';
    return `TAMPERED: ${sealed.file} changed during the run — it no longer matched its init seal when the run closed (seq ${close.seq})`;
  }
  if (samePath(abs, path.join(repoRootOf(runDir), PROFILE_REL)) && runProfile(runDir).source === 'committed') return 'unchanged';
  return null;
}

function closedAtOf(runDir) {
  const close = chain.first(runDir, 'close');
  if (close) return close.at;
  return readJson(closedPath(runDir)).closedAt || null;
}

function committedProfileAtClose(runDir, initPayload) {
  const root = repoRootOf(runDir);
  const profileAbs = path.join(root, PROFILE_REL);
  const seal = (initPayload.evidence || []).find((e) => samePath(sealedFile(runDir, e.file), profileAbs));
  const closedAt = closedAtOf(runDir);
  if (!seal || !closedAt) return null;
  const rel = PROFILE_REL.replace(/\\/g, '/');
  const log = spawnSync('git', ['-C', root, 'log', '-1', '--format=%H', `--before=${closedAt}`, '--', rel], { encoding: 'utf8', timeout: 15000 });
  const sha = (log.stdout || '').trim();
  if (log.status !== 0 || !sha) return null;
  const show = spawnSync('git', ['-C', root, 'show', `${sha}:${rel}`], { timeout: 15000, maxBuffer: 1 << 20 });
  if (show.status !== 0) return null;
  // The seal hashed the working copy, which on Windows may carry CRLF the committed blob does not.
  const blob = show.stdout;
  const crlf = Buffer.from(blob.toString('utf8').replace(/\r?\n/g, '\r\n'), 'utf8');
  const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
  if (![blob, crlf].some((b) => sha256(b) === seal.sha256)) return null;
  try {
    return { raw: JSON.parse(blob.toString('utf8')), source: 'committed', commit: sha };
  } catch {
    return null;
  }
}

function riskPathsFromConfig(runDir) {
  const cfg = readConfig(runDir);
  return Array.isArray(cfg.riskPaths) ? cfg.riskPaths : [];
}

function watchPathsFromConfig(runDir) {
  const cfg = readConfig(runDir);
  return Array.isArray(cfg.watchPaths) ? cfg.watchPaths.filter((g) => typeof g === 'string' && g.trim()) : [];
}

function clearancesPath(runDir) {
  return path.join(runDir, 'clearances.json');
}

// Fast mirror for freeze_guard: it runs on EVERY edit, so it must not spawn a process to ask
// the chain. Written only here, hook-protected, and rebuilt from the chain each time so it
// cannot drift into granting something the chain does not hold.
function mirrorClearances(runDir) {
  const cleared = chain.ofKind(runDir, 'clearance').map((r) => ({
    glob: r.payload.glob,
    reason: r.payload.reason,
    at: r.at,
  }));
  try {
    fs.writeFileSync(clearancesPath(runDir), JSON.stringify({ cleared }, null, 2) + '\n');
  } catch (e) {
    console.error(`ledger: could not write the clearance mirror (${e.message}) — hooks will keep denying`);
  }
}

// The checkout of the run's branch, found through git rather than the profile's prefix, so a
// worktree created anywhere is found. Null when the branch is checked out nowhere.
function runWorktree(runDir) {
  const branch = `branch refs/heads/ticket/${path.basename(path.resolve(runDir))}`;
  const lines = gitLines(repoRootOf(runDir), ['worktree', 'list', '--porcelain']) || [];
  let current = null;
  for (const line of lines) {
    if (line.startsWith('worktree ')) current = line.slice('worktree '.length).trim();
    else if (line.trim() === branch && current) return current;
  }
  return null;
}


// How a result was reached, which PASS|FAIL|SKIPPED cannot express. Without it a criterion an
// agent concluded from reading source records identically to one whose suite ran.
//   command  — a command ran and its exit code decided it
//   observed — the running system was exercised and its behaviour seen
//   human    — a person confirmed it
//   asserted — neither: concluded from source, or from another agent's summary
const CHECK_METHODS = ['command', 'observed', 'human', 'asserted'];


// The profile the run started under says the person commits, never the loop.
function commitsOff(runDir) {
  return readConfig(runDir).commits === false;
}

// A run's signed bundle is committed to its branch after the run closes. Every tree a result is
// held against leaves that one file out, or the commit that attests a run would undo its passes.
function ownBundle(runDir) {
  return `.agents/attestations/${path.basename(path.resolve(runDir))}.bundle.json`;
}

function runContent(runDir, cwd) {
  return contentOf(cwd, { untracked: commitsOff(runDir), without: [ownBundle(runDir)] });
}

// The tree at the tip of the run's branch: what a push or a merge of it would ship. When the
// loop does not commit, what ships is the worktree's files, new ones included.
function shippedTree(runDir) {
  const branch = `ticket/${path.basename(path.resolve(runDir))}`;
  if (commitsOff(runDir)) {
    const wt = runWorktree(runDir);
    const tree = wt ? contentOf(wt, { untracked: true, without: [ownBundle(runDir)] }) : null;
    return tree ? { branch, tree, uncommitted: true } : null;
  }
  const tree = treeWithout(repoRootOf(runDir), `refs/heads/${branch}`, [ownBundle(runDir)]);
  return tree ? { branch, tree } : null;
}


function requireTrusted(runDir, what) {
  const root = repoRootOf(runDir);
  const state = trust.trustOf(root);
  if (state.trusted) return;
  console.error(`ledger ${what}: refusing — ${trust.refusal(root, state)}`);
  process.exit(1);
}

// pnpm, yarn and npm read `--filter` as a workspace, not a test name.
const NAME_FILTER_FLAGS = new Set(['-k', '-t', '-g', '-run', '--run', '--grep', '--testNamePattern', '--test-name-pattern']);
const WORKSPACE_TOOLS = new Set(['pnpm', 'yarn', 'npm']);

function shellWords(text) {
  const words = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) words.push(m[1] ?? m[2] ?? m[3]);
  return words;
}

function idFilterOf(run, ids) {
  const words = shellWords(String(run || ''));
  const filterFlags = WORKSPACE_TOOLS.has(String(words[0] || '').replace(/^.*[\/\\]/, '')) ? NAME_FILTER_FLAGS : new Set([...NAME_FILTER_FLAGS, '--filter']);
  const values = [];
  words.forEach((word, i) => {
    if (filterFlags.has(word) && i + 1 < words.length) return values.push(words[i + 1]);
    const eq = word.indexOf('=');
    if (eq > 0 && filterFlags.has(word.slice(0, eq))) return values.push(word.slice(eq + 1));
    const attached = word.match(/^-([ktg])(.+)$/);
    if (attached && !word.startsWith('--')) values.push(attached[2]);
  });
  for (const id of ids) {
    const at = new RegExp(`(^|[^a-z0-9])${id}(?![a-z0-9])`, 'i');
    if (values.some((v) => at.test(v))) return id;
  }
  return null;
}

module.exports = {
  idFilterOf,
  requireTrusted,
  shippedTree,
  commitsOff,
  runContent,
  ownBundle,
  CHECK_METHODS,
  budgetPath,
  closedPath,
  isClosed,
  repoRootOf,
  sealedFile,
  caps,
  requireChain,
  runPolicy,
  requireOpen,
  readConfig,
  PROFILE_REL,
  readJson,
  runProfile,
  gitLines,
  samePath,
  realOrResolved,
  closedAtOf,
  committedProfileAtClose,
  riskPathsFromConfig,
  watchPathsFromConfig,
  clearancesPath,
  mirrorClearances,
  closedRunControlPlane,
  runWorktree,
  globToRegExp,
  FROZEN_CONTRACT,
  UNREVISABLE,
  CRITERION_HEAD,
  RUN_TAG,
  frozenCriteria,
  frozenCriterion,
  frozenKindOf,
  MAX_DISPATCHES,
  MAX_REPLANS,
};
