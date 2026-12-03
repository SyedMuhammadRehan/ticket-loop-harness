'use strict';
// A judge's findings, and whether each one is about something this change did.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const SEVERITIES = ['BLOCK', 'COMMENT'];
// A path with spaces is written in double quotes: [BLOCK] "src/my file.js":3 — ...
const FINDING = /^\s*\[?(BLOCK|COMMENT)\]?\s+("[^"]+"(?::\d+(?:-\d+)?)?|\S+)\s+(?:—|–|-{1,2})\s*(.*)$/i;
const CRITERION = /^(?:C\d+|AC#?\d+)$/i;
const CODE_ANCHOR = /^(.+?)(?::(\d+)(?:-(\d+))?)?$/;
const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

function parseFinding(raw) {
  const m = FINDING.exec(String(raw || ''));
  if (!m || !m[3].trim()) {
    return { error: `"${raw}" is not "[BLOCK|COMMENT] <file:line | "file with spaces":line | C<n> | AC#<n>> — <what is wrong>"` };
  }
  return { severity: m[1].toUpperCase(), anchor: m[2], text: m[3].trim() };
}

const slash = (p) => p.replace(/\\/g, '/');
// Windows paths compare without case, as the filesystem does.
const key = (p) => (process.platform === 'win32' ? slash(p).toLowerCase() : slash(p));

// { file, from, to } of a code anchor, quotes removed; from is null for a whole file.
function splitAnchor(anchor) {
  const m = CODE_ANCHOR.exec(anchor);
  const file = m[1].replace(/^"(.*)"$/, '$1');
  return { file, from: m[2] ? Number(m[2]) : null, to: m[3] ? Number(m[3]) : m[2] ? Number(m[2]) : null };
}

// Lines base..working tree added or changed, per file relative to the tree. A pure deletion marks
// the lines either side of the gap. Untracked files count whole. Null when git cannot answer.
function changedLines(tree, baseSha) {
  // The person's diff.noprefix or quotePath would change the "+++ b/<path>" lines parsed below.
  const git = ['-C', tree, '-c', 'core.quotePath=false'];
  const diff = spawnSync('git', [...git, 'diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', baseSha], {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const untracked = spawnSync('git', [...git, 'ls-files', '--others', '--exclude-standard'], { encoding: 'utf8', timeout: 30000 });
  if (diff.status !== 0 || untracked.status !== 0) return null;
  const changes = new Map();
  let file = null;
  // Headers run from "diff --git" to the first "@@"; inside a hunk "+++ x" is an added "++ x".
  let inHeader = false;
  for (const raw of diff.stdout.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.startsWith('diff --git ')) {
      inHeader = true;
      file = null;
      continue;
    }
    if (inHeader && line.startsWith('+++ ')) {
      file = line === '+++ /dev/null' ? null : key(line.slice(6).replace(/\t$/, ''));
      if (file && !changes.has(file)) changes.set(file, []);
      continue;
    }
    if (line.startsWith('@@')) inHeader = false;
    const h = file && HUNK.exec(line);
    if (!h) continue;
    const start = Number(h[1]);
    const count = h[2] === undefined ? 1 : Number(h[2]);
    changes.get(file).push(count === 0 ? [Math.max(start, 1), start + 1] : [start, start + count - 1]);
  }
  for (const f of untracked.stdout.split('\n').filter((l) => l.trim())) changes.set(key(f.trim()), 'all');
  return changes;
}

// The repo the run belongs to: the run dir is <root>/.agents/ticket-runs/<id>.
const mainCheckout = (runDir) => path.resolve(runDir, '..', '..', '..');

// introduced | pre-existing | unlocated | criterion, for an anchor that is not in the run dir.
// An absolute path into the main checkout names the same file as one in the worktree.
function originOf(anchor, changes, tree, runDir) {
  if (CRITERION.test(anchor)) return 'criterion';
  const { file, from, to } = splitAnchor(anchor);
  const abs = path.resolve(tree, file);
  const roots = [tree, ...(runDir ? [mainCheckout(runDir)] : [])];
  const rel = roots.map((r) => slash(path.relative(path.resolve(r), abs))).find((r) => !r.startsWith('..') && !path.isAbsolute(r));
  const ranges = rel === undefined ? null : changes.get(key(rel));
  if (!ranges) return 'pre-existing';
  if (ranges === 'all') return 'introduced';
  if (from === null) return 'unlocated';
  return ranges.some(([a, b]) => from <= b && to >= a) ? 'introduced' : 'pre-existing';
}

function describeChanges(changes) {
  if (!changes || !changes.size) return '  (no lines changed since the base)';
  return [...changes]
    .map(([f, r]) => `  ${f}: ${r === 'all' ? 'new file' : r.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(', ')}`)
    .join('\n');
}

// The findings a verdict seals, or the reason it cannot seal them.
function judgeFindings(verdict, raws, { tree, baseSha, runDir }) {
  const parsed = raws.map(parseFinding);
  const bad = parsed.filter((f) => f.error);
  if (bad.length) return { error: `unreadable finding(s):\n${bad.map((f) => `  ${f.error}`).join('\n')}` };
  const blocks = parsed.filter((f) => f.severity === 'BLOCK');
  if (verdict === 'BLOCK' && !blocks.length) return { error: 'a BLOCK verdict needs at least one [BLOCK] finding, passed with --finding.' };
  if (verdict === 'APPROVE' && blocks.length) return { error: 'an APPROVE cannot carry a [BLOCK] finding: seal BLOCK, or make it a [COMMENT].' };
  if (verdict === 'APPROVE_WITH_COMMENTS' && !parsed.length) return { error: 'APPROVE_WITH_COMMENTS needs at least one finding, passed with --finding.' };
  if (verdict === 'APPROVE_WITH_COMMENTS' && blocks.length) return { error: 'an APPROVE_WITH_COMMENTS cannot carry a [BLOCK] finding.' };

  const needsDiff = parsed.some((f) => !CRITERION.test(f.anchor));
  const changes = !needsDiff ? new Map() : tree && baseSha ? changedLines(tree, baseSha) : null;
  if (!changes) {
    const codeBlocks = blocks.filter((f) => !CRITERION.test(f.anchor) && !isContract(f.anchor, tree, runDir));
    if (codeBlocks.length) {
      return {
        error:
          `cannot tell which lines this change touched (${!tree ? 'no worktree has the run\'s branch checked out' : !baseSha ? 'the run has no base commit' : 'git diff failed'}), ` +
          `so a [BLOCK] on code cannot be told apart from one on code that was already there.`,
      };
    }
  }
  const originFor = (f) =>
    isContract(f.anchor, tree, runDir) ? 'contract' : changes ? originOf(f.anchor, changes, tree || '.', runDir) : 'unknown';
  const findings = parsed.map((f) => ({ ...f, origin: originFor(f) }));
  const unlocated = findings.filter((f) => f.severity === 'BLOCK' && f.origin === 'unlocated');
  if (unlocated.length) {
    return {
      error:
        `[BLOCK] finding(s) name a changed file but no line:\n${unlocated.map((f) => `  ${f.anchor} — ${f.text}`).join('\n')}\n` +
        `A file the change edited also holds code it did not touch; anchor the BLOCK on the line.\n` +
        `Lines this change touched:\n${describeChanges(changes)}`,
    };
  }
  const old = findings.filter((f) => f.severity === 'BLOCK' && f.origin === 'pre-existing');
  if (old.length) {
    return {
      error:
        `[BLOCK] finding(s) on code this change did not touch:\n${old.map((f) => `  ${f.anchor} — ${f.text}`).join('\n')}\n` +
        `A bug that was there before the change is reported as a pre-existing [COMMENT], not a BLOCK. ` +
        `If the change makes it reachable, anchor the BLOCK on the changed line that does.\n` +
        `Lines this change touched:\n${describeChanges(changes)}`,
    };
  }
  return { findings };
}

// A run-dir file named from the worktree, the main checkout, by absolute path, or by its bare
// name when the run dir holds it and the worktree root does not.
function inRunDir(file, tree, runDir) {
  if (!runDir) return false;
  const dir = key(path.resolve(runDir)) + '/';
  if ([tree, mainCheckout(runDir)].some((root) => key(path.resolve(root, file)).startsWith(dir))) return true;
  return !/[\\/]/.test(file) && fs.existsSync(path.join(runDir, file)) && !fs.existsSync(path.join(tree, file));
}

function isContract(anchor, tree, runDir) {
  if (CRITERION.test(anchor)) return false;
  return inRunDir(splitAnchor(anchor).file, tree || '.', runDir);
}

module.exports = { SEVERITIES, parseFinding, changedLines, originOf, judgeFindings, describeChanges };
