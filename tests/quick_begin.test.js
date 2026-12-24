'use strict';
// `quick.js begin` opens a small ticket's run in one call: the worktree, the dependencies, init,
// the quick record, the three skips and the baseline, each written by the command that writes it
// on the full path. A run it cannot open alone is left untouched for Stage 0.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpDir, rmDir, ledger, SCRIPTS_DIR, REPO_ROOT } = require('./helpers.js');
const { TICKET, BRANCH, WHY, PASSES, git, profileOf, setupRepo } = require('./quick_helpers.js');
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));

const NOT_QUICK = 3;
const setup = setupRepo;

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
    // A temp dir can sit behind a symlink, as macOS's does, and begin prints the path the system resolves.
    const real = (p) => fs.realpathSync.native(p);
    const printed = (label) => new RegExp(`^${label}: (.+)$`, 'm').exec(res.stdout)[1];
    assert.strictEqual(real(printed('runDir')), real(env.runDir));
    assert.strictEqual(real(printed('worktree')), real(env.wt));
    for (const line of [`test: ${PASSES}`, `analyze: ${PASSES}`]) {
      assert.ok(res.stdout.includes(line), `expected "${line}" in:\n${res.stdout}`);
    }
    assert.match(res.stdout, /next: write .*ticket-brief\.md and .*done\.draft\.md, then quick\.js contract\s*$/);
    assert.doesNotMatch(res.stdout.slice(res.stdout.indexOf('runDir:')), /\\/, 'a printed path is pasted into bash, where a backslash is an escape');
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

test('begin finishes a run whose worktree was made and nothing else', () => {
  const env = setup();
  try {
    git(env.root, ['worktree', 'add', '-q', env.wt, '-b', BRANCH, 'main']);
    const res = env.begin();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.deepStrictEqual(env.kinds(), ['init', 'quick', 'skip', 'skip', 'skip', 'baseline']);
  } finally {
    rmDir(env.parent);
  }
});

test('begin leaves a worktree that holds work, or sits off the base, to Stage 0', async (t) => {
  const states = {
    'untracked work': (env) => fs.writeFileSync(path.join(env.wt, 'notes.txt'), 'half done\n'),
    'a commit past the base': (env) => git(env.wt, ['commit', '-q', '--allow-empty', '-m', 'earlier work']),
  };
  for (const [name, make] of Object.entries(states)) {
    await t.test(name, () => {
      const env = setup();
      try {
        git(env.root, ['worktree', 'add', '-q', env.wt, '-b', BRANCH, 'main']);
        make(env);
        const res = env.begin();
        assert.strictEqual(res.status, NOT_QUICK, res.stdout + res.stderr);
        assert.strictEqual(chain.exists(env.runDir), false);
      } finally {
        rmDir(env.parent);
      }
    });
  }
});
