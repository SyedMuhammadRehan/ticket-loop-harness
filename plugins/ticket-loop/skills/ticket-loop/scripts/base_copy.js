'use strict';
// The run's tests on the base's code: a scratch worktree at the base commit, with the test files the
// change added or the criterion names copied in from the run's worktree, and its dependency folder
// linked rather than installed. A test that fails there, and passes once the change is copied in too,
// catches the change, whichever was written first.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { contentOf, runCriterion, treeOf } = require('./criterion_runner.js');
const { isTestFile, isTestSupport, namedIn, changedBetween } = require('./test_files.js');

const GIT_TIMEOUT_MS = 120000;
// A virus scanner or a dying child can hold a file in the copy for a moment on Windows.
const REMOVE_RETRIES = 5;
const REMOVE_RETRY_MS = 200;
const SHOWN_OUTPUT_LINES = 12;

function git(cwd, args) {
  return spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: GIT_TIMEOUT_MS });
}

// Calls fn(dir, tests, applyChange) with the scratch copy, and always removes it; returns fn's result,
// or { error }. applyChange copies in the rest of the change.
function withBaseCopy({ repo, wt, baseSha, command, depsDir }, fn) {
  const tree = contentOf(wt, { untracked: true });
  const changed = tree ? changedBetween(wt, baseSha, tree) : null;
  if (!changed) return { error: `the change in ${wt} could not be read` };
  const named = namedIn(command);
  const tests = [...new Set([...changed.filter((f) => isTestFile(f, named) || isTestSupport(f)), ...named])];
  // At its real path: a tool that resolves modules there and is started from another spelling, a
  // Windows short name say, takes the two for different folders and finds nothing.
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'tl-red-'));
  fs.rmdirSync(dir);
  const added = git(repo, ['worktree', 'add', '--detach', dir, baseSha]);
  if (added.status !== 0) return { error: `a worktree at the base could not be made: ${String(added.stderr).trim()}` };
  const link = depsDir ? path.join(dir, depsDir) : null;
  const copyIn = (files) => {
    const here = files.map((rel) => ({ from: path.join(wt, rel), to: path.join(dir, rel) }));
    const gone = here.filter(({ from }) => !fs.existsSync(from));
    // A submodule is a changed path that is a directory; its files are its own repository's.
    const kept = here.filter(({ from }) => fs.existsSync(from) && !fs.lstatSync(from).isDirectory());
    for (const { to } of gone) fs.rmSync(to, { recursive: true, force: true });
    for (const { from, to } of kept) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      if (fs.existsSync(to) && fs.lstatSync(to).isDirectory()) fs.rmSync(to, { recursive: true, force: true });
      fs.copyFileSync(from, to);
      // A copy keeps its source's time on Windows, and a build would take it for older than its output.
      const now = new Date();
      fs.utimesSync(to, now, now);
    }
  };
  try {
    copyIn(tests);
    if (link && fs.existsSync(path.join(wt, depsDir)) && !fs.existsSync(link)) {
      fs.symlinkSync(path.join(wt, depsDir), link, 'junction');
    }
    return fn(dir, tests, () => copyIn(changed));
  } catch (err) {
    return { error: `the change could not be put into a scratch copy (${err.message})` };
  } finally {
    // A recursive delete removes the link to the dependency folder, never what it points at.
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: REMOVE_RETRIES, retryDelay: REMOVE_RETRY_MS });
    } catch (err) {
      console.error(`ledger: the scratch copy ${dir} could not be removed (${err.message}); delete it by hand`);
    }
    git(repo, ['worktree', 'prune']);
  }
}

// Whether the command's tests catch the change: { caught: true, ran, tree, snapshot, tests } when they
// fail on the base code and pass with the change, { caught: false } when they pass without it, and
// { error } when neither was shown. The second run is the control: a copy that is missing something
// fails both times, and its first failure says nothing about the change.
function catchesChange({ repo, wt, baseSha, command, depsDir, timeoutMs, env }) {
  const finished = (ran) => !ran.timedOut && ran.exitCode !== null;
  return withBaseCopy({ repo, wt, baseSha, command, depsDir }, (dir, tests, applyChange) => {
    const ran = runCriterion(command, dir, timeoutMs, env);
    if (!finished(ran)) return { error: `"${command}" did not finish on the base code` };
    if (ran.exitCode === 0) return { caught: false, ran };
    const seen = { tree: treeOf(dir), snapshot: contentOf(dir, { untracked: true }) };
    applyChange();
    const control = runCriterion(command, dir, timeoutMs, env);
    if (!finished(control) || control.exitCode !== 0) {
      return { error: `in a scratch copy "${command}" fails with the change in place too, so its failure on the base code shows nothing. It ended:\n${String(control.outputTail || '').split('\n').filter((l) => l.trim()).slice(-SHOWN_OUTPUT_LINES).map((l) => `    ${l}`).join('\n')}` };
    }
    return { caught: true, ran, tests, ...seen };
  });
}

module.exports = { withBaseCopy, catchesChange };
