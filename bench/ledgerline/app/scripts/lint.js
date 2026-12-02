'use strict';
// The repo's analyzer: strict mode, no stray logging, and the layering rules from
// docs/ARCHITECTURE.md. Exits 1 with one line per finding.
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');

function sourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function findings(file) {
  const rel = path.relative(path.join(SRC, '..'), file).replace(/\\/g, '/');
  const text = fs.readFileSync(file, 'utf8');
  const out = [];
  if (!/^'use strict';/.test(text)) out.push(`${rel}: missing 'use strict' on the first line`);
  text.split(/\r?\n/).forEach((line, i) => {
    if (/\bconsole\.(log|debug|info)\(/.test(line)) out.push(`${rel}:${i + 1}: stray console logging`);
    if (/\bdebugger\b/.test(line)) out.push(`${rel}:${i + 1}: debugger statement`);
    const required = /require\('([^']+)'\)/.exec(line);
    if (!required) return;
    const isDomain = !rel.startsWith('src/api/') && !rel.startsWith('src/security/');
    if (isDomain && /(^|\/)(api|security)(\/|$)/.test(required[1])) out.push(`${rel}:${i + 1}: the domain must not depend on src/api or src/security`);
    if (rel.startsWith('src/security/') && /(^|\/)api(\/|$)/.test(required[1])) out.push(`${rel}:${i + 1}: src/security must not depend on src/api`);
  });
  return out;
}

const problems = sourceFiles(SRC).flatMap(findings);
for (const p of problems) process.stderr.write(`${p}\n`);
if (problems.length) {
  process.stderr.write(`lint: ${problems.length} problem(s)\n`);
  process.exit(1);
}
