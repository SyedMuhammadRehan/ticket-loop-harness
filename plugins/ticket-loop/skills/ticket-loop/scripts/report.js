#!/usr/bin/env node
// Write a run's report.md from its sealed records. The verify and cost output go in as
// the ledger printed them, so the report cannot say more than the chain does.
//
// usage: report.js <runDir> --worktree <wt> --summary "<two lines on what changed>"
//          [--toolchain "<line>"] [--gap "<not verified, or left open>"]... [--action "<left for the person>"]...
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const chain = require('./chain.js');
const { scopeLines } = require('./scope_rulings.js');
const papercuts = require('./papercuts.js');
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
  const said = { 'test-changed': (id) => `${id}'s test changed after its red run`, 'no-code-change': (id) => `${id} passed with only tests changed after its red run` };
  if (done.requireTestFirst) said.missing = (id) => `${id} has no red run before its pass`;
  const unproven = (done.criteria || []).filter((c) => c.result === 'PASS' && said[c.testFirst]);
  const reason = (c) => (c.passesOnBase && c.testFirst === 'missing' ? `${c.id}'s test passes without the change, so it does not catch it` : `${said[c.testFirst](c.id)}${c.passesOnBase ? ' and passes without the change' : ''}`);
  if (unproven.length) return unproven.map(reason).join('; ');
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
    if (c.testEdited) gaps.push(`${c.id}'s test was edited after it was seen to fail, then proven again by running it; read that edit`);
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

// A section the run has nothing for is left out.
function section(title, body) {
  const text = (Array.isArray(body) ? body.join('\n') : String(body || '')).trim();
  return text ? [`## ${title}`, '', text, ''] : [];
}

// The behaviour a criterion asks for, without its id and command, as one table cell.
function cellOf(text) {
  return String(text || '').replace(/^- \[.\]\s*C\d+\s*(\([a-z]+\))?\s*:?\s*/i, '').split(/\s\|\s*run:/)[0].replace(/\|/g, '\\|').trim();
}

// What backs a criterion's last result: the command that ran, its note, the files it sealed.
function evidenceOf(check) {
  if (!check) return '—';
  const ran = check.command ? `\`${check.command}\` exited ${check.exitCode}` : null;
  const files = (check.evidence || []).map((e) => e.file);
  return [ran, check.note, ...files].filter(Boolean).join('; ').replace(/\s+/g, ' ').replace(/\|/g, '\\|') || '—';
}

// Criteria with any result but PASS, oldest result first.
function checkHistory(checks) {
  const byId = new Map();
  for (const c of checks) byId.set(c.id, [...(byId.get(c.id) || []), c.result]);
  return [...byId].filter(([, results]) => results.some((r) => r !== 'PASS')).map(([id, results]) => `- ${id}: ${results.join(' → ')}`);
}

// What the contract left out, with the last judge's ruling on each line.
function scopeRulingsOf(records, lines) {
  const last = records.filter((r) => r.kind === 'verdict').pop();
  const ruled = new Map(((last && last.payload.scope) || []).map((s) => [s.line, s.ruling]));
  return lines.map((text, i) => `- ${text}\n  - judge: ${ruled.get(i + 1) || 'no ruling; the last verdict did not pass, or there is none'}`);
}

function judgeRounds(records) {
  const scopes = records.filter((r) => r.kind === 'scope');
  return records.filter((r) => r.kind === 'verdict').map((v) => {
    const scope = scopes.filter((s) => s.seq < v.seq).pop();
    const outside = (scope && scope.payload.outsideScope) || [];
    return `- seq ${v.seq}, ${scope ? scope.payload.scope : 'scope not recorded'}: ${v.payload.verdict}${outside.length ? `; changed outside every declared slice: ${outside.join(', ')}` : ''}`;
  });
}

