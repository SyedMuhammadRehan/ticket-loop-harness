#!/usr/bin/env node
// Stop hook: before a "done" claim, verify every tree the session may have touched.
//
// "Did this session change code?" = changes since the BRANCH POINT (merge-base against the
// base ref) UNION anything uncommitted. A working-tree-only check is not enough: Stage 4
// commits after every green slice, so mid-run every tree is clean and the gate would pass
// without running a single test.
//
// Driven by the per-repo profile (.agents/ticket-loop.config.json -> hooks.stopGate);
// with no config (or no stopGate block) it is inert. Example block (TypeScript):
//   "hooks": {
//     "stopGate": {
//       "extensions": [".ts", ".tsx"],
//       "exclude": "\\.(gen|generated|d)\\.ts$",
//       "mode": "targeted",                          // "targeted" | "full"
//       "worktrees": "run",                          // "run" | "all" | "ticket" | "cwd"
//       "baseRef": "main",                           // branch point for committed changes
//       "branchPrefixes": ["refs/heads/ticket/"],    // only used by worktrees:"ticket"
//       "incremental": true,                         // mid-run: test only files changed since the last green stop
//       "requireMatchingTest": false,                // targeted: block if a source file has no test
//       "testDir": "test",                           // targeted mode only
//       "testSuffix": ".test.ts",                    //   "
//       "excludeTests": ["test/snapshots/", ".snap.test.ts"],
//       "testCommand": "npx vitest run {targets}",
//       "flakeSignatures": ["PathExistsException", "errno = 183"],
//       "failureMarkers": ["Some tests failed", "Expected:", "Actual:"],
//       "timeoutMs": 240000                          // floored at 30s; a timeout BLOCKS
//     }
//   }
// mode "full" ignores testDir/testSuffix/testCommand and runs verify.test per dirty tree.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const crypto = require('crypto');
const lib = require('./hook_lib.js');
const hygiene = require('./hygiene.js');

const STATE_FILE = path.join('.claude', 'hooks', 'state', 'stop-state.json');
const MAX_CONSECUTIVE_BLOCKS = 3;
const TAIL_LINES = 80;
const DEFAULT_TEST_TIMEOUT_MS = 240000;
// A config-supplied timeout of 50ms would turn every run into a "could not verify" pass.
const MIN_TEST_TIMEOUT_MS = 30000;
const DEFAULT_BRANCH_PREFIXES = ['refs/heads/ticket/'];
const BASE_REF_CANDIDATES = ['origin/HEAD', 'origin/main', 'main', 'origin/master', 'master'];
const MAX_SCANNED_FILE_BYTES = 256 * 1024;
const LEDGER_TIMEOUT_MS = 15000;
// hooks.json gives this hook 600 s; a hook Claude Code kills is a stop that proceeds unverified,
// so every spawn is cut to what remains of one deadline set below that.
const HOOK_BUDGET_MS = 540000;
// Exit codes a shell gives a command it could not find: POSIX sh, and cmd.exe.
const SHELL_NOT_FOUND = [127, 9009];
const ESCAPE_NOTIFY_MS = 30 * 60 * 1000;
// cmd.exe refuses a command line past 8191 characters, and the .bat fallback in runArgv goes
// through cmd.exe; a `flutter test` naming every mapped file overran it on a 17-file change.
const MAX_COMMAND_CHARS = process.platform === 'win32' ? 7000 : 100000;

function git(cwd, args, timeout = 15000) {
  return spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout });
}

// State is scoped to the session: a stale file from another session, or one without the
// session marker this gate always writes, must not pre-open the escape valve. The count is
// also clamped, so a seeded absurd value cannot bank future releases.
//
// Residual, documented in the README: when the harness supplies no session_id the fallback
// marker is guessable, so a seed planted BEFORE the run starts can still shorten the valve.
// freeze_guard denies writes here once a run is active, releasing the valve prints loudly
// that the suite is not green, and no green `verify` receipt is created either way — so the
// abuse buys a noisy stop, not a clean report.
function readState(root, sessionId) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(root, STATE_FILE), 'utf8'));
    if (s.sessionId !== sessionId) return { sessionId, consecutiveBlocks: 0 };
    const n = Number(s.consecutiveBlocks);
    if (!Number.isInteger(n) || n < 0) return { sessionId, consecutiveBlocks: 0 };
    return { sessionId, consecutiveBlocks: Math.min(n, MAX_CONSECUTIVE_BLOCKS) };
  } catch {
    return { sessionId, consecutiveBlocks: 0 };
  }
}
function writeState(root, s) {
  const p = path.join(root, STATE_FILE);
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(s));
  } catch {
    console.error('stop_gate: state write failed - escape valve may not engage');
  }
}

