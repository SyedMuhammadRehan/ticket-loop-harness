#!/usr/bin/env node
// Fence paths in every session, with nothing else to set up. It adds the paths given to the
// profile's riskPaths and sets "guard" to "always"; where the repo has no profile it writes the
// one init.js would, with these paths as its riskPaths. It adds and never removes, and never
// runs mid-run: a script an agent can run must not be the way to lower the fence.
//
// usage: fence.js [--dry-run] <path or glob>...      run from anywhere inside the repo
'use strict';
const fs = require('fs');
const path = require('path');
const policy = require('./policy.js');
const { withoutBom } = require('./load_config.js');
const { buildProfile, findRoot, openRun, ensureIgnored, PROFILE_REL } = require('./init.js');

const USAGE =
  'usage: fence.js [--dry-run] <path or glob>...\n' +
  '  e.g. fence.js "src/auth/**" "migrations/**"\n' +
  '  no session in this repo edits those paths, or the profile, outside a ticket run;\n' +
  '  --dry-run prints what it would write and changes nothing';

// Null when the glob can be fenced, otherwise why not.
function problemWith(glob) {
  const g = String(glob).replace(/\\/g, '/');
  if (path.isAbsolute(glob) || /^[a-z]:/i.test(g) || g.startsWith('/')) return 'is not a path inside the repo; give it from the repo root';
  if (g.split('/').includes('..')) return 'leaves the repo';
  if (!/[a-z0-9]/i.test(g)) return 'names no folder or file, so it would fence the whole repo';
  return null;
}

// Returns { next, added } or { error }. Nothing is written here.
function fenced(profile, globs) {
  const wanted = [...new Set(globs.map((g) => String(g).replace(/\\/g, '/')))];
  const bad = wanted.map((g) => [g, problemWith(g)]).find(([, why]) => why);
  if (bad) return { error: `"${bad[0]}" ${bad[1]}` };
  const have = Array.isArray(profile.riskPaths) ? profile.riskPaths : [];
  const added = wanted.filter((g) => !have.includes(g));
  return { next: { ...profile, riskPaths: [...have, ...added], guard: 'always' }, added };
}

function fail(message, code = 1) {
  console.error(`fence: ${message}`);
  process.exit(code);
}

function main() {
  const args = process.argv.slice(2);
  if (args.some((a) => a === '--help' || a === '-h')) return console.log(USAGE);
  const dryRun = args.includes('--dry-run');
  const unknown = args.find((a) => a.startsWith('--') && a !== '--dry-run');
  if (unknown) fail(`unknown argument ${unknown}\n${USAGE}`, 2);
  const globs = args.filter((a) => !a.startsWith('--'));
  if (!globs.length) fail(`name at least one path to fence\n${USAGE}`, 2);

  const root = findRoot(process.cwd());
  if (!root) fail('not inside a git repository');
  const run = openRun(root);
  if (run) fail(`ticket run ${run.name} is open, and the profile is frozen while a run is active`);

  const file = path.join(root, PROFILE_REL);
  const isNew = !fs.existsSync(file);
  let profile;
  let needsSetup = false;
  if (isNew) {
    const built = buildProfile(root);
    needsSetup = Boolean(built.error);
    profile = built.error ? {} : { ...built.profile, riskPaths: [] };
  } else {
    try {
      profile = JSON.parse(withoutBom(fs.readFileSync(file, 'utf8')));
    } catch (err) {
      fail(`the profile could not be read (${err.message}); fix it by hand first`);
    }
  }

  const result = fenced(profile, globs);
  if (result.error) fail(result.error, 2);
  const judged = policy.applyPolicy(result.next, policy.readPolicy());
  if (judged.violations.length) fail(`the org policy does not allow this:\n  - ${judged.violations.join('\n  - ')}`);

  if (!dryRun) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(result.next, null, 2) + '\n');
  }
  const ignored = isNew ? ensureIgnored(root, dryRun) : [];
  console.log(`fence: ${dryRun ? 'would write' : 'wrote'} ${file}`);
  console.log(`  fenced in every session: ${result.next.riskPaths.join(', ')}`);
  console.log('  no session edits these, or the profile, outside a ticket run; reading them is allowed');
  console.log('  to change one of them: /ticket-loop <ticket>, where a person clears it');
  console.log('  to turn the fence off: edit "guard" in the profile yourself; no script does it');
  if (ignored.length) console.log(`  ${dryRun ? 'would add' : 'added'} to .gitignore: ${ignored.join(' ')}`);
  if (needsSetup) console.log('  the stack was not recognised, so a ticket run needs /ticket-loop:setup or a "verify.test" command first; the fence needs neither');
  console.log('  commit the profile: a teammate with the plugin installed gets the same fence');
}

if (require.main === module) main();
module.exports = { fenced, problemWith };
