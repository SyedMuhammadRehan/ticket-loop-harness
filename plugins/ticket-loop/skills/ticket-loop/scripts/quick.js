#!/usr/bin/env node
// The quick path for a small ticket: each step runs the harness commands a full run makes one
// by one, in order, and stops at the first that fails. Every record is written by the command
// that writes it on the full path, so a quick run's chain reads the same.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const chain = require('./chain.js');
const { resolve: resolveProfile } = require('./load_config.js');
const { TICKET_NAME } = require('./init_run.js');
const { PUBLISH_ACTS } = require('./approvals.js');

const USAGE =
  'usage: quick.js begin <TICKET> --why "<the change, and why it is small>"\n' +
  '                [--push yes|no --pr yes|no --ticket yes|no --who "<who answered>"] [--keep-context "<their reason>"]\n' +
  '       quick.js contract <runDir> --files <glob>[,<glob>]\n' +
  '       quick.js check <runDir> --decision "<line>"... [--tokens <n> --ms <n>]\n' +
  '       quick.js finish <runDir> --tokens <n> --ms <n> --summary "<text>"\n' +
  '       quick.js escalate <runDir> "<why the ticket is not small>"\n';

const SKILL_DIR = path.join(__dirname, '..');
const LEDGER = path.join(__dirname, 'ledger.js');
const NOT_QUICK = 3;
const MAX_CHILD_OUTPUT = 64 * 1024 * 1024;
const SKIPPED_STAGES = ['survey', 'design', 'approach'];
// `ledger.js skip` refuses a shorter reason, and the skips carry this one.
const MIN_WHY_CHARS = 8;
// Each asks the person something or starts from somewhere a script may not choose.
const FULL_PATH_FLAGS = ['--on', '--follow-up', '--dry-run'];

function usageError(why) {
  process.stderr.write(`quick: ${why}\n${USAGE}`);
  process.exit(1);
}

function notQuick(reason) {
  process.stderr.write(`not quick: ${reason}; read ${path.join(SKILL_DIR, 'stages', '00-preflight.md')}\n`);
  process.exit(NOT_QUICK);
}

// The child gets its arguments as an array with no shell, so a ticket's text arrives as written.
function runStep(label, argv, opts = {}) {
  const res = spawnSync(opts.program || process.execPath, argv, { cwd: opts.cwd, encoding: 'utf8', maxBuffer: MAX_CHILD_OUTPUT });
  if (res.status !== 0) {
    process.stderr.write(`quick: ${label} failed\n${res.stdout || ''}${res.stderr || ''}${res.error ? `${res.error.message}\n` : ''}`);
    process.exit(res.status || 1);
  }
  process.stdout.write(`ok ${label}\n`);
  if (res.stderr) process.stderr.write(res.stderr);
  return res.stdout;
}

// A step run again skips what the chain already holds.
function done(runDir, kind, match = () => true) {
  return chain.exists(runDir) && chain.ofKind(runDir, kind).some(match);
}

function takeValue(argv, flag) {
  const i = argv.indexOf(flag);
  if (i === -1 || argv[i + 1] === undefined) return undefined;
  return argv.splice(i, 2)[1];
}

// Why Stage 0 would stop and ask, or null.
function profileProblem(cfg) {
  const { configFound, warnings, newerVersionInstalled } = cfg._meta;
  if (!configFound) return 'this repo has no profile';
  if (!cfg.verify || cfg.verify.test == null) return 'verify.test is not set';
  const stops = warnings.find((w) => /^(UNAPPROVED PROFILE|POLICY|config parse error)/.test(w) || w.includes('hooks.stopGate'));
  if (stops) return stops;
  if (newerVersionInstalled) return `version ${newerVersionInstalled} of the plugin is installed and this session runs an older one`;
  if (cfg.quick === false) return 'the profile turns the quick path off (quick: false)';
  if (cfg.designSource !== 'none') return `designSource is ${cfg.designSource}, so the ticket has a design to check against`;
  if (!cfg.hooks.stopGate.baseRef) return 'hooks.stopGate.baseRef is not set, so there is no branch to start the worktree from';
  return null;
}

// The publish answers are the person's, each asked separately; begin only carries them.
function consentArgs(cfg, answers, who) {
  const given = PUBLISH_ACTS.filter((act) => answers[act] !== undefined);
  for (const act of given) {
    if (!['yes', 'no'].includes(answers[act])) usageError(`--${act} must be yes or no`);
    if (answers[act] === 'yes' && !cfg.publish.allowed.includes(act)) usageError(`the profile does not allow "${act}"`);
  }
  const unanswered = cfg.publish.allowed.filter((act) => answers[act] === undefined);
  if (unanswered.length) notQuick(`the profile allows publishing and the person has not been asked (${unanswered.map((a) => `--${a}`).join(', ')} yes|no)`);
  if (cfg.publish.allowed.length && !who) notQuick('the publish answers need --who "<who answered>"');
  if (given.length && !who) usageError('the publish answers need --who "<who answered>"');
  return given.length ? [...given.flatMap((act) => [`--${act}`, answers[act]]), who] : null;
}

