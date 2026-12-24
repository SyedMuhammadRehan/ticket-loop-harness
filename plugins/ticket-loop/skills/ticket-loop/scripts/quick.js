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
const { isQuick, boundsProblem } = require('./quick_bounds.js');
const { PASSING_VERDICTS } = require('./integrity.js');
const attest = require('./attest.js');
const { dispatchPairs, agentTypeOf, openDispatches, describeOpen } = require('./dispatches.js');
const { writeBrief } = require('./judge_prompt.js');
const walkthrough = require('./walkthrough.js');
const { isStale } = require('./report.js');
const { inProofOrder } = require('./checks.js');
const { repoRootOf, readConfig, frozenCriteria, runWorktree, commitsOff, runContent, CRITERION_HEAD } = require('./run_core.js');

const USAGE =
  'usage: quick.js begin <TICKET> --why "<the change, and why it is small>"\n' +
  '                [--push yes|no --pr yes|no --ticket yes|no --explain full|short|no --who "<who answered>"] [--keep-context "<their reason>"]\n' +
  '       quick.js contract <runDir> --files <glob>[,<glob>]\n' +
  '       quick.js check <runDir> --decision "<line>"... [--tokens <n> --ms <n>]\n' +
  '       quick.js finish <runDir> --summary "<what changed>" [--tokens <n> --ms <n>]\n' +
  '       quick.js escalate <runDir> "<why the ticket is not small>"\n';

const SKILL_DIR = path.join(__dirname, '..');
const LEDGER = path.join(__dirname, 'ledger.js');
// A printed path is pasted into bash, where a backslash is an escape.
const shown = (p) => String(p).replace(/\\/g, '/');
const NOT_QUICK = 3;
const MAX_CHILD_OUTPUT = 64 * 1024 * 1024;
const SKIPPED_STAGES = ['survey', 'design', 'approach'];
// `ledger.js skip` refuses a shorter reason, and the skips carry this one.
const MIN_WHY_CHARS = 8;
// Each asks the person something or starts from somewhere a script may not choose.
const FULL_PATH_FLAGS = ['--on', '--follow-up', '--dry-run'];
// A person's look or a driven browser; a script supplies neither.
const KINDS_NEEDING_A_PERSON = /\((manual|runtime)\)/i;

function usageError(why) {
  process.stderr.write(`quick: ${why}\n${USAGE}`);
  process.exit(1);
}

function notQuick(reason) {
  process.stderr.write(`not quick: ${reason}; read ${path.join(SKILL_DIR, 'stages', '00-preflight.md')}\n`);
  process.exit(NOT_QUICK);
}

// The child gets its arguments as an array with no shell, so a ticket's text arrives as written.
function tryStep(argv, opts = {}) {
  return spawnSync(opts.program || process.execPath, argv, { cwd: opts.cwd, encoding: 'utf8', maxBuffer: MAX_CHILD_OUTPUT });
}

function stopAt(label, res) {
  process.stderr.write(`quick: ${label} failed\n${res.stdout || ''}${res.stderr || ''}${res.error ? `${res.error.message}\n` : ''}`);
  process.exit(res.status || 1);
}

function runStep(label, argv, opts = {}) {
  const res = tryStep(argv, opts);
  if (res.status !== 0) stopAt(label, res);
  process.stdout.write(`ok ${label}\n`);
  if (res.stderr) process.stderr.write(res.stderr);
  return res.stdout;
}

// A step run again skips what the chain already holds.
function done(runDir, kind, match = () => true) {
  return chain.exists(runDir) && chain.ofKind(runDir, kind).some(match);
}

function stepsFor(root, runDir) {
  const step = (label, args, opts) => runStep(label, args, { cwd: root, ...opts });
  const ledger = (label, args) => step(label, [LEDGER, args[0], runDir, ...args.slice(1)]);
  return { step, ledger };
}

function takeValues(argv, flag) {
  const values = [];
  for (let value = takeValue(argv, flag); value !== undefined; value = takeValue(argv, flag)) values.push(value);
  return values;
}

function takeValue(argv, flag) {
  const i = argv.indexOf(flag);
  if (i === -1 || argv[i + 1] === undefined) return undefined;
  return argv.splice(i, 2)[1];
}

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

