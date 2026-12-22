'use strict';
// The invariant under test: a closed run exported as a bundle can be checked by someone with no
// secret and no harness — a changed record, a dropped record, an edited attestation and a bundle
// re-signed by another key are each caught, and nothing unfinished or unverifiable is signed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { SCRIPTS_DIR, mkRun, mkTmpDir, rmDir, runScript, settleDispatches, sealSuite, RUNNABLE_CONFIG, freezeRun, judge, writeReport } = require('./helpers.js');
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));
const { canonical, verifyBundle } = require(path.join(SCRIPTS_DIR, 'verify_bundle.js'));

const LEDGER = path.join(SCRIPTS_DIR, 'ledger.js');
const VERIFY = path.join(SCRIPTS_DIR, 'verify_bundle.js');

function keyEnv(dir) {
  return { TICKET_LOOP_SIGNING_KEY: path.join(dir, 'key.pem'), HOME: dir, USERPROFILE: dir };
}
const ledger = (root, args, env) => runScript(LEDGER, args, { cwd: root, env });

// A run driven to close, the only state that is attested.
function closedRun(env) {
  const { root, runDir } = mkRun(RUNNABLE_CONFIG);
  const ok = (args) => {
    const res = ledger(root, args, env);
    assert.strictEqual(res.status, 0, `ledger ${args[0]} failed: ${res.stderr}`);
  };
  ok(['init', runDir, 'base1']);
  const write = (name, body) => {
    const p = path.join(runDir, name);
    fs.writeFileSync(p, body);
    return p;
  };
  const brief = write('ticket-brief.md', '# brief\n');
  ok(['gate', runDir, 'intake', '--evidence', brief]);
  freezeRun(root, runDir);
  ok(['check', runDir, 'C1', 'PASS', '--by', 'command', '--cwd', root]);
  ok(['check', runDir, 'C2', 'PASS', '--by', 'command', '--cwd', root]);
  sealSuite(root, runDir);
  ok(['decision', runDir, 'none']);
  ok(['gate', runDir, 'verify', '--evidence', brief]);
  assert.strictEqual(judge(root, runDir, 'APPROVE').status, 0);
  ok(['gate', runDir, 'qa', '--evidence', brief]);
  const report = writeReport(root, runDir);
  ok(['gate', runDir, 'report', '--evidence', report]);
  settleDispatches(root, runDir);
  return { root, runDir, ok, brief };
}

function exported(t) {
  const keys = mkTmpDir('tl-keys');
  const env = keyEnv(keys);
  const gen = ledger(keys, ['keygen'], env);
  assert.strictEqual(gen.status, 0, gen.stderr);
  const keyId = /key id: (\w+)/.exec(gen.stdout)[1];
  const run = closedRun(env);
  run.ok(['close', run.runDir]);
  const out = path.join(keys, 'bundle.json');
  const res = ledger(run.root, ['export', run.runDir, '--out', out], env);
  assert.strictEqual(res.status, 0, res.stderr);
  t.after(() => {
    rmDir(run.root);
    rmDir(keys);
  });
  return { ...run, env, keys, keyId, out, bundle: JSON.parse(fs.readFileSync(out, 'utf8')) };
}

const check = (file, args = []) => runScript(VERIFY, [file, ...args], {});

test('a closed run exports a bundle that verifies with no secret, trusted by its key id', (t) => {
  const { out, keyId, bundle } = exported(t);
  assert.strictEqual(bundle.attestation.verdict, 'APPROVE');
  assert.strictEqual(bundle.attestation.records, bundle.records.length);
  assert.strictEqual(bundle.attestation.integrity.intact, true);
  assert.strictEqual(bundle.attestation.completeness.passed, true, 'the attestation says whether the run passed');
  const plain = check(out);
  assert.strictEqual(plain.status, 0, plain.stdout);
  assert.strictEqual(JSON.parse(plain.stdout).valid, true);
  const trusted = check(out, ['--trust', keyId]);
  assert.strictEqual(trusted.status, 0, trusted.stdout);
  assert.strictEqual(JSON.parse(trusted.stdout).trusted, true);
  const stranger = check(out, ['--trust', 'f'.repeat(32)]);
  assert.strictEqual(stranger.status, 3, 'valid but signed by a key nobody named');
});

test('asking for trust and naming no key trusts nobody', (t) => {
  const { out, keys } = exported(t);
  const empty = path.join(keys, 'trust-empty.txt');
  fs.writeFileSync(empty, '# no keys reviewed yet\n\n');
  const none = check(out, ['--trust-file', empty]);
  assert.strictEqual(none.status, 3, none.stdout);
  assert.strictEqual(JSON.parse(none.stdout).trustRequired, true);
  assert.strictEqual(check(out, ['--trust']).status, 3, 'a --trust with no value is still a request for trust');
  const missing = check(out, ['--trust-file', path.join(keys, 'no-such-file.txt')]);
  assert.strictEqual(missing.status, 1);
  assert.match(missing.stderr, /trust file could not be read/);
});

test('each tampering an auditor must catch is caught', (t) => {
  const { bundle } = exported(t);
  const clone = () => JSON.parse(JSON.stringify(bundle));
  const cases = {
    'a record payload changed': (b) => { b.records[2].payload.stage = 'qa'; },
    'the last record dropped': (b) => { b.records.pop(); },
    'a record inserted': (b) => { b.records.splice(3, 0, { ...b.records[3] }); },
    'the attestation verdict edited': (b) => { b.attestation.verdict = 'BLOCK'; },
    'the attestation integrity edited': (b) => { b.attestation.integrity = { intact: true, problems: [] }; b.attestation.dispatches = 0; },
  };
  for (const [what, mutate] of Object.entries(cases)) {
    const b = clone();
    mutate(b);
    assert.strictEqual(verifyBundle(b).valid, false, `${what} must not verify`);
  }
});

