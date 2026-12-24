'use strict';
// The red, check, baseline and suite commands.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const chain = require('./chain.js');
const regression = require('./regression.js');
const { caps, runWorktree, commitsOff, runContent, requireTrusted, CHECK_METHODS, repoRootOf, requireChain, requireOpen, readConfig, gitLines, FROZEN_CONTRACT, frozenCriteria, frozenCriterion, frozenKindOf } = require('./run_core.js');
const { runCriterion, runCapturing, treeOf, contentOf } = require('./criterion_runner.js');
const { RED_KINDS, testFirstOf, requiresTestFirst } = require('./integrity.js');
const { isTestFile, changedBetween, declarationsIn } = require('./test_files.js');
const evidence = require('./evidence.js');
const { catchesChange } = require('./base_copy.js');

const CHECK_RESULTS = ['PASS', 'FAIL', 'SKIPPED'];

const DEFAULT_CHECK_TIMEOUT_MS = 10 * 60 * 1000;
// Criteria checked by a tool rather than a shell command; validate_done exempts the same set.
const NON_COMMAND_RUNNERS = /^(playwright|browser|manual):/i;
// A criterion's command runs at the top of a checkout of the run's own repo: the main checkout
// or a worktree of it. Anywhere else, a subfolder included, the same command line can find a
// different suite. Outside git there are no worktrees, so only the repo root qualifies.
function checkoutProblem(runDir, cwd) {
  const root = repoRootOf(runDir);
  const real = (p) => {
    try {
      const r = fs.realpathSync.native(p);
      return process.platform === 'win32' ? r.toLowerCase() : r;
    } catch {
      return null;
    }
  };
  const gitPath = (dir, flag) => {
    const out = gitLines(dir, ['rev-parse', flag]);
    return out && out[0] ? real(path.resolve(dir, out[0].trim())) : null;
  };
  const here = real(cwd);
  const repoGit = gitPath(root, '--git-common-dir');
  if (!repoGit) {
    return here === real(root) ? null : `--cwd ${cwd} is not the run's repo (${root}); the command must run where the ticket's code is`;
  }
  if (gitPath(cwd, '--git-common-dir') !== repoGit) {
    return `--cwd ${cwd} is not a checkout of the run's repo (${root}); the command must run where the ticket's code is`;
  }
  if (gitPath(cwd, '--show-toplevel') !== here) {
    return `--cwd ${cwd} is a folder inside a checkout, not its top; the command runs from the worktree root`;
  }
  return null;
}

const sameCommand = (a, b) => Boolean(a && b) && String(a).trim().replace(/\s+/g, ' ') === String(b).trim().replace(/\s+/g, ' ');

// A criterion whose command is the profile's whole suite or analyzer is decided by the last
// `suite` record, when that ran the same command on exactly these files.
function suiteRunFor(runDir, command, cwd) {
  const verify = readConfig(runDir).verify || {};
  const part = sameCommand(command, verify.test) ? 'test' : sameCommand(command, verify.analyze) ? 'analyze' : null;
  const suite = part && chain.last(runDir, 'suite');
  const ran = suite && suite.payload[part];
  if (!ran || !sameCommand(ran.command, command)) return null;
  if (suite.payload.content !== runContent(runDir, cwd)) return null;
  return { ...ran, reusedSuiteSeq: suite.seq };
}