// What each tree held at its last green stop, kept in the run directory: the write guard refuses
// it to the session, and it ends with the run. Unreadable means nothing has passed yet.
const GREENS_FILE = 'stop-greens.json';
function readGreens(runDir) {
  if (!runDir) return null;
  try {
    const trees = JSON.parse(fs.readFileSync(path.join(runDir, GREENS_FILE), 'utf8'));
    return { trees: trees && typeof trees === 'object' && !Array.isArray(trees) ? trees : {}, dirty: false };
  } catch {
    return { trees: {}, dirty: false };
  }
}
function writeGreens(runDir, trees) {
  try {
    fs.writeFileSync(path.join(runDir, GREENS_FILE), JSON.stringify(trees));
  } catch {
    console.error('stop_gate: could not record this green pass; the next stop will test the same files again');
  }
}

function parseWorktrees(porcelain) {
  const out = [];
  let current = null;
  for (const line of String(porcelain).split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      if (current) out.push(current);
      current = { path: line.slice('worktree '.length).trim(), branch: null, detached: false };
    } else if (current && line.startsWith('branch ')) {
      current.branch = line.slice('branch '.length).trim();
    } else if (current && line.trim() === 'detached') {
      current.detached = true;
    } else if (line.trim() === '' && current) {
      out.push(current);
      current = null;
    }
  }
  if (current) out.push(current);
  return out;
}

// Default "all" so a detached-HEAD worktree, or one on feature/* rather than ticket/*, is
// still covered. "run" is only the worktrees of the runs in flight: a repo keeps one worktree per
// ticket, and each is far ahead of the base, so "all" tests every other ticket's code at each stop.
function treesToCheck(root, conf, runNames = []) {
  const mode = conf.worktrees || 'all';
  const trees = [path.resolve(root)];
  if (mode === 'cwd') return trees;

  const res = git(root, ['worktree', 'list', '--porcelain']);
  if (mode === 'run') {
    if (res.status !== 0) return [];
    const branches = new Set(runNames.map((n) => `refs/heads/ticket/${n}`));
    return parseWorktrees(res.stdout || '')
      .filter((wt) => wt.branch && branches.has(wt.branch) && fs.existsSync(wt.path))
      .map((wt) => path.resolve(wt.path));
  }
  if (res.status !== 0) return trees;

  const prefixes = conf.branchPrefixes || DEFAULT_BRANCH_PREFIXES;
  for (const wt of parseWorktrees(res.stdout || '')) {
    if (mode === 'ticket' && !(wt.branch && prefixes.some((p) => wt.branch.startsWith(p)))) continue;
    const abs = path.resolve(wt.path);
    if (!trees.includes(abs) && fs.existsSync(abs)) trees.push(abs);
  }
  return trees;
}

function resolveBaseRef(tree, conf) {
  const candidates = [conf.baseRef, ...BASE_REF_CANDIDATES].filter(Boolean);
  for (const ref of candidates) {
    if (git(tree, ['rev-parse', '--verify', '--quiet', ref]).status === 0) return ref;
  }
  return null;
}

function applyFilters(files, conf) {
  let exclude = null;
  if (conf.exclude) {
    try {
      exclude = new RegExp(conf.exclude);
    } catch {
      exclude = null;
    }
  }
  return files
    .map((f) => f.replace(/\\/g, '/'))
    .filter((f) => (conf.extensions || []).some((ext) => f.endsWith(ext)))
    .filter((f) => !(exclude && exclude.test(f)));
}