// Each inconsistency is signed properly, so the signature check cannot be what catches it.
test('a properly signed bundle whose parts disagree is invalid, each for its own reason', (t) => {
  const { bundle } = exported(t);
  const crypto = require('node:crypto');
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  const keyId = require(path.join(SCRIPTS_DIR, 'attest.js')).keyIdOf(pem);
  const signed = (change) => {
    const attestation = { ...bundle.attestation, keyId, ...change };
    return { ...bundle, attestation, publicKey: pem, signature: crypto.sign(null, Buffer.from(canonical(attestation)), privateKey).toString('base64') };
  };
  assert.deepStrictEqual(verifyBundle(signed({})).problems, [], 'the unchanged re-signed bundle is consistent');
  const cases = [
    [{ keyId: 'f'.repeat(32) }, /the attestation names key f+ but the bundle carries key/],
    [{ lastSeal: 'not-the-last-seal' }, /the last record is not the one the attestation names/],
    [{ verdict: 'BLOCK' }, /states verdict BLOCK but the records end on APPROVE/],
    [{ records: bundle.records.length + 1 }, /the attestation signed \d+/],
  ];
  for (const [change, why] of cases) {
    const { valid, problems } = verifyBundle(signed(change));
    assert.strictEqual(valid, false, JSON.stringify(change));
    assert.strictEqual(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], why);
  }
});

test('a bundle re-signed with another key verifies only as untrusted', (t) => {
  const { bundle, keyId } = exported(t);
  const crypto = require('node:crypto');
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const forged = JSON.parse(JSON.stringify(bundle));
  forged.attestation.verdict = 'APPROVE';
  forged.publicKey = publicKey.export({ type: 'spki', format: 'pem' });
  forged.attestation.keyId = require(path.join(SCRIPTS_DIR, 'attest.js')).keyIdOf(forged.publicKey);
  forged.signature = crypto.sign(null, Buffer.from(canonical(forged.attestation)), privateKey).toString('base64');
  const r = verifyBundle(forged, [keyId]);
  assert.strictEqual(r.valid, true, 'internally consistent');
  assert.strictEqual(r.trusted, false, 'but not signed by the key the verifier trusts');
});

test('export refuses an open run, a run without a key, and a chain that does not verify', (t) => {
  const keys = mkTmpDir('tl-keys');
  const env = keyEnv(keys);
  const run = closedRun(env);
  t.after(() => {
    rmDir(run.root);
    rmDir(keys);
  });
  const out = path.join(keys, 'b.json');
  const open = ledger(run.root, ['export', run.runDir, '--out', out], env);
  assert.strictEqual(open.status, 3, open.stderr);
  assert.ok(open.stderr.includes('not closed'));
  run.ok(['close', run.runDir]);
  const noKey = ledger(run.root, ['export', run.runDir, '--out', out], env);
  assert.strictEqual(noKey.status, 1);
  assert.ok(noKey.stderr.includes('keygen'), noKey.stderr);
  assert.strictEqual(ledger(keys, ['keygen'], env).status, 0);
  const file = chain.chainPath(run.runDir);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"base1"', '"base2"'));
  const broken = ledger(run.root, ['export', run.runDir, '--out', out], env);
  assert.strictEqual(broken.status, 4, broken.stderr);
  assert.ok(!fs.existsSync(out), 'nothing is signed over a chain that does not verify');
});

// Seals and links can all verify over evidence that changed after it was sealed; signing that
// run would attest the changed file as if it were the one the receipts covered.
test('export refuses a run whose sealed evidence was tampered with', (t) => {
  const keys = mkTmpDir('tl-keys');
  const env = keyEnv(keys);
  const run = closedRun(env);
  t.after(() => {
    rmDir(run.root);
    rmDir(keys);
  });
  run.ok(['close', run.runDir]);
  assert.strictEqual(ledger(keys, ['keygen'], env).status, 0);
  fs.writeFileSync(run.brief, '# brief\nquietly narrowed\n');
  const out = path.join(keys, 'b.json');
  const res = ledger(run.root, ['export', run.runDir, '--out', out], env);
  assert.strictEqual(res.status, 4, res.stderr);
  assert.match(res.stderr, /TAMPERED/);
  assert.ok(!fs.existsSync(out), 'nothing is signed over a tampered run');
});

test('keygen never replaces an existing key', () => {
  const keys = mkTmpDir('tl-keys');
  try {
    const env = keyEnv(keys);
    assert.strictEqual(ledger(keys, ['keygen'], env).status, 0);
    const before = fs.readFileSync(env.TICKET_LOOP_SIGNING_KEY, 'utf8');
    const again = ledger(keys, ['keygen'], env);
    assert.strictEqual(again.status, 1);
    assert.strictEqual(fs.readFileSync(env.TICKET_LOOP_SIGNING_KEY, 'utf8'), before);
  } finally {
    rmDir(keys);
  }
});

// An auditor copies one file; it must not need the harness beside it.
test('the verifier is one self-contained file that canonicalises exactly as the chain does', () => {
  const src = fs.readFileSync(VERIFY, 'utf8');
  const requires = [...src.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
  assert.deepStrictEqual([...new Set(requires)].sort(), ['crypto', 'fs']);
  for (const v of [null, 1, 'a', [3, { b: 1, a: [null, 'x'] }], { z: { y: 2, x: [1] }, a: true }]) {
    assert.strictEqual(canonical(v), chain.canonical(v));
  }
});
