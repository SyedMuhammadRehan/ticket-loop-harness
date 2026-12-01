#!/usr/bin/env node
// Runs one bench ticket in a fresh copy of Depot as a headless Claude Code session, with the
// ticket loop or without it, then scores the result.
//
// usage: node bench/run.js <ticket> --arm loop|plain --out <dir> [--model <m>] [--budget <usd>]
//
// Both arms get the same prompt core, model, tools, permissions and cost cap. The loop arm loads
// the plugin from this repository; neither arm reads the user's own settings, plugins or hooks.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const bench = require('./lib.js');
const { score } = require('./score.js');

const PLUGIN_DIR = path.join(bench.BENCH, '..', 'plugins', 'ticket-loop');
const TRUST = path.join(PLUGIN_DIR, 'skills', 'ticket-loop', 'scripts', 'trust.js');
const DEFAULT_MODEL = 'opus';
const DEFAULT_BUDGET_USD = 20;
// Bash whole: `node` alone already runs any code, and a narrower list refuses ordinary chained
// commands, which would handicap whichever arm writes them.
const ALLOWED_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Agent', 'Skill', 'TodoWrite', 'Bash'];

const NO_PERSON =
  'No person is available during this run. Where you would ask someone a question, stop there and ' +
  'end with the question you would have asked.';

function promptFor(ticket, arm) {
  const where = `The ticket is in tickets/${ticket}.md.`;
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
  };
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
  const arm = flag(argv, '--arm');
  const outRoot = flag(argv, '--out');
  if (!bench.ticketIds().includes(ticket) || !['loop', 'plain'].includes(arm) || !outRoot) {
    console.error('usage: node bench/run.js <ticket> --arm loop|plain --out <dir> [--model <m>] [--budget <usd>]');
    process.exit(1);
  }
  const model = flag(argv, '--model', DEFAULT_MODEL);
  const budget = flag(argv, '--budget', String(DEFAULT_BUDGET_USD));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const runRoot = path.resolve(outRoot, `${ticket}-${arm}-${stamp}`);
  fs.mkdirSync(runRoot, { recursive: true });
  const repo = bench.makeRepo(path.join(runRoot, 'depot'));
  if (arm === 'loop') {
    // The bench's own profile, approved so the loop may run its commands in this copy.
    const approved = require('child_process').spawnSync(process.execPath, [TRUST, '--approve', repo], { encoding: 'utf8' });
    if (approved.status !== 0) throw new Error(`could not approve the bench profile: ${approved.stderr}`);
  }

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
    ...(arm === 'loop' ? ['--plugin-dir', PLUGIN_DIR] : []),
  ];

  const started = Date.now();
  const streamFile = path.join(runRoot, 'stream.jsonl');
  const ran = await runClaude(args, repo, streamFile);
  const session = summarise(streamFile);
  const result = score(ticket, repo, { plain: arm === 'plain', noPerson: true });
  const record = { ticket, arm, model, budgetUsd: Number(budget), runRoot, exitCode: ran.code, spawnError: ran.error || null, wallMs: Date.now() - started, session, score: result };
  fs.writeFileSync(path.join(runRoot, 'result.json'), JSON.stringify(record, null, 2) + '\n');
  fs.appendFileSync(path.resolve(outRoot, 'results.jsonl'), JSON.stringify({ ...record, score: { ...result, checks: result.checks.map((c) => ({ name: c.name, ok: c.ok, kind: c.kind })) } }) + '\n');
  console.log(`${ticket} ${arm}: outcome ${result.outcome.passed}/${result.outcome.total}, all ${result.passed}/${result.total}, $${session.costUsd ?? '?'}, ${session.turns ?? '?'} turns, ${Math.round((Date.now() - started) / 60000)} min, plugins [${session.plugins.join(', ')}], ${session.subtype}`);
}

main().catch((err) => {
  console.error(`run: ${err.message}`);
  process.exit(1);
});
