#!/usr/bin/env node
// Write a run's report.md from its sealed records, in the template's short form. The verify and
// cost output go in as the ledger printed them, so the report cannot say more than the chain does.
//
// usage: report.js <runDir> --worktree <wt> --summary "<two lines on what changed>"
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const chain = require('./chain.js');
const { readConfig, repoRootOf, frozenCriteria } = require('./run_core.js');

const LEDGER = path.join(__dirname, 'ledger.js');
const MAX_CHILD_OUTPUT = 64 * 1024 * 1024;
const VERIFY_TAMPERED = 4;
const MS_PER_MINUTE = 60000;
const SUITE_PARTS = ['test', 'analyze'];

function fenced(text) {
  return `\`\`\`\n${text}${text.endsWith('\n') ? '' : '\n'}\`\`\`\n`;
}

function whyIncomplete(done, verdict) {
  if (!done) return 'the record could not be read';
  if (!verdict) return 'no judge has ruled';
  const unproven = (done.criteria || []).filter((c) => ['test-changed', 'no-code-change'].includes(c.testFirst));
  if (unproven.length) {
    return unproven.map((c) => (c.testFirst === 'test-changed' ? `${c.id}'s test changed after its red run` : `${c.id} passed with only tests changed after its red run`)).join('; ');
  }
  const failing = (done.criteria || []).filter((c) => c.result !== 'PASS' || c.atHead === false || c.evidence === 0).map((c) => c.id);
  if (failing.length) return `not passed at the tip: ${failing.join(', ')}`;
  const suite = SUITE_PARTS.filter((part) => !['clean', 'none'].includes((done.wholeSuite || {})[part]));
  if ((done.wholeSuite || {}).required && suite.length) return `whole suite ${suite.map((p) => `${p} ${done.wholeSuite[p]}`).join(', ')}`;
  if ((done.explain || {}).ok === false) return `the ${done.explain.required} walkthrough is not gated or is stale`;
  return `the verdict is ${verdict}, and ledger.js verify does not call the run passed`;
}

function knownGaps({ done, criteria, skips }) {
  const gaps = [];
  const facts = new Map(criteria.map((c) => [c.id, c]));
  for (const c of done.criteria || []) {
    const fact = facts.get(c.id) || {};
    const named = `${c.id}${fact.kind ? ` (${fact.kind})` : ''}`;
    if (c.result === 'SKIPPED') gaps.push(`${named} SKIPPED${c.by ? ` by ${c.by}` : ''}: ${fact.note || 'no reason recorded'}`);
    else if (c.result !== 'PASS') gaps.push(`${named} ${c.result}`);
    else if (c.atHead === false) gaps.push(`${named} passed on files the tip has moved past`);
    else if (c.evidence === 0) gaps.push(`${named} passed with none of the evidence its contract names sealed`);
  }
  const whole = done.wholeSuite || {};
  if (whole.required === false) gaps.push('whole suite: the profile does not hold the run to it');
  for (const part of SUITE_PARTS) {
    if (whole[part] && whole[part] !== 'clean') gaps.push(`whole suite, ${part}: ${whole[part]}${whole[part] === 'none' ? ' — the profile names no command for it' : ''}`);
  }
  for (const s of skips) gaps.push(`stage ${s.stage} skipped: ${s.reason}`);
  if (done.quickEnded) gaps.push(`started quick, escalated: ${done.quickEnded}`);
  return gaps;
}

function walkthroughLine(done) {
  const w = done && done.explain;
  if (!w || !w.required) return 'not asked for';
  return w.ok ? `${w.file} (${w.required}, check passed)` : `${w.file || 'not written'} (${w.required}, NOT passed: ${(w.problems || []).join('; ')})`;
}