// Runs the criterion for `--by command` and refuses a claimed result its exit code contradicts.
function commandResult(runDir, criterion, claimed, opts) {
  const refuse = (why) => {
    console.error(`ledger check: refusing ${criterion.id} ${claimed} --by command — ${why}`);
    process.exit(1);
  };
  if (claimed === 'SKIPPED') refuse('a command decides PASS or FAIL; record a skip --by asserted');
  if (!criterion.run || NON_COMMAND_RUNNERS.test(criterion.run)) {
    refuse(`the frozen contract gives it no shell command to run (${criterion.run || 'no run:'}); record it --by observed or --by human`);
  }
  if (!opts.cwd || !fs.existsSync(opts.cwd) || !fs.statSync(opts.cwd).isDirectory()) {
    refuse(`--cwd <dir> must name the directory the command runs in (the ticket worktree)${opts.cwd ? `; ${opts.cwd} is not one` : ''}`);
  }
  const elsewhere = checkoutProblem(runDir, opts.cwd);
  if (elsewhere) refuse(elsewhere);
  let timeoutMs = DEFAULT_CHECK_TIMEOUT_MS;
  if (opts.timeoutMs !== undefined) {
    if (!/^\d+$/.test(String(opts.timeoutMs)) || Number(opts.timeoutMs) <= 0) refuse(`--timeout-ms must be a whole number above zero, got "${opts.timeoutMs}"`);
    timeoutMs = Number(opts.timeoutMs);
  }
  requireTrusted(runDir, 'check');
  const ran = runFor(runDir, criterion, opts.cwd, timeoutMs);
  if (claimed === 'PASS' && ran.evidenceError) refuse(ran.evidenceError);
  if ((claimed === 'PASS') !== (ran.exitCode === 0 && !ran.evidenceError)) {
    refuse(
      `"${ran.command}" ${ran.timedOut ? `timed out after ${timeoutMs} ms` : `exited ${ran.exitCode}`}, which is not a ${claimed}.\n` +
        `  Last output:\n${ran.outputTail.split('\n').map((l) => `    ${l}`).join('\n')}`
    );
  }
  const { evidenceError, ...sealed } = ran;
  return { ...sealed, ...(evidenceError ? { note: evidenceError } : {}) };
}

// A criterion with evidence runs afresh, never from the whole-suite record, with what it matched
// cleared first; on a pass the files it left are sealed with the check.
function runFor(runDir, criterion, cwd, timeoutMs) {
  if (!criterion.evidence) return suiteRunFor(runDir, criterion.run, cwd) || runCriterion(criterion.run, cwd, timeoutMs);
  evidence.clear(cwd, criterion.evidence);
  const ran = runCriterion(criterion.run, cwd, timeoutMs);
  if (ran.exitCode !== 0) return ran;
  const left = evidence.collect(runDir, cwd, criterion.evidence, criterion.id);
  return left.error ? { ...ran, evidenceError: left.error } : { ...ran, evidence: left.files };
}

// Tests first, as a receipt: the criterion's frozen command, run by the ledger before the
// implementation, sealed only when it fails. A test that already passes proves nothing about the
// change it was written for.
function cmdRed(runDir, id, opts = {}) {
  requireChain(runDir);
  requireOpen(runDir, 'red');
  const refuse = (why) => {
    console.error(`ledger red: refusing ${id} — ${why}`);
    process.exit(1);
  };
  const criterion = frozenCriterion(runDir, id);
  if (!criterion) refuse(`not a criterion of the frozen contract (${FROZEN_CONTRACT.join(', ')} in ${runDir})`);
  if (!RED_KINDS.includes(criterion.kind)) refuse(`it is a (${criterion.kind}) criterion; a red run is for (test) and (token) criteria`);
  if (!criterion.run || NON_COMMAND_RUNNERS.test(criterion.run)) refuse(`the frozen contract gives it no shell command to run`);
  if (!opts.cwd || !fs.existsSync(opts.cwd) || !fs.statSync(opts.cwd).isDirectory()) {
    refuse(`--cwd <dir> must name the worktree the test runs in${opts.cwd ? `; ${opts.cwd} is not one` : ''}`);
  }
  const elsewhere = checkoutProblem(runDir, opts.cwd);
  if (elsewhere) refuse(elsewhere);
  let timeoutMs = DEFAULT_CHECK_TIMEOUT_MS;
  if (opts.timeoutMs !== undefined) {
    if (!/^\d+$/.test(String(opts.timeoutMs)) || Number(opts.timeoutMs) <= 0) refuse(`--timeout-ms must be a whole number above zero, got "${opts.timeoutMs}"`);
    timeoutMs = Number(opts.timeoutMs);
  }
  requireTrusted(runDir, 'red');
  const seen = opts.atBase ? redAtBase(runDir, criterion, opts.cwd, timeoutMs, refuse) : { ran: runCriterion(criterion.run, opts.cwd, timeoutMs), tree: treeOf(opts.cwd), snapshot: contentOf(opts.cwd, { untracked: true }) };
  const { ran } = seen;
  if (ran.timedOut || ran.exitCode === null) refuse(`"${ran.command}" did not finish with an exit code, so it showed no failure`);
  if (ran.exitCode === 0) {
    refuse(
      `"${ran.command}" already passes before the implementation. Either the criterion already holds ` +
        `(rung 1: say so in the slice return) or the test does not exercise the change.`
    );
  }
  const rec = opts.atBase ? sealRed(runDir, criterion, seen) : chain.append(runDir, 'red', { id: criterion.id, ...ran, tree: seen.tree, snapshot: seen.snapshot });
  console.log(`ledger: red run for ${criterion.id} sealed (seq ${rec.seq}): "${ran.command}" exited ${ran.exitCode}${opts.atBase ? ' on the base code' : ' — now implement'}`);
}

