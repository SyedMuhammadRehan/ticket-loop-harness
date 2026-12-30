'use strict';
// Integration tests for the hook shell. The decision corpus lives in guard_policy.test.js;
// what matters here is that the hook wires stdin -> policy -> exit code correctly, and that
// it works out "is a run active?" from the filesystem.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { HOOKS_DIR, SCRIPTS_DIR, runScript, mkFakeRepo, mkTmpDir, rmDir, ledger } = require('./helpers.js');

const SCRIPT = path.join(HOOKS_DIR, 'freeze_guard.js');
const RUN = '.agents/ticket-runs/PROJ-1';

// A run dir with budget.json and no report.md == a run in flight.
function repoWithRun({ closed = false, reportWritten = false } = {}) {
  const root = mkFakeRepo({ verify: { test: 'node tests/run.js' } });
  const runDir = path.join(root, RUN);
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, 'budget.json'), '{}');
  if (reportWritten) fs.writeFileSync(path.join(runDir, 'report.md'), '# report\n');
  if (closed) fs.writeFileSync(path.join(runDir, 'closed.json'), '{"closedAt":"now"}');
  return root;
}

function runHook(toolInput, cwd, extra = {}) {
  return runScript(SCRIPT, [], { input: JSON.stringify({ tool_input: toolInput, cwd, ...extra }), cwd });
}

test('blocks Edit/Write to frozen done.md, *.approved.md and budget.json', () => {
  const root = repoWithRun();
  try {
    for (const f of [`${RUN}/done.md`, `${RUN}\\done.md`, 'docs/spec.approved.md', `${RUN}/budget.json`]) {
      const res = runHook({ file_path: f }, root);
      assert.strictEqual(res.status, 2, `should block ${f}`);
      assert.ok(res.stderr.includes('BLOCKED'));
    }
  } finally {
    rmDir(root);
  }
});

test('covers the NotebookEdit surface too', () => {
  const root = repoWithRun();
  try {
    assert.strictEqual(runHook({ notebook_path: `${RUN}/done.md` }, root).status, 2);
  } finally {
    rmDir(root);
  }
});

test('allows the writable run artifacts', () => {
  const root = repoWithRun();
  try {
    for (const f of [
      `${RUN}/done-additions.md`,
      `${RUN}/done.draft.md`,
      `${RUN}/ledger.md`,
      `${RUN}/report.md`,
      'lib/src/done_button.dart',
    ]) {
      assert.strictEqual(runHook({ file_path: f }, root).status, 0, `should allow ${f}`);
    }
  } finally {
    rmDir(root);
  }
});

test('blocks writes to the enforcement control plane while a run is active', () => {
  const root = repoWithRun();
  try {
    for (const f of ['.agents/ticket-loop.config.json', '.claude/hooks/state/stop-state.json']) {
      const res = runHook({ file_path: f }, root);
      assert.strictEqual(res.status, 2, `should block ${f} mid-run`);
      assert.ok(res.stderr.includes('control plane'));
    }
  } finally {
    rmDir(root);
  }
});

test('releases the control plane once the run is CLOSED', () => {
  const root = repoWithRun({ closed: true });
  try {
    assert.strictEqual(runHook({ file_path: '.agents/ticket-loop.config.json' }, root).status, 0);
    // Frozen artifacts stay frozen regardless.
    assert.strictEqual(runHook({ file_path: `${RUN}/done.md` }, root).status, 2);
  } finally {
    rmDir(root);
  }
});

// If report.md were the active-run signal, writing the deliverable would unlock the hook
// sources, the profile and the hook state mid-run.
test('writing report.md does NOT release the control plane', () => {
  const root = repoWithRun({ reportWritten: true });
  try {
    for (const f of [
      '.agents/ticket-loop.config.json',
      'hooks/stop_gate.js',
      'hooks/hooks.json',
      '.claude/hooks/state/stop-state.json',
    ]) {
      const res = runHook({ file_path: f }, root);
      assert.strictEqual(res.status, 2, `${f} must stay locked while the run is open`);
    }
  } finally {
    rmDir(root);
  }
});