function buildReport({ ticket, branch, worktree, duration, profile, verify, verifyText, costText, criteria = [], skips = [], assumptions, decisions, summary }) {
  const done = verify.completeness || null;
  const counters = verify.counters || {};
  const verdict = counters.verdict || null;
  const facts = new Map(criteria.map((c) => [c.id, c]));
  const rows = ((done && done.criteria) || []).map(
    (c) => `| ${c.id} | ${(facts.get(c.id) || {}).kind || '?'} | ${c.result} | ${c.by || '—'} | ${c.atHead === true ? 'yes' : c.atHead === false ? 'no' : 'n/a'} |`
  );
  const findings = (counters.findings || []).map((f) => `- [${f.severity}] ${f.anchor} — ${f.text}${f.origin ? ` (${f.origin})` : ''}`);
  const gaps = done ? knownGaps({ done, criteria, skips }) : ['the record could not be read, so nothing is shown as verified'];
  const verifyCommands = (profile.verify || {});
  const lines = [
    `# Ticket Loop Report — ${ticket}`,
    '',
    `Status: ${done && done.passed ? 'COMPLETE' : `INCOMPLETE — ${whyIncomplete(done, verdict)}`}`,
    `Branch: ${branch} (worktree ${worktree}) — merge and push are manual`,
    `Duration: ${duration} | Dispatches: ${counters.dispatches ?? '?'}/${counters.maxDispatches ?? '?'} | Re-plans: ${counters.replans ?? '?'}/${counters.maxReplans ?? '?'}`,
    `Profile: stack=${profile.stack}, ticketSource=${profile.ticketSource}, designSource=${profile.designSource}`,
    `Verify commands: analyze=\`${verifyCommands.analyze || 'none'}\` test=\`${verifyCommands.test || 'none'}\``,
    ...(done && done.quick ? ['Path: quick'] : []),
    `Walkthrough: ${walkthroughLine(done)}`,
    '',
    '## Summary',
    '',
    String(summary || '').trim(),
    '',
    '## Integrity',
    '',
    fenced(verifyText),
    `Integrity: ${verify.intact ? 'INTACT' : `TAMPERED — ${(verify.problems || []).join('; ')}`}`,
    `Stage receipts: ${(counters.gates || []).join(', ') || 'none'}`,
    '',
    '## Criteria evidence',
    '',
    '| # | kind | result | method | at the tip |',
    '|---|---|---|---|---|',
    ...rows,
    '',
    '## QA verdict',
    '',
    `Verdict: ${verdict ? verdict.replace(/_/g, ' ') : 'none'}`,
    ...(findings.length ? findings : ['- no findings']),
    '',
    '## Decisions',
    '',
    (decisions || '').trim() || '- none recorded',
    '',
    '## Assumptions',
    '',
    (assumptions || '').trim() || '- none recorded',
    '',
    '## Known gaps',
    '',
    ...(gaps.length ? gaps.map((g) => `- ${g}`) : ['- none']),
    '',
    '## Cost',
    '',
    fenced(costText),
    '## Manual actions',
    '',
    profile.commits === false
      ? '- Apply the patch, review it and commit it; the loop committed nothing'
      : '- Review the branch and merge it; the loop never merges',
    '',
  ];
  return lines.join('\n');
}

function readOr(file, fallback) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }
}

function main() {
  const argv = process.argv.slice(2);
  const valueOf = (flag) => (argv.indexOf(flag) >= 0 ? argv[argv.indexOf(flag) + 1] : undefined);
  const worktree = valueOf('--worktree');
  const summary = valueOf('--summary');
  const runDir = argv[0];
  const refuse = (why) => {
    console.error(`report: ${why}\nusage: report.js <runDir> --worktree <wt> --summary "<what changed>"`);
    process.exit(1);
  };
  if (!runDir || runDir.startsWith('--') || !chain.exists(runDir)) refuse('needs the run dir of a run with a chain');
  if (!worktree || !summary || !summary.trim()) refuse('needs --worktree and --summary');
  const out = path.join(runDir, 'report.md');
  // The report gate seals this file's hash.
  if (chain.ofKind(runDir, 'gate').some((r) => r.payload.stage === 'report')) refuse(`${out} is already gated; a gated report is not rewritten`);

  const root = repoRootOf(runDir);
  const ledger = (args) => spawnSync(process.execPath, [LEDGER, ...args], { cwd: root, encoding: 'utf8', maxBuffer: MAX_CHILD_OUTPUT });
  const verified = ledger(['verify', runDir]);
  if (![0, VERIFY_TAMPERED].includes(verified.status)) refuse(`ledger.js verify failed:\n${verified.stderr}`);
  const cost = ledger(['cost', runDir, '--worktree', worktree]);
  const records = chain.records(runDir);
  const notes = new Map(chain.ofKind(runDir, 'check').map((r) => [r.payload.id, r.payload.note]));
  const text = buildReport({
    ticket: path.basename(path.resolve(runDir)),
    branch: `ticket/${path.basename(path.resolve(runDir))}`,
    worktree: path.resolve(worktree),
    duration: records.length ? `${Math.max(1, Math.round((Date.now() - Date.parse(records[0].at)) / MS_PER_MINUTE))} min` : 'unknown',
    profile: readConfig(runDir),
    verify: JSON.parse(verified.stdout),
    verifyText: verified.stdout,
    costText: cost.status === 0 ? cost.stdout : `ledger.js cost failed:\n${cost.stderr}`,
    criteria: frozenCriteria(runDir).map((c) => ({ id: c.id, kind: c.kind, note: notes.get(c.id) || null })),
    skips: chain.ofKind(runDir, 'skip').map((r) => r.payload),
    assumptions: readOr(path.join(runDir, 'assumptions.md'), ''),
    decisions: readOr(path.join(runDir, 'decisions.md'), ''),
    summary,
  });
  fs.writeFileSync(out, text);
  console.log(`report: ${out}`);
}

if (require.main === module) main();
module.exports = { buildReport };
