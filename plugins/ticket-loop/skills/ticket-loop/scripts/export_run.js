'use strict';
// The ledger.js keygen and export commands.
const fs = require('fs');
const path = require('path');
const chain = require('./chain.js');
const attest = require('./attest.js');
const { digestOf, FORMAT: ATTESTATION_FORMAT } = require('./verify_bundle.js');
const { closedPath, gitLines } = require('./run_core.js');
const { counters } = require('./budget.js');
const { integrityReport, completeness } = require('./integrity.js');

function cmdKeygen() {
  const made = attest.keygen();
  if (made.error) {
    console.error(`ledger keygen: ${made.error}`);
    process.exit(1);
  }
  console.log(`ledger: signing key written to ${made.priv}\n  public key: ${made.pub}\n  key id: ${made.keyId}`);
  console.log('  Give the key id to whoever verifies your bundles; keep the private key off shared machines.');
}

function pluginVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', '.claude-plugin', 'plugin.json'), 'utf8')).version || null;
  } catch {
    return null;
  }
}

// A closed run, signed. The HMAC seals prove the record to this machine; the signature proves
// the same records to anyone holding the public key, from the moment of export.
function cmdExport(runDir, out, worktree) {
  if (!out) {
    console.error('ledger export: --out <file> is required');
    process.exit(1);
  }
  if (!chain.exists(runDir)) {
    console.error(`ledger export: no receipt chain for ${runDir}`);
    process.exit(1);
  }
  let marker;
  try {
    marker = JSON.parse(fs.readFileSync(closedPath(runDir), 'utf8'));
  } catch {
    console.error(`ledger export: ${runDir} is not closed — only a finished run is attested. Close it first.`);
    process.exit(3);
  }
  const v = chain.verify(runDir);
  if (!v.ok) {
    console.error(`ledger export: the chain does not verify, so there is nothing trustworthy to sign:\n- ${v.problems.join('\n- ')}`);
    process.exit(4);
  }
  const signer = attest.loadSigner();
  if (signer.error) {
    console.error(`ledger export: ${signer.error}`);
    process.exit(1);
  }
  // Seals and links verifying is not enough: a run whose evidence changed after it was sealed
  // would be signed as it now stands, and the signature would launder the change.
  const integrity = integrityReport(runDir);
  if (!integrity.intact) {
    console.error(`ledger export: the run's integrity check is not intact, so nothing is signed:\n- ${integrity.problems.join('\n- ')}`);
    process.exit(4);
  }
  const c = counters(runDir);
  const ticket = path.basename(path.resolve(runDir));
  const headLines = gitLines(worktree || '.', ['rev-parse', '--verify', '--quiet', `ticket/${ticket}`]);
  const reportFile = path.join(runDir, 'report.md');
  const records = v.records;
  const attestation = {
    format: ATTESTATION_FORMAT,
    ticket,
    pluginVersion: pluginVersion(),
    baseSha: c.baseSha,
    headSha: headLines && headLines[0] ? headLines[0].trim() : null,
    closedAt: marker.closedAt || null,
    records: records.length,
    chainDigest: digestOf(records),
    lastSeal: records.length ? records[records.length - 1].hmac : null,
    report: fs.existsSync(reportFile) ? { file: 'report.md', sha256: chain.sha256File(reportFile) } : null,
    verdict: c.verdict,
    dispatches: c.dispatches,
    dispatchesDied: c.dispatchesDied,
    integrity: { intact: integrity.intact, problems: integrity.problems },
    completeness: integrity.completeness,
    signedAt: new Date().toISOString(),
    keyId: signer.keyId,
  };
  const bundle = {
    attestation,
    signature: attest.sign(signer.privateKey, chain.canonical(attestation)),
    publicKey: signer.publicKey,
    records,
  };
  fs.writeFileSync(out, JSON.stringify(bundle, null, 2) + '\n');
  console.log(
    `ledger: ${ticket} exported to ${out} — ${records.length} record(s), verdict ${c.verdict || 'none'}, integrity intact, ` +
      `${integrity.completeness.passed ? 'passed' : 'did not pass'}, signed by key ${signer.keyId}`
  );
}

module.exports = {
  cmdKeygen,
  pluginVersion,
  cmdExport,
};
