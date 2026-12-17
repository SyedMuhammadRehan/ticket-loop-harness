'use strict';
// The run's tests on the base's code: a scratch worktree at the base commit, with the test files the
// change added or the criterion names copied in from the run's worktree, and its dependency folder
// linked rather than installed. A red run there shows the test fails without the change, whichever
// was written first.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { contentOf } = require('./criterion_runner.js');
const { isTestFile, namedIn, changedBetween } = require('./test_files.js');

const GIT_TIMEOUT_MS = 120000;

function git(cwd, args) {
  return spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: GIT_TIMEOUT_MS });
}

// Calls fn(dir) with the scratch copy, and always removes it; returns fn's result, or { error }.
function withBaseCopy({ repo, wt, baseSha, command, depsDir }, fn) {
  const tree = contentOf(wt, { untracked: true });
  const changed = tree ? changedBetween(wt, baseSha, tree) : null;
  if (!changed) return { error: `the change in ${wt} could not be read` };
  const named = namedIn(command);
  const tests = [...new Set([...changed.filter((f) => isTestFile(f, named)), ...named])];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-red-'));
  fs.rmdirSync(dir);
  const added = git(repo, ['worktree', 'add', '--detach', dir, baseSha]);
  if (added.status !== 0) return { error: `a worktree at the base could not be made: ${String(added.stderr).trim()}` };
  const link = depsDir ? path.join(dir, depsDir) : null;
  try {
    for (const rel of tests) {
      const from = path.join(wt, rel);
      const to = path.join(dir, rel);
      if (fs.existsSync(from)) {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(from, to);
      } else fs.rmSync(to, { force: true });
    }
    if (link && fs.existsSync(path.join(wt, depsDir)) && !fs.existsSync(link)) {
      fs.symlinkSync(path.join(wt, depsDir), link, 'junction');
    }
    return fn(dir, tests);
  } finally {
    // A recursive delete removes the link to the dependency folder, never what it points at.
    fs.rmSync(dir, { recursive: true, force: true });
    git(repo, ['worktree', 'prune']);
  }
}

module.exports = { withBaseCopy };