// Uncommitted work (git status) UNION committed-on-this-branch work (merge-base..HEAD).
//
// Returns { files, rawCount, baseRef, baseIsHead }:
//   rawCount   how many paths changed BEFORE extensions/exclude filtering, so "the config
//              matched nothing" can be told apart from "nothing changed";
//   baseIsHead HEAD *is* the branch point, so merge-base..HEAD is empty and committed work
//              cannot be listed at all — which happens when the session commits straight to
//              the default branch. Left unhandled this reproduces the gate's worst failure:
//              clean tree, empty diff, pass without running a test.
function changedSourceFiles(tree, conf) {
  const raw = new Set();

  const status = git(tree, ['status', '--porcelain']);
  if (status.status === 0) {
    (status.stdout || '')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => l.slice(3).trim().replace(/"/g, ''))
      .map((f) => (f.includes(' -> ') ? f.split(' -> ').pop() : f))
      .forEach((f) => raw.add(f));
  }

  const baseRef = resolveBaseRef(tree, conf);
  let baseIsHead = false;
  if (baseRef) {
    const mb = git(tree, ['merge-base', 'HEAD', baseRef]);
    if (mb.status === 0 && mb.stdout.trim()) {
      const head = git(tree, ['rev-parse', 'HEAD']);
      baseIsHead = head.status === 0 && head.stdout.trim() === mb.stdout.trim();
      const diff = git(tree, ['diff', '--name-only', `${mb.stdout.trim()}..HEAD`], 30000);
      if (diff.status === 0) (diff.stdout || '').split('\n').filter(Boolean).forEach((f) => raw.add(f));
    }
  }

  const rawList = [...raw];
  return { files: [...new Set(applyFilters(rawList, conf))], raw: rawList, rawCount: rawList.length, baseRef, baseIsHead };
}

// Every file the change touches, whatever its extension, with untracked directories listed file by
// file: a test can read a fixture or a config the source filter does not list.
function everyChangedFile(tree, raw) {
  const all = new Set(raw.filter((f) => !f.endsWith('/')));
  const untracked = git(tree, ['ls-files', '--others', '--exclude-standard'], 30000);
  if (untracked.status === 0) (untracked.stdout || '').split('\n').filter(Boolean).forEach((f) => all.add(f));
  return [...all].sort();
}

// The same span changedSourceFiles counts, as a unified diff: uncommitted work plus whatever
// this branch committed since its branch point. Failures contribute an empty diff, which the
// scanner reads as "nothing added" rather than as a clean bill of health.
function addedDiff(tree, conf) {
  const parts = [];
  const uncommitted = git(tree, ['diff', 'HEAD'], 30000);
  if (uncommitted.status === 0) parts.push(uncommitted.stdout || '');
  // An untracked file is entirely added, so its diff is synthesised rather than asked for:
  // `git diff --no-index` against /dev/null is not portable to Windows, and every line of a
  // new file is added by definition.
  const untracked = git(tree, ['ls-files', '--others', '--exclude-standard'], 30000);
  if (untracked.status === 0) {
    for (const file of (untracked.stdout || '').split('\n').filter(Boolean)) {
      try {
        const abs = path.join(tree, file);
        if (fs.statSync(abs).size > MAX_SCANNED_FILE_BYTES) continue;
        const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
        parts.push(`+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}`);
      } catch {
        // Unreadable or vanished between listing and reading: contributes no added lines.
      }
    }
  }
  const baseRef = resolveBaseRef(tree, conf);
  if (baseRef) {
    const mb = git(tree, ['merge-base', 'HEAD', baseRef]);
    if (mb.status === 0 && mb.stdout.trim()) {
      const committed = git(tree, ['diff', `${mb.stdout.trim()}..HEAD`], 30000);
      if (committed.status === 0) parts.push(committed.stdout || '');
    }
  }
  return parts.join('\n');
}

function outOfTime(tree) {
  return `stop_gate: ${tree}: not verified within the hook's time budget (${HOOK_BUDGET_MS / 1000} s). Treated as RED; run the suite yourself and fix what is slow.`;
}

function walkTests(dir, suffix, acc) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkTests(full, suffix, acc);
    else if (e.name.endsWith(suffix)) acc.push(full.replace(/\\/g, '/'));
  }
  return acc;
}

// Targeted mode: map changed files to test files (tree-relative paths).
// A changed test file is its own target; a changed source file maps by basename
// to <testDir>/**/<basename><testSuffix>.
function mapTargets(tree, changed, conf) {
  const suffix = conf.testSuffix || '_test';
  const testDirAbs = path.join(tree, conf.testDir || 'test').replace(/\\/g, '/');
  const excludeTests = conf.excludeTests || [];
  const all = walkTests(testDirAbs, suffix, [])
    .map((t) => path.relative(tree, t).replace(/\\/g, '/'))
    .filter((t) => !excludeTests.some((pat) => t.includes(pat)));
  const targets = new Set();
  const unmatched = [];
  for (const f of changed) {
    if (f.endsWith(suffix) && all.includes(f)) {
      targets.add(f);
      continue;
    }
    const base = path.basename(f).replace(/\.[^.]+$/, '');
    const hits = all.filter((t) => t.endsWith(`/${base}${suffix}`) || t === `${base}${suffix}`);
    if (hits.length === 0) unmatched.push(f);
    hits.forEach((t) => targets.add(t));
  }
  return { targets: [...targets], allTests: all, unmatched };
}

