'use strict';
// The files a runtime criterion's command leaves to show it ran the app: screenshots, a
// recording, a trace. Cleared before the run so a leftover cannot count, then copied into the run
// dir and sealed with the check, so a worktree removed after the merge still leaves them readable.
const fs = require('fs');
const path = require('path');
const chain = require('./chain.js');
const { globToRegExp } = require('./run_core.js');

const MAX_FILES = 100;
const SKIPPED_DIRS = new Set(['.git', 'node_modules', '.dart_tool', '.venv']);

// Worktree-relative files the glob matches, forward slashes.
function matching(cwd, glob) {
  const re = globToRegExp(String(glob).replace(/^\.\//, ''));
  const out = [];
  const walk = (dir, rel) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIPPED_DIRS.has(e.name)) walk(path.join(dir, e.name), r);
      } else if (e.isFile() && re.test(r)) out.push(r);
    }
  };
  walk(cwd, '');
  return out.sort();
}

function clear(cwd, glob) {
  for (const rel of matching(cwd, glob)) fs.rmSync(path.join(cwd, rel), { force: true });
}

// The evidence this run left, copied under <runDir>/evidence/<id>/<n>/ and hashed; or why there is none.
function collect(runDir, cwd, glob, id) {
  const found = matching(cwd, glob);
  if (found.length > MAX_FILES) return { error: `"${glob}" matches ${found.length} files, more than the ${MAX_FILES} a check seals; narrow it` };
  const nonEmpty = found.filter((rel) => fs.statSync(path.join(cwd, rel)).size > 0);
  if (!nonEmpty.length) return { error: `the command left no evidence: nothing non-empty matches "${glob}"` };
  const base = path.join(path.resolve(runDir), 'evidence', id);
  let n = 1;
  while (fs.existsSync(path.join(base, String(n)))) n++;
  const dest = path.join(base, String(n));
  fs.mkdirSync(dest, { recursive: true });
  const files = nonEmpty.map((rel) => {
    const copy = path.join(dest, rel.replace(/\//g, '__'));
    fs.copyFileSync(path.join(cwd, rel), copy);
    return { file: copy.replace(/\\/g, '/'), source: rel, sha256: chain.sha256File(copy) };
  });
  return { files };
}

module.exports = { matching, clear, collect, MAX_FILES };