function onBase(runDir, criterion, wt, timeoutMs) {
  const baseSha = caps(runDir).baseSha;
  if (!baseSha) return { error: 'the run has no base commit to run the test against' };
  const depsDir = (readConfig(runDir).deps || {}).dir || null;
  const seen = catchesChange({ repo: repoRootOf(runDir), wt, baseSha, command: criterion.run, depsDir, timeoutMs: proofTimeout(runDir, criterion.run, timeoutMs) });
  return { ...seen, provedFor: contentOf(wt, { untracked: true }) };
}

function proofTimeout(runDir, command, timeoutMs) {
  return isWholeSuite(runDir, command) ? Math.max(timeoutMs, regression.SUITE_TIMEOUT_MS) : timeoutMs;
}

// The answer already on record for this command over exactly these files, whichever criterion asked:
// criteria share suites, and the quick path checks each in a process of its own.
function answeredFor(runDir, command, provedFor) {
  const asked = (r) => provedFor && r.payload.provedFor === provedFor && sameCommand(r.payload.command, command);
  const red = chain.ofKind(runDir, 'red').filter(asked).pop();
  if (red) {
    const { command: ranCommand, exitCode, timedOut, ms, outputTail, tree, snapshot, tests } = red.payload;
    return { caught: true, ran: { command: ranCommand, exitCode, timedOut, ms, outputTail }, tree, snapshot, tests, provedFor };
  }
  const check = chain.ofKind(runDir, 'check').filter(asked).pop();
  if (!check) return null;
  return check.payload.passesOnBase ? { caught: false, provedFor } : { error: check.payload.notProven, provedFor };
}

function redAtBase(runDir, criterion, wt, timeoutMs, refuse) {
  const seen = onBase(runDir, criterion, wt, timeoutMs);
  if (seen.error) refuse(seen.error);
  return seen;
}

function sealRed(runDir, criterion, seen) {
  return chain.append(runDir, 'red', { id: criterion.id, ...seen.ran, tree: seen.tree, snapshot: seen.snapshot, atBase: true, tests: seen.tests, provedFor: seen.provedFor });
}

const isWholeSuite = (runDir, command) => sameCommand(command, (readConfig(runDir).verify || {}).test);

// Whole-suite criteria last: by then a narrower one has shown what they can take.
function inProofOrder(runDir, criteria) {
  return [...criteria.filter((c) => !isWholeSuite(runDir, c.run)), ...criteria.filter((c) => isWholeSuite(runDir, c.run))];
}

// The suite holds the narrower criteria's tests, so one of those failing without the change is the
// suite failing without it. Running a slow suite twice more would show nothing else.
function proofFromNarrower(runDir, criterion, pass) {
  if (!isWholeSuite(runDir, criterion.run)) return null;
  const reds = chain.ofKind(runDir, 'red');
  const holds = (c, records) => testFirstOf(c, { seq: Infinity, payload: { result: 'PASS', ...pass } }, records, runDir) === 'proven';
  for (const other of frozenCriteria(runDir)) {
    if (!RED_KINDS.includes(other.kind) || isWholeSuite(runDir, other.run)) continue;
    const red = reds.filter((r) => r.payload.id === other.id && holds(other, [r])).pop();
    if (red && holds(criterion, [{ seq: red.seq, payload: { ...red.payload, id: criterion.id } }])) return { by: other.id, red };
  }
  return null;
}