// One command per batch, each under the command-line limit, in the order the targets came.
function batchTargets(template, targets, maxChars) {
  const limit = Number.isInteger(maxChars) && maxChars > 0 ? maxChars : MAX_COMMAND_CHARS;
  const base = lib.buildArgv(template, { '{targets}': [] }).join(' ').length;
  const batches = [];
  let current = [];
  let length = base;
  for (const target of targets) {
    if (current.length && length + target.length + 1 > limit) {
      batches.push(current);
      current = [];
      length = base;
    }
    current.push(target);
    length += target.length + 1;
  }
  if (current.length) batches.push(current);
  return batches;
}

// The profile's timeout, floored so a tiny value cannot turn the suite into a "could not verify",
// and never past what remains of the hook's own deadline. 0 means the deadline is spent:
// spawnSync reads a timeout of 0 as "no timeout", so a caller must not spawn on it.
function spawnTimeoutMs(configuredMs, remainingMs) {
  const configured = Number.isFinite(configuredMs) && configuredMs > 0 ? configuredMs : DEFAULT_TEST_TIMEOUT_MS;
  return Math.min(Math.max(configured, MIN_TEST_TIMEOUT_MS), Math.max(0, Math.floor(remainingMs)));
}

// Batches run in sequence and stop at the first that does not pass; the outputs are joined so
// the tail the gate prints is the failing batch's. `timeoutFor()` is asked before each command.
function runBatches(argvs, opts, timeoutFor) {
  const out = { status: 0, stdout: '', stderr: '' };
  for (const argv of argvs) {
    const t = timeoutFor();
    if (t.ms <= 0) return { ...out, status: null, budgetSpent: true };
    const res = lib.runArgv(argv, { ...opts, timeoutMs: t.ms });
    out.stdout += res.stdout || '';
    out.stderr += res.stderr || '';
    if (res.error) return { ...out, error: res.error, status: res.status, capped: t.capped };
    if (res.status !== 0) return { ...out, status: res.status };
  }
  return out;
}

// Never read from output text: a red suite may print "No such file or directory" itself.
function verdictOf(res) {
  if (res.budgetSpent) return 'budget';
  if (res.error && res.error.code === 'ETIMEDOUT') return res.capped ? 'budget' : 'timeout';
  if (res.error || SHELL_NOT_FOUND.includes(res.status)) return 'unrunnable';
  return res.status === 0 ? 'pass' : 'fail';
}

function looksLikeFlake(output, conf) {
  const sigs = conf.flakeSignatures || [];
  const markers = conf.failureMarkers || [];
  if (sigs.length === 0) return false;
  return sigs.some((s) => output.includes(s)) && !markers.some((m) => output.includes(m));
}

// Run the verification for one tree. Returns { ok, skipped?, note?, tail? }.
//
// `runActive` matters because a Stop with a ticket run open is a "done" claim. Outside a run
// there is nothing being claimed, so staying quiet and cheap is right; inside one, every path
// that ends in "not verified" has to SAY so, or Stage 7 has nothing to disclose and the report
// reads COMPLETE over work no test touched.
// Content, not timestamps: a file edited and restored to what passed is unchanged.
function contentHash(tree, rel) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(path.join(tree, rel))).digest('hex');
  } catch {
    return 'deleted';
  }
}

