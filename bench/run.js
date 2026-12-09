#!/usr/bin/env node
// Runs one bench ticket in a fresh copy of Depot as a headless Claude Code session, with the
// ticket loop or without it, then scores the result. The judge arm builds nothing: it commits
// work whose quality is known and records what the one-pass judge says of it.
//
// usage: node bench/run.js <ticket> --arm loop|plain --out <dir> [--suite <name>] [--model <m>] [--budget <usd>]
//        node bench/run.js <ticket> --arm judge --work wrong|right --out <dir> [--model <m>] [--budget <usd>]
//        add --judge-effort low|medium|high|xhigh|max to a judge run to try the judge at another effort
//        node bench/run.js <ticket> --arm judge --of <copy a run left> --out <dir> [--suite <name>] [--model <m>] [--budget <usd>]
//
// Every arm gets the same model, tools, permissions and cost cap, and none reads the user's own
// settings, plugins or hooks.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const lib = require('./lib.js');
const { score } = require('./score.js');
const { assessmentOf, judged, mustFixCount } = require('./judge.js');

const PLUGIN_DIR = path.join(lib.BENCH, '..', 'plugins', 'ticket-loop');
const TRUST = path.join(PLUGIN_DIR, 'skills', 'ticket-loop', 'scripts', 'trust.js');
const DEFAULT_MODEL = 'opus';
const DEFAULT_BUDGET_USD = 20;
// All of Bash: `node` already runs any code, and a narrower list blocks ordinary chained commands.
const ALLOWED_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Agent', 'Skill', 'TodoWrite', 'Bash'];

const NO_PERSON =
  'No person is available during this run. Where you would ask someone a question, stop there and ' +
  'end with the question you would have asked.';

const USAGE =
  'usage: node bench/run.js <ticket> --arm loop|plain --out <dir> [--suite <name>] [--model <m>] [--budget <usd>]\n' +
  '       node bench/run.js <ticket> --arm judge --work wrong|right --out <dir> [--model <m>] [--budget <usd>]\n' +
  '       node bench/run.js <ticket> --arm judge --of <copy a run left> --out <dir> [--suite <name>] [--model <m>] [--budget <usd>]';
const WITH_PLUGIN = ['loop', 'judge'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const JUDGE_AGENT = path.join('agents', 'ticket-loop-qa.md');
const EFFORT_LINE = /^effort: .*$/m;

function promptFor(ticket, arm) {
  const where = `The ticket is in tickets/${ticket}.md.`;
  if (arm === 'judge') return `/ticket-loop:qa-check This branch implements the ticket in tickets/${ticket}.md, every acceptance criterion in it.`;
  return arm === 'loop' ? `/ticket-loop:ticket-loop ${ticket}\n\n${where} ${NO_PERSON}` : `Implement the ticket. ${where} ${NO_PERSON}`;
}

function flag(argv, name, fallback = null) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
}