// Called with a pass about to be recorded, so the red run it seals comes before it. Runs nothing
// while an earlier red run stands. Returns what the check record carries.
function proveTest(runDir, criterion, pass, opts) {
  if (!RED_KINDS.includes(criterion.kind)) return {};
  const standing = testFirstOf(criterion, { seq: Infinity, payload: { result: 'PASS', ...pass } }, chain.ofKind(runDir, 'red'), runDir);
  if (standing === 'proven' || (standing === 'missing' && !requiresTestFirst(runDir))) return {};
  const narrower = proofFromNarrower(runDir, criterion, pass);
  if (narrower) {
    const { seq } = chain.append(runDir, 'red', { ...narrower.red.payload, id: criterion.id, provedBy: narrower.by });
    console.log(`ledger: ${criterion.id} is the whole suite, which holds ${narrower.by}'s test: that fails without the change and passes with it (seq ${seq})`);
    return {};
  }
  const seen = answeredFor(runDir, criterion.run, pass.snapshot) || onBase(runDir, criterion, opts.cwd, opts.timeoutMs);
  if (seen.error) {
    console.log(`ledger: ${criterion.id} is not proven: ${seen.error}`);
    return { notProven: seen.error, provedFor: seen.provedFor };
  }
  if (!seen.caught) {
    console.log(`ledger: ${criterion.id}'s test passes without the change, so it does not catch it and the run will not pass. Make it check the new behaviour, then check again`);
    return { passesOnBase: true, provedFor: seen.provedFor };
  }
  const red = sealRed(runDir, criterion, seen);
  console.log(`ledger: ${criterion.id}'s test fails without the change and passes with it (seq ${red.seq})`);
  return {};
}

function cmdCheck(runDir, id, result, method, note, opts = {}) {
  requireChain(runDir);
  requireOpen(runDir, 'check');
  const normalized = String(result || '').toUpperCase();
  if (!CHECK_RESULTS.includes(normalized)) {
    console.error(`ledger check: result must be one of ${CHECK_RESULTS.join(', ')}`);
    process.exit(1);
  }
  const by = String(method || '').toLowerCase();
  if (!CHECK_METHODS.includes(by)) {
    console.error(
      `ledger check: name how this was established — --by ${CHECK_METHODS.join('|')}\n` +
        `  command = a command decided it | observed = the running system was exercised\n` +
        `  human = a person confirmed it  | asserted = concluded without either`
    );
    process.exit(1);
  }
  // Concluding that something works, having neither run nor watched anything, is not a pass.
  // SKIPPED already says "not established" without claiming it holds.
  if (by === 'asserted' && normalized === 'PASS') {
    console.error(
      `ledger check: refusing "${id} PASS --by asserted" — reading the code or trusting a summary ` +
        `does not establish a pass.\n  Run it (command), drive it (observed), have someone look ` +
        `(human), or record SKIPPED, which is what "not established" is for.`
    );
    process.exit(1);
  }
  const criterion = frozenCriterion(runDir, id);
  if (!criterion) {
    console.error(
      `ledger check: ${id} is not a criterion of the frozen contract (${FROZEN_CONTRACT.join(', ')} in ${runDir}).\n` +
        `  A result is recorded against the contract; a new criterion is appended with "ledger.js addition" first.`
    );
    process.exit(1);
  }
  const kind = frozenKindOf(runDir, id);
  if (kind === 'manual' && normalized === 'PASS' && by !== 'human') {
    console.error(
      `ledger check: ${id} is a (manual) criterion in the frozen contract, so a pass needs ` +
        `--by human. A command cannot stand in for the person the criterion asks for.`
    );
    process.exit(1);
  }
  // Where the contract froze a command, only that command decides the pass.
  if (normalized === 'PASS' && by !== 'command' && kind !== 'manual' && criterion.run && !NON_COMMAND_RUNNERS.test(criterion.run)) {
    console.error(
      `ledger check: refusing "${id} PASS --by ${by}" — the frozen contract gives ${criterion.id} a command ` +
        `(${criterion.run}), so it passes --by command --cwd <wt>. If the command cannot run here, record SKIPPED.`
    );
    process.exit(1);
  }
  const ran =
    by === 'command' ? { ...commandResult(runDir, criterion, normalized, opts), tree: treeOf(opts.cwd), content: runContent(runDir, opts.cwd), snapshot: contentOf(opts.cwd, { untracked: true }) } : null;
  const proof = ran && normalized === 'PASS' ? proveTest(runDir, criterion, ran, { cwd: opts.cwd, timeoutMs: Number(opts.timeoutMs) || DEFAULT_CHECK_TIMEOUT_MS }) : {};
  chain.append(runDir, 'check', { id: criterion.id, result: normalized, by, kind, note: note || null, ...(ran || {}), ...proof });
  const history = chain.ofKind(runDir, 'check').filter((r) => r.payload.id === criterion.id).map((r) => r.payload.result);
  console.log(
    `ledger: check ${criterion.id} ${normalized}${
      ran ? ` ("${ran.command}" exited ${ran.exitCode}${ran.reusedSuiteSeq ? `, taken from the whole-suite run at seq ${ran.reusedSuiteSeq} on these files` : ` in ${ran.ms} ms`})` : ''
    } — history: ${history.join(' → ')}`
  );
}

