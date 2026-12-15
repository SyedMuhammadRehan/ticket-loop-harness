#!/usr/bin/env node
// The developer walkthrough a run leaves for whoever takes the code over (zero deps).
//
//   walkthrough.js fill <runDir>    paste the real lines under every "File: <path>:<a>-<b>" marker
//   walkthrough.js check <runDir>   prove the doc against the worktree: JSON, exit 0 pass, 1 fail, 2 usage
//
// The explainer writes markers and prose; the code under a marker is copied by `fill`, so an
// excerpt is the file's own lines by construction and `check` holds it there. What `check` cannot
// see is whether the prose is right.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const chain = require('./chain.js');
const { DEFAULTS } = require('./load_config.js');
const { contentOf } = require('./criterion_runner.js');
const { caps, readConfig, runWorktree, ownBundle } = require('./run_core.js');
const { isQuick } = require('./quick_bounds.js');

const MODES = ['full', 'short', 'no'];
const SECTIONS = {
  full: ['What this change does', 'Where it lives', 'How it works', 'State and data', 'Why it is built this way', 'Try it yourself', 'Tests', 'Known limits'],
  short: ['What this change does', 'How it works', 'Try it yourself', 'Known limits'],
};
const RUN_DIR_FILE = 'walkthrough.md';
const MARKER = /^File:\s+(\S+?):(\d+)-(\d+)(\s+\(unchanged\))?\s*$/;
const FENCE = /^(`{3,}|~{3,})(.*)$/;
// A path with a folder in it, so `localhost:3000` or `api.example.com:443` is not read as a file.
const REFERENCE = /(?<![\w/.-])((?:[\w.-]+\/)+[\w.-]+\.\w+):(\d+)(?:-(\d+))?/g;
const PLACEHOLDERS = [/\bTODO\b/, /\bTBD\b/, /\{[A-Z][A-Z0-9_]{2,}\}/, /<[a-z][a-z-]* [a-z][a-z -]*>/];
// Changed files no reader needs walked through.
const NOT_EXPLAINED = [/\.(md|mdx)$/i, /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|pubspec\.lock|Cargo\.lock|poetry\.lock|go\.sum|Gemfile\.lock|composer\.lock)$/];
const LANGS = { js: 'js', mjs: 'js', cjs: 'js', ts: 'ts', tsx: 'tsx', jsx: 'jsx', dart: 'dart', py: 'python', go: 'go', rb: 'ruby', java: 'java', kt: 'kotlin', swift: 'swift', rs: 'rust', cs: 'csharp', php: 'php', sh: 'bash', json: 'json', yaml: 'yaml', yml: 'yaml', css: 'css', scss: 'scss', html: 'html', sql: 'sql' };
const MAX_GIT_OUTPUT = 64 * 1024 * 1024;
const GIT_TIMEOUT_MS = 120000;

function settings(runDir) {
  const own = readConfig(runDir).explain;
  const merged = { ...DEFAULTS.explain, ...(own && typeof own === 'object' && !Array.isArray(own) ? own : {}) };
  const cap = Number.isInteger(merged.maxExcerptLines) && merged.maxExcerptLines >= 1 ? merged.maxExcerptLines : DEFAULTS.explain.maxExcerptLines;
  return { ...merged, maxExcerptLines: cap };
}

// The form this run owes, or null when it owes none. A run whose init predates the rule owes none;
// the person's sealed answer wins over the profile's default; a quick run owes at most the short form.
function requiredMode(runDir) {
  const init = chain.first(runDir, 'init');
  if (!init || init.payload.explain !== true) return null;
  const answer = chain.first(runDir, 'explain');
  const chosen = answer ? answer.payload.mode : settings(runDir).default;
  const mode = MODES.includes(chosen) ? chosen : DEFAULTS.explain.default;
  if (mode === 'no') return null;
  return mode === 'full' && isQuick(runDir) ? 'short' : mode;
}

function docPath(runDir, wt = runWorktree(runDir)) {
  const rel = settings(runDir).path;
  if (!rel) return path.join(path.resolve(runDir), RUN_DIR_FILE);
  return wt ? path.resolve(wt, String(rel).replace(/<TICKET>/g, path.basename(path.resolve(runDir)))) : null;
}

const toLines = (text) => {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
};
const same = (a, b) => a.length === b.length && a.every((line, i) => line.trimEnd() === b[i].trimEnd());

// Every marker with the fenced block under it; `open`/`close` are line indexes, null when absent.
function parse(lines) {
  const excerpts = [];
  const prose = [];
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence) {
      if (line.trim().startsWith(fence) && /^[`~]+$/.test(line.trim())) fence = null;
      continue;
    }
    const m = MARKER.exec(line);
    if (m) {
      const opener = FENCE.exec(lines[i + 1] || '');
      let close = null;
      if (opener) {
        const mark = opener[1];
        for (let k = i + 2; k < lines.length; k++) {
          if (lines[k].trim().startsWith(mark[0].repeat(mark.length)) && /^[`~]+$/.test(lines[k].trim())) {
            close = k;
            break;
          }
        }
      }
      excerpts.push({ line: i + 1, file: m[1], start: Number(m[2]), end: Number(m[3]), unchanged: !!m[4], open: opener ? i + 1 : null, close });
      if (opener && close !== null) i = close;
      continue;
    }
    const opener = FENCE.exec(line);
    if (opener) {
      fence = opener[1][0].repeat(opener[1].length);
      continue;
    }
    prose.push({ line: i + 1, text: line });
  }
  return { excerpts, prose };
}

function git(wt, args) {
  const res = spawnSync('git', ['-C', wt, ...args], { encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_GIT_OUTPUT });
  return res.status === 0 ? res.stdout : null;
}

// The worktree's files, new ones included and the run's own attestation bundle left out, as every
// other tree a result is held against.
const treeOf = (runDir, wt) => contentOf(wt, { untracked: true, without: [ownBundle(runDir)] });

// The run's change, base to that tree: each changed file and the line ranges its new side touches.
function changeOf(runDir, wt, tree) {
  const base = caps(runDir).baseSha;
  const names = base && tree ? git(wt, ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=d', base, tree]) : null;
  if (names === null) return null;
  const files = new Map();
  for (const file of names.split('\0').filter(Boolean)) {
    const diff = git(wt, ['diff', '-U0', '--no-renames', base, tree, '--', file]) || '';
    const ranges = [];
    for (const m of diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)) {
      const start = Number(m[1]);
      const count = m[2] === undefined ? 1 : Number(m[2]);
      ranges.push(count === 0 ? [Math.max(1, start), start + 1] : [start, start + count - 1]);
    }
    files.set(file, ranges);
  }
  return files;
}

function readLines(wt, rel) {
  const abs = path.resolve(wt, rel);
  const inside = path.relative(wt, abs);
  if (!inside || path.isAbsolute(inside) || inside.split(/[\\/]/)[0] === '..' || !isFile(abs)) return null;
  return toLines(fs.readFileSync(abs, 'utf8'));
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

// Named as a path of its own, so src/a.js is not found inside src/a.jsx or lib/src/a.js.
const mentions = (text, file) => new RegExp(`(?<![\\w./-])${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w/-])`).test(text);

function rangeProblem(x, lines, maxLines) {
  if (x.end < x.start || x.start < 1) return `the range ${x.start}-${x.end} is empty`;
  if (x.end - x.start + 1 > maxLines) return `${x.end - x.start + 1} lines is more than explain.maxExcerptLines (${maxLines}); point at the lines the text explains`;
  if (x.end > lines.length) return `the file has ${lines.length} lines, so ${x.start}-${x.end} runs past its end`;
  return null;
}

function check(runDir) {
  const wt = runWorktree(runDir);
  const mode = requiredMode(runDir) || 'full';
  const opts = settings(runDir);
  const doc = docPath(runDir, wt);
  const problems = [];
  const result = (extra = {}) => ({ passed: problems.length === 0, mode, file: doc ? doc.replace(/\\/g, '/') : null, problems, ...extra });
  if (!wt) return problems.push(`no worktree has ticket/${path.basename(path.resolve(runDir))} checked out`), result();
  if (!doc || !isFile(doc) || !fs.readFileSync(doc, 'utf8').trim()) return problems.push(`the walkthrough ${doc} does not exist or is empty`), result();
  if (opts.path) {
    const rel = path.relative(wt, doc);
    if (rel.startsWith('..') || path.isAbsolute(rel)) problems.push(`explain.path ${opts.path} is outside the worktree`);
    else if (spawnSync('git', ['-C', wt, 'check-ignore', '-q', '--', rel.replace(/\\/g, '/')], { timeout: GIT_TIMEOUT_MS }).status !== 0) {
      problems.push(`explain.path ${rel} is not ignored by git, so the walkthrough would become part of the change; add it to .gitignore`);
    }
  }
  const text = fs.readFileSync(doc, 'utf8');
  const lines = toLines(text);
  const { excerpts, prose } = parse(lines);

  const headings = new Set(prose.filter((p) => /^## /.test(p.text)).map((p) => p.text.slice(3).trim().toLowerCase()));
  for (const name of SECTIONS[mode]) if (!headings.has(name.toLowerCase())) problems.push(`the ${mode} form needs a "## ${name}" section`);

  const tree = treeOf(runDir, wt);
  const change = changeOf(runDir, wt, tree);
  if (!change) problems.push('the change from the base could not be read, so coverage and excerpt ranges cannot be checked');
  const hashes = new Map();
  for (const x of excerpts) {
    const where = `excerpt at line ${x.line} (${x.file}:${x.start}-${x.end})`;
    const source = readLines(wt, x.file);
    if (!source) {
      problems.push(`${where}: ${x.file} is not a file in the worktree`);
      continue;
    }
    hashes.set(x.file, chain.sha256File(path.resolve(wt, x.file)));
    const bad = rangeProblem(x, source, opts.maxExcerptLines);
    if (bad) {
      problems.push(`${where}: ${bad}`);
      continue;
    }
    if (x.open === null || x.close === null) {
      problems.push(`${where}: no code block under it; run walkthrough.js fill`);
      continue;
    }
    if (!same(lines.slice(x.open + 1, x.close), source.slice(x.start - 1, x.end))) {
      problems.push(`${where}: the code under it is not those lines of the file; run walkthrough.js fill`);
      continue;
    }
    if (change && !x.unchanged) {
      const ranges = change.get(x.file);
      if (!ranges) problems.push(`${where}: this run did not change ${x.file}; mark the marker "(unchanged)" if it is shown as context`);
      else if (!ranges.some(([a, b]) => x.start <= b && x.end >= a)) problems.push(`${where}: none of these lines changed in this run; point at the change, or mark it "(unchanged)"`);
    }
  }

  const docRel = path.relative(wt, doc).replace(/\\/g, '/');
  const exclude = (() => {
    const sg = (readConfig(runDir).hooks || {}).stopGate || {};
    try {
      return sg.exclude ? new RegExp(sg.exclude) : null;
    } catch {
      return null;
    }
  })();
  const explained = change ? [...change.keys()].filter((f) => f !== docRel && !NOT_EXPLAINED.some((re) => re.test(f)) && !(exclude && exclude.test(f))) : [];
  if (explained.length && !excerpts.length) problems.push('the walkthrough has no code excerpt; show the change with "File: <path>:<a>-<b>" markers');
  const missing = explained.filter((f) => !mentions(text, f));
  if (missing.length) problems.push(`changed files the walkthrough never mentions: ${missing.join(', ')}`);

  for (const p of prose) {
    const bare = p.text.replace(/`[^`]*`/g, '');
    const left = PLACEHOLDERS.map((re) => re.exec(bare)).find(Boolean);
    if (left) problems.push(`line ${p.line}: "${left[0]}" is a placeholder left in`);
    for (const m of p.text.matchAll(REFERENCE)) {
      const source = readLines(wt, m[1]);
      const last = Number(m[3] || m[2]);
      if (!source) problems.push(`line ${p.line}: ${m[0]} names a file that is not in the worktree`);
      else if (last > source.length || Number(m[2]) < 1) problems.push(`line ${p.line}: ${m[0]} is past the end of ${m[1]} (${source.length} lines)`);
    }
  }
  return result({ sha256: chain.sha256File(doc), tree, excerpts: [...hashes].map(([file, sha256]) => ({ file, sha256 })) });
}

// Where the run stands against the walkthrough it owes, for close, next and verify.
function state(runDir) {
  const required = requiredMode(runDir);
  if (!required) return { required: null, ok: true };
  const gate = chain.ofKind(runDir, 'gate').filter((r) => r.payload.stage === 'explain').pop();
  if (!gate) return { required, gated: false, stale: false, ok: false, problems: ['no explain gate is recorded'] };
  const sealed = gate.payload.walkthrough;
  const wt = runWorktree(runDir);
  const now = check(runDir);
  const hashOf = (file) => (file && fs.existsSync(file) ? chain.sha256File(file) : null);
  const changed = [
    ...(hashOf(sealed.file) !== sealed.sha256 ? [path.basename(sealed.file)] : []),
    ...sealed.excerpts.filter((e) => !wt || hashOf(path.resolve(wt, e.file)) !== e.sha256).map((e) => e.file),
  ];
  const treeMoved = !wt || treeOf(runDir, wt) !== sealed.tree;
  const verdict = chain.last(runDir, 'verdict');
  const ruledAfter = verdict && verdict.seq > gate.seq;
  const stale = changed.length > 0 || treeMoved || !!ruledAfter;
  const problems = [
    ...(changed.length ? [`changed since the explain gate (seq ${gate.seq}): ${changed.join(', ')}`] : []),
    ...(treeMoved && !changed.length ? [`the code changed since the explain gate (seq ${gate.seq})`] : []),
    ...(ruledAfter ? [`a judge ruled again (seq ${verdict.seq}) after the explain gate (seq ${gate.seq})`] : []),
    ...now.problems,
  ];
  return { required, gated: true, stale, file: sealed.file, ok: !stale && now.passed, problems };
}

// Why this run cannot report or close yet, or null.
function closeProblem(runDir) {
  const s = state(runDir);
  if (s.ok) return null;
  return (
    `the person asked for a ${s.required} walkthrough and it is ${s.gated ? (s.stale ? 'stale' : 'failing its check') : 'not gated'}:\n` +
    s.problems.map((p) => `  - ${p}`).join('\n') +
    `\n  Write or refresh it (stages/explain.md), run walkthrough.js fill and check, then "ledger.js gate ${runDir} explain".`
  );
}

function fill(runDir) {
  const wt = runWorktree(runDir);
  const doc = docPath(runDir, wt);
  if (!wt || !doc || !fs.existsSync(doc)) return { filled: 0, problems: [`no walkthrough at ${doc} in a run with a worktree`] };
  const lines = toLines(fs.readFileSync(doc, 'utf8'));
  const { excerpts } = parse(lines);
  const out = [];
  const problems = [];
  let from = 0;
  let filled = 0;
  for (const x of excerpts) {
    const source = readLines(wt, x.file);
    const bad = source ? (x.end < x.start || x.start < 1 || x.end > source.length ? `range ${x.start}-${x.end} is not inside its ${source.length} lines` : null) : 'not a file in the worktree';
    if (bad) {
      problems.push(`excerpt at line ${x.line} (${x.file}): ${bad}`);
      continue;
    }
    const body = source.slice(x.start - 1, x.end);
    const longest = Math.max(0, ...body.map((l) => Math.max(0, ...(l.match(/`+/g) || []).map((r) => r.length))));
    const fence = '`'.repeat(Math.max(3, longest + 1));
    const lang = LANGS[path.extname(x.file).slice(1).toLowerCase()] || '';
    out.push(...lines.slice(from, x.line), `${fence}${lang}`, ...body, fence);
    from = x.open !== null && x.close !== null ? x.close + 1 : x.line;
    filled++;
  }
  out.push(...lines.slice(from));
  fs.writeFileSync(doc, out.join('\n') + '\n');
  return { filled, file: doc.replace(/\\/g, '/'), problems };
}

function main() {
  const [cmd, runDir] = process.argv.slice(2);
  if (!['fill', 'check'].includes(cmd) || !runDir || !chain.exists(runDir)) {
    process.stderr.write('usage: walkthrough.js fill <runDir> | check <runDir>\n');
    process.exit(2);
  }
  const res = cmd === 'fill' ? fill(runDir) : check(runDir);
  process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  process.exit(res.problems.length ? 1 : 0);
}

if (require.main === module) main();
module.exports = { MODES, SECTIONS, requiredMode, docPath, check, state, closeProblem, fill, parse };