test('blocks shell writes and passes read-only commands through', () => {
  const root = repoWithRun();
  try {
    assert.strictEqual(runHook({ command: `echo "- [x] C1 done" > ${RUN}/done.md` }, root).status, 2);
    assert.strictEqual(runHook({ command: `python -c "open('${RUN}/done.md','w')"` }, root).status, 2);
    assert.strictEqual(runHook({ command: `cat ${RUN}/done.md` }, root).status, 0);
    assert.strictEqual(
      runHook({ command: `git diff --no-index ${RUN}/done.approved.md ${RUN}/done.md` }, root).status,
      0
    );
  } finally {
    rmDir(root);
  }
});

test('the denial message points at the sanctioned route', () => {
  const root = repoWithRun();
  try {
    const res = runHook({ command: `rm -rf ${RUN}` }, root);
    assert.strictEqual(res.status, 2);
    assert.ok(res.stderr.includes('done-additions.md'));
    assert.ok(res.stderr.includes('ledger.js'));
  } finally {
    rmDir(root);
  }
});

// A judge's refused probe reached the run's papercuts as "the exact commands were not returned".
test('the denial quotes the refused command on one line, cut short when long', () => {
  const root = repoWithRun();
  try {
    const res = runHook({ command: `rm -rf ${RUN}\n# then more` }, root);
    assert.strictEqual(res.status, 2);
    assert.ok(res.stderr.includes(`Refused: rm -rf ${RUN} # then more`), res.stderr);
    const long = runHook({ command: `rm -rf ${RUN} ${'x'.repeat(500)}` }, root);
    const quoted = /Refused: (.*)/.exec(long.stderr)[1];
    assert.ok(quoted.length <= 301 && quoted.endsWith('…'), quoted);
  } finally {
    rmDir(root);
  }
});

test('malformed stdin exits 0 (never wedges the whole session)', () => {
  assert.strictEqual(runScript(SCRIPT, [], { input: 'not json' }).status, 0);
  assert.strictEqual(runScript(SCRIPT, [], { input: '' }).status, 0);
});

test('a tool call with neither a path nor a command is ignored', () => {
  const root = repoWithRun();
  try {
    assert.strictEqual(runHook({ pattern: 'TODO' }, root).status, 0);
  } finally {
    rmDir(root);
  }
});

// GATE A/C is only a fence if code matches edits against the profile's riskPaths: an edit
// under a risk-tier glob must be denied until a human's clearance for that area is RECORDED.
function repoWithRiskPaths(riskPaths, cleared) {
  const root = mkFakeRepo({ verify: { test: 'node tests/run.js' }, riskPaths });
  const runDir = path.join(root, RUN);
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, 'budget.json'), '{}');
  if (cleared) {
    fs.writeFileSync(
      path.join(runDir, 'clearances.json'),
      JSON.stringify({ cleared: cleared.map((glob) => ({ glob, reason: 'test', at: 'now' })) })
    );
  }
  return root;
}

