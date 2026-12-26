'use strict';
// The QA judge's prompt, filled from the run's records: prompts/qa_agent.md with every
// placeholder as stages/09-adversarial-qa.md says to fill it.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const chain = require('./chain.js');
const { completeness, editedAfterRed } = require('./integrity.js');
const { readConfig, requireChain, requireOpen, runWorktree, caps } = require('./run_core.js');
const { scopeLines, numbered } = require('./scope_rulings.js');

const TEMPLATE = path.join(__dirname, '..', 'prompts', 'qa_agent.md');
// The dispatch hook refuses a prompt holding what it reads as an unfilled placeholder, and a diff can hold one.
const { unfilledPlaceholders } = require(path.join(__dirname, '..', '..', '..', 'hooks', 'dispatch_guard.js'));
const PLACEHOLDER = /\{([A-Z][A-Z0-9_]{2,})\}/g;
const DEFAULT_PROMPT_BUDGET_CHARS = 32000;
const MAX_GIT_OUTPUT = 256 * 1024 * 1024;

// The judge pastes these paths into bash, where a backslash is an escape.
const shown = (p) => path.resolve(p).replace(/\\/g, '/');

function gitText(worktree, args) {
  const res = spawnSync('git', ['-C', worktree, '-c', 'core.quotePath=false', ...args], { encoding: 'utf8', maxBuffer: MAX_GIT_OUTPUT });
  return res.status === 0 ? res.stdout : `(git ${args.join(' ')} failed: ${String(res.stderr || (res.error && res.error.message) || '').trim()})\n`;
}

function diffBlock(worktree, commands, statArgs, budget) {
  const command = (args) => `git -C ${shown(worktree)} ${args.join(' ')}`;
  const parts = commands.map((args) => ({ args, out: gitText(worktree, args) }));
  const status = parts.find((p) => p.args[0] === 'status');
  const dirty = status && status.out.trim() ? '\nThe status is not empty: there is work outside any commit.' : '';
  const full = parts.map((p) => `\`${command(p.args)}\`:\n${p.out.trim() ? p.out : '(nothing)\n'}`).join('\n');
  const refused = unfilledPlaceholders({ prompt: full }).length > 0;
  if (full.length <= budget && !refused) return `${dirty}\n\n${full}`;
  const why = refused ? 'holds text in braces that a dispatch may not carry' : `is ${full.length} characters, more than this prompt carries`;
  return (
    `${dirty}\n\nThe diff ${why}. What changed:\n` +
    `${gitText(worktree, statArgs)}\nRead it yourself:\n${commands.map((args) => `  ${command(args)}`).join('\n')}\n`
  );
}

function diffText({ runDir, worktree, baseSha, scope }, budget) {
  if (scope.scope !== 'DELTA') {
    return diffBlock(worktree, [['diff', `${baseSha}..HEAD`], ['status', '--porcelain'], ['diff', 'HEAD']], ['diff', '--stat', baseSha], budget);
  }
  const verdict = chain.last(runDir, 'verdict');
  const findings = ((verdict && verdict.payload.findings) || []).map((f) => `- [${f.severity}] ${f.anchor} — ${f.text}`);
  return (
    `\n\nThe findings sealed at verdict seq ${scope.priorVerdictSeq}:\n${findings.join('\n') || '- none'}\n` +
    diffBlock(worktree, [['diff', scope.since]], ['diff', '--stat', scope.since], budget)
  );
}

// Several criteria can share the edited file; the judge needs each edit once.
function testEdits(runDir, worktree) {
  const byEdit = new Map();
  for (const e of editedAfterRed(runDir)) {
    const command = `git -C ${shown(worktree)} diff ${e.from} ${e.to} -- ${e.files.join(' ')}`;
    byEdit.set(command, [...(byEdit.get(command) || []), e.id]);
  }
  return [...byEdit].map(([command, ids]) => `\n${ids.join(', ')}'s tests were edited after they were seen to fail; read the edit with \`${command}\`. An expected value moved to match the code, against what the contract asks, is a BLOCK.`).join('');
}

function checkResults(runDir, worktree) {
  const done = completeness(runDir);
  const criteria = done.criteria.map((c) => `${c.id} ${c.result}${c.by ? ` by ${c.by}` : ''}${c.atHead === false ? ' (the tip has moved since)' : ''}`);
  const whole = done.wholeSuite || {};
  const watched = (done.watched || []).length ? `\nThe change touches paths this repo watches: ${done.watched.join(', ')}. No person cleared them; read them as closely as a risk path.` : '';
  return `${criteria.join('; ') || 'no criterion checked'}. Whole suite: test ${whole.test || 'none'}, analyze ${whole.analyze || 'none'}.${testEdits(runDir, worktree)}${watched}`;
}

