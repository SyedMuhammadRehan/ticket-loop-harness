'use strict';
// The ledger.js init command and the checks it runs before starting a run.
const fs = require('fs');
const os = require('os');
const path = require('path');
const chain = require('./chain.js');
const policy = require('./policy.js');
const { seenFile } = require(path.join(__dirname, '..', '..', '..', 'hooks', 'start_context.js'));
const { requireTrusted, budgetPath, repoRootOf, PROFILE_REL, readJson, gitLines, frozenCriteria, MAX_DISPATCHES, MAX_REPLANS } = require('./run_core.js');
const { counters, mirrorBudget } = require('./budget.js');
const { integrityReport } = require('./integrity.js');
const { NON_COMMAND_RUNNERS } = require('./checks.js');

const HOOK_WORD_MS = 60 * 60 * 1000;

// Whether a hook saw the command that started this run. The word it leaves is for this ticket,
// is used once, and goes stale: a person can sit on a permission prompt between the two.
function hookAnswered(runDir, home = os.homedir()) {
  const file = seenFile(path.basename(path.resolve(runDir)), home);
  let at = null;
  try {
    at = JSON.parse(fs.readFileSync(file, 'utf8')).at;
  } catch {
    return false;
  }
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // Where the home is read-only the word stays and expires.
  }
  const age = Date.now() - Number(at);
  return age >= 0 && age < HOOK_WORD_MS;
}

const NO_HOOK =
  'no hook answered the command that started this run, so nothing in this session is enforcing its gates ' +
  "(a cloud thread, an agent that has not been told to trust the plugin's hooks, or the skill copied without them). " +
  'The run starts, and its record and report say so.';