// Two runs in flight, each in its own worktree, each clearing its own area: a clearance opens its
// area only in the worktree of the run that recorded it.
test('a clearance opens its area in its own run\'s worktree only', () => {
  const { spawnSync } = require('node:child_process');
  const base = mkTmpDir('tl-scoped');
  const main = path.join(base, 'main');
  const git = (cwd, args) => assert.strictEqual(spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).status, 0);
  try {
    fs.mkdirSync(path.join(main, '.agents'), { recursive: true });
    git(main, ['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(main, '.agents', 'ticket-loop.config.json'), JSON.stringify({ verify: { test: 'x' }, riskPaths: ['lib/auth/**', 'db/migrations/**'] }));
    fs.writeFileSync(path.join(main, '.gitignore'), '.agents/ticket-runs/\n');
    fs.writeFileSync(path.join(main, 'README.md'), 'x\n');
    git(main, ['add', '-A']);
    git(main, ['commit', '-qm', 'base']);
    const wt = {};
    for (const [ticket, glob] of [['PROJ-1', 'lib/auth/**'], ['PROJ-2', 'db/migrations/**']]) {
      wt[ticket] = path.join(base, ticket);
      git(main, ['worktree', 'add', '-q', wt[ticket], '-b', `ticket/${ticket}`]);
      const runDir = path.join(main, '.agents', 'ticket-runs', ticket);
      fs.mkdirSync(runDir, { recursive: true });
      fs.writeFileSync(path.join(runDir, 'budget.json'), '{}');
      fs.writeFileSync(path.join(runDir, 'clearances.json'), JSON.stringify({ cleared: [{ glob, reason: 'test', at: 'now' }] }));
    }
    const edit = (tree, rel) => runHook({ file_path: path.join(wt[tree], rel) }, wt[tree]).status;
    assert.strictEqual(edit('PROJ-1', 'lib/auth/login.js'), 0, 'PROJ-1 cleared lib/auth in its own worktree');
    assert.strictEqual(edit('PROJ-2', 'db/migrations/001.sql'), 0, 'PROJ-2 cleared db/migrations in its own worktree');
    assert.strictEqual(edit('PROJ-2', 'lib/auth/login.js'), 2, 'PROJ-1\'s clearance opened lib/auth in PROJ-2\'s worktree');
    assert.strictEqual(edit('PROJ-1', 'db/migrations/001.sql'), 2, 'PROJ-2\'s clearance opened db/migrations in PROJ-1\'s worktree');

    const shell = (tree, command) => runHook({ command }, wt[tree]).status;
    assert.strictEqual(shell('PROJ-1', 'echo x > lib/auth/login.js'), 0);
    assert.strictEqual(shell('PROJ-2', 'echo x > lib/auth/login.js'), 2, 'a shell write in the other run\'s worktree is not cleared');
    assert.strictEqual(shell('PROJ-1', `echo x > ${path.join(wt['PROJ-2'], 'lib', 'auth', 'login.js').replace(/\\/g, '/')}`), 2, 'naming the other worktree from this one is not cleared');
  } finally {
    for (const t of ['PROJ-1', 'PROJ-2']) spawnSync('git', ['-C', main, 'worktree', 'remove', '--force', path.join(base, t)]);
    rmDir(base);
  }
});

test('an edit under a riskPaths glob is denied while a run is active', () => {
  const root = repoWithRiskPaths(['lib/ui/auth/**', '**/migrations/**', 'pubspec.yaml']);
  try {
    for (const f of ['lib/ui/auth/login_screen.dart', 'db/migrations/003_add_users.sql', 'pubspec.yaml']) {
      const res = runHook({ file_path: f }, root);
      assert.strictEqual(res.status, 2, `${f} is risk-tier and must be denied:\n${res.stderr}`);
      assert.match(res.stderr, /risk-tier path/);
    }
  } finally {
    rmDir(root);
  }
});

// A gate armed by a run this session never started is still a gate; the denial says whose run
// it is, or the operator learns nothing except that the harness is in the way.
test('a denial names the open run that arms it when another session started that run', () => {
  const root = mkFakeRepo({ verify: { test: 'x' }, riskPaths: ['pubspec.yaml'] });
  try {
    const runDir = path.join(root, RUN);
    fs.mkdirSync(runDir, { recursive: true });
    assert.strictEqual(ledger(root, ['init', runDir, 'abc']).status, 0);
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'implementer: C1', '--session', 's1']).status, 0);

    const own = runHook({ file_path: 'pubspec.yaml' }, root, { session_id: 's1' });
    assert.strictEqual(own.status, 2);
    assert.ok(!own.stderr.includes('Arming this gate'), own.stderr);

    const other = runHook({ file_path: 'pubspec.yaml' }, root, { session_id: 's2' });
    assert.strictEqual(other.status, 2, 'still denied: the fence does not care who is editing');
    assert.ok(other.stderr.includes('Arming this gate') && other.stderr.includes('another session'), other.stderr);
    assert.ok(other.stderr.includes('archive'), other.stderr);

    const cmd = runHook({ command: `echo x > ${RUN}/done.md` }, root, { session_id: 's2' });
    assert.strictEqual(cmd.status, 2);
    assert.ok(cmd.stderr.includes('Arming this gate'), cmd.stderr);
  } finally {
    rmDir(root);
  }
});

test('ordinary paths are untouched by riskPaths', () => {
  const root = repoWithRiskPaths(['lib/ui/auth/**']);
  try {
    for (const f of ['lib/ui/profile/profile_screen.dart', 'test/ui/profile_test.dart', 'README.md']) {
      assert.strictEqual(runHook({ file_path: f }, root).status, 0, `${f} must stay editable`);
    }
  } finally {
    rmDir(root);
  }
});

test('a recorded clearance unlocks only the area it names', () => {
  const root = repoWithRiskPaths(['lib/ui/auth/**', '**/migrations/**'], ['lib/ui/auth/**']);
  try {
    assert.strictEqual(runHook({ file_path: 'lib/ui/auth/login_screen.dart' }, root).status, 0, 'cleared area opens');
    assert.strictEqual(
      runHook({ file_path: 'db/migrations/003_add_users.sql' }, root).status,
      2,
      'an uncleared area stays shut — clearance is per-glob, not a blanket'
    );
  } finally {
    rmDir(root);
  }
});

test('a malformed clearance mirror denies rather than opening everything', () => {
  const root = repoWithRiskPaths(['lib/ui/auth/**']);
  try {
    fs.writeFileSync(path.join(root, RUN, 'clearances.json'), '{ not json');
    assert.strictEqual(runHook({ file_path: 'lib/ui/auth/login_screen.dart' }, root).status, 2);
  } finally {
    rmDir(root);
  }
});

test('with guard "always", risk paths and the profile are fenced in a session with no run', () => {
  const root = mkFakeRepo({ verify: { test: 'x' }, riskPaths: ['lib/ui/auth/**'], guard: 'always' });
  const shell = (command) => runHook({ command }, root, { tool_name: 'Bash' }).status;
  try {
    const edit = runHook({ file_path: 'lib/ui/auth/login_screen.dart' }, root);
    assert.strictEqual(edit.status, 2, 'an edit under a risk path goes through outside a run');
    assert.match(edit.stderr, /"guard" to "always"/);
    assert.doesNotMatch(edit.stderr, /ledger\.js clear/, 'there is no run to clear it in');
    assert.strictEqual(runHook({ file_path: path.join(root, 'lib', 'ui', 'auth', 'x.dart') }, root).status, 2, 'the same area by a full path');
    assert.strictEqual(shell("sed -i 's/a/b/' lib/ui/auth/login_screen.dart"), 2, 'a shell rewrite');
    assert.strictEqual(shell('echo x > lib/ui/auth/new.dart'), 2, 'a redirect');
    assert.strictEqual(runHook({ file_path: '.agents/ticket-loop.config.json' }, root).status, 2, 'the profile that sets the guard');
    assert.strictEqual(shell("sed -i 's/always/run/' .agents/ticket-loop.config.json"), 2, 'the profile, through the shell');
    assert.strictEqual(runHook({ file_path: 'lib/ui/home.dart' }, root).status, 0, 'ordinary work is refused');
    assert.strictEqual(shell('cat lib/ui/auth/login_screen.dart'), 0, 'reading a guarded file is refused');
    assert.strictEqual(shell("sed -i 's/a/b/' lib/ui/home.dart"), 0, 'an ordinary shell write is refused');
  } finally {
    rmDir(root);
  }
});

test('riskPaths do not apply when no run is active', () => {
  const root = mkFakeRepo({ verify: { test: 'x' }, riskPaths: ['lib/ui/auth/**'] });
  try {
    assert.strictEqual(
      runHook({ file_path: 'lib/ui/auth/login_screen.dart' }, root).status,
      0,
      'outside a run this hook must not police ordinary development'
    );
  } finally {
    rmDir(root);
  }
});

// The mechanism guarding the file the hook trusts. Without this line in FROZEN_PATH_PATTERNS,
// a single Write to clearances.json forges a blanket clearance and skips ledger.js entirely.
test('the clearance mirror itself cannot be written directly', () => {
  const root = repoWithRiskPaths(['lib/ui/auth/**']);
  try {
    const res = runHook({ file_path: `${RUN}/clearances.json` }, root);
    assert.strictEqual(res.status, 2, `forging the mirror must be denied:\n${res.stderr}`);
    assert.match(res.stderr, /frozen run artifact/);
  } finally {
    rmDir(root);
  }
});

// Clearance is matched against the riskPath glob, not the file path — otherwise one broad
// pattern covering the file opens every risk area at once.
test('a broad clearance pattern does not open areas it was not granted for', () => {
  for (const cleared of [['**'], ['db/**'], ['lib/**']]) {
    const root = repoWithRiskPaths(['lib/ui/auth/**', '**/migrations/**'], cleared);
    try {
      for (const f of ['lib/ui/auth/login_screen.dart', 'db/migrations/003_add_users.sql']) {
        assert.strictEqual(
          runHook({ file_path: f }, root).status,
          2,
          `cleared=${JSON.stringify(cleared)} must not open ${f} — it is not a declared riskPath`
        );
      }
    } finally {
      rmDir(root);
    }
  }
});

// A path under two declared riskPaths needs EVERY area cleared, and the outcome must not depend
// on the order the globs appear in the profile — a `find`-on-first-match made it order-dependent.
test('a path in two risk areas stays denied until every area it matches is cleared', () => {
  const f = 'db/migrations/003_add_users.sql'; // matches both db/** and **/migrations/**
  for (const order of [['db/**', '**/migrations/**'], ['**/migrations/**', 'db/**']]) {
    const partial = repoWithRiskPaths(order, ['db/**']);
    try {
      assert.strictEqual(
        runHook({ file_path: f }, partial).status,
        2,
        `order ${JSON.stringify(order)}: clearing only one of two areas must still deny`
      );
    } finally {
      rmDir(partial);
    }
    const full = repoWithRiskPaths(order, ['db/**', '**/migrations/**']);
    try {
      assert.strictEqual(
        runHook({ file_path: f }, full).status,
        0,
        `order ${JSON.stringify(order)}: clearing both areas must open the path`
      );
    } finally {
      rmDir(full);
    }
  }
});

// The name of a harness script is not the harness: a lookalike under that name runs whatever
// it contains, so the hook sanctions only the file beside its own install.
test('a sanctioned call runs only the installed harness script, not a lookalike that shares its name', () => {
  const root = repoWithRun();
  try {
    const real = path.join(SCRIPTS_DIR, 'ledger.js');
    assert.strictEqual(runHook({ command: `node "${real}" status ${RUN}` }, root).status, 0);
    assert.strictEqual(
      runHook({ command: `node "${path.join(SCRIPTS_DIR, 'notify.js')}" ask "clear lib/auth?" --option yes --option no --run ${RUN}` }, root).status,
      0
    );
    for (const cmd of [
      `node evil/ledger.js close ${RUN}`,
      `node "${path.join(root, 'ledger.js')}" close ${RUN}`,
      `node my-ledger.js close ${RUN}`,
      `node -r ./evil.js "${real}" status ${RUN}`,
      `node "${real}" approval ${RUN} --choice 1`,
    ]) {
      const res = runHook({ command: cmd }, root);
      assert.strictEqual(res.status, 2, `should block: ${cmd}`);
    }
  } finally {
    rmDir(root);
  }
});

test('a Read of the chain key or the signing key is refused, and every other Read passes', () => {
  const root = repoWithRun();
  try {
    const read = (file_path) => runHook({ file_path }, root, { tool_name: 'Read' }).status;
    assert.strictEqual(read('.git/ticket-loop/PROJ-1/key'), 2);
    assert.strictEqual(read(path.join(root, '.git', 'ticket-loop', 'PROJ-1', 'key::$DATA')), 2);
    assert.strictEqual(read(path.join(os.homedir(), '.claude', 'ticket-loop', 'signing', 'ed25519.pem')), 2);
    assert.strictEqual(read(`${RUN}/done.md`), 0, 'a Read is not a write: the frozen contract is readable');
    assert.strictEqual(read('.agents/ticket-loop.config.json'), 0);
    assert.strictEqual(read('.git/ticket-loop/PROJ-1/chain.jsonl'), 0);
    const grep = (p) => runHook({ pattern: '.', path: p }, root, { tool_name: 'Grep' }).status;
    assert.strictEqual(grep('.git/ticket-loop'), 2);
    assert.strictEqual(grep('src'), 0);
  } finally {
    rmDir(root);
  }
});

test('a shell write to a risk-tier path is denied while a run is active, as the Edit is', () => {
  const root = repoWithRiskPaths(['lib/ui/auth/**']);
  try {
    const res = runHook({ command: 'echo x > lib/ui/auth/login_screen.dart' }, root);
    assert.strictEqual(res.status, 2, res.stderr);
    assert.match(res.stderr, /risk-tier path/);
    assert.strictEqual(runHook({ command: 'cat lib/ui/auth/login_screen.dart' }, root).status, 0);
  } finally {
    rmDir(root);
  }
  const cleared = repoWithRiskPaths(['lib/ui/auth/**'], ['lib/ui/auth/**']);
  try {
    assert.strictEqual(runHook({ command: 'echo x > lib/ui/auth/login_screen.dart' }, cleared).status, 0);
  } finally {
    rmDir(cleared);
  }
});

test('a Write naming a frozen file through a stream suffix or a trailing dot is refused', () => {
  const root = repoWithRun();
  try {
    for (const f of [`${RUN}/done.md::$DATA`, `${RUN}/done.md.`, `${RUN}/done.md `, `${RUN}/budget.json:x`]) {
      assert.strictEqual(runHook({ file_path: f }, root).status, 2, `should block ${JSON.stringify(f)}`);
    }
  } finally {
    rmDir(root);
  }
});

// The premise of the test above, on the filesystem that has it.
test('on Windows a stream-suffixed write lands on the file itself', { skip: process.platform !== 'win32' }, () => {
  const dir = mkTmpDir('tl-ads');
  try {
    const file = path.join(dir, 'done.md');
    fs.writeFileSync(file, 'frozen');
    fs.writeFileSync(`${file}::$DATA`, 'forged');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'forged');
  } finally {
    rmDir(dir);
  }
});

test("the hook lets the profile's analyzer name a folder above a risk area mid-run", () => {
  const root = mkFakeRepo({ verify: { analyze: 'dart analyze', test: 'flutter test' }, riskPaths: ['lib/ui/auth/**'] });
  try {
    const runDir = path.join(root, RUN);
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, 'budget.json'), '{}');
    assert.strictEqual(runHook({ command: 'dart analyze lib/ | grep -E "error|warning"' }, root).status, 0);
    assert.strictEqual(runHook({ command: 'dart analyze --fix lib/' }, root).status, 2, 'a flag the profile does not give is a write');
  } finally {
    rmDir(root);
  }
});
