'use strict';
// Which changed files are tests, and how many tests a file declares, read from git trees so the
// answer is the one the sealed records point at, not whatever is on disk now.
const { spawnSync } = require('child_process');

const GIT_TIMEOUT_MS = 120000;
const MAX_GIT_OUTPUT = 256 * 1024 * 1024;

const TEST_PATH = [
  /(^|\/)(test|tests|__tests__|spec|specs|integration_test)\//i,
  /\.(test|spec)\.[^/]+$/i,
  /_(test|spec)\.[^/]+$/i,
  /(^|\/)test_[^/]+\.(py|c|cc|cpp|cxx)$/i,
  /(^|\/)[^/]+Tests?\.(cs|fs|java|kt|swift|php|scala|groovy)$/,
  /\.tftest\.hcl$/,
];

// What a test reads rather than what it tests. A test failing for want of one says nothing of the change.
const SUPPORT_PATH = [/(^|\/)(fixtures?|testdata|__fixtures__|__mocks__|__snapshots__)\//i, /(^|\/)conftest\.py$/i];

// One per runner's way of declaring a test. A count that falls between two trees is a test removed.
const DECLARATION = new RegExp(
  [
    String.raw`^\s*(?:it|test|specify)(?:\.(?:each|only|skip|concurrent)\b[^(]*)?\s*\(`,
    String.raw`^\s*(?:testWidgets|testGoldens|blocTest)\s*[<(]`,
    String.raw`^\s*(?:async\s+)?def\s+test_\w*`,
    String.raw`^\s*func\s+Test\w*\s*\(`,
    String.raw`^\s*@(?:Test|ParameterizedTest)\b`,
    String.raw`^\s*\[(?:Fact|Theory|Test|TestMethod|TestCase)\b`,
    String.raw`^\s*#\[(?:tokio::)?test\]`,
    String.raw`^\s*(?:it|test|specify|scenario)\s+["']`,
    String.raw`^\s*(?:public\s+)?function\s+test\w*\s*\(`,
    String.raw`^\s*func\s+test\w*\s*\(`,
    String.raw`^\s*(?:TEST|TEST_F|TEST_P|TEST_CASE|BOOST_AUTO_TEST_CASE)\s*\(`,
    String.raw`^\s*run\s+"[^"]+"\s*\{`,
  ].join('|'),
  'gm'
);

// The files a criterion's command names, as written in it.
function namedIn(command) {
  return String(command || '')
    .split(/\s+/)
    .map((w) => w.replace(/^["'`]|["'`]$/g, '').replace(/\\/g, '/').replace(/^\.\//, ''))
    .filter((w) => /\.[a-z0-9]+$/i.test(w) && !w.startsWith('-') && !/^[a-z]+:/i.test(w));
}

function isTestFile(file, named = []) {
  const f = String(file).replace(/\\/g, '/');
  return named.includes(f) || TEST_PATH.some((re) => re.test(f));
}

function isTestSupport(file) {
  return SUPPORT_PATH.some((re) => re.test(String(file).replace(/\\/g, '/')));
}

function countDeclarations(text) {
  return (String(text || '').match(DECLARATION) || []).length;
}

function git(cwd, args, input) {
  const res = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_GIT_OUTPUT, input });
  return res.status === 0 ? res.stdout : null;
}

// The files that differ between two trees, or null when git cannot say.
function changedBetween(cwd, from, to) {
  const out = git(cwd, ['diff', '--name-only', '-z', '--no-renames', from, to]);
  return out === null ? null : out.split('\0').filter(Boolean);
}

// Test declarations per file in a tree; a file the tree does not hold counts zero.
function declarationsIn(cwd, tree, files) {
  const counts = {};
  for (const file of files) {
    const text = git(cwd, ['cat-file', '-p', `${tree}:${file}`]);
    counts[file] = text === null ? 0 : countDeclarations(text);
  }
  return counts;
}

module.exports = { isTestFile, isTestSupport, namedIn, countDeclarations, changedBetween, declarationsIn };
