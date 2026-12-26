'use strict';
// A contract's "## Out of scope" lines, and the judge's ruling on each. The ledger can require
// that a ruling exists for every line; whether the ruling is right stays the judge's call.
const fs = require('fs');
const path = require('path');

const SCOPE_HEADING = 'Out of scope';
const MIN_RULING_CHARS = 20;
const RULING = /^\s*(?:line\s*)?#?(\d+)[\s.):—–-]+([\s\S]+)$/i;
const SCOPE_HEADINGS = /^##[ \t]*out of scope.*$/gim;

function section(name, text) {
  const parts = String(text).split(/^## /m);
  const hit = parts.find((p) => p.toLowerCase().startsWith(name.toLowerCase()));
  return hit ? hit.slice(name.length) : '';
}

// A wrapped bullet is ONE bullet: the `| run:` and `| covered-by:` tags routinely land on a
// continuation line. Indented non-list text continues the bullet above; unindented text ends
// the list, so a following paragraph is not folded in.
function bullets(text) {
  const out = [];
  let open = false;
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    if (line.startsWith('- ')) {
      out.push(line);
      open = true;
    } else if (!line) {
      continue;
    } else if (!/^\s/.test(raw)) {
      open = false;
    } else if (open) {
      out[out.length - 1] += ` ${line}`;
    }
  }
  return out;
}

function scopeLines(runDir) {
  const contract = path.join(path.resolve(runDir), 'done.approved.md');
  if (!fs.existsSync(contract)) return [];
  return bullets(section(SCOPE_HEADING, fs.readFileSync(contract, 'utf8'))).map((line) => line.replace(/^- /, '').trim());
}

// What a reader sees under the heading and the parser does not read as a line of it. Each is a
// case left out that no verdict would owe a ruling on.
function scopeProblems(text) {
  const src = String(text).replace(/\r\n/g, '\n');
  const problems = [];
  const headings = src.match(SCOPE_HEADINGS) || [];
  for (const h of headings) {
    if (h.trim().toLowerCase() !== `## ${SCOPE_HEADING.toLowerCase()}`) problems.push(`"${h.trim()}": the heading is "## ${SCOPE_HEADING}" and nothing more, once`);
  }
  let open = false;
  for (const raw of section(SCOPE_HEADING, src).split('\n').slice(1)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^- \S/.test(line)) open = true;
    else if (open && /^\s/.test(raw) && !/^(?:[-*+]|\d+[.)])\s/.test(line)) continue;
    else problems.push(`"${line}" under "## ${SCOPE_HEADING}" is not a "- " line of its own; every case left out is one, so the judge rules on each`);
  }
  return problems;
}

const numbered = (lines) => lines.map((text, i) => `${i + 1}. ${text}`).join('\n');

// A BLOCK stops the change whatever was left out, so only a passing verdict owes every ruling.
function scopeRulings(lines, args, passing) {
  const byLine = new Map();
  for (const arg of args) {
    const m = RULING.exec(String(arg));
    const line = m ? Number(m[1]) : 0;
    if (!m || line < 1 || line > lines.length) {
      return { error: `--scope "${arg}" does not start with the number of an out-of-scope line of the frozen contract. Write --scope "<n> - <ruling>", with n from:\n${numbered(lines) || '(the contract has none)'}` };
    }
    if (byLine.has(line)) return { error: `out-of-scope line ${line} is ruled on twice` };
    const ruling = m[2].replace(/\s+/g, ' ').trim();
    if (ruling.replace(/[^\p{L}\p{N}]/gu, '').length < MIN_RULING_CHARS) {
      return { error: `the ruling on out-of-scope line ${line}, "${ruling}", does not say which acceptance criterion it was tested against and why that still holds` };
    }
    byLine.set(line, ruling);
  }
  const owed = lines.map((_, i) => i + 1).filter((n) => !byLine.has(n));
  if (passing && owed.length) {
    return {
      error:
        `the frozen contract leaves ${lines.length} case(s) out of scope and this verdict has no ruling on line(s) ${owed.join(', ')}:\n${numbered(lines)}\n` +
        `  For each, pass --scope "<n> — <which acceptance criterion you tested it against, and why that criterion still holds for every input it covers>". ` +
        `A line that leaves a criterion unmet for some input is a BLOCK, not a ruling.`,
    };
  }
  return { rulings: [...byLine].sort((a, b) => a[0] - b[0]).map(([line, ruling]) => ({ line, text: lines[line - 1], ruling })) };
}

module.exports = { section, bullets, scopeLines, scopeRulings, scopeProblems, numbered, MIN_RULING_CHARS };