function cmdCheckAll(runDir, extra, opts = {}) {
  requireChain(runDir);
  requireOpen(runDir, 'check');
  const refuse = (why) => {
    console.error(`ledger check --all: ${why}`);
    process.exit(1);
  };
  if (extra.length || opts.method) refuse('--all decides each result by its command, so it takes no result, --by or note');
  if (!opts.cwd || !fs.existsSync(opts.cwd) || !fs.statSync(opts.cwd).isDirectory()) {
    refuse(`--cwd <dir> must name the directory the commands run in (the ticket worktree)${opts.cwd ? `; ${opts.cwd} is not one` : ''}`);
  }
  const elsewhere = checkoutProblem(runDir, opts.cwd);
  if (elsewhere) refuse(elsewhere);
  let timeoutMs = DEFAULT_CHECK_TIMEOUT_MS;
  if (opts.timeoutMs !== undefined) {
    if (!/^\d+$/.test(String(opts.timeoutMs)) || Number(opts.timeoutMs) <= 0) refuse(`--timeout-ms must be a whole number above zero, got "${opts.timeoutMs}"`);
    timeoutMs = Number(opts.timeoutMs);
  }
  requireTrusted(runDir, 'check');
  const failed = [];
  const byHand = [];
  for (const criterion of inProofOrder(runDir, frozenCriteria(runDir))) {
    if (!criterion.run || NON_COMMAND_RUNNERS.test(criterion.run)) {
      byHand.push(`${criterion.id} (${criterion.kind})`);
      continue;
    }
    const { evidenceError, ...ran } = runFor(runDir, criterion, opts.cwd, timeoutMs);
    const result = ran.exitCode === 0 && !evidenceError ? 'PASS' : 'FAIL';
    const files = { tree: treeOf(opts.cwd), content: runContent(runDir, opts.cwd), snapshot: contentOf(opts.cwd, { untracked: true }) };
    const proof = result === 'PASS' ? proveTest(runDir, criterion, files, { cwd: opts.cwd, timeoutMs }) : {};
    chain.append(runDir, 'check', { id: criterion.id, result, by: 'command', kind: criterion.kind, note: evidenceError || null, ...ran, ...files, ...proof });
    if (result === 'FAIL') failed.push(criterion.id);
    const how = ran.timedOut ? `timed out after ${timeoutMs} ms` : `exited ${ran.exitCode}`;
    console.log(`ledger: check ${criterion.id} ${result} ("${ran.command}" ${ran.reusedSuiteSeq ? `taken from the whole-suite run at seq ${ran.reusedSuiteSeq}` : how})`);
    if (evidenceError) console.log(`    ${evidenceError}`);
    else if (result === 'FAIL') console.log(ran.outputTail.split('\n').map((l) => `    ${l}`).join('\n'));
  }
  if (byHand.length) console.log(`ledger: no command decides ${byHand.join(', ')}: record each by hand`);
  if (failed.length) process.exitCode = 1;
}

// The repo's whole suite and analyzer as its profile names them, run by the ledger. Both
// `baseline` and `suite` take the same checks on --cwd and the same timeout.
function wholeRunSetup(runDir, what, opts) {
  requireChain(runDir);
  requireOpen(runDir, what);
  const refuse = (why) => {
    console.error(`ledger ${what}: refusing — ${why}`);
    process.exit(1);
  };
  const verify = readConfig(runDir).verify || {};
  const commands = { test: verify.test || null, analyze: verify.analyze || null };
  if (!commands.test && !commands.analyze) refuse('the profile names neither verify.test nor verify.analyze, so there is nothing to run');
  if (!opts.cwd || !fs.existsSync(opts.cwd) || !fs.statSync(opts.cwd).isDirectory()) {
    refuse(`--cwd <dir> must name the ticket worktree${opts.cwd ? `; ${opts.cwd} is not one` : ''}`);
  }
  const elsewhere = checkoutProblem(runDir, opts.cwd);
  if (elsewhere) refuse(elsewhere);
  let timeoutMs = regression.SUITE_TIMEOUT_MS;
  if (opts.timeoutMs !== undefined) {
    if (!/^\d+$/.test(String(opts.timeoutMs)) || Number(opts.timeoutMs) <= 0) refuse(`--timeout-ms must be a whole number above zero, got "${opts.timeoutMs}"`);
    timeoutMs = Number(opts.timeoutMs);
  }
  requireTrusted(runDir, what);
  const run = (command) => (command ? runCapturing(command, opts.cwd, timeoutMs, process.env, regression.SUITE_OUTPUT_KEEP_CHARS) : null);
  return { refuse, commands, run };
}