// A worktree on the ticket branch at the base branch's tip with nothing in it: what `begin`
// leaves when the session dies before `init`.
function untouchedWorktree(git, wt, branch, baseRef) {
  if (!fs.existsSync(wt)) return false;
  const said = (args) => {
    const res = git(args);
    return res.status === 0 ? res.stdout.trim() : null;
  };
  const tip = said(['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`]);
  return (
    Boolean(tip) &&
    said(['-C', wt, 'rev-parse', '--abbrev-ref', 'HEAD']) === branch &&
    said(['-C', wt, 'rev-parse', 'HEAD']) === tip &&
    said(['-C', wt, 'status', '--porcelain', '--untracked-files=all']) === ''
  );
}

function begun(runDir) {
  return SKIPPED_STAGES.every((stage) => done(runDir, 'skip', (r) => r.payload.stage === stage)) && done(runDir, 'baseline');
}

function begin(argv) {
  const fullPath = FULL_PATH_FLAGS.find((flag) => argv.includes(flag));
  const why = (takeValue(argv, '--why') || '').trim();
  const who = (takeValue(argv, '--who') || '').trim();
  const keepContext = takeValue(argv, '--keep-context');
  const answers = Object.fromEntries(PUBLISH_ACTS.map((act) => [act, takeValue(argv, `--${act}`)]));
  const explain = takeValue(argv, '--explain');
  const ticket = argv[0];
  if (!ticket || !TICKET_NAME.test(ticket)) usageError(`"${ticket || ''}" is not a ticket name: letters, digits, dot, dash and underscore`);
  if (why.replace(/[^a-z0-9]/gi, '').length < MIN_WHY_CHARS || why.startsWith('-')) usageError('--why needs a sentence: what the change is and why it is small');
  if (fullPath) notQuick(`${fullPath} is asked for`);
  if (explain !== undefined && !walkthrough.MODES.includes(explain)) usageError(`--explain must be one of ${walkthrough.MODES.join(', ')}`);
  if (explain !== undefined && !who) usageError('the walkthrough answer needs --who "<who answered>"');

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
  const untouched = !started && untouchedWorktree(git, wt, branch, cfg.hooks.stopGate.baseRef);
  if (!started && !untouched) {
    if (fs.existsSync(wt)) notQuick(`${wt} already exists`);
    if (git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).status === 0) notQuick(`the branch ${branch} already exists`);
  }
  if (!started) {
    if (fs.existsSync(path.join(runDir, 'budget.json'))) notQuick(`${runDir} holds an earlier run's files and no chain`);
  }

  const { step, ledger } = stepsFor(root, runDir);
  if (!started) {
    if (!untouched) step('worktree', ['-C', root, 'worktree', 'add', wt, '-b', branch, cfg.hooks.stopGate.baseRef], { program: 'git' });
    installDependencies(step, cfg, wt);
    const baseSha = git(['-C', wt, 'rev-parse', 'HEAD']).stdout.trim();
    ledger('init', ['init', baseSha, ...(keepContext ? ['--keep-context', keepContext] : [])]);
  }
  if (consent && !done(runDir, 'consent')) ledger('consent', ['consent', ...consent]);
  if (explain !== undefined && !done(runDir, 'explain')) ledger('explain', ['explain', explain, who]);
  if (!done(runDir, 'quick')) ledger('quick', ['quick', why]);
  for (const stage of SKIPPED_STAGES) {
    if (!done(runDir, 'skip', (r) => r.payload.stage === stage)) ledger(`skip ${stage}`, ['skip', stage, `quick: ${why}`]);
  }
  if (!done(runDir, 'baseline')) ledger('baseline', ['baseline', '--cwd', wt]);

  const lessons = cfg.memoryFile ? step('lessons', [path.join(__dirname, 'memory.js'), 'read', cfg.memoryFile]) : '';
  process.stdout.write(
    (lessons.trim() ? `lessons (${cfg.memoryFile}):\n${lessons.trim()}\n` : '') +
      `runDir: ${shown(runDir)}\nworktree: ${shown(wt)}\ntest: ${cfg.verify.test}\nanalyze: ${cfg.verify.analyze || 'none'}\n` +
      `next: write ${shown(path.join(runDir, 'ticket-brief.md'))} and ${shown(path.join(runDir, 'done.draft.md'))}, then quick.js contract\n`
  );
}

function quickRun(argv, stepName) {
  const runDir = argv[0];
  if (!runDir || !chain.exists(runDir)) usageError(`${stepName} needs the run dir of a run opened with quick.js begin`);
  if (!isQuick(runDir)) usageError(`${runDir} is not on the quick path; ledger.js next ${runDir} names its stage file`);
  return runDir;
}

function draftCriteria(runDir) {
  let text;
  try {
    text = fs.readFileSync(path.join(runDir, 'done.draft.md'), 'utf8');
  } catch {
    return [];
  }
  return text.split(/\r?\n/).map((line) => line.trim()).filter((line) => CRITERION_HEAD.test(line));
}

function contract(argv) {
  const files = takeValue(argv, '--files');
  const runDir = quickRun(argv, 'contract');
  if (!files) usageError('contract needs --files: the files or globs the change may touch');
  if (!begun(runDir)) usageError(`${runDir} was not opened to the end: run quick.js begin ${path.basename(path.resolve(runDir))} --why "<the sentence>" again, which finishes it`);
  const gated = (stage) => done(runDir, 'gate', (r) => r.payload.stage === stage);
  if (!gated('freeze')) {
    const asksAPerson = draftCriteria(runDir).find((line) => KINDS_NEEDING_A_PERSON.test(line));
    if (asksAPerson) {
      process.stderr.write(
        `quick: ${CRITERION_HEAD.exec(asksAPerson)[1]} is a ${KINDS_NEEDING_A_PERSON.exec(asksAPerson)[0]} criterion, which a person or a browser decides.\n` +
          `  Hand the run to the stage files: quick.js escalate ${shown(runDir)} "<why the ticket is not small>"\n`
      );
      process.exit(1);
    }
  }
  const { step, ledger } = stepsFor(repoRootOf(runDir), runDir);
  if (!gated('intake')) ledger('gate intake', ['gate', 'intake', '--evidence', path.join(runDir, 'ticket-brief.md')]);
  if (!gated('freeze')) {
    step('validate', [path.join(__dirname, 'validate_done.js'), runDir]);
    step('freeze', [path.join(__dirname, 'freeze_done.js'), runDir]);
  }
  if (!gated('validate')) ledger('gate validate', ['gate', 'validate']);
  for (const { id } of frozenCriteria(runDir)) {
    if (!done(runDir, 'slice', (r) => r.payload.id === id)) ledger(`slice ${id}`, ['slice', id, '--files', files]);
  }
  process.stdout.write(
    `next: write the failing test, node ${shown(LEDGER)} red ${shown(runDir)} <C-id> --cwd <worktree>, make the change, then quick.js check ${shown(runDir)} --decision "<line>"\n`
  );
}

// The last judge with a sealed verdict and no recorded outcome: its figures are still owed.
function judgeOwedAnOutcome(runDir) {
  const settled = new Set(chain.ofKind(runDir, 'outcome').map((r) => r.payload.dispatchSeq));
  const ruled = new Set(chain.ofKind(runDir, 'verdict').map((r) => r.payload.dispatchSeq));
  const owed = dispatchPairs(runDir).filter(
    (d) => (d.agentType || agentTypeOf(d.label)).endsWith('ticket-loop-qa') && d.seqs.some((seq) => ruled.has(seq)) && !d.seqs.some((seq) => settled.has(seq))
  );
  return owed.length ? owed[owed.length - 1].seqs[0] : null;
}

function commit(step, runDir, wt, message) {
  const trailer = (readConfig(runDir).attribution || {}).commitTrailer;
  step('commit', ['-C', wt, 'commit', '-q', '-m', message, ...(typeof trailer === 'string' ? ['-m', trailer] : [])], { program: 'git' });
}

function commitWork(step, runDir, wt) {
  if (commitsOff(runDir)) return;
  const dirty = tryStep(['-C', wt, 'status', '--porcelain'], { program: 'git' });
  if (dirty.status !== 0) stopAt('git status', dirty);
  if (!dirty.stdout.trim()) return;
  step('stage the change', ['-C', wt, 'add', '-A', '--', '.', ':(exclude)test/golden'], { program: 'git' });
  if (tryStep(['-C', wt, 'diff', '--cached', '--quiet'], { program: 'git' }).status === 0) return;
  commit(step, runDir, wt, `wip(${path.basename(path.resolve(runDir))}): quick`);
}

// `ledger.js check` records a PASS only when the frozen command passes, so a failure is recorded as one.
function checkCriterion(root, runDir, wt, id) {
  const check = (result) => tryStep([LEDGER, 'check', runDir, id, result, '--by', 'command', '--cwd', wt], { cwd: root });
  const passed = check('PASS');
  if (passed.status !== 0) {
    check('FAIL');
    stopAt(`check ${id}`, passed);
  }
  process.stdout.write(`${passed.stdout.split('\n').filter((l) => /without the change|not proven/.test(l)).map((l) => `${l}\n`).join('')}ok check ${id}\n`);
}

// The files as they were when the whole suite last ran, with a verify gate recorded since.
function alreadyVerified(runDir, wt) {
  const suite = chain.last(runDir, 'suite');
  const content = runContent(runDir, wt);
  if (!suite || !content || suite.payload.content !== content) return false;
  return done(runDir, 'gate', (r) => r.payload.stage === 'verify' && r.seq > suite.seq);
}

function passingVerdict(runDir) {
  const verdict = chain.last(runDir, 'verdict');
  return verdict && PASSING_VERDICTS.includes(verdict.payload.verdict) ? verdict : null;
}

function check(argv) {
  const decisions = takeValues(argv, '--decision');
  const tokens = takeValue(argv, '--tokens');
  const ms = takeValue(argv, '--ms');
  const runDir = quickRun(argv, 'check');
  if (!decisions.length) usageError('check needs --decision "<line>" for each choice the build made, or --decision none');
  const wt = runWorktree(runDir);
  if (!wt) usageError(`no worktree has ticket/${path.basename(path.resolve(runDir))} checked out`);
  const owed = judgeOwedAnOutcome(runDir);
  if (owed !== null && (!tokens || !ms)) usageError(`the judge dispatched at seq ${owed} has no recorded outcome: pass --tokens <n> --ms <n> from its result`);

  const root = repoRootOf(runDir);
  const { step, ledger } = stepsFor(root, runDir);
  if (owed !== null) ledger('judge outcome', ['outcome', String(owed), 'ok', '--tokens', tokens, '--ms', ms]);
  commitWork(step, runDir, wt);
  if (!alreadyVerified(runDir, wt)) {
    ledger('suite', ['suite', '--cwd', wt]);
    for (const { id } of inProofOrder(runDir, frozenCriteria(runDir))) checkCriterion(root, runDir, wt, id);
    // `ledger.js decision` refuses once a judge has passed the run.
    const passed = passingVerdict(runDir);
    if (passed) process.stderr.write(`quick: a judge passed this run at seq ${passed.seq}, after which the ledger takes no decision: --decision was not recorded. The next judge reads the change itself.\n`);
    else for (const line of decisions) ledger('decision', ['decision', line]);
    ledger('gate verify', ['gate', 'verify']);
  }
  const scope = JSON.parse(ledger('qascope', ['qascope', '--worktree', wt]));
  const baseSha = chain.first(runDir, 'init').payload.baseSha;
  const brief = writeBrief({ runDir, worktree: wt, scriptsDir: __dirname, baseSha, scope });
  process.stdout.write(`dispatch the judge with exactly this, then quick.js finish:\n${brief.dispatch}`);
}

// What a closed run leaves for the person: the patch when they commit, else the signed bundle
// committed alone when this machine has a key, then how to open the pull request.
function handOver(step, ledger, runDir, wt) {
  const ticket = path.basename(path.resolve(runDir));
  if (commitsOff(runDir)) {
    const patch = path.join(runDir, `${ticket}.patch`);
    if (!fs.existsSync(patch)) ledger('patch', ['patch', '--out', patch]);
    process.stdout.write(`the loop committed nothing; apply the change with: git apply ${shown(patch)}\n`);
    return;
  }
  const bundleRel = `.agents/attestations/${ticket}.bundle.json`;
  if (!attest.loadSigner().error && !fs.existsSync(path.join(wt, bundleRel))) {
    fs.mkdirSync(path.dirname(path.join(wt, bundleRel)), { recursive: true });
    ledger('export', ['export', '--out', path.join(wt, bundleRel), '--worktree', wt]);
    step('stage the attestation', ['-C', wt, 'add', '--', bundleRel], { program: 'git' });
    commit(step, runDir, wt, `chore(${ticket}): attest`);
  }
  const handoff = tryStep([path.join(__dirname, 'handoff.js'), runDir, '--worktree', wt, '--out', path.join(runDir, 'pr-body.md')], { cwd: repoRootOf(runDir) });
  process.stdout.write(handoff.status === 0 ? handoff.stdout : `no hand-off commands: ${String(handoff.stderr || '').trim()}\n`);
  const consent = chain.first(runDir, 'consent');
  const acts = PUBLISH_ACTS.filter((act) => consent && consent.payload.acts[act]);
  if (acts.length) process.stdout.write('the person said yes to these, in this order:\n');
  for (const act of acts) process.stdout.write(`  node ${shown(path.join(__dirname, 'publish.js'))} ${shown(runDir)} --worktree ${shown(wt)} --act ${act}\n`);
}

function finish(argv) {
  const tokens = takeValue(argv, '--tokens');
  const ms = takeValue(argv, '--ms');
  const summary = (takeValue(argv, '--summary') || '').trim();
  const runDir = quickRun(argv, 'finish');
  if (!summary) usageError('finish needs --summary "<two lines on what changed>"');
  const verdict = chain.last(runDir, 'verdict');
  if (!verdict || !PASSING_VERDICTS.includes(verdict.payload.verdict)) {
    const blocks = ((verdict && verdict.payload.findings) || []).map((f) => `  - [${f.severity}] ${f.anchor} — ${f.text}`);
    process.stderr.write(
      verdict
        ? `quick: finish needs a passing verdict, and the last one (seq ${verdict.seq}) is ${verdict.payload.verdict}:\n${blocks.join('\n')}\n` +
            `  Fix what blocks, then quick.js check ${shown(runDir)} --decision "<line>" --tokens <n> --ms <n> and dispatch the judge again.\n`
        : `quick: finish needs a passing verdict, and the run has no verdict: dispatch the judge quick.js check printed.\n`
    );
    process.exit(1);
  }
  const closed = done(runDir, 'close');
  const recheck = [chain.last(runDir, 'suite'), chain.last(runDir, 'check')].filter((r) => r && r.seq > verdict.seq).pop();
  if (recheck) {
    process.stderr.write(`quick: the change was checked again at seq ${recheck.seq}, after the verdict at seq ${verdict.seq}, so no judge has ruled on it: dispatch the judge quick.js check printed, then finish.\n`);
    process.exit(1);
  }
  // `close` refuses for each of these, by which time the qa gate and the report would be sealed.
  const outgrown = closed ? null : boundsProblem(runDir);
  if (outgrown) {
    process.stderr.write(`quick: ${outgrown}\n`);
    process.exit(1);
  }
  const walkthroughOwed = closed ? null : walkthrough.closeProblem(runDir);
  if (walkthroughOwed) {
    process.stderr.write(`quick: ${walkthroughOwed}\n  Then quick.js finish again.\n`);
    process.exit(1);
  }
  const open = closed ? [] : openDispatches(runDir);
  if (open.length) {
    process.stderr.write(
      `quick: ${open.length} dispatch(es) have no outcome:\n${open.map((o) => `  - ${describeOpen(o)}`).join('\n')}\n` +
        `  Record each with node ${shown(LEDGER)} outcome ${shown(runDir)} <seq> ok|died, then finish.\n`
    );
    process.exit(1);
  }
  const wt = runWorktree(runDir);
  if (!wt) usageError(`no worktree has ticket/${path.basename(path.resolve(runDir))} checked out`);
  const owed = judgeOwedAnOutcome(runDir);
  if (owed !== null && (!tokens || !ms)) usageError(`the judge dispatched at seq ${owed} has no recorded outcome: pass --tokens <n> --ms <n> from its result`);

  const { step, ledger } = stepsFor(repoRootOf(runDir), runDir);
  const gated = (stage) => done(runDir, 'gate', (r) => r.payload.stage === stage);
  const report = path.join(runDir, 'report.md');
  if (owed !== null) ledger('judge outcome', ['outcome', String(owed), 'ok', '--tokens', tokens, '--ms', ms]);
  if (!gated('qa')) {
    ledger('gate qa', ['gate', 'qa']);
    ledger('require qa', ['require', 'qa']);
  }
  if (!gated('report') || (!closed && isStale(runDir))) step('report', [path.join(__dirname, 'report.js'), runDir, '--worktree', wt, '--summary', summary]);
  if (!gated('report')) ledger('gate report', ['gate', 'report', '--evidence', report]);
  if (!closed) ledger('close', ['close']);
  handOver(step, ledger, runDir, wt);
  process.stdout.write(`report: ${shown(report)}\n`);
}

function escalate(argv) {
  const runDir = quickRun(argv, 'escalate');
  stepsFor(repoRootOf(runDir), runDir).ledger('escalate', ['escalate', argv.slice(1).join(' ')]);
  process.stdout.write(`next: node ${shown(LEDGER)} next ${shown(runDir)}\n`);
}

function main() {
  const [cmd, ...argv] = process.argv.slice(2);
  switch (cmd) {
    case 'begin':
      return begin(argv);
    case 'contract':
      return contract(argv);
    case 'check':
      return check(argv);
    case 'finish':
      return finish(argv);
    case 'escalate':
      return escalate(argv);
    default:
      process.stderr.write(USAGE);
      process.exit(1);
  }
}

if (require.main === module) main();
