'use strict';
// A run sealed as quick skipped survey, design and approach because its ticket was small. The
// ledger holds it to that: so many files and lines, no risk path, no lockfile, until it is escalated.
const path = require('path');
const { spawnSync } = require('child_process');
const chain = require('./chain.js');
const { contentOf } = require('./criterion_runner.js');
const { requireChain, requireOpen, readConfig, caps, runWorktree, riskPathsFromConfig, watchPathsFromConfig, globToRegExp } = require('./run_core.js');

const DEFAULT_BOUNDS = { maxFiles: 6, maxLines: 200 };

const whole = (v, fallback) => (Number.isInteger(v) && v >= 1 ? v : fallback);

function boundsOf(runDir) {
  const q = readConfig(runDir).quick || {};
  return { maxFiles: whole(q.maxFiles, DEFAULT_BOUNDS.maxFiles), maxLines: whole(q.maxLines, DEFAULT_BOUNDS.maxLines) };
}

function lastOf(runDir, kind) {
  return chain.last(runDir, kind);
}

function quickEnd(runDir) {
  const quick = lastOf(runDir, 'quick');
  const end = lastOf(runDir, 'quick-end');
  return quick && end && end.seq > quick.seq ? end : null;
}

function isQuick(runDir) {
  return Boolean(lastOf(runDir, 'quick')) && !quickEnd(runDir);
}

// The change from the run's base to the worktree's files, new ones included; null when unreadable.
function changeOf(runDir) {
  const wt = runWorktree(runDir);
  const base = caps(runDir).baseSha;
  if (!wt || !base) return null;
  const tree = contentOf(wt, { untracked: true });
  if (!tree) return null;
  // -z: git quotes a name with non-ASCII or special characters otherwise, and a quoted name matches no glob.
  const res = spawnSync('git', ['-C', wt, 'diff', '--numstat', '-z', '--no-renames', base, tree], { encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024 });
  if (res.status !== 0) return null;
  const files = [];
  let lines = 0;
  for (const row of res.stdout.split('\0').filter(Boolean)) {
    const [added, removed, ...name] = row.split('\t');
    files.push(name.join('\t').replace(/\\/g, '/'));
    lines += (Number(added) || 0) + (Number(removed) || 0);
  }
  return { files, lines };
}

// Why an open quick run may not pass, or null. A run that is not quick has no bound.
function boundsProblem(runDir) {
  if (!isQuick(runDir)) return null;
  const way = `If the ticket was not small after all: node <scripts>/quick.js escalate ${runDir} "<why>" moves it to the full path.`;
  const change = changeOf(runDir);
  if (!change) {
    return `this is a quick run, and its change cannot be measured: no worktree has ticket/${path.basename(path.resolve(runDir))} checked out, or its files could not be read.\n  ${way}`;
  }
  const { maxFiles, maxLines } = boundsOf(runDir);
  const risk = riskPathsFromConfig(runDir).map((g) => globToRegExp(g));
  const lockfile = (readConfig(runDir).deps || {}).lockfile;
  const risky = change.files.filter((f) => risk.some((re) => re.test(f)));
  let breach = null;
  if (risky.length) breach = `it changes ${risky.join(', ')}, a risk path, and a risk-area change is never quick, cleared or not`;
  else if (lockfile && change.files.includes(String(lockfile).replace(/\\/g, '/'))) breach = `it changes the lockfile ${lockfile}, and a dependency change is never quick`;
  else if (change.files.length > maxFiles) breach = `it changes ${change.files.length} files, over the ${maxFiles} a quick run may (quick.maxFiles)`;
  else if (change.lines > maxLines) breach = `it changes ${change.lines} lines, over the ${maxLines} a quick run may (quick.maxLines)`;
  return breach ? `this is a quick run, and ${breach}.\n  ${way}` : null;
}

// The guard judges a command by the paths it names; git apply, an archive or a junction write
// files it never names. So the change itself is held to the fence: every changed file under a
// riskPaths glob needs a recorded clearance for each glob it falls under.
// The changed files under the profile's watchPaths: allowed, and named wherever the run is read.
function watchedFiles(runDir) {
  const globs = watchPathsFromConfig(runDir).map((g) => globToRegExp(g));
  if (!globs.length) return [];
  const change = changeOf(runDir);
  return change ? change.files.filter((file) => globs.some((re) => re.test(file))).sort() : [];
}

function riskProblem(runDir) {
  const globs = riskPathsFromConfig(runDir);
  if (!globs.length) return null;
  const change = changeOf(runDir);
  if (!change) return `riskPaths are set and the change cannot be read, so it cannot be held to them: no worktree has ticket/${path.basename(path.resolve(runDir))} checked out, or its files could not be read`;
  const cleared = new Set(chain.ofKind(runDir, 'clearance').map((r) => r.payload.glob));
  const uncleared = change.files
    .map((file) => ({ file, glob: globs.find((g) => globToRegExp(g).test(file) && !cleared.has(g)) }))
    .filter((x) => x.glob);
  if (!uncleared.length) return null;
  return (
    `the change writes under riskPaths with no recorded clearance: ${uncleared.map((x) => `${x.file} ("${x.glob}")`).join(', ')}.\n` +
    `  A person clears the area first; record it with "ledger.js clear ${runDir} <glob> <why>". Revert the files otherwise.`
  );
}

// A judge that ruled before the run was escalated saw it as a small one.
function escalatedAfterVerdict(runDir) {
  const end = quickEnd(runDir);
  const verdict = lastOf(runDir, 'verdict');
  return Boolean(end) && Boolean(verdict) && end.seq > verdict.seq;
}

function refuse(what, why) {
  console.error(`ledger ${what}: ${why}`);
  process.exit(1);
}

function cmdQuick(runDir, why) {
  requireChain(runDir);
  requireOpen(runDir, 'quick');
  const said = String(why || '').trim();
  if (!said) refuse('quick', 'say in one sentence what the change is and why it is small.');
  if (lastOf(runDir, 'quick')) refuse('quick', 'this run is already sealed as quick.');
  if (chain.ofKind(runDir, 'gate').some((r) => r.payload.stage === 'freeze')) {
    refuse('quick', 'the done-list is past its freeze; a run is declared quick before its contract, not after.');
  }
  const rec = chain.append(runDir, 'quick', { why: said, ...boundsOf(runDir) });
  console.log(`ledger: quick run sealed at seq ${rec.seq}`);
}

function cmdEscalate(runDir, why) {
  requireChain(runDir);
  requireOpen(runDir, 'escalate');
  if (!isQuick(runDir)) refuse('escalate', 'this is not an open quick run, so there is nothing to escalate.');
  const said = String(why || '').trim();
  if (!said) refuse('escalate', 'say why the ticket stopped being small.');
  const rec = chain.append(runDir, 'quick-end', { why: said });
  console.log(`ledger: quick run escalated at seq ${rec.seq}; it is a full run from here. "ledger.js next ${runDir}" says where it stands.`);
}

// What verify adds to a run that was sealed as quick; a full run's output carries neither field.
function quickState(runDir) {
  if (!lastOf(runDir, 'quick')) return {};
  const end = quickEnd(runDir);
  return { quick: true, quickEnded: end ? end.payload.why : null };
}

module.exports = { DEFAULT_BOUNDS, isQuick, changeOf, boundsProblem, riskProblem, watchedFiles, escalatedAfterVerdict, cmdQuick, cmdEscalate, quickState };