// The parts of approach.md that say what was chosen and what changed since.
function designOf(approach) {
  return String(approach || '').split(/^(?=## )/m).filter((part) => /^## (Chosen|Revisions)\b/.test(part)).map((part) => part.replace(/^## /, '### ').trim()).join('\n\n');
}

function tokensLine(costText) {
  try {
    const { main, agents } = JSON.parse(costText).sessionLogs;
    return `Tokens: ${main.total} main session (${main.calls} calls, ${main.contextAvg} context per call) + ${agents.total} agents`;
  } catch {
    return 'Tokens: not measured';
  }
}

function buildReport({ ticket, branch, worktree, duration, profile, verify, verifyText, costText, criteria = [], skips = [], assumptions, decisions, summary, records = [], approach, cuts = [], screenshots = [], toolchain, openGaps = [], actions = [], leftOut = [] }) {
  const done = verify.completeness || null;
  const counters = verify.counters || {};
  const verdict = counters.verdict || null;
  const facts = new Map(criteria.map((c) => [c.id, c]));
  const lastCheck = new Map(records.filter((r) => r.kind === 'check').map((r) => [r.payload.id, r.payload]));
  const added = new Set(records.filter((r) => r.kind === 'addition').map((r) => r.payload.id));
  const rows = ((done && done.criteria) || []).map(
    (c) => `| ${c.id}${added.has(c.id) ? ' (added after the freeze)' : ''} | ${cellOf((facts.get(c.id) || {}).text)} | ${(facts.get(c.id) || {}).kind || '?'} | ${c.result} | ${c.by || '—'} | ${c.atHead === true ? 'yes' : c.atHead === false ? 'no' : 'n/a'} | ${evidenceOf(lastCheck.get(c.id))} |`
  );
  const findings = (counters.findings || []).map((f) => `- [${f.severity}] ${f.anchor} — ${f.text}${f.origin ? ` (${f.origin})` : ''}`);
  const gaps = done ? knownGaps({ done, criteria, skips }) : ['the record could not be read, so nothing is shown as verified'];
  const revisions = (verify.revisions || []).map((r) => `- ${r.file} — ${r.reason}`);
  const rounds = judgeRounds(records);
  const verifyCommands = (profile.verify || {});
  const lines = [
    `# Ticket Loop Report — ${ticket}`,
    '',
    `Status: ${done && done.passed ? 'COMPLETE' : `INCOMPLETE — ${whyIncomplete(done, verdict)}`}`,
    `Branch: ${branch} (worktree ${worktree}) — merge and push are manual`,
    `Duration: ${duration} | Dispatches: ${counters.dispatches ?? '?'}/${counters.maxDispatches ?? '?'} | Re-plans: ${counters.replans ?? '?'}/${counters.maxReplans ?? '?'}`,
    `Profile: stack=${profile.stack}, ticketSource=${profile.ticketSource}, designSource=${profile.designSource}`,
    `Verify commands: analyze=\`${verifyCommands.analyze || 'none'}\` test=\`${verifyCommands.test || 'none'}\``,
    ...(toolchain ? [`Toolchain: ${toolchain}`] : []),
    ...(done && done.quick ? ['Path: quick'] : []),
    ...(records.some((r) => r.kind === 'init' && r.payload.hookAnswered === false) ? ['Hooks: none answered when this run started, so its gates were not enforced in that session'] : []),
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
    ...(((done && done.watched) || []).length ? [`Watched paths changed, with no clearance asked: ${done.watched.join(', ')}`] : []),
    `Stage receipts: ${(counters.gates || []).join(', ') || 'none'}`,
    ...(verify.restartedFrom ? [`Restarted from: ${verify.restartedFrom.retired}`] : []),
    '',
    ...section('Revisions', revisions),
    '## Criteria evidence',
    '',
    '| # | criterion | kind | result | method | at the tip | evidence |',
    '|---|---|---|---|---|---|---|',
    ...rows,
    '',
    ...section('Screenshots', screenshots.map((f) => `- ${f}`)),
    ...section('Check history', checkHistory(records.filter((r) => r.kind === 'check').map((r) => r.payload))),
    '## QA verdict',
    '',
    `Verdict: ${verdict ? verdict.replace(/_/g, ' ') : 'none'}`,
    ...(findings.length ? findings : ['- no findings']),
    '',
    ...section('Left out of scope, and the judge\'s ruling on each', scopeRulingsOf(records, leftOut)),
    ...section('QA rounds', rounds),
    ...section('Design', designOf(approach)),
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
    ...(gaps.length + openGaps.length ? [...gaps, ...openGaps].map((g) => `- ${g}`) : ['- none']),
    '',
    ...section('Papercuts', cuts.map((c) => `- ${c.title}: ${c.happened || 'what happened is not recorded'} → ${c.fix || 'no fix named'}`)),
    '## Cost',
    '',
    tokensLine(costText),
    '',
    fenced(costText),
    '## Manual actions',
    '',
    profile.commits === false
      ? '- Apply the patch, review it and commit it; the loop committed nothing'
      : '- Review the branch and merge it; the loop never merges',
    ...actions.map((a) => `- ${a}`),
    '',
  ];
  return lines.join('\n');
}

// A report written before one of these shows results the run has moved past.
const REPORTED_KINDS = ['check', 'suite', 'verdict', 'addition', 'decision', 'revise'];

// The first kind of record made since the report that it does not show, or undefined.
function recordedSince(runDir, written) {
  const explained = chain.ofKind(runDir, 'gate').filter((r) => r.payload.stage === 'explain').pop();
  return [...REPORTED_KINDS.map((kind) => chain.last(runDir, kind)), explained].find((r) => r && r.seq > written.seq);
}

function isStale(runDir) {
  const written = chain.last(runDir, 'report');
  return Boolean(written && recordedSince(runDir, written));
}

// Why report.md is not the one report.js wrote from the records as they stand, or null.
function reportProblem(runDir) {
  const written = chain.last(runDir, 'report');
  if (!written) return 'report.js did not write this report.md, so nothing ties it to the record';
  if (written.payload.sha256 !== chain.sha256File(path.join(runDir, 'report.md'))) return 'report.md was edited after report.js wrote it; what the records cannot say goes in with --summary, --gap and --action';
  const later = recordedSince(runDir, written);
  return later ? `a ${later.payload.stage ? `${later.payload.stage} gate` : later.kind} was recorded at seq ${later.seq}, after the report was written at seq ${written.seq}; run report.js again` : null;
}

function filesIn(dir) {
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort().map((f) => path.join(dir, f).replace(/\\/g, '/')) : [];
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
  const valuesOf = (flag) => argv.flatMap((a, i) => (a === flag && argv[i + 1] !== undefined ? [argv[i + 1]] : []));
  const valueOf = (flag) => valuesOf(flag)[0];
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
  const gated = chain.ofKind(runDir, 'gate').some((r) => r.payload.stage === 'report');
  if (chain.last(runDir, 'close') || (gated && !isStale(runDir))) refuse(`${out} is already gated and nothing was recorded since; a gated report is not rewritten`);

  const root = repoRootOf(runDir);
  const ledger = (args) => spawnSync(process.execPath, [LEDGER, ...args], { cwd: root, encoding: 'utf8', maxBuffer: MAX_CHILD_OUTPUT });
  const verified = ledger(['verify', runDir]);
  if (![0, VERIFY_TAMPERED].includes(verified.status)) refuse(`ledger.js verify failed:\n${verified.stderr}`);
  const cost = ledger(['cost', runDir, '--worktree', worktree]);
  const records = chain.records(runDir);
  const notes = new Map(chain.ofKind(runDir, 'check').map((r) => [r.payload.id, r.payload.note]));
  const text = buildReport({
    ticket: path.basename(path.resolve(runDir)),
    leftOut: scopeLines(runDir),
    branch: `ticket/${path.basename(path.resolve(runDir))}`,
    worktree: path.resolve(worktree),
    duration: records.length ? `${Math.max(1, Math.round((Date.now() - Date.parse(records[0].at)) / MS_PER_MINUTE))} min` : 'unknown',
    profile: readConfig(runDir),
    verify: JSON.parse(verified.stdout),
    verifyText: verified.stdout,
    costText: cost.status === 0 ? cost.stdout : `ledger.js cost failed:\n${cost.stderr}`,
    criteria: frozenCriteria(runDir).map((c) => ({ id: c.id, kind: c.kind, text: c.text, note: notes.get(c.id) || null })),
    skips: chain.ofKind(runDir, 'skip').map((r) => r.payload),
    assumptions: readOr(path.join(runDir, 'assumptions.md'), ''),
    decisions: readOr(path.join(runDir, 'decisions.md'), ''),
    summary,
    records,
    approach: readOr(path.join(runDir, 'approach.md'), ''),
    cuts: papercuts.readRun(runDir).entries,
    screenshots: filesIn(path.join(runDir, 'screenshots')),
    toolchain: valueOf('--toolchain'),
    openGaps: valuesOf('--gap'),
    actions: valuesOf('--action'),
  });
  fs.writeFileSync(out, text);
  chain.append(runDir, 'report', { file: out.replace(/\\/g, '/'), sha256: chain.sha256File(out), reason: 'report.js wrote it again from later records' });
  const said = (name) => (new RegExp(`^${name}: .*`, 'm').exec(text) || [''])[0];
  const gaps = text.slice(text.indexOf('## Known gaps')).split(/\n(?=## )/)[0].replace('## Known gaps', 'Known gaps:').replace(/\n\n/g, '\n').trim();
  console.log(`report: ${out}\n${said('Status')}\n${said('Integrity')}\n${gaps}`);
}

if (require.main === module) main();
module.exports = { buildReport, reportProblem, isStale };