function installDependencies(step, cfg, wt) {
  const { action } = JSON.parse(step('dependencies', [path.join(__dirname, 'worktree_deps.js'), wt]));
  if (action !== 'install') return;
  for (const key of ['pubGet', 'codegen']) {
    if (cfg.verify[key]) step(`verify.${key}`, [path.join(__dirname, 'run_in.js'), wt, cfg.verify[key]]);
  }
}

function begin(argv) {
  const fullPath = FULL_PATH_FLAGS.find((flag) => argv.includes(flag));
  const why = (takeValue(argv, '--why') || '').trim();
  const who = (takeValue(argv, '--who') || '').trim();
  const keepContext = takeValue(argv, '--keep-context');
  const answers = Object.fromEntries(PUBLISH_ACTS.map((act) => [act, takeValue(argv, `--${act}`)]));
  const ticket = argv[0];
  if (!ticket || !TICKET_NAME.test(ticket)) usageError(`"${ticket || ''}" is not a ticket name: letters, digits, dot, dash and underscore`);
  if (why.replace(/[^a-z0-9]/gi, '').length < MIN_WHY_CHARS || why.startsWith('-')) usageError('--why needs a sentence: what the change is and why it is small');
  if (fullPath) notQuick(`${fullPath} is asked for`);

  const cfg = resolveProfile();
  const problem = profileProblem(cfg);
  if (problem) notQuick(problem);
  const consent = consentArgs(cfg, answers, who);

  const root = cfg._meta.repoRoot;
  const runDir = path.join(root, '.agents', 'ticket-runs', ticket);
  const wt = path.resolve(root, `${cfg.worktreePrefix}${ticket}`);
  const branch = `ticket/${ticket}`;
  const git = (args) => spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  const started = chain.exists(runDir);
  if (started && !fs.existsSync(wt)) notQuick(`the run exists and its worktree ${wt} does not`);
  if (!started) {
    if (fs.existsSync(wt)) notQuick(`${wt} already exists`);
    if (git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).status === 0) notQuick(`the branch ${branch} already exists`);
    if (fs.existsSync(path.join(runDir, 'budget.json'))) notQuick(`${runDir} holds an earlier run's files and no chain`);
  }

  const step = (label, args, opts) => runStep(label, args, { cwd: root, ...opts });
  const ledger = (label, args) => step(label, [LEDGER, args[0], runDir, ...args.slice(1)]);
  if (!started) {
    step('worktree', ['-C', root, 'worktree', 'add', wt, '-b', branch, cfg.hooks.stopGate.baseRef], { program: 'git' });
    installDependencies(step, cfg, wt);
    const baseSha = git(['-C', wt, 'rev-parse', 'HEAD']).stdout.trim();
    ledger('init', ['init', baseSha, ...(keepContext ? ['--keep-context', keepContext] : [])]);
  }
  if (consent && !done(runDir, 'consent')) ledger('consent', ['consent', ...consent]);
  if (!done(runDir, 'quick')) ledger('quick', ['quick', why]);
  for (const stage of SKIPPED_STAGES) {
    if (!done(runDir, 'skip', (r) => r.payload.stage === stage)) ledger(`skip ${stage}`, ['skip', stage, `quick: ${why}`]);
  }
  if (!done(runDir, 'baseline')) ledger('baseline', ['baseline', '--cwd', wt]);

  const lessons = cfg.memoryFile ? step('lessons', [path.join(__dirname, 'memory.js'), 'read', cfg.memoryFile]) : '';
  process.stdout.write(
    (lessons.trim() ? `lessons (${cfg.memoryFile}):\n${lessons.trim()}\n` : '') +
      `runDir: ${runDir}\nworktree: ${wt}\ntest: ${cfg.verify.test}\nanalyze: ${cfg.verify.analyze || 'none'}\n` +
      `next: write ${path.join(runDir, 'ticket-brief.md')} and ${path.join(runDir, 'done.draft.md')}, then quick.js contract\n`
  );
}

function main() {
  const [cmd, ...argv] = process.argv.slice(2);
  switch (cmd) {
    case 'begin':
      return begin(argv);
    default:
      process.stderr.write(USAGE);
      process.exit(1);
  }
}

if (require.main === module) main();
