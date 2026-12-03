'use strict';
// The choices the build made that the contract did not: defaults, scope left out, a requirement read one way.
const fs = require('fs');
const path = require('path');
const chain = require('./chain.js');
const { requireChain, requireOpen } = require('./run_core.js');

const DECISIONS_FILE = 'decisions.md';
const DECISION_LINE = /^-?\s*(C\d+|AC#?\d+|none)\s*:\s*(\S.*?)\s*\|\s*why\s*:\s*(\S.*)$/i;
const NONE_LINE = /^-?\s*none\s*$/i;
const PASSING = ['APPROVE', 'APPROVE_WITH_COMMENTS'];

// A decision after the last verdict passed is one no judge read.
function unjudged(runDir) {
  const verdict = chain.last(runDir, 'verdict');
  if (!verdict || !PASSING.includes(verdict.payload.verdict)) return [];
  return chain.ofKind(runDir, 'decision').filter((r) => r.seq > verdict.seq && !r.payload.person);
}

function decisionsPath(runDir) {
  return path.join(path.resolve(runDir), DECISIONS_FILE);
}

function parseDecision(line) {
  const text = String(line || '').trim();
  if (/[\r\n]/.test(text)) return null;
  if (NONE_LINE.test(text)) return { anchor: 'none', decision: null, why: null };
  const m = DECISION_LINE.exec(text);
  return m ? { anchor: m[1], decision: m[2], why: m[3] } : null;
}

// A person's answer is recorded as theirs and may follow a passing verdict: it settles an open
// comment rather than adding a choice the judge did not see.
const MAX_PERSON_CHARS = 80;

function cmdDecision(runDir, line, byPerson) {
  requireChain(runDir);
  requireOpen(runDir, 'decision');
  const parsed = parseDecision(line);
  if (!parsed) {
    console.error(
      'ledger decision: one decision, on one line:\n' +
        '  "C<n>|AC#<n>: <what was chosen> | why: <the reason>"  — a default, a scope cut, a requirement read one way\n' +
        '  "none"  — the slice chose nothing the contract and design did not already fix'
    );
    process.exit(1);
  }
  const person = byPerson === undefined ? null : String(byPerson).trim();
  if (person !== null && (!person || person.length > MAX_PERSON_CHARS || /[\r\n]/.test(person))) {
    console.error(`ledger decision: --by-person names who answered, on one line, at most ${MAX_PERSON_CHARS} characters.`);
    process.exit(1);
  }
  const verdict = chain.last(runDir, 'verdict');
  if (!person && verdict && PASSING.includes(verdict.payload.verdict)) {
    console.error(
      `ledger decision: refusing — the judge already passed this run at seq ${verdict.seq}, so it would never read this decision. ` +
        `A change that needs one needs another judge; a person's answer to an open comment goes in with --by-person "<who>".`
    );
    process.exit(1);
  }
  const file = decisionsPath(runDir);
  const last = chain.ofKind(runDir, 'decision').pop();
  if (last && (!fs.existsSync(file) || chain.sha256File(file) !== last.payload.sha256)) {
    console.error(`ledger decision: ${file} differs from what was last sealed (seq ${last.seq}) — it was edited by hand. Restore it first.`);
    process.exit(1);
  }
  if (!last && fs.existsSync(file)) {
    console.error(`ledger decision: ${file} exists but no decision was ever sealed — it was written by hand. Remove it and record each decision here.`);
    process.exit(1);
  }
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '# Decisions\n';
  const said = parsed.anchor === 'none' ? '- none' : `- ${parsed.anchor}: ${parsed.decision} | why: ${parsed.why}`;
  const entry = person ? `${said} (by ${person})` : said;
  fs.writeFileSync(file, `${current}${current.endsWith('\n') ? '' : '\n'}${entry}\n`);
  chain.append(runDir, 'decision', {
    file: file.replace(/\\/g, '/'),
    line: entry,
    sha256: chain.sha256File(file),
    person,
    reason: `decision appended${last ? ` after seq ${last.seq}` : ''}`,
  });
  console.log(`ledger: decision sealed in ${DECISIONS_FILE} — the judge reads it from disk`);
}

// The verify gate's precondition, and verify's check that the file is still what was sealed.
function decisionProblems(runDir) {
  const last = chain.ofKind(runDir, 'decision').pop();
  const file = decisionsPath(runDir);
  if (!last) return fs.existsSync(file) ? [`TAMPERED: ${DECISIONS_FILE} exists but no decision record sealed it`] : [];
  if (!fs.existsSync(file)) return [`TAMPERED: ${DECISIONS_FILE}, sealed by the decision receipt (seq ${last.seq}), is now missing`];
  if (chain.sha256File(file) !== last.payload.sha256) return [`TAMPERED: ${DECISIONS_FILE} changed after the decision receipt (seq ${last.seq})`];
  return unjudged(runDir).map((r) => `the decision at seq ${r.seq} was recorded after the passing verdict, so no judge read it`);
}

module.exports = { DECISIONS_FILE, parseDecision, cmdDecision, decisionProblems, decisionsPath };
