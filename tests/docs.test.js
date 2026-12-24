'use strict';
// A link to a file or heading that moved is found here, not by a reader.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { REPO_ROOT, HOOKS_DIR, SCRIPTS_DIR } = require('./helpers.js');
const { DEFAULTS } = require(path.join(SCRIPTS_DIR, 'load_config.js'));

const read = (...rel) => fs.readFileSync(path.join(REPO_ROOT, ...rel), 'utf8');

test('every profile option the loader has a default for has a row in the configuration page', () => {
  const named = new Set([...read('docs', 'configuration.md').matchAll(/^\| ([^|]+) \|/gm)].flatMap(([, cell]) => [...cell.matchAll(/`(\w+)/g)].map((m) => m[1])));
  const options = [...Object.keys(DEFAULTS).filter((key) => key !== 'stack'), 'requireTestFirst', 'requireWholeSuite'];
  assert.deepStrictEqual(options.filter((key) => !named.has(key)), []);
});

test('the architecture page lists every hook and script that ships', () => {
  const listed = new Set([...read('docs', 'architecture.md').matchAll(/^ +(\w+\.js) +#/gm)].map((m) => m[1]));
  const shipped = [HOOKS_DIR, SCRIPTS_DIR].flatMap((dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.js')));
  assert.ok(shipped.length > 50, 'the hooks and scripts were not found');
  assert.deepStrictEqual(shipped.filter((f) => !listed.has(f)), []);
});

const FENCE = /^(```|~~~)[\s\S]*?^\1/gm;
const LINK = /\]\(([^)\s]+)\)/g;

function markdownFiles() {
  const res = spawnSync('git', ['-C', REPO_ROOT, 'ls-files', '--cached', '--others', '--exclude-standard', '-z', '*.md'], { encoding: 'utf8' });
  return res.stdout.split('\0').filter(Boolean).filter((f) => fs.existsSync(path.join(REPO_ROOT, f)));
}

const prose = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').replace(FENCE, '');

// The id GitHub gives a heading: a repeated one gets -1, -2 and so on.
function anchorsOf(file) {
  const seen = new Map();
  return new Set(
    [...prose(file).matchAll(/^#{1,6}\s+(.+)$/gm)].map(([, heading]) => {
      const text = heading.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/`/g, '').trim().toLowerCase();
      const slug = text.replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
      const n = seen.get(slug) ?? 0;
      seen.set(slug, n + 1);
      return n ? `${slug}-${n}` : slug;
    })
  );
}

test('every relative link in the docs reaches a file, and its heading when it names one', () => {
  const files = markdownFiles();
  assert.ok(files.includes('README.md'), 'git listed no README.md');
  const broken = files.flatMap((rel) => {
    const file = path.join(REPO_ROOT, rel);
    return [...prose(file).replace(/`[^`\n]*`/g, '').matchAll(LINK)]
      .map(([, url]) => url)
      .filter((url) => !/^[a-z]+:/i.test(url))
      .filter((url) => {
        const [target, anchor] = url.split('#');
        const to = target ? path.resolve(path.dirname(file), decodeURI(target)) : file;
        return !fs.existsSync(to) || (anchor && to.endsWith('.md') && !anchorsOf(to).has(anchor));
      })
      .map((url) => `${rel}: ${url}`);
  });
  assert.deepStrictEqual(broken, []);
});