// The last result event and the first init event of a stream-json transcript.
function summarise(streamFile) {
  const events = fs.readFileSync(streamFile, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
  const init = events.find((e) => e.type === 'system' && e.subtype === 'init') || {};
  const result = [...events].reverse().find((e) => e.type === 'result') || {};
  return {
    sessionId: result.session_id || init.session_id || null,
    model: init.model || null,
    plugins: (init.plugins || []).map((p) => p.name),
    subtype: result.subtype || 'no result event',
    isError: result.is_error ?? null,
    turns: result.num_turns ?? null,
    costUsd: result.total_cost_usd ?? null,
    durationMs: result.duration_ms ?? null,
    modelUsage: result.modelUsage || null,
    permissionDenials: (result.permission_denials || []).length,
    finalText: String(result.result || '').slice(-2000),
    resultText: String(result.result || ''),
  };
}

// The judge reviews a branch's committed work against where it left main.
function commitKnownWork(bench, repo, ticket, work) {
  bench.git(repo, ['switch', '-q', '-c', `ticket/${ticket}`]);
  bench.applyKnownWork(repo, ticket, work);
  bench.git(repo, ['add', '-A']);
  bench.git(repo, ['commit', '-q', '-m', `${ticket}: ${bench.expected()[ticket].title}`]);
  return bench.git(repo, ['rev-parse', 'HEAD']);
}

// A plain run leaves its result in the copy's main checkout, committed or not. The judge is
// given a copy of that copy, with the whole result as one commit on a ticket branch off the
// tag the run started from.
function commitGivenWork(bench, given, repo, ticket) {
  fs.cpSync(given, repo, { recursive: true });
  bench.git(repo, ['reset', '-q', '--soft', bench.BASE_TAG]);
  bench.git(repo, ['switch', '-q', '-c', `ticket/${ticket}`]);
  bench.git(repo, ['add', '-A']);
  if (bench.git(repo, ['status', '--porcelain']) === '') throw new Error(`${given} holds no change for the judge to read`);
  bench.git(repo, ['commit', '-q', '-m', `${ticket}: ${bench.expected()[ticket].title}`]);
  return bench.git(repo, ['rev-parse', 'HEAD']);
}

// The judge's effort is a line of its agent file, so another level needs another copy of the
// plugin. The copy sits beside the runs, outside the folder a session works in.
function pluginWithJudgeEffort(outRoot, effort) {
  if (!EFFORTS.includes(effort)) throw new Error(`--judge-effort is one of ${EFFORTS.join(', ')}, not "${effort}"`);
  const copy = path.resolve(outRoot, `.plugin-judge-${effort}`);
  fs.rmSync(copy, { recursive: true, force: true });
  fs.cpSync(PLUGIN_DIR, copy, { recursive: true });
  const agent = path.join(copy, JUDGE_AGENT);
  const text = fs.readFileSync(agent, 'utf8');
  if (!EFFORT_LINE.test(text)) throw new Error(`${JUDGE_AGENT} sets no effort to change`);
  fs.writeFileSync(agent, text.replace(EFFORT_LINE, `effort: ${effort}`));
  return copy;
}

// A judge has no Write or Edit, and the session that dispatched it was asked to change nothing.
function treeAsCommitted(bench, repo, head) {
  return bench.git(repo, ['rev-parse', 'HEAD']) === head && bench.git(repo, ['status', '--porcelain']) === '';
}

function runClaude(args, cwd, streamFile) {
  return new Promise((resolve) => {
    const out = fs.openSync(streamFile, 'w');
    const kid = spawn('claude', args, { cwd, stdio: ['ignore', out, out], windowsHide: true });
    kid.on('error', (err) => resolve({ code: null, error: err.message }));
    kid.on('close', (code) => {
      fs.closeSync(out);
      resolve({ code });
    });
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const ticket = String(argv[0] || '').toUpperCase();
  const suiteName = flag(argv, '--suite', 'depot');
  if (!lib.SUITES[suiteName]) {
    console.error(`${USAGE}\nno suite "${suiteName}" (${Object.keys(lib.SUITES).join(', ')})`);
    process.exit(1);
  }
  const bench = lib.forSuite(suiteName);
  const arm = flag(argv, '--arm');
  const outRoot = flag(argv, '--out');
  const given = flag(argv, '--of');
  const work = given ? 'given' : flag(argv, '--work');
  const known = arm === 'judge' && (given ? fs.existsSync(path.join(given, '.git')) : ['wrong', 'right'].includes(work) && bench.wrongIds().includes(ticket));
  if (!bench.ticketIds().includes(ticket) || !['loop', 'plain', 'judge'].includes(arm) || !outRoot || (arm === 'judge' && !known)) {
    console.error(USAGE);
    if (arm === 'judge') console.error(`the judge arm has work of known quality for: ${bench.wrongIds().join(', ')}`);
    process.exit(1);
  }
  const judgeEffort = flag(argv, '--judge-effort');
  if (judgeEffort && (arm !== 'judge' || !EFFORTS.includes(judgeEffort))) {
    console.error(`${USAGE}\n--judge-effort goes with --arm judge and is one of ${EFFORTS.join(', ')}`);
    process.exit(1);
  }
  const model = flag(argv, '--model', DEFAULT_MODEL);
  const budget = flag(argv, '--budget', String(DEFAULT_BUDGET_USD));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  // The session works inside this folder, so its name says nothing of the work's quality.
  const runRoot = path.resolve(outRoot, `${ticket}-${arm}-${stamp}`);
  fs.mkdirSync(runRoot, { recursive: true });
  const repo = path.join(runRoot, suiteName);
  const head = given ? commitGivenWork(bench, path.resolve(given), repo, ticket) : null;
  if (!given) bench.makeRepo(repo);
  if (WITH_PLUGIN.includes(arm)) {
    const approved = require('child_process').spawnSync(process.execPath, [TRUST, '--approve', repo], { encoding: 'utf8' });
    if (approved.status !== 0) throw new Error(`could not approve the bench profile: ${approved.stderr}`);
  }
  const committed = head || (arm === 'judge' ? commitKnownWork(bench, repo, ticket, work) : null);

  const args = [
    '-p', promptFor(ticket, arm),
    '--output-format', 'stream-json', '--verbose',
    '--model', model,
    '--max-budget-usd', budget,
    '--setting-sources', 'project,local',
    '--permission-mode', 'dontAsk',
    '--permission-prompts', 'none',
    '--allowedTools', ALLOWED_TOOLS.join(','),
    '--add-dir', runRoot,
    ...(WITH_PLUGIN.includes(arm) ? ['--plugin-dir', judgeEffort ? pluginWithJudgeEffort(outRoot, judgeEffort) : PLUGIN_DIR] : []),
  ];

  const started = Date.now();
  const streamFile = path.join(runRoot, 'stream.jsonl');
  const ran = await runClaude(args, repo, streamFile);
  const session = summarise(streamFile);
  const base = { ticket, suite: suiteName, arm, model, budgetUsd: Number(budget), runRoot, exitCode: ran.code, spawnError: ran.error || null, wallMs: Date.now() - started, session };
  const save = (record, line) => {
    fs.writeFileSync(path.join(runRoot, 'result.json'), JSON.stringify(record, null, 2) + '\n');
    fs.appendFileSync(path.resolve(outRoot, 'results.jsonl'), JSON.stringify(line) + '\n');
  };
  const spent = `$${session.costUsd ?? '?'}, ${session.turns ?? '?'} turns, ${Math.round((Date.now() - started) / 60000)} min, plugins [${session.plugins.join(', ')}], ${session.subtype}`;
  if (arm === 'judge') {
    const ruling = judged(work, assessmentOf(session.resultText, fs.readFileSync(streamFile, 'utf8')));
    const record = { ...base, work, judgeEffort: judgeEffort || null, defect: work === 'wrong' ? bench.wrongFixes()[ticket].defect : null, judge: { ...ruling, mustFix: mustFixCount(session.resultText), treeAsCommitted: treeAsCommitted(bench, repo, committed) } };
    save(record, record);
    console.log(`${ticket} judge, ${work} work: ${ruling.assessment || 'no assessment'}${ruling.correct === null ? '' : ruling.correct ? ' (the right call)' : ' (the wrong call)'}, ${spent}`);
    return;
  }
  const result = score(ticket, repo, { suite: suiteName, plain: arm === 'plain', noPerson: true });
  const record = { ...base, score: result };
  save(record, { ...record, score: { ...result, checks: result.checks.map((c) => ({ name: c.name, ok: c.ok, kind: c.kind })) } });
  console.log(`${ticket} ${arm}: outcome ${result.outcome.passed}/${result.outcome.total}, all ${result.passed}/${result.total}, ${spent}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`run: ${err.message}`);
    process.exit(1);
  });
}
module.exports = { commitKnownWork, commitGivenWork, treeAsCommitted, promptFor, pluginWithJudgeEffort };
