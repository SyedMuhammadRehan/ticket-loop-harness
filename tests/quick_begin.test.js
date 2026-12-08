'use strict';
// `quick.js begin` opens a small ticket's run in one call: the worktree, the dependencies, init,
// the quick record, the three skips and the baseline, each written by the command that writes it
// on the full path. A run it cannot open alone is left untouched for Stage 0.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpDir, rmDir, runScript, ledger, SCRIPTS_DIR, REPO_ROOT } = require('./helpers.js');
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));

const QUICK = path.join(SCRIPTS_DIR, 'quick.js');
const TICKET = 'QK-1';
const BRANCH = `ticket/${TICKET}`;
const WHY = 'round the tax line to two places, one function in one module';
const PASSES = 'node -e "process.exit(0)"';
const NOT_QUICK = 3;
const STEP_TIMEOUT_MS = 120000;

function git(cwd, args) {
  const res = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
  assert.strictEqual(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
}

function profileOf(over = {}) {
  return {
    verify: { test: PASSES, analyze: PASSES },
    hooks: { stopGate: { extensions: ['.js'], mode: 'full', baseRef: 'main' } },
    ...over,
  };
}

// The repo sits one level inside its temp dir, so the worktree beside it is this fixture's alone.
function setup({ profile = profileOf(), files = {} } = {}) {
  const parent = mkTmpDir('tl-qbegin');
  const root = path.join(parent, 'repo');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  git(root, ['init', '-q']);
  git(root, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  if (profile !== null) {
    fs.mkdirSync(path.join(root, '.agents'), { recursive: true });
    fs.writeFileSync(path.join(root, '.agents', 'ticket-loop.config.json'), JSON.stringify(profile));
  }
  fs.writeFileSync(path.join(root, '.gitignore'), '.agents/ticket-runs/\ndeps-*.txt\n');
  fs.writeFileSync(path.join(root, 'src', 'tax.js'), 'module.exports = (n) => n;\n');
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(root, rel), text);
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'base']);
  const runDir = path.join(root, '.agents', 'ticket-runs', TICKET);
  const wt = path.join(parent, `ticket-${TICKET}`);
  const begin = (args = [TICKET, '--why', WHY], opts = {}) =>
    runScript(opts.script || QUICK, ['begin', ...args], { cwd: root, timeoutMs: STEP_TIMEOUT_MS, ...opts });
  const kinds = () => chain.records(runDir).map((r) => r.kind);
  const branchExists = () => git(root, ['branch', '--list', BRANCH]) !== '';
  return { parent, root, runDir, wt, begin, kinds, branchExists, base: git(root, ['rev-parse', 'HEAD']) };
}

function assertUntouched(env, { worktree = false, branch = false } = {}) {
  assert.strictEqual(chain.exists(env.runDir), false, 'no chain');
  assert.strictEqual(fs.existsSync(env.runDir), false, 'no run dir');
  assert.strictEqual(fs.existsSync(env.wt), worktree, 'worktree as it was');
  assert.strictEqual(env.branchExists(), branch, 'branch as it was');
}

test('begin opens a quick run in one call: worktree, init, baseline, the quick record and three sealed skips', () => {
  const env = setup();
  try {
    const res = env.begin();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.deepStrictEqual(env.kinds(), ['init', 'quick', 'skip', 'skip', 'skip', 'baseline']);
    assert.strictEqual(git(env.wt, ['rev-parse', 'HEAD']), env.base);
    assert.strictEqual(git(env.wt, ['rev-parse', '--abbrev-ref', 'HEAD']), BRANCH);
    assert.strictEqual(chain.first(env.runDir, 'init').payload.baseSha, env.base);
    assert.strictEqual(chain.first(env.runDir, 'quick').payload.why, WHY);
    assert.deepStrictEqual(
      chain.ofKind(env.runDir, 'skip').map((r) => [r.payload.stage, r.payload.reason]),
      ['survey', 'design', 'approach'].map((s) => [s, `quick: ${WHY}`])
    );
    for (const line of [`runDir: ${env.runDir}`, `worktree: ${env.wt}`, `test: ${PASSES}`, `analyze: ${PASSES}`]) {
      assert.ok(res.stdout.includes(line), `expected "${line}" in:\n${res.stdout}`);
    }
    assert.match(res.stdout, /next: write .*ticket-brief\.md and .*done\.draft\.md, then quick\.js contract\s*$/);
    assert.strictEqual(JSON.parse(ledger(env.root, ['verify', env.runDir]).stdout).intact, true);
  } finally {
    rmDir(env.parent);
  }
});