// `memory` is what this tree held at its last green stop in the run ({ file: hash }), and how to
// record a new one. A stop then tests only the files whose content differs from that pass. A later
// edit to one file that breaks the test of another file already passed is not re-run here; the
// ledger re-runs every check on the final tree at verify.
function verifyTree(tree, conf, verifyTest, runActive, deadline = Infinity, memory = null) {
  // No run means no "done" claim, so nothing runs — not even the git walk. A repo keeps its
  // profile permanently, and ordinary sessions in it end turns with files dirty.
  if (!runActive) return { ok: true, skipped: true };
  if (deadline - Date.now() <= 0) return { ok: false, tail: outOfTime(tree) };

  const { files: changed, raw, rawCount, baseRef, baseIsHead } = changedSourceFiles(tree, conf);
  const notes = [];

  // Committed work is invisible when there is no branch point, or when HEAD is the branch point.
  const blind = !baseRef || baseIsHead;
  let forceFull = false;

  if (changed.length === 0) {
    if (rawCount > 0) {
      // Files DID change and the profile's filters excluded all of them. That is the repo
      // owner's call, so it does not block — but it must still say so, or Stage 7's "report
      // what was NOT verified" has nothing to report.
      return {
        ok: true,
        skipped: true,
        note:
          `stop_gate: ${tree}: ${rawCount} file(s) changed but NONE matched hooks.stopGate.extensions` +
          `${conf.exclude ? '/exclude' : ''} — NOTHING was verified. If that is wrong, the profile's filters are ` +
          `too narrow; report this tree as unverified either way.`,
      };
    }
    if (blind) {
      // Nothing visible AND no branch point to diff against, so an empty diff is not evidence
      // of an empty change. Verify everything rather than passing on it.
      notes.push(
        `stop_gate: ${tree}: a ticket run is ACTIVE but this tree has no visible branch point ` +
          `(${!baseRef ? `no base ref resolved — tried hooks.stopGate.baseRef, ${BASE_REF_CANDIDATES.join(', ')}` : `HEAD IS the branch point, so the session is committing directly to ${baseRef} instead of a ticket branch`}). ` +
          `Committed work cannot be listed, so the full verification is being run rather than passing on an empty diff.`
      );
      forceFull = true;
    } else {
      return { ok: true, skipped: true, note: `stop_gate: ${tree}: no changes at all — nothing to verify.` };
    }
  } else if (!baseRef) {
    notes.push(
      `stop_gate: ${tree}: no base ref resolved (tried hooks.stopGate.baseRef, ${BASE_REF_CANDIDATES.join(', ')}) — ` +
        `only UNCOMMITTED changes were considered. Set hooks.stopGate.baseRef so committed slices are seen.`
    );
  } else if (baseIsHead) {
    notes.push(
      `stop_gate: ${tree}: HEAD is the branch point (${baseRef}), so only UNCOMMITTED changes could be listed — ` +
        `anything already committed on this branch was NOT considered.`
    );
  }

  // A green suite says nothing about a stray console.log or a committed credential, so the
  // added lines are read as well as the exit code. Off only if the profile turns it off.
  const hygieneFindings =
    conf.hygiene === false ? [] : hygiene.scanDiff(addedDiff(tree, conf), { extensions: conf.extensions });
  const hygieneTail = hygieneFindings.length
    ? `stop_gate: ${tree}: this change adds work that should not ship.\n${hygiene.describe(hygieneFindings)}`
    : null;

  // Every exit from here carries the notes collected above, so a tree that could only be
  // partially inspected never reports as a clean pass — and carries the hygiene findings, so a
  // path that skips the suite cannot skip them too.
  const finish = (result) => {
    const noted = notes.length
      ? { ...result, note: [notes.join('\n'), result.note].filter(Boolean).join('\n') }
      : result;
    if (!hygieneTail) return noted;
    if (noted.ok === false) {
      return { ...noted, tail: [noted.tail, hygieneTail].filter(Boolean).join('\n\n') };
    }
    return { ...noted, ok: false, skipped: false, tail: [hygieneTail, noted.note].filter(Boolean).join('\n\n') };
  };

  const timeoutFor = () => {
    const ms = spawnTimeoutMs(conf.timeoutMs, deadline - Date.now());
    return { ms, capped: ms < spawnTimeoutMs(conf.timeoutMs, Infinity) };
  };
  // Narrowed only when every difference since the last green pass is a source file that maps to
  // its tests; a change anywhere else might affect any test, so the whole change runs.
  const incremental = memory && !forceFull && conf.incremental !== false;
  const hashes = incremental ? Object.fromEntries(everyChangedFile(tree, raw).map((f) => [f, contentHash(tree, f)])) : null;
  const previous = (incremental && memory.previous) || {};
  const differs = incremental
    ? [...new Set([...Object.keys(hashes), ...Object.keys(previous)])].filter((f) => previous[f] !== hashes[f])
    : [];
  if (incremental && differs.length === 0) {
    return finish({ ok: true, skipped: true, note: `stop_gate: ${tree}: unchanged since the last green pass in this run; not re-run.` });
  }
  const sources = new Set(changed);
  const toVerify = incremental && memory.previous && differs.every((f) => sources.has(f)) ? differs : changed;
  const passed = () => {
    if (incremental) memory.record(hashes);
    return finish({ ok: true });
  };
  let run;
  if (forceFull || (conf.mode || 'full') === 'full') {
    if (!verifyTest) {
      return finish({ ok: true, skipped: true, note: `stop_gate: ${tree}: source files changed but no verify.test configured — NOT verified.` });
    }
    run = () => {
      const t = timeoutFor();
      if (t.ms <= 0) return { status: null, budgetSpent: true };
      return { ...lib.runShell(verifyTest, { cwd: tree, timeoutMs: t.ms }), capped: t.capped };
    };
  } else {
    const { targets, unmatched } = mapTargets(tree, toVerify, conf);
    if (targets.length === 0) {
      const note =
        `stop_gate: ${tree}: ${toVerify.length} changed source file(s) with NO matching test file ` +
        `(${toVerify.slice(0, 5).join(', ')}${toVerify.length > 5 ? ', …' : ''}).`;
      if (conf.requireMatchingTest) {
        return finish({ ok: false, tail: `${note}\nhooks.stopGate.requireMatchingTest is on — add a test or set it to false.` });
      }
      return finish({ ok: true, skipped: true, note: `${note} Not blocking (set hooks.stopGate.requireMatchingTest to block), but this code is UNVERIFIED.` });
    }
    if (unmatched.length && conf.requireMatchingTest) {
      return finish({ ok: false, tail: `stop_gate: ${tree}: no test maps to ${unmatched.join(', ')} (requireMatchingTest is on).` });
    }
    if (!conf.testCommand) {
      return finish({ ok: true, skipped: true, note: `stop_gate: ${tree}: targeted mode without hooks.stopGate.testCommand — NOT verified.` });
    }
    const argvs = batchTargets(conf.testCommand, targets, conf.maxCommandChars).map((batch) =>
      lib.buildArgv(conf.testCommand, { '{targets}': batch })
    );
    run = () => runBatches(argvs, { cwd: tree }, timeoutFor);
  }

  const attempt = () => {
    const res = run();
    return { verdict: verdictOf(res), res, output: lib.combinedOutput(res) };
  };
  // Every verdict but pass and a twice-seen flake BLOCKS: mid-run a Stop is a "done" claim, and a
  // suite that timed out or could not start has verified nothing.
  const blocked = (a, retry) => {
    const when = retry ? ' on the flake retry' : '';
    if (a.verdict === 'budget') return finish({ ok: false, tail: outOfTime(tree) });
    if (a.verdict === 'timeout') {
      return finish({ ok: false, tail: `stop_gate: ${tree}: test command exceeded its timeout${when} and was killed. An unverifiable suite is treated as RED.` });
    }
    if (a.verdict === 'unrunnable') {
      const why = a.res.error ? a.res.error.message : `the shell exited ${a.res.status}: command not found`;
      return finish({ ok: false, tail: `stop_gate: ${tree}: test command could not start${when} (${why}) — the "done" claim cannot be verified.\n${lib.tail(a.output, TAIL_LINES)}`.trim() });
    }
    return null;
  };

  let a = attempt();
  if (a.verdict === 'pass') return passed();
  if (a.verdict !== 'fail') return blocked(a, false);

  if (looksLikeFlake(a.output, conf)) {
    const b = attempt();
    if (b.verdict === 'pass') return passed();
    if (b.verdict !== 'fail') return blocked(b, true);
    if (looksLikeFlake(b.output, conf)) {
      return finish({
        ok: true,
        skipped: true,
        note: `stop_gate: ${tree}: tests could not run cleanly twice (tooling flake) — NOT blocking, but the suite was NOT verified. Re-run manually.`,
      });
    }
    a = b;
  }
  return finish({ ok: false, tail: lib.tail(a.output, TAIL_LINES) });
}

