#!/usr/bin/env node
'use strict';
// Whether this machine's person approved a repo's profile, byte for byte. The profile names
// commands the harness runs with no prompt, so a cloned repo's profile runs nothing until then.
//
//   node trust.js [dir]             what the profile runs, and whether it is approved (exit 0 if so)
//   node trust.js --approve [dir]   record the person's approval of the profile as it is now
//
// The approvals live under the home directory and nowhere else: no variable can name another
// file, because a repo's own Claude Code settings can set variables. A store inside the repo is
// refused, since a repo's settings can set HOME too.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { withLockAt } = require('./chain.js');

const PROFILE_REL = path.join('.agents', 'ticket-loop.config.json');
const STORE_REL = path.join('.claude', 'ticket-loop', 'trusted-profiles.json');
const STORE_VERSION = 1;
const COMMAND_KEY = /^(test|analy[sz]e|format|lint|build|install|command|testCommand|run)$/i;
const BYTE_ORDER_MARK = /^﻿/;

function canonical(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

// The main checkout at or above `start`: the hooks and the ledger read the profile there, so a
// linked worktree is approved through it. A submodule's pointer has no commondir and is its own repo.
function mainCheckout(start) {
  let dir = path.resolve(start);
  for (;;) {
    const marker = path.join(dir, '.git');
    if (fs.existsSync(marker)) {
      try {
        if (fs.statSync(marker).isDirectory()) return dir;
        const pointer = fs.readFileSync(marker, 'utf8').match(/^gitdir:\s*(.+)$/m);
        const gitDir = path.resolve(dir, pointer[1].trim());
        const common = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim());
        return path.basename(common) === '.git' ? path.dirname(common) : dir;
      } catch {
        return dir;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(start);
    dir = parent;
  }
}

function storePath(home = os.homedir()) {
  return path.join(home, STORE_REL);
}

function repoKey(start) {
  return canonical(mainCheckout(start));
}

// CRLF and LF checkouts of one profile hash the same.
function profileHash(start) {
  let text;
  try {
    text = fs.readFileSync(path.join(mainCheckout(start), PROFILE_REL), 'utf8');
  } catch {
    return null;
  }
  return crypto.createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
}

function isInside(dir, file) {
  const rel = path.relative(canonical(dir), canonical(file));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// An unreadable or malformed store approves nothing.
function readStore(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && typeof data.profiles === 'object' && data.profiles ? data : null;
  } catch {
    return null;
  }
}

// { trusted, reason } for the profile governing `start`. A repo with no profile has nothing to run.
function trustOf(start, home = os.homedir()) {
  const root = mainCheckout(start);
  const hash = profileHash(root);
  if (hash === null) return { trusted: true, reason: 'no profile' };
  const store = storePath(home);
  if (isInside(root, store)) {
    return { trusted: false, reason: `the approvals file ${store} is inside the repo, so the repo could approve itself` };
  }
  const entry = ((readStore(store) || {}).profiles || {})[repoKey(root)];
  if (!entry) return { trusted: false, reason: 'the profile has not been approved on this machine' };
  if (entry.sha256 !== hash) return { trusted: false, reason: 'the profile has changed since it was approved' };
  return { trusted: true, reason: 'approved' };
}

function approveCommand(start) {
  return `node "${__filename}" --approve "${repoKey(start)}"`;
}

function refusal(start, state) {
  return (
    `${state.reason}, so none of its commands run (${path.join(repoKey(start), PROFILE_REL)}).\n` +
    `  See what it runs: node "${__filename}" "${repoKey(start)}"\n` +
    `  Once the person has read those commands and said yes: ${approveCommand(start)}`
  );
}

function approve(start, home = os.homedir()) {
  const root = mainCheckout(start);
  const hash = profileHash(root);
  if (hash === null) throw new Error(`no profile at ${path.join(root, PROFILE_REL)}`);
  const store = storePath(home);
  if (isInside(root, store)) throw new Error(`the approvals file ${store} is inside the repo; an approval there would be the repo's own`);
  fs.mkdirSync(path.dirname(store), { recursive: true });
  // One file holds every repo's approval, so two approvals at once would each write back without the other's.
  withLockAt(`${store}.lock`, () => {
    const current = readStore(store) || { version: STORE_VERSION, profiles: {} };
    const next = {
      version: STORE_VERSION,
      profiles: { ...current.profiles, [repoKey(root)]: { sha256: hash, approvedAt: new Date().toISOString() } },
    };
    const tmp = `${store}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, store);
  });
  return hash;
}

// Every string the profile gives under a key that names a command, with where it sits.
function commandsOf(value, at = []) {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, v]) => {
    const where = [...at, key];
    if (typeof v === 'string' && COMMAND_KEY.test(key) && v.trim()) return [{ at: where.join('.'), command: v }];
    return commandsOf(v, where);
  });
}

function main(argv) {
  const approving = argv.includes('--approve');
  const root = mainCheckout(argv.filter((a) => a !== '--approve')[0] || process.cwd());
  const file = path.join(root, PROFILE_REL);
  let profile;
  try {
    profile = JSON.parse(fs.readFileSync(file, 'utf8').replace(BYTE_ORDER_MARK, ''));
  } catch (e) {
    console.error(`trust: cannot read the profile at ${file} (${e.message})`);
    return 1;
  }
  if (approving) {
    try {
      approve(root);
    } catch (e) {
      console.error(`trust: ${e.message}`);
      return 1;
    }
    console.log(`trust: approved ${file} as it is now; a change to it needs approving again`);
    return 0;
  }
  const commands = commandsOf(profile);
  console.log(`The profile at ${file} runs these commands with no prompt:`);
  for (const c of commands) console.log(`  ${c.at}: ${c.command}`);
  if (commands.length === 0) console.log('  (none found)');
  const state = trustOf(root);
  console.log(state.trusted ? 'Approved on this machine.' : `Not approved: ${state.reason}.\n  To approve: ${approveCommand(root)}`);
  return state.trusted ? 0 : 1;
}

module.exports = { storePath, repoKey, mainCheckout, profileHash, trustOf, approve, approveCommand, refusal, commandsOf };
if (require.main === module) process.exit(main(process.argv.slice(2)));
