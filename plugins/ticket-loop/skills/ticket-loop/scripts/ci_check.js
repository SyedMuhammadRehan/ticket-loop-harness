#!/usr/bin/env node
// The merge check: run in CI on a pull request, from a checkout of its head. It passes only when
// the branch carries a signed bundle from a trusted key that attests this exact head, the run it
// records passed, and the tests pass again here, run by CI itself.
//
// Trust and the commands come from the BASE branch: a pull request cannot add its own key to the
// trust list or swap the test command for one that always passes. When CI holds a signing key
// (TICKET_LOOP_CI_KEY, the PEM itself, or TICKET_LOOP_SIGNING_KEY, a file holding it), it
// countersigns what it ran, so the audit trail carries a claim the developer's machine could not
// have made. The key is read before anything runs and withheld from the commands CI reruns:
// those execute the pull request's own code.
//
// usage: ci_check.js --base <ref> [--ticket <id>] [--bundle <path>] [--out <countersig.json>]
//                    [--no-rerun] [--prove-tests] [--timeout-ms <n>]
// exit:  0 pass, 1 usage or environment error, 2 the merge must not happen
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { verifyBundle, canonical } = require('./verify_bundle.js');
const { runCriterion } = require('./criterion_runner.js');
const { catchesChange } = require('./base_copy.js');
const { wholeSuiteProblems } = require('./regression.js');

const TRUST_FILE = '.agents/ticket-loop.trust';
const PROFILE_FILE = '.agents/ticket-loop.config.json';
const ATTESTATIONS_DIR = '.agents/attestations';
const PASSING_VERDICTS = ['APPROVE', 'APPROVE_WITH_COMMENTS'];
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;
const KEY_PEM_ENV = 'TICKET_LOOP_CI_KEY';
const KEY_FILE_ENV = 'TICKET_LOOP_SIGNING_KEY';
const BRANCH_ENV = ['GITHUB_HEAD_REF', 'CI_MERGE_REQUEST_SOURCE_BRANCH_NAME', 'BITBUCKET_BRANCH', 'CI_COMMIT_REF_NAME'];

function git(args, cwd) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 60000 });
  return { ok: res.status === 0, out: (res.stdout || '').trim(), err: (res.stderr || '').trim() };
}

function flag(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : null;
}

function trustedKeys(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/#.*/, '').trim())
    .filter(Boolean);
}

function ticketOf(argv, cwd) {
  const given = flag(argv, '--ticket');
  if (given) return given;
  const branch = BRANCH_ENV.map((k) => process.env[k]).find(Boolean) || git(['branch', '--show-current'], cwd).out;
  return branch && branch.startsWith('ticket/') ? branch.slice('ticket/'.length) : null;
}

// A branch before a tag: git resolves a bare name to a tag first, and a tag named like the base
// branch is outside branch protection.
function resolveBase(base, cwd) {
  for (const ref of [`refs/remotes/${base}`, `refs/heads/${base}`, base]) {
    const res = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd);
    if (res.ok && res.out) return res.out;
  }
  return null;
}

function withoutKeys(env) {
  const out = { ...env };
  delete out[KEY_PEM_ENV];
  delete out[KEY_FILE_ENV];
  return out;
}

// The ledger's runner, because a timeout has to end the command's whole process tree: ending
// only the shell leaves the suite running on the CI machine after the check has reported.
function runCommand(command, cwd, timeoutMs) {
  const ran = runCriterion(command, cwd, timeoutMs, withoutKeys(process.env));
  return { command, exit: ran.timedOut ? null : ran.exitCode, timedOut: !!ran.timedOut, ms: ran.ms, tail: ran.outputTail };
}

// The base's own test command over the pull request's tests: they must fail on the code the branch
// left and pass with its change. The fork point is git's, not the bundle's.
function testsProblem(command, { cwd, head, baseSha, depsDir, timeoutMs }) {
  const fork = git(['merge-base', baseSha, head], cwd);
  if (!fork.ok || !fork.out) return 'could not show whether the tests catch the change: no fork point from the base branch';
  const seen = catchesChange({ repo: cwd, wt: cwd, baseSha: fork.out, command, depsDir, timeoutMs, env: withoutKeys(process.env) });
  if (seen.error) return `could not show whether the tests catch the change: ${seen.error}`;
  return seen.caught ? null : `the pull request's tests pass without the change, so they do not check it: ${command}`;
}