function conventions(runDir) {
  const stack = readConfig(runDir).stack || 'unknown';
  const map = path.join(runDir, 'codebase-map.md');
  return fs.existsSync(map) ? `${map}, and the ${stack} stack` : `the conventions evident in the surrounding code (stack: ${stack})`;
}

function readingScope(scope) {
  const outside = (scope.outsideScope || []).length ? ` Changed outside every declared slice scope: ${scope.outsideScope.join(', ')}` : '';
  if (scope.scope === 'DELTA') {
    return (
      `a judge ruled at verdict seq ${scope.priorVerdictSeq}; the prior findings and the change since ${scope.since} are below; ` +
      `confirm each finding is resolved and nothing regressed${outside}`
    );
  }
  if (scope.scope === 'FOCUSED') {
    return `read the changed files, these importers of them: ${(scope.consumerFiles || []).join(', ') || 'none'}, and the contract artifacts; skip the wider sweep${outside}`;
  }
  return `sweep as widely as the contract and diff warrant${outside}`;
}

// `scope` is what `ledger.js qascope` printed for this review.
function fillJudgePrompt({ runDir, worktree, scriptsDir, baseSha, scope }) {
  const run = shown(runDir);
  const budget = Number((readConfig(runDir).dispatchPolicy || {}).promptBudgetChars) || DEFAULT_PROMPT_BUDGET_CHARS;
  const values = {
    TICKET: path.basename(path.resolve(runDir)),
    RUN_DIR: run,
    SCRIPTS_DIR: shown(scriptsDir),
    WORKTREE_PATH: shown(worktree),
    BASE_SHA: baseSha,
    DIFF: diffText({ runDir, worktree, baseSha, scope }, budget),
    CHECK_RESULTS: checkResults(runDir, worktree),
    CONVENTIONS: conventions(runDir),
    QA_SCOPE: readingScope(scope),
    SCOPE_LINES: numbered(scopeLines(runDir)) || 'none',
  };
  // One pass, so a brace in the diff is never read as a placeholder of the template.
  return fs.readFileSync(TEMPLATE, 'utf8').replace(PLACEHOLDER, (whole, name) => (name in values ? values[name] : whole));
}

const JUDGE_AGENT = 'ticket-loop:ticket-loop-qa';
const BRIEF_HASH_CHARS = 12;

// Named by the start of its own hash, so the line that names the brief names its content too.
function writeBrief({ runDir, worktree, scriptsDir, baseSha, scope }) {
  const text = fillJudgePrompt({ runDir, worktree, scriptsDir, baseSha, scope });
  const hash = crypto.createHash('sha256').update(text).digest('hex').slice(0, BRIEF_HASH_CHARS);
  const file = path.join(path.resolve(runDir), 'judge', `${hash}.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  const prompt = `Your whole task is the judge brief at ${shown(file)}. Read it in full with the Read tool first, then follow it.`;
  return { file, prompt, dispatch: `subagent_type: ${JUDGE_AGENT}\ndescription: ${scope.label}\nprompt: ${prompt}\n` };
}

function cmdBrief(runDir, worktree) {
  requireChain(runDir);
  requireOpen(runDir, 'brief');
  const wt = worktree || runWorktree(runDir);
  if (!wt) {
    console.error(`ledger brief: no worktree has ticket/${path.basename(path.resolve(runDir))} checked out; pass --worktree <wt>`);
    process.exit(1);
  }
  const res = spawnSync(process.execPath, [path.join(__dirname, 'ledger.js'), 'qascope', runDir, '--worktree', wt], { encoding: 'utf8' });
  if (res.status !== 0) {
    process.stderr.write(res.stderr || 'ledger brief: qascope failed\n');
    process.exit(res.status || 1);
  }
  const scope = JSON.parse(res.stdout);
  const brief = writeBrief({ runDir, worktree: wt, scriptsDir: __dirname, baseSha: caps(runDir).baseSha, scope });
  process.stdout.write(`scope: ${scope.scope} — ${scope.why.join('; ')}\ndispatch ONE judge with exactly this:\n${brief.dispatch}`);
}

module.exports = { fillJudgePrompt, writeBrief, cmdBrief, JUDGE_AGENT };
