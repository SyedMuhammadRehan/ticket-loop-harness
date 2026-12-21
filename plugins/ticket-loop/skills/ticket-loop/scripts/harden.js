#!/usr/bin/env node
// The repo's own trust setup, outside any run: deny rules for what cannot be undone and for
// secret files, CODEOWNERS over what decides a pass, a REVIEW.md for the reviewer, and the
// sandbox in the person's own settings.
//
//   harden.js                                   report what is there and what is missing
//   harden.js --write [--owner <@team>] [--failure "<what a bug here can cause>"]
//
// --write merges deny rules into <repo>/.claude/settings.json and keeps everything already in it;
// CODEOWNERS is written only with --owner, REVIEW.md only with --failure and only when absent.
// The person's own ~/.claude/settings.json is never written: it is printed for them to apply.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { findRepoRoot, withoutBom, resolve: resolveProfile } = require('./load_config.js');

// Commands whose effect cannot be taken back, as permission rules match them: on the text.
const IRREVERSIBLE = [
  'Bash(git * --hard*)',
  'Bash(git checkout -- *)',
  'Bash(git stash drop *)',
  'Bash(git clean *)',
  'Bash(git restore *)',
  'Bash(git push --force*)',
  'Bash(git push -f*)',
  'Bash(gh pr merge *)',
  'Bash(gh api *merge*)',
  'Bash(npm publish *)',
];
const SECRET_RULES = ['Read(.env)', 'Read(.env.*)'];
// An ignored file named like a credential; its name is read, never its content.
const SECRET_NAME = /(^|\/)(\.env[^/]*|[^/]*\.(pem|key|p12|pfx)|credentials[^/]*\.json|id_(rsa|ed25519)[^/]*)$/i;
const CODEOWNERS_PLACES = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'];
const PROFILE = '.agents/ticket-loop.config.json';

function readJson(file) {
  try {
    return JSON.parse(withoutBom(fs.readFileSync(file, 'utf8')));
  } catch {
    return null;
  }
}

function ignoredSecrets(root) {
  const res = spawnSync('git', ['-C', root, 'ls-files', '--others', '--ignored', '--exclude-standard'], { encoding: 'utf8', timeout: 60000 });
  if (res.status !== 0) return [];
  return res.stdout.split('\n').map((l) => l.trim().replace(/\\/g, '/')).filter((l) => l && SECRET_NAME.test(l) && !l.includes('node_modules/'));
}

function wantedDeny(root) {
  const covered = (f) => /^\.env/.test(path.posix.basename(f));
  return [...SECRET_RULES, ...ignoredSecrets(root).filter((f) => !covered(f)).map((f) => `Read(/${f})`), ...IRREVERSIBLE];
}

// Owned paths in CODEOWNERS form: the profile, Claude Code's own settings, CI, and the profile's risk paths.
function ownedPaths(root) {
  const risk = (resolveProfile(root).riskPaths || []).map((g) => `/${String(g).replace(/\\/g, '/').replace(/^\/+/, '')}`);
  return [...new Set([`/${PROFILE}`, '/.claude/', '/.github/', ...risk])];
}

function reviewTemplate(failure) {
  return [
    '# Review instructions',
    '',
    `Failure in this repo means ${failure}. That is always important.`,
    '',
    '- A claim about behaviour needs a file and a line as evidence.',
    '- If a bug is part of a pattern, say so, so every case gets fixed.',
    '- Skip lockfiles, generated code, and anything CI already checks.',
    '- Style and naming are a nit. Report five of those at most.',
    '',
  ].join('\n');
}

function userSnippet() {
  const snippet = { permissions: { deny: ['Read(~/.ssh/**)', 'Read(~/.aws/**)'] } };
  if (process.platform !== 'win32') {
    snippet.sandbox = { enabled: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false, failIfUnavailable: true };
  }
  return snippet;
}