function staleInstall() {
  const cache = mkTmpDir('tl-qcache');
  const running = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugins', 'ticket-loop', '.claude-plugin', 'plugin.json'), 'utf8')).version;
  fs.cpSync(path.join(REPO_ROOT, 'plugins', 'ticket-loop'), path.join(cache, running), { recursive: true });
  fs.mkdirSync(path.join(cache, '999.0.0'));
  return { cache, script: path.join(cache, running, 'skills', 'ticket-loop', 'scripts', 'quick.js') };
}

const ARGS = [TICKET, '--why', WHY];
const NOT_ALONE = [
  { name: 'no profile', setup: { profile: null }, says: /no profile/ },
  { name: 'an unapproved profile', opts: { untrusted: true }, says: /UNAPPROVED PROFILE/ },
  { name: 'no stop gate block', setup: { profile: profileOf({ hooks: {} }) }, says: /hooks\.stopGate/ },
  { name: 'a policy warning', policy: '{ not json', says: /POLICY/ },
  { name: 'a newer version installed', stale: true, says: /999\.0\.0/ },
  { name: 'verify.test null', setup: { profile: profileOf({ verify: { analyze: PASSES } }) }, says: /verify\.test/ },
  { name: 'quick: false', setup: { profile: profileOf({ quick: false }) }, says: /quick: false/ },
  { name: 'a design source', setup: { profile: profileOf({ designSource: 'figma' }) }, says: /designSource/ },
  { name: 'no base branch named', setup: { profile: profileOf({ hooks: { stopGate: { extensions: ['.js'], mode: 'full' } } }) }, says: /baseRef/ },
  { name: 'the worktree directory exists', before: (e) => fs.mkdirSync(e.wt), kept: { worktree: true }, says: /already exists/ },
  { name: 'the branch exists', before: (e) => git(e.root, ['branch', BRANCH]), kept: { branch: true }, says: /already exists/ },
  { name: 'publish allowed and no answers', setup: { profile: profileOf({ publish: { allowed: ['push', 'pr'] } }) }, says: /publish/ },
  { name: 'publish allowed and one answer missing', setup: { profile: profileOf({ publish: { allowed: ['push', 'pr'] } }) }, args: [...ARGS, '--push', 'yes', '--who', 'the person, in chat'], says: /--pr/ },
  { name: 'publish allowed and nobody named', setup: { profile: profileOf({ publish: { allowed: ['push'] } }) }, args: [...ARGS, '--push', 'yes'], says: /--who/ },
  { name: '--dry-run', args: [...ARGS, '--dry-run'], says: /--dry-run/ },
  { name: '--on', args: [...ARGS, '--on', 'ticket/OTHER'], says: /--on/ },
  { name: '--follow-up', args: [...ARGS, '--follow-up', 'one more thing'], says: /--follow-up/ },
];

test('begin changes nothing and exits 3 when it cannot open the run alone', async (t) => {
  for (const c of NOT_ALONE) {
    await t.test(c.name, () => {
      const env = setup(c.setup);
      const tmp = [env.parent];
      try {
        const opts = { ...(c.opts || {}) };
        if (c.policy) {
          const dir = mkTmpDir('tl-qpolicy');
          tmp.push(dir);
          fs.writeFileSync(path.join(dir, 'policy.json'), c.policy);
          opts.env = { TICKET_LOOP_POLICY: path.join(dir, 'policy.json') };
        }
        if (c.stale) {
          const install = staleInstall();
          tmp.push(install.cache);
          opts.script = install.script;
        }
        if (c.before) c.before(env);
        const res = env.begin(c.args || ARGS, opts);
        assert.strictEqual(res.status, NOT_QUICK, res.stdout + res.stderr);
        assert.match(res.stderr, /^not quick: /);
        assert.match(res.stderr, c.says);
        assert.match(res.stderr, /read .*00-preflight\.md/);
        assertUntouched(env, c.kept);
      } finally {
        tmp.forEach(rmDir);
      }
    });
  }
});