// A dispatch with no outcome is a "done" claim over work whose result was never recorded. The
// subagent tool returns inside the turn that sent it, so at a Stop nothing is still running:
// an open dispatch is one the orchestrator never accounted for, whether it stalled or came back.
//
// A run this session never wrote to is enforced all the same; the note says whose it is and how
// to end it, because an abandoned run otherwise arms this gate for every later session in the
// repo with nothing telling them why.
function openDispatchFailures(root, runs, sessionId, staleHours) {
  const ledger = lib.findLedger(root);
  if (!ledger) {
    return {
      failures: [
        {
          message:
            `stop_gate: a ticket run is ACTIVE but ledger.js cannot be found, so its dispatches cannot be checked. ` +
            `Fix the install, or end the run with "ledger.js archive".`,
        },
      ],
      notes: [],
    };
  }
  const failures = [];
  const notes = [];
  for (const runDir of runs) {
    const res = lib.runStatus(ledger, runDir, root, LEDGER_TIMEOUT_MS);
    if (res.error) {
      // No chain means no dispatch was ever counted: dispatch_guard refuses to run one without it.
      if (/no receipt chain/.test(res.stderr || '')) continue;
      failures.push({ message: `stop_gate: cannot read the dispatch record for ${runDir}:\n${res.error}` });
      continue;
    }
    const foreign = lib.foreignRunNote(res.status, sessionId, runDir, staleHours);
    if (foreign) notes.push(`stop_gate: ${foreign}`);
    // A turn may end while background agents work; only one gone quiet past the threshold, or
    // whose result was never recorded, is a gap. Close refuses every open dispatch regardless.
    const stalled = res.status.open.filter((o) => o.stalled);
    const working = res.status.open.filter((o) => !o.stalled);
    if (working.length) {
      notes.push(`stop_gate: ${working.length} dispatch(es) in ${path.basename(runDir)} still out, no outcome yet — waiting on them is fine`);
    }
    if (stalled.length === 0) continue;
    failures.push({
      message:
        `stop_gate: ${stalled.length} dispatch(es) in ${path.basename(runDir)} have no outcome and no sign of life:\n` +
        stalled.map((o) => `  - ${lib.describeOpenDispatch(o)}`).join('\n') +
        `\n  If it finished, record what it produced; if it is dead: ledger.js outcome ${runDir} <seq> died [note].`,
    });
  }
  return { failures, notes };
}