function report(root) {
  const settings = readJson(path.join(root, '.claude', 'settings.json')) || {};
  const deny = new Set(((settings.permissions || {}).deny) || []);
  const missingDeny = wantedDeny(root).filter((r) => !deny.has(r));
  const userSettings = readJson(path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json')) || {};
  const sandboxOn = !!(userSettings.sandbox && userSettings.sandbox.enabled === true);
  const codeowners = CODEOWNERS_PLACES.find((p) => fs.existsSync(path.join(root, p))) || null;
  const owners = codeowners ? fs.readFileSync(path.join(root, codeowners), 'utf8') : '';
  const unowned = ownedPaths(root).filter((p) => !owners.split('\n').some((l) => l.trim().split(/\s+/)[0] === p));
  const checks = [
    { name: 'deny rules', ok: missingDeny.length === 0, detail: missingDeny.length ? `not in .claude/settings.json: ${missingDeny.join(', ')}` : 'every irreversible command and known secret file is denied' },
    {
      name: 'sandbox',
      ok: process.platform === 'win32' || sandboxOn,
      detail: process.platform === 'win32' ? 'not available on native Windows; deny rules and the write guard are what stand in for it' : sandboxOn ? 'on in your own settings' : 'off: apply the printed snippet to ~/.claude/settings.json',
    },
    { name: 'CODEOWNERS', ok: !!codeowners && unowned.length === 0, detail: codeowners ? (unowned.length ? `${codeowners} does not own: ${unowned.join(', ')}` : `${codeowners} owns what decides a pass`) : 'none: run with --owner <@team> to write .github/CODEOWNERS' },
    { name: 'REVIEW.md', ok: fs.existsSync(path.join(root, 'REVIEW.md')), detail: fs.existsSync(path.join(root, 'REVIEW.md')) ? 'present' : 'none: run with --failure "<what a bug here can cause>" to write one' },
    { name: 'branch protection', ok: null, detail: 'not checkable from here: require a PR, the CI job by name and a code-owner review on the default branch, also for admins' },
  ];
  return { root, checks, userSnippet: userSnippet() };
}

function write(root, { owner, failure }) {
  const file = path.join(root, '.claude', 'settings.json');
  const before = fs.existsSync(file) ? readJson(file) : {};
  if (before === null) throw new Error(`${file} is not valid JSON; fix it by hand first, nothing was written`);
  const deny = [...(((before.permissions || {}).deny) || [])];
  for (const rule of wantedDeny(root)) if (!deny.includes(rule)) deny.push(rule);
  const after = { ...before, permissions: { ...(before.permissions || {}), deny } };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(after, null, 2) + '\n');
  const wrote = [path.relative(root, file).replace(/\\/g, '/')];
  if (owner) {
    const target = path.join(root, CODEOWNERS_PLACES.find((p) => fs.existsSync(path.join(root, p))) || CODEOWNERS_PLACES[0]);
    const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
    const listed = new Set(current.split('\n').map((l) => l.trim().split(/\s+/)[0]));
    const lines = ownedPaths(root).filter((p) => !listed.has(p)).map((p) => `${p} ${owner}`);
    if (lines.length) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, `${current}${current && !current.endsWith('\n') ? '\n' : ''}${lines.join('\n')}\n`);
      wrote.push(path.relative(root, target).replace(/\\/g, '/'));
    }
  }
  const review = path.join(root, 'REVIEW.md');
  if (failure && !fs.existsSync(review)) {
    fs.writeFileSync(review, reviewTemplate(failure));
    wrote.push('REVIEW.md');
  }
  return wrote;
}

function flag(argv, name) {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
}

function main() {
  const argv = process.argv.slice(2);
  const root = findRepoRoot(process.cwd());
  if (!fs.existsSync(path.join(root, '.git'))) {
    console.error('harden: run this from inside a git repo');
    process.exit(2);
  }
  if (argv.includes('--write')) {
    const failure = flag(argv, '--failure');
    if (failure !== undefined && failure.trim().length < 8) {
      console.error('harden: --failure needs a sentence: what is the worst a bug here can cause?');
      process.exit(2);
    }
    let wrote;
    try {
      wrote = write(root, { owner: flag(argv, '--owner'), failure });
    } catch (err) {
      console.error(`harden: ${err.message}`);
      process.exit(2);
    }
    console.log(`harden: wrote ${wrote.join(', ')}; commit them on a branch and review the diff`);
  }
  const r = report(root);
  for (const c of r.checks) console.log(`  ${c.ok === true ? 'ok     ' : c.ok === false ? 'missing' : 'check  '} ${c.name}: ${c.detail}`);
  console.log(`\nfor your own ~/.claude/settings.json (merge it yourself; it holds keys this script does not read):\n${JSON.stringify(r.userSnippet, null, 2)}`);
}

if (require.main === module) main();
module.exports = { report, write, wantedDeny, IRREVERSIBLE };