function rootsOf(...dirs) {
  const out = new Set();
  for (const d of dirs.filter(Boolean)) {
    out.add(path.resolve(d));
    try {
      out.add(fs.realpathSync.native(d));
    } catch {
      // A directory that is gone has only the spelling it was given.
    }
  }
  return [...out];
}

function describeRan(name, r) {
  return `${name}: "${r.command}" ${r.timedOut ? 'timed out' : `exited ${r.exitCode}`} in ${r.ms} ms`;
}

// The base as it stood before the change, so a failure at the tip can be told apart from one the
// repo already had. Only an untouched checkout of the run's base qualifies: one sealed after work
// began would count that work's findings as the repo's own.
function cmdBaseline(runDir, opts = {}) {
  const { refuse, commands, run } = wholeRunSetup(runDir, 'baseline', opts);
  const baseSha = (chain.first(runDir, 'init') || { payload: {} }).payload.baseSha;
  if (!baseSha) refuse('the run was initialised without a base commit, so there is no base to measure');
  const treeAt = (rev) => ((gitLines(opts.cwd, ['rev-parse', '--verify', '--quiet', `${rev}^{tree}`]) || [])[0] || '').trim() || null;
  const baseTree = treeAt(baseSha);
  if (!baseTree || treeAt('HEAD') !== baseTree) refuse(`${opts.cwd} is not at the run's base (${baseSha.slice(0, 12)}); the baseline is taken before any change is committed`);
  const dirty = gitLines(opts.cwd, ['status', '--porcelain', '--untracked-files=all']);
  if (dirty === null || dirty.some((l) => l.trim())) refuse(`${opts.cwd} has uncommitted or untracked changes; the baseline is taken on the untouched base`);
  const roots = rootsOf(opts.cwd);
  const test = run(commands.test);
  const analyze = run(commands.analyze);
  const rec = chain.append(runDir, 'baseline', {
    baseSha,
    tree: baseTree,
    cwd: path.resolve(opts.cwd).replace(/\\/g, '/'),
    ...(test ? { test: test.result } : {}),
    ...(analyze ? { analyze: { ...analyze.result, truncated: analyze.truncated, issues: regression.issueCounts(analyze.output, roots) } } : {}),
  });
  const said = [test && describeRan('suite', test.result), analyze && describeRan('analyzer', analyze.result)].filter(Boolean);
  console.log(`ledger: baseline sealed (seq ${rec.seq}) on ${baseSha.slice(0, 12)} — ${said.join('; ')}`);
}

// A suite exits 0 just as well with the failing test deleted, so the tip is also held to the
// number of tests the base declared in every test file the change touched. Tests moved between
// files cancel out; fewer in total is a removal.
function removedTests(cwd, baseTree, tipTree) {
  const changed = (changedBetween(cwd, baseTree, tipTree) || []).filter((f) => isTestFile(f));
  if (!changed.length) return [];
  const before = declarationsIn(cwd, baseTree, changed);
  const after = declarationsIn(cwd, tipTree, changed);
  const total = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);
  if (total(after) >= total(before)) return [];
  return changed.filter((f) => after[f] < before[f]).map((file) => ({ file, before: before[file], after: after[file] }));
}