// Runs whose state alone blocks the "done" claim, and stops any profile command from running.
// A bare budget.json is a file a repo can commit: it arms the deny-only gates, but a command
// from the repo's profile runs only for a run whose receipt chain this machine created.
function runProblems(records) {
  const out = [];
  for (const r of records) {
    const name = path.basename(r.dir);
    if (r.orphaned) {
      out.push(
        `stop_gate: run ${name} has an open receipt chain at ${r.chainDir} but its run directory ${r.dir} is gone. ` +
          `Restore the run directory, or end the run with "ledger.js archive ${r.dir}"; until then no "done" claim passes.`
      );
    } else if (!r.chained) {
      out.push(
        `stop_gate: run ${name} has a budget.json but no receipt chain on this machine, so it was not started here. ` +
          `Its profile's commands were NOT run, and the "done" claim is NOT verified. If the run is yours, its chain ` +
          `is missing ("ledger.js init ${r.dir} <baseSha> --restart"); if the repo shipped it, end it: "ledger.js archive ${r.dir}".`
      );
    }
  }
  return out;
}

async function main() {
  const deadline = Date.now() + HOOK_BUDGET_MS;
  const input = lib.readStdinJson() || {};
  const sessionId = input.session_id || 'no-session';
  const { found, root, config, error } = lib.loadConfig(lib.runRoot(input));
  if (error) console.error(`stop_gate: ${error} — gate is inert until the config parses.`);
  const conf = found && config.hooks && config.hooks.stopGate;
  const activeRuns = lib.runRecords(root);

  // Being inert is fine when nobody is running a ticket. It is NOT fine mid-run: a missing,
  // unparsable, or stopGate-less profile is exactly what disarming this gate looks like, and
  // silently exiting 0 would let that pass as "verified".
  if (!conf) {
    if (activeRuns.length > 0) {
      console.error(
        `stop_gate: a ticket run is ACTIVE (${activeRuns.map((r) => path.basename(r.dir)).join(', ')}) but there is no usable ` +
          `hooks.stopGate config${error ? ` (${error})` : ''} — refusing to confirm a "done" claim it cannot verify.\n` +
          `  If the profile DRIFTED, restore it: its hash is sealed in the run's init receipt, so ` +
          `"ledger.js verify <runDir>" shows what changed.\n` +
          `  If the block was never there, it cannot be added now — freeze_guard holds the profile frozen ` +
          `while a run is active, deliberately, because editing it mid-run is how the gates get disarmed. ` +
          `The only exit is "ledger.js archive <runDir>". Add hooks.stopGate first, then start again: ` +
          `load_config.js reports this at Stage 0, where the fix is free.`
      );
      process.exit(2);
    }
    process.exit(0);
  }

  const runActive = activeRuns.length > 0;
  const state = readState(root, sessionId);
  // A gate that blocks every stop forever wedges the session, so after MAX_CONSECUTIVE_BLOCKS it
  // lets one through. That stop is a release, not a verdict, and the person is told so.
  if (input.stop_hook_active && state.consecutiveBlocks >= MAX_CONSECUTIVE_BLOCKS) {
    const text =
      `stop_gate: blocked ${state.consecutiveBlocks} stops in a row; letting this one through so the session is not wedged. ` +
      `The run is NOT verified and this stop is NOT a pass: the suite is not green, or could not be checked.`;
    console.error(text);
    writeState(root, { sessionId: state.sessionId, consecutiveBlocks: 0 });
    if (runActive) {
      const runNames = activeRuns.map((r) => path.basename(r.dir)).join(', ');
      const sent = await lib.notifyOnce(root, `stop-escape:${runNames}`, ESCAPE_NOTIFY_MS, `ticket-loop ${runNames} in ${path.basename(root)}: ${text}`);
      if (sent.error) console.error(`stop_gate: could not notify (${sent.error})`);
    }
    // process.exit() while fetch sockets close aborts the process on Windows.
    process.exitCode = 0;
    return;
  }

  const trust = runActive ? lib.profileTrust(root) : { trusted: true };
  // Only a person can approve a profile, so refusing the same stop again changes nothing.
  if (!trust.trusted && input.stop_hook_active && state.consecutiveBlocks >= 1 && runProblems(activeRuns).length === 0) {
    const text = `stop_gate: the run is NOT verified and this stop is NOT a pass: ${trust.message}\n  It waits on the person's approval; tell them so.`;
    console.error(text);
    writeState(root, { sessionId: state.sessionId, consecutiveBlocks: 0 });
    const sent = await lib.notifyOnce(root, 'stop-untrusted', ESCAPE_NOTIFY_MS, `ticket-loop in ${path.basename(root)}: ${text}`);
    if (sent.error) console.error(`stop_gate: could not notify (${sent.error})`);
    process.exitCode = 0;
    return;
  }
  const problems = [...runProblems(activeRuns), ...(trust.trusted ? [] : [`stop_gate: the run's suite is NOT verified: ${trust.message}`])];
  const failures = problems.map((message) => ({ message }));
  if (problems.length === 0) {
    const verifyTest = config.verify && config.verify.test;
    const runs = activeRuns.map((r) => r.dir);
    const dispatches = runActive ? openDispatchFailures(root, runs, sessionId, config.staleRunHours) : { failures: [], notes: [] };
    for (const note of dispatches.notes) console.error(note);
    failures.push(...dispatches.failures);
    const greens = readGreens(runs[0]);
    for (const tree of treesToCheck(root, conf, activeRuns.map((r) => path.basename(r.dir)))) {
      const key = path.resolve(tree);
      const memory = greens ? { previous: greens.trees[key] || null, record: (h) => { greens.trees[key] = h; greens.dirty = true; } } : null;
      const result = verifyTree(tree, conf, verifyTest, runActive, deadline, memory);
      if (result.note) console.error(result.note);
      if (!result.ok) failures.push({ message: `stop_gate: tests FAILED in ${tree}:\n${result.tail}` });
    }
    if (greens && greens.dirty) writeGreens(runs[0], greens.trees);
  }

  if (failures.length === 0) {
    writeState(root, { sessionId: state.sessionId, consecutiveBlocks: 0 });
    process.exit(0);
  }
  writeState(root, { sessionId: state.sessionId, consecutiveBlocks: state.consecutiveBlocks + 1 });
  for (const f of failures) console.error(f.message);
  process.exit(2);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`stop_gate: failed (${err.message}); the "done" claim is NOT verified.`);
    process.exit(2);
  });
}
module.exports = { spawnTimeoutMs, verdictOf, runProblems, HOOK_BUDGET_MS, MIN_TEST_TIMEOUT_MS, parseWorktrees, changedSourceFiles, mapTargets, batchTargets, looksLikeFlake, verifyTree, treesToCheck, readState, openDispatchFailures };
