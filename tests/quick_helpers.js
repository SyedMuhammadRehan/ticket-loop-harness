'use strict';
// A real repo for the quick path's tests: a base branch, an approved profile, and room beside it
// for the ticket's worktree.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpDir, runScript, ledger, draftOf, SCRIPTS_DIR } = require('./helpers.js');
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));

const QUICK = path.join(SCRIPTS_DIR, 'quick.js');
const TICKET = 'QK-1';
const BRANCH = `ticket/${TICKET}`;
const WHY = 'round the tax line to two places, one function in one module';
const PASSES = 'node -e "process.exit(0)"';
const STEP_TIMEOUT_MS = 120000;
const BRIEF = '# QK-1\n1. The tax line is rounded to two places.\n## Risk scan\n- none\n';
const FIX = 'module.exports = (n) => Math.round(n * 100) / 100;\n';

function git(cwd, args) {
  const res = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.strictEqual(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
}

function profileOf(over = {}) {
  return {
    verify: { test: PASSES, analyze: PASSES },
    hooks: { stopGate: { extensions: ['.js'], mode: 'full', baseRef: 'main' } },
    explain: { default: 'no' },
    requireTestFirst: false,
    ...over,
  };
}

// The repo sits one level inside its temp dir, so the worktree beside it is this fixture's alone.
function setupRepo({ profile = profileOf(), files = {} } = {}) {
  const parent = mkTmpDir('tl-quick');
  const root = path.join(parent, 'repo');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  git(root, ['init', '-q']);
  git(root, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  git(root, ['config', 'user.name', 't']);
  git(root, ['config', 'user.email', 't@t']);
  if (profile !== null) {
    fs.mkdirSync(path.join(root, '.agents'), { recursive: true });
    fs.writeFileSync(path.join(root, '.agents', 'ticket-loop.config.json'), JSON.stringify(profile));
  }
  fs.writeFileSync(path.join(root, '.gitignore'), '.agents/ticket-runs/\ndeps-*.txt\n');
  fs.writeFileSync(path.join(root, 'src', 'tax.js'), 'module.exports = (n) => n;\n');
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'base']);
  const runDir = path.join(root, '.agents', 'ticket-runs', TICKET);
  const wt = path.join(parent, `ticket-${TICKET}`);
  const quick = (step, args = [], opts = {}) =>
    runScript(opts.script || QUICK, [step, ...args], { cwd: root, timeoutMs: STEP_TIMEOUT_MS, ...opts });
  const begin = (args = [TICKET, '--why', WHY], opts = {}) => quick('begin', args, opts);
  const kinds = () => chain.records(runDir).map((r) => r.kind);
  const gates = () => chain.ofKind(runDir, 'gate').map((r) => r.payload.stage);
  const branchExists = () => git(root, ['branch', '--list', BRANCH]) !== '';
  return { parent, root, runDir, wt, quick, begin, kinds, gates, branchExists, base: git(root, ['rev-parse', 'HEAD']) };
}

// A run begun and waiting for its contract.
function begun({ profile, draft = draftOf(), beginArgs = [] } = {}) {
  const env = setupRepo({ profile });
  const res = env.begin([TICKET, '--why', WHY, ...beginArgs]);
  assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  fs.writeFileSync(path.join(env.runDir, 'ticket-brief.md'), BRIEF);
  fs.writeFileSync(path.join(env.runDir, 'done.draft.md'), draft);
  const contract = (args = ['--files', 'src/**']) => env.quick('contract', [env.runDir, ...args]);
  const check = (args = ['--decision', 'none']) => env.quick('check', [env.runDir, ...args]);
  const finish = (args = ['--tokens', '900', '--ms', '2100', '--summary', 'The tax line is rounded to two places.'], opts) => env.quick('finish', [env.runDir, ...args], opts);
  const edit = (text = FIX, rel = 'src/tax.js') => fs.writeFileSync(path.join(env.wt, rel), text);
  const count = (kind, match = () => true) => chain.ofKind(env.runDir, kind).filter(match).length;
  return { ...env, contract, check, finish, edit, count };
}

// A run with its contract frozen and the change made, waiting for its check. `red` names a
// criterion whose command is run, and must fail, before the change; `edit: false` leaves the change unmade.
function built({ red, edit = true, ...opts } = {}) {
  const env = begun(opts);
  const res = env.contract();
  assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  if (red) {
    const failed = ledger(env.root, ['red', env.runDir, red, '--cwd', env.wt]);
    assert.strictEqual(failed.status, 0, failed.stdout + failed.stderr);
  }
  if (edit) env.edit();
  return env;
}

module.exports = { QUICK, TICKET, BRANCH, WHY, PASSES, BRIEF, FIX, git, profileOf, setupRepo, begun, built };