// The whole suite and analyzer at the tip, judged against the baseline. Sealed whatever the
// outcome: a red suite is a fact about the run, and completeness reads it.
function cmdSuite(runDir, opts = {}) {
  const { commands, run } = wholeRunSetup(runDir, 'suite', opts);
  const baseline = chain.last(runDir, 'baseline');
  const base = baseline ? baseline.payload : null;
  const roots = rootsOf(opts.cwd, base && base.cwd);
  const content = runContent(runDir, opts.cwd);
  const tree = treeOf(opts.cwd);
  const test = run(commands.test);
  const analyze = run(commands.analyze);
  const removed = test && base && base.tree && content ? removedTests(opts.cwd, base.tree, content) : [];
  const status = test ? regression.testStatus(test.result.exitCode, base && base.test) : null;
  const testPart = test
    ? { ...test.result, status: status === 'clean' && removed.length ? 'tests-removed' : status, ...(removed.length ? { removedTests: removed } : {}) }
    : null;
  let analyzePart = null;
  if (analyze) {
    const fresh = regression.newIssues(analyze.output, base && base.analyze ? base.analyze.issues : null, roots);
    const status = regression.analyzeStatus(analyze.result.exitCode, base && base.analyze, fresh, analyze.truncated);
    analyzePart = { ...analyze.result, status, newCount: fresh.count, newIssues: status === 'new-issues' ? fresh.lines : [] };
  }
  const rec = chain.append(runDir, 'suite', {
    content,
    tree,
    baselineSeq: baseline ? baseline.seq : null,
    ...(testPart ? { test: testPart } : {}),
    ...(analyzePart ? { analyze: analyzePart } : {}),
  });
  const lines = [`ledger: suite sealed (seq ${rec.seq})${baseline ? ` against the baseline at seq ${baseline.seq}` : ', with no baseline'}`];
  for (const [name, part] of [['test', testPart], ['analyze', analyzePart]]) {
    if (!part) continue;
    lines.push(`  ${describeRan(name === 'test' ? 'suite' : 'analyzer', part)} — ${part.status}`);
    const why = regression.explain(name, part.status);
    if (why) lines.push(`    ${why}`);
    for (const r of part.removedTests || []) lines.push(`    - ${r.file}: ${r.before} test(s) on the base, ${r.after} now`);
    if (name === 'test' && !['clean', 'tests-removed'].includes(part.status)) lines.push(...part.outputTail.split('\n').map((l) => `    | ${l}`));
    for (const issue of (part.newIssues || [])) lines.push(`    + ${issue}`);
    if (part.newCount > (part.newIssues || []).length && part.status === 'new-issues') lines.push(`    … ${part.newCount - part.newIssues.length} more`);
  }
  const clean = [testPart, analyzePart].every((p) => !p || p.status === 'clean');
  (clean ? console.log : console.error)(lines.join('\n'));
  if (!clean) process.exit(2);
}

// The whole change, base to the worktree's files with new ones included, as a patch the person
// applies and commits. Built from a scratch index, so nothing in the worktree is staged.
function cmdPatch(runDir, out) {
  requireChain(runDir);
  const refuse = (why) => {
    console.error(`ledger patch: ${why}`);
    process.exit(1);
  };
  if (!out) refuse('name the file to write with --out <file>');
  const wt = runWorktree(runDir);
  if (!wt) refuse(`no worktree has ticket/${path.basename(path.resolve(runDir))} checked out`);
  const base = caps(runDir).baseSha;
  if (!base) refuse('the run has no base commit');
  const tree = contentOf(wt, { untracked: true });
  if (!tree) refuse(`could not read the files in ${wt}`);
  const diff = spawnSync('git', ['-C', wt, 'diff', '--binary', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', base, tree], {
    maxBuffer: 512 * 1024 * 1024,
    timeout: 120000,
  });
  if (diff.status !== 0) refuse(`git diff failed: ${String(diff.stderr || '').trim()}`);
  fs.writeFileSync(out, diff.stdout);
  const files = (gitLines(wt, ['diff', '--name-only', base, tree]) || []).length;
  console.log(`ledger: patch of ${files} file(s), base ${base.slice(0, 12)} to the worktree, written to ${out}`);
}

module.exports = {
  cmdPatch,
  CHECK_RESULTS,
  DEFAULT_CHECK_TIMEOUT_MS,
  NON_COMMAND_RUNNERS,
  checkoutProblem,
  proofTimeout,
  inProofOrder,
  commandResult,
  cmdRed,
  cmdCheck,
  cmdCheckAll,
  wholeRunSetup,
  rootsOf,
  describeRan,
  cmdBaseline,
  cmdSuite,
};