function check(argv, cwd = process.cwd()) {
  const failures = [];
  const base = flag(argv, '--base');
  if (!base) return { error: '--base <ref> is required: the branch this pull request merges into' };
  if (argv.includes('--prove-tests') && argv.includes('--no-rerun')) return { error: '--prove-tests runs the tests and --no-rerun runs nothing; put --prove-tests in the job that reruns them' };
  const baseSha = resolveBase(base, cwd);
  if (!baseSha) return { error: `base ref ${base} does not resolve; fetch it first` };
  const headRev = git(['rev-parse', 'HEAD'], cwd);
  if (!headRev.ok || !headRev.out) return { error: 'cannot read HEAD: run from a checkout of the pull request head' };
  const head = headRev.out;

  const ticket = ticketOf(argv, cwd);
  if (!ticket) return { error: 'cannot tell the ticket: pass --ticket, or run on a ticket/<ID> branch' };
  const bundleRel = flag(argv, '--bundle') || `${ATTESTATIONS_DIR}/${ticket}.bundle.json`;

  const trustText = git(['show', `${baseSha}:${TRUST_FILE}`], cwd);
  const trusted = trustText.ok ? trustedKeys(trustText.out) : [];
  if (!trusted.length) failures.push(`${base} carries no trusted keys in ${TRUST_FILE}, so no bundle can be trusted`);

  let bundle = null;
  try {
    bundle = JSON.parse(fs.readFileSync(path.join(cwd, bundleRel), 'utf8'));
  } catch {
    failures.push(`no readable bundle at ${bundleRel}: the run was not attested, or the bundle was not committed`);
  }

  let attestation = null;
  if (bundle) {
    const v = verifyBundle(bundle, trusted);
    attestation = bundle.attestation || {};
    for (const p of v.problems) failures.push(`bundle: ${p}`);
    if (v.valid && !v.trusted) failures.push(`bundle is signed by key ${v.keyId}, which ${base} does not trust`);
    if (attestation.ticket !== ticket) failures.push(`bundle attests ticket ${attestation.ticket}, not ${ticket}`);
    if (!PASSING_VERDICTS.includes(attestation.verdict)) failures.push(`the run's verdict is ${attestation.verdict || 'none'}, not a pass`);
    if (!attestation.integrity || attestation.integrity.intact !== true) {
      failures.push(`the run's own integrity check reported problems: ${((attestation.integrity || {}).problems || []).join('; ') || 'none recorded'}`);
    }
    // An intact record of criteria that failed is still a run that did not pass.
    const done = attestation.completeness;
    if (!done || done.passed !== true) {
      const open = ((done && done.criteria) || []).filter((c) => c.result !== 'PASS' || c.by === 'asserted').map((c) => `${c.id} ${c.result}`);
      const whole = wholeSuiteProblems(done && done.wholeSuite);
      if (open.length || !whole.length) {
        failures.push(`the run's criteria did not all pass${open.length ? `: ${open.join(', ')}` : done ? '' : ' (the bundle records no completeness)'}`);
      }
      failures.push(...whole);
    }
    const attested = attestation.headSha;
    if (!attested) {
      failures.push('the bundle names no head commit');
    } else if (attested !== head) {
      if (!git(['merge-base', '--is-ancestor', attested, head], cwd).ok) {
        failures.push(`the bundle attests ${attested.slice(0, 12)}, which is not in this branch's history`);
      } else {
        const diff = git(['diff', '--name-only', attested, head], cwd);
        const unattested = diff.out.split('\n').filter(Boolean).filter((f) => f !== bundleRel);
        if (!diff.ok) {
          failures.push(`could not compare the attested head ${attested.slice(0, 12)} with this one (${diff.err || 'git diff failed'}), so what changed after it is unknown`);
        } else if (unattested.length) {
          failures.push(`commits after the attested head ${attested.slice(0, 12)} change files the run never saw: ${unattested.join(', ')}`);
        }
      }
    }
    if (attestation.baseSha && !git(['merge-base', '--is-ancestor', attestation.baseSha, head], cwd).ok) {
      failures.push(`the run's base ${String(attestation.baseSha).slice(0, 12)} is not in this branch's history`);
    }
  }

  const ran = [];
  let testsCatchChange = null;
  if (!argv.includes('--no-rerun')) {
    const profileText = git(['show', `${baseSha}:${PROFILE_FILE}`], cwd);
    let verify = {};
    let depsDir = null;
    try {
      const profile = JSON.parse(profileText.out);
      verify = profile.verify || {};
      depsDir = (profile.deps || {}).dir || null;
    } catch {
      failures.push(`${base} carries no readable ${PROFILE_FILE}, so CI has no test command it can trust`);
    }
    const timeoutMs = Number(flag(argv, '--timeout-ms')) || DEFAULT_TIMEOUT_MS;
    if (profileText.ok && !verify.test) failures.push(`${base}'s profile names no verify.test`);
    for (const key of ['analyze', 'test']) {
      if (!verify[key]) continue;
      const r = runCommand(verify[key], cwd, timeoutMs);
      ran.push({ step: key, ...r });
      if (r.timedOut) failures.push(`verify.${key} timed out in CI: ${r.command}`);
      else if (r.exit !== 0) failures.push(`verify.${key} failed in CI (exit ${r.exit}): ${r.command}\n${r.tail}`);
    }
    if (argv.includes('--prove-tests') && verify.test) {
      const problem = testsProblem(verify.test, { cwd, head, baseSha, depsDir, timeoutMs });
      testsCatchChange = !problem;
      if (problem) failures.push(problem);
    }
  }

  return { ticket, head, base, bundle: bundleRel, attestation, ran, testsCatchChange, pass: failures.length === 0, failures };
}

