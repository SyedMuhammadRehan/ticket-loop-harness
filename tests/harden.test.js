'use strict';
// harden.js reports a repo's trust setup and, on --write, merges deny rules into the repo's
// settings without losing what is there, writes CODEOWNERS and REVIEW.md only when given what they
// need, and never prints a secret it found by name.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { SCRIPTS_DIR, mkTmpDir, rmDir, runScript } = require('./helpers.js');

const HARDEN = path.join(SCRIPTS_DIR, 'harden.js');
const SECRET = 'sk-live-do-not-print';

function repo({ settings } = {}) {
  const root = mkTmpDir('tl-harden');
  spawnSync('git', ['init', '-q', '-b', 'main', root]);
  fs.writeFileSync(path.join(root, '.gitignore'), '.env\nkeys/\n');
  fs.writeFileSync(path.join(root, '.env'), `TOKEN=${SECRET}\n`);
  fs.mkdirSync(path.join(root, 'keys'));
  fs.writeFileSync(path.join(root, 'keys', 'prod.pem'), SECRET);
  fs.mkdirSync(path.join(root, '.agents'));
  fs.writeFileSync(path.join(root, '.agents', 'ticket-loop.config.json'), JSON.stringify({ riskPaths: ['server/auth/**', 'package.json'] }));
  if (settings !== undefined) {
    fs.mkdirSync(path.join(root, '.claude'));
    fs.writeFileSync(path.join(root, '.claude', 'settings.json'), settings);
  }
  const run = (...args) => runScript(HARDEN, args, { cwd: root });
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  return { root, run, read };
}

test('the report names every missing deny rule and the secret files it found by name, and prints no secret', () => {
  const env = repo();
  try {
    const res = env.run();
    assert.strictEqual(res.status, 0, res.stderr);
    for (const rule of ['Read(.env)', 'Read(/keys/prod.pem)', 'Bash(git * --hard*)', 'Bash(gh pr merge *)']) assert.ok(res.stdout.includes(rule), rule);
    assert.doesNotMatch(res.stdout, /Read\(\/\.env\)/, 'a .env file is already covered by Read(.env)');
    assert.match(res.stdout, /missing CODEOWNERS/);
    assert.match(res.stdout, /missing REVIEW\.md/);
    assert.ok(!res.stdout.includes(SECRET) && !res.stderr.includes(SECRET));
  } finally {
    rmDir(env.root);
  }
});

test('--write merges the deny rules into the repo settings, keeps what was there, and adds nothing twice', () => {
  const env = repo({ settings: JSON.stringify({ permissions: { allow: ['Bash(npm test)'], deny: ['Bash(rm -rf *)'] }, env: { X: '1' } }) });
  try {
    assert.strictEqual(env.run('--write').status, 0);
    assert.strictEqual(env.run('--write').status, 0);
    const s = JSON.parse(env.read('.claude/settings.json'));
    assert.deepStrictEqual(s.permissions.allow, ['Bash(npm test)']);
    assert.deepStrictEqual(s.env, { X: '1' });
    assert.strictEqual(s.permissions.deny[0], 'Bash(rm -rf *)');
    assert.strictEqual(new Set(s.permissions.deny).size, s.permissions.deny.length);
    assert.ok(s.permissions.deny.includes('Bash(npm publish *)'));
    assert.match(env.run().stdout, /ok {6}deny rules/);
  } finally {
    rmDir(env.root);
  }
});

test('CODEOWNERS is written only with an owner, and REVIEW.md only with what failure means and never over one', () => {
  const env = repo();
  try {
    env.run('--write');
    assert.ok(!fs.existsSync(path.join(env.root, '.github', 'CODEOWNERS')));
    assert.ok(!fs.existsSync(path.join(env.root, 'REVIEW.md')));

    assert.strictEqual(env.run('--write', '--owner', '@acme/team', '--failure', 'an organiser sees another group\'s payments').status, 0);
    const owners = env.read('.github/CODEOWNERS');
    for (const line of ['/.agents/ticket-loop.config.json @acme/team', '/.claude/ @acme/team', '/server/auth/** @acme/team']) assert.ok(owners.includes(line), line);
    assert.match(env.read('REVIEW.md'), /Failure in this repo means an organiser sees another group's payments\./);

    fs.writeFileSync(path.join(env.root, 'REVIEW.md'), '# Ours\n');
    env.run('--write', '--owner', '@acme/team', '--failure', 'something else entirely');
    assert.strictEqual(env.read('REVIEW.md'), '# Ours\n');
    assert.strictEqual(env.read('.github/CODEOWNERS'), owners, 'lines already owned are not added again');
  } finally {
    rmDir(env.root);
  }
});

test('settings that are not valid JSON are left alone, and a one-word failure is refused', () => {
  const env = repo({ settings: '{ not json' });
  try {
    const res = env.run('--write');
    assert.notStrictEqual(res.status, 0);
    assert.strictEqual(env.read('.claude/settings.json'), '{ not json');
    assert.match(res.stderr, /is not valid JSON; fix it by hand first, nothing was written/);
    const short = env.run('--write', '--failure', 'bad');
    assert.strictEqual(short.status, 2);
  } finally {
    rmDir(env.root);
  }
});