test('begin run again after init finishes the rest without a second init', () => {
  const env = setup();
  try {
    git(env.root, ['worktree', 'add', '-q', env.wt, '-b', BRANCH, 'main']);
    assert.strictEqual(ledger(env.root, ['init', env.runDir, env.base]).status, 0);
    const res = env.begin();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.deepStrictEqual(env.kinds(), ['init', 'quick', 'skip', 'skip', 'skip', 'baseline']);
    const again = env.begin();
    assert.strictEqual(again.status, 0, again.stdout + again.stderr);
    assert.deepStrictEqual(env.kinds(), ['init', 'quick', 'skip', 'skip', 'skip', 'baseline'], 'a finished begin records nothing more');
    assert.match(again.stdout, /next: write /);
  } finally {
    rmDir(env.parent);
  }
});

test('a reason with quotes and shell characters is sealed as given', () => {
  const env = setup();
  const why = 'fix "tax" && rounding; $(x) `y` %PATH% | > out';
  try {
    const res = env.begin([TICKET, '--why', why]);
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.strictEqual(chain.first(env.runDir, 'quick').payload.why, why);
    assert.strictEqual(chain.first(env.runDir, 'skip').payload.reason, `quick: ${why}`);
    assert.strictEqual(fs.existsSync(path.join(env.root, 'out')), false);
  } finally {
    rmDir(env.parent);
  }
});

test('begin stops at the first failing command and records nothing after it', () => {
  const env = setup({ profile: profileOf({ hooks: { stopGate: { extensions: ['.js'], mode: 'full', baseRef: 'no-such-branch' } } }) });
  try {
    const res = env.begin();
    assert.notStrictEqual(res.status, 0);
    assert.notStrictEqual(res.status, NOT_QUICK);
    assert.match(res.stderr, /worktree failed/);
    assert.match(res.stderr, /no-such-branch/);
    assert.strictEqual(chain.exists(env.runDir), false);
  } finally {
    rmDir(env.parent);
  }
});

test('begin refuses a ticket name or a reason it could not seal, before anything exists', () => {
  const env = setup();
  try {
    for (const args of [['bad name', '--why', WHY], [TICKET], [TICKET, '--why', 'tiny'], [TICKET, '--why', '--restart the whole thing'], [...ARGS, '--push', 'maybe', '--who', 'x'], [...ARGS, '--push', 'yes', '--who', 'the person']]) {
      const res = env.begin(args);
      assert.strictEqual(res.status, 1, `${args.join(' ')}: ${res.stdout}${res.stderr}`);
      assertUntouched(env);
    }
  } finally {
    rmDir(env.parent);
  }
});

test('begin records the publish answers and the reason the session was kept', () => {
  const env = setup({ profile: profileOf({ publish: { allowed: ['push'] } }) });
  try {
    const res = env.begin([...ARGS, '--push', 'yes', '--who', 'the person, in chat', '--keep-context', 'they said to stay here']);
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.deepStrictEqual(env.kinds(), ['init', 'consent', 'quick', 'skip', 'skip', 'skip', 'baseline']);
    assert.deepStrictEqual(chain.first(env.runDir, 'consent').payload.acts, { push: true, pr: false, ticket: false });
    assert.strictEqual(chain.first(env.runDir, 'consent').payload.reason, 'the person, in chat');
    assert.strictEqual(chain.first(env.runDir, 'init').payload.keptContext, 'they said to stay here');
  } finally {
    rmDir(env.parent);
  }
});

test('begin installs dependencies when none can be reused, pubGet before codegen, and prints the lessons', () => {
  const pubGet = `node -e "require('fs').writeFileSync('deps-get.txt','got')"`;
  const codegen = `node -e "const fs=require('fs');fs.writeFileSync('deps-gen.txt',String(fs.existsSync('deps-get.txt')))"`;
  const env = setup({
    profile: profileOf({ verify: { test: PASSES, analyze: PASSES, pubGet, codegen }, memoryFile: 'memory.md' }),
    files: { 'memory.md': '## Lessons\n- convention: money is integer cents\n' },
  });
  try {
    const res = env.begin();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.strictEqual(fs.readFileSync(path.join(env.wt, 'deps-gen.txt'), 'utf8'), 'true');
    assert.ok(res.stdout.includes('convention: money is integer cents'), res.stdout);
    assert.ok(env.kinds().includes('baseline'));
  } finally {
    rmDir(env.parent);
  }
});