// A run's base is the tip of the profile's base branch. Branching from whatever the session was
// on carried a field run's unrelated commits into its ticket branch and its recorded base.
// Null when the base is right, cannot be judged (no base ref, or git cannot resolve one), or a
// person gave a reason to start elsewhere.
function baseProblem(runDir, baseSha, offBase) {
  if (!baseSha) return null;
  const root = repoRootOf(runDir);
  const given = gitLines(root, ['rev-parse', '--verify', '--quiet', `${baseSha}^{commit}`]);
  // A base this repo has never held means the run dir resolved in the wrong repo.
  if (gitLines(root, ['rev-parse', '--git-dir']) && (!given || !given[0])) {
    return `base ${String(baseSha).slice(0, 12)} is not a commit of the repo at ${root}. Check the run dir names the repo you mean.`;
  }
  if (offBase) return null;
  const ref = ((readJson(path.join(root, PROFILE_REL)).hooks || {}).stopGate || {}).baseRef;
  if (!ref) return null;
  const tip = gitLines(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  if (!tip || !tip[0] || !given || !given[0]) return null;
  if (tip[0].trim() === given[0].trim()) return null;
  return (
    `base ${String(baseSha).slice(0, 12)} is not the tip of the profile's base branch ${ref} (${tip[0].trim().slice(0, 12)}).\n` +
    `  Create the worktree from it: git worktree add <wt> -b ticket/<TICKET> ${ref}\n` +
    `  If this ticket must start elsewhere, say why: --off-base "<reason>".`
  );
}

// The hooks find a run only at <repo>/.agents/ticket-runs/<TICKET>.
function runDirProblem(runDir) {
  const abs = path.resolve(runDir);
  const runs = path.dirname(abs);
  if (path.basename(runs) !== 'ticket-runs' || path.basename(path.dirname(runs)) !== '.agents') {
    return `${abs} is not <repo>/.agents/ticket-runs/<TICKET>, where the hooks look for a run.`;
  }
  // The ticket names a branch and is printed into commands a person pastes into a shell.
  if (!TICKET_NAME.test(path.basename(abs))) {
    return `"${path.basename(abs)}" is not a usable ticket name: letters, digits, dot, dash and underscore only, starting with a letter or digit.`;
  }
  return null;
}
const TICKET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// The environment may name a policy only where the machine has none of its own.
function policyDisplaced() {
  const machine = path.join(os.homedir(), '.claude', 'ticket-loop', 'policy.json');
  const named = policy.policyPath();
  if (path.resolve(machine) === named || !fs.existsSync(machine)) return null;
  return `this machine has an org policy at ${machine}, but ${policy.ENV_POLICY} names ${named}. Unset it; the machine's policy governs.`;
}

// A ticket built on another one that has not merged yet. The base is checked against the named
// branch, so the record says what the work sits on rather than only why it moved.
function stackProblem(runDir, baseSha, ref) {
  const root = repoRootOf(runDir);
  const tip = gitLines(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${ref}^{commit}`]);
  if (!tip || !tip[0]) return `--stack-on ${ref}: ${ref} is not a branch of the repo at ${root}`;
  const given = gitLines(root, ['rev-parse', '--verify', '--quiet', `${baseSha}^{commit}`]);
  if (given && given[0] && given[0].trim() === tip[0].trim()) return null;
  return (
    `base ${String(baseSha || 'none').slice(0, 12)} is not the tip of ${ref} (${tip[0].trim().slice(0, 12)}).\n` +
    `  Create the worktree from it: git worktree add <wt> -b ticket/<TICKET> ${ref}`
  );
}

// A follow-up stands on a first run that finished with a record that can be trusted, and on that
// run's branch, so its own checks re-prove the whole branch rather than a part of it.
function followUpProblem(runDir, parentId, opts) {
  const parent = path.join(path.dirname(path.resolve(runDir)), parentId);
  if (path.basename(path.resolve(runDir)) === parentId) return `a follow-up of ${parentId} needs a run dir of its own, such as ${parentId}-f1`;
  if (!chain.exists(parent)) return `--follow-up-of ${parentId}: there is no run ${parentId} beside ${runDir}`;
  if (!chain.first(parent, 'close')) return `--follow-up-of ${parentId}: ${parentId} is not closed. Finish it first; a follow-up is for a change asked after the run ended`;
  if (!integrityReport(parent).intact) return `--follow-up-of ${parentId}: the record of ${parentId} is not intact (ledger.js verify ${parent}), so there is nothing sound to build on`;
  if (opts.stackOn !== `ticket/${parentId}`) return `a follow-up of ${parentId} starts from that run's branch: pass --stack-on ticket/${parentId}`;
  return null;
}

// The first run's checks a command decides; a person's look and an observed check are not re-run.
function carriedCriteria(parentDir) {
  return frozenCriteria(parentDir)
    .filter((c) => c.kind !== 'manual' && c.run && !NON_COMMAND_RUNNERS.test(c.run))
    .map((c) => ({ id: c.id, run: c.run }));
}

function cmdInit(runDir, baseSha, opts) {
  // Read before any refusal below, so a start that is refused does not leave the word for the next.
  const hooked = hookAnswered(runDir);
  if (opts.followUpOf) {
    const problem = followUpProblem(runDir, opts.followUpOf, opts);
    if (problem) {
      console.error(`ledger init: ${problem}`);
      process.exit(1);
    }
  }
  const refusal =
    runDirProblem(runDir) ||
    (opts.stackOn ? stackProblem(runDir, baseSha, opts.stackOn) : baseProblem(runDir, baseSha, opts.offBase)) ||
    policyDisplaced();
  if (refusal) {
    console.error(`ledger init: ${refusal}`);
    process.exit(1);
  }
  requireTrusted(runDir, 'init');
  // Rotating the chain under a live run dir would zero a run still in flight.
  if (opts.restart && chain.exists(runDir) && fs.existsSync(budgetPath(runDir))) {
    console.error(
      `ledger init: ${runDir} still holds its run. A restart begins with "ledger.js archive ${runDir}", ` +
        `then "ledger.js init ${runDir} <baseSha> --restart".`
    );
    process.exit(1);
  }
  // The run dir is a protected namespace: the write guard refuses a plain mkdir under it, so
  // the subdirectories the playbook expects have to come from a sanctioned invocation.
  fs.mkdirSync(path.join(runDir, 'screenshots'), { recursive: true });

  // A chain that is GONE is not the same as a run that never started: without this check,
  // `rm -rf` on the chain dir followed by `init` zeroes every counter and receipt and still
  // reports `intact: true`, because the refusal below only fires when a chain is present.
  // budget.json is the one trace the chain leaves inside the run dir, and freeze_guard
  // protects it, so its presence without a chain is the signature of a deleted history.
  if (!chain.exists(runDir) && fs.existsSync(budgetPath(runDir)) && !opts.restart) {
    console.error(
      `ledger init: ${runDir} has a budget.json but NO receipt chain at ${chain.resolveChainDir(runDir).dir}.\n` +
        `  The chain was deleted, moved, or the run dir was copied from elsewhere. Initializing now would ` +
        `silently reset the counters and drop every stage receipt.\n` +
        `  If this is a deliberate clean restart: "ledger.js init ${runDir} <baseSha> --restart" — it records ` +
        `that the previous history was missing. If not, restore the chain before continuing.`
    );
    process.exit(1);
  }

  if (chain.exists(runDir) && !opts.restart) {
    const c = counters(runDir);
    console.error(
      `ledger init: a receipt chain already exists for ${runDir} — refusing to reset counters ` +
        `(${c.dispatches}/${c.maxDispatches} dispatches, ${c.replans}/${c.maxReplans} re-plans used).\n` +
        `RESUME keeps these counts. A genuine CLEAN RESTART is ` +
        `"ledger.js archive ${runDir}" then "ledger.js init ${runDir} <baseSha> --restart".`
    );
    process.exit(1);
  }

  let rotated = null;
  if (opts.restart) {
    const priorMirror = !chain.exists(runDir) && fs.existsSync(budgetPath(runDir));
    rotated = chain.rotate(runDir);
    if (!rotated) {
      chain.create(runDir);
      // A restart over a chain that is not there is worth recording as exactly that, so the
      // report cannot present it as a first run.
      if (priorMirror) rotated = { retired: 'MISSING — the previous chain directory was gone', retiredSeal: null, retiredRecords: null };
    }
  } else {
    chain.create(runDir);
  }

  // Seal the enforcement profile itself. The hooks read their parameters from this file, so
  // a mid-run edit (extensions that match nothing, a no-op verify.test, a deleted stopGate
  // block) is a way to disarm the gates. Sealing it here makes that edit show up as
  // TAMPERED in `ledger.js verify` instead of passing as "verified".
  // The run's own repo's profile, never the working directory's.
  const configRel = path.join(repoRootOf(runDir), PROFILE_REL);
  const configSealed = fs.existsSync(configRel) ? chain.hashEvidence([configRel]) : [];
  // The org policy governs the profile, so it is sealed beside it, by path as well as content.
  const policyFile = policy.policyPath();
  const orgPolicy = policy.readPolicy(policyFile);
  if (orgPolicy && orgPolicy.error) {
    console.error(`ledger init: ${orgPolicy.error} — fix or remove it before a run starts under it.`);
    process.exit(1);
  }
  if (orgPolicy) configSealed.push(...chain.hashEvidence([orgPolicy.path]));

  const { inGit } = chain.resolveChainDir(runDir);
  if (!hooked) console.error(`ledger init: WARNING: ${NO_HOOK}`);
  chain.append(runDir, 'init', {
    baseSha: baseSha || null,
    hookAnswered: hooked,
    ...(opts.offBase ? { offBase: opts.offBase } : {}),
    ...(opts.keepContext ? { keptContext: opts.keepContext } : {}),
    ...(opts.followUpOf
      ? (() => {
          const parent = path.join(path.dirname(path.resolve(runDir)), opts.followUpOf);
          return { followUpOf: { ticket: opts.followUpOf, closeSeal: chain.first(parent, 'close').hmac, carried: carriedCriteria(parent) } };
        })()
      : {}),
    ...(opts.stackOn ? { stackedOn: { ref: opts.stackOn, sha: gitLines(repoRootOf(runDir), ['rev-parse', `${baseSha}^{commit}`])[0].trim() } } : {}),
    maxDispatches: MAX_DISPATCHES,
    maxReplans: MAX_REPLANS,
    evidence: configSealed,
    profile: fs.existsSync(configRel) ? readJson(configRel) : null,
    policy: { path: policyFile.replace(/\\/g, '/'), sha256: orgPolicy ? orgPolicy.sha256 : null },
    closesInChain: true,
    wholeSuite: true,
    judgePrompt: true,
    explain: true,
    testFirstByDefault: true,
    ...(rotated ? { restartedFrom: rotated.retired, retiredSeal: rotated.retiredSeal, retiredRecords: rotated.retiredRecords } : {}),
  });

  const ledgerFile = path.join(runDir, 'ledger.md');
  if (!fs.existsSync(ledgerFile)) {
    fs.writeFileSync(
      ledgerFile,
      `# Ledger — ${path.basename(path.resolve(runDir))}\n` +
        `base: ${baseSha || 'unknown'}\n` +
        `started: ${new Date().toISOString()}\n` +
        `counters: sealed receipt chain (ledger.js status) — budget.json is a mirror, ledger.md is a narrative\n` +
        `check history: the sealed check receipts (ledger.js verify)\n` +
        `## Attempts\n`
    );
  }
  mirrorBudget(runDir);

  if (rotated) {
    console.log(`ledger: RESTARTED ${runDir} — retired ${rotated.retired} (${rotated.retiredRecords} records, recorded in the new chain)`);
  }
  console.log(`ledger: initialized ${runDir} (budget ${MAX_DISPATCHES} dispatches / ${MAX_REPLANS} re-plans)`);
  if (configSealed.length === 0) {
    console.error(
      `ledger: WARNING — no ${configRel} to seal. The stop gate and post-edit hooks are inert ` +
        `without it, and config drift cannot be detected for this run.`
    );
  }
  if (!inGit) {
    console.error(
      `ledger: WARNING — no git dir found, so the receipt chain sits in ` +
        `${chain.resolveChainDir(runDir).dir} instead of <gitdir>/ticket-loop/. Still outside the run dir, but less protected.`
    );
  }
}

module.exports = {
  baseProblem,
  runDirProblem,
  TICKET_NAME,
  policyDisplaced,
  stackProblem,
  followUpProblem,
  carriedCriteria,
  cmdInit,
};