// CI's own claim, signed with a key the developer's machine never held.
function countersign(result, keyPem) {
  const privateKey = crypto.createPrivateKey(keyPem);
  const publicKey = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'pem' });
  const der = crypto.createPublicKey(publicKey).export({ type: 'spki', format: 'der' });
  const claim = {
    format: 'ticket-loop-ci/1',
    ticket: result.ticket,
    headSha: result.head,
    base: result.base,
    attestationDigest: result.attestation ? crypto.createHash('sha256').update(canonical(result.attestation)).digest('hex') : null,
    pass: result.pass,
    testsCatchChange: result.testsCatchChange,
    ran: result.ran.map(({ step, command, exit, timedOut, ms }) => ({ step, command, exit, timedOut, ms })),
    ranAt: new Date().toISOString(),
    keyId: crypto.createHash('sha256').update(der).digest('hex').slice(0, 32),
  };
  return { claim, signature: crypto.sign(null, Buffer.from(canonical(claim), 'utf8'), privateKey).toString('base64'), publicKey };
}

function main() {
  const argv = process.argv.slice(2);
  let keyPem = null;
  try {
    keyPem = process.env[KEY_PEM_ENV] || (process.env[KEY_FILE_ENV] ? fs.readFileSync(process.env[KEY_FILE_ENV], 'utf8') : null);
  } catch (err) {
    console.error(`ci_check: cannot read the signing key named by ${KEY_FILE_ENV} (${err.message})`);
    process.exit(1);
  }
  const result = check(argv);
  if (result.error) {
    console.error(`ci_check: ${result.error}`);
    process.exit(1);
  }
  const out = flag(argv, '--out');
  let outRefused = null;
  if (out && keyPem) {
    // The job runs in a checkout of the pull request, which can commit a link under this name.
    const existing = fs.lstatSync(out, { throwIfNoEntry: false });
    if (existing && !existing.isFile()) outRefused = `${out} already exists and is not a plain file, so the countersignature was not written through it`;
    else fs.writeFileSync(out, JSON.stringify(countersign(result, keyPem), null, 2) + '\n');
  }
  console.log(`ci_check: ticket ${result.ticket} at ${result.head.slice(0, 12)} against ${result.base}: ${result.pass ? 'PASS' : 'FAIL'}`);
  for (const r of result.ran) console.log(`  ran verify.${r.step}: ${r.command} -> ${r.timedOut ? 'timed out' : `exit ${r.exit}`} (${r.ms} ms)`);
  if (result.testsCatchChange) console.log("  the pull request's tests fail without the change and pass with it");
  for (const f of result.failures) console.log(`  - ${f}`);
  if (out && !keyPem) console.log(`  (no ${KEY_PEM_ENV} in this job, so nothing was countersigned)`);
  if (outRefused) console.log(`  - ${outRefused}`);
  process.exitCode = result.pass && !outRefused ? 0 : 2;
}

if (require.main === module) main();
module.exports = { check, countersign, trustedKeys, TRUST_FILE, ATTESTATIONS_DIR };
