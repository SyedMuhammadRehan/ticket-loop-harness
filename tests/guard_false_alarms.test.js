'use strict';
// The write guard refused read-only commands a real run needed (its papercuts), and let an
// interpreter write into a risk area. Each allowed case below is one of those refusals; each
// refused case is the write next to it that must stay refused.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const policy = require('../plugins/ticket-loop/hooks/guard_policy.js');
const { HOOKS_DIR, mkTmpDir, rmDir, runScript, ledger } = require('./helpers.js');

const REPO = 'C:/work/app';
const WT = 'C:/work/app-ticket-T-1';
const PUB = 'C:/Users/me/AppData/Local/Pub/Cache/git/kit-58d6';
const STAR = String.fromCharCode(42);
const opts = { runActive: true, cwd: REPO, repoDirs: [REPO, WT], riskPaths: ['lib/ui/auth/**', 'src/auth/**', 'package.json'], cleared: [] };
const denied = (cmd) => policy.commandVerdict(cmd, opts);

// A real run's refused command, word for word but the file path: escaped quotes inside a
// double-quoted program do not end it.
test('a regex inside a quoted interpreter program is not a filename wildcard', () => {
  const cmd = String.raw`node -e "
const a=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));const t=a.map(x=>x.text).join('');
const lines=t.split('\n');
for(const l of lines){const m=l.match(/^(\s*)<(frame|instance|section|group)[^>]*id=\"([^\"]+)\"[^>]*name=\"([^\"]*)\"[^>]*width=\"([^\"]+)\"[^>]*height=\"([^\"]+)\"/);if(m&&m[1].length<=4)console.log(m[1].length,m[3],m[4],m[5],m[6]);}
" "C:/x/meta.txt"`;
  assert.strictEqual(denied(cmd), null, JSON.stringify(denied(cmd)));
  // Outside a run the hook passes no repo directories; the namespace default-deny still applies.
  const bare = policy.commandVerdict(cmd, { runActive: false, cwd: REPO });
  assert.strictEqual(bare, null, JSON.stringify(bare));
});

test('a quoted search pattern after cd into a folder outside the repo is not a wildcard on the repo', () => {
  const cmd = `cd ${PUB}/lib/src; for k in sizeSm sizeLg; do echo "$k => $(grep -o "$k[A-Za-z]${STAR}: [0-9.]${STAR}" dims.dart | sort -u)"; done`;
  assert.strictEqual(denied(cmd), null, JSON.stringify(denied(cmd)));
});

test('relative paths after cd into a folder outside the repo do not name the repo', () => {
  const cmd =
    `cd ${PUB}; grep -rl tabPadding lib | head -3; F=$(grep -rl tabPadding lib | head -1); ` +
    `node -e "console.log(require('fs').readFileSync(process.argv[1],'utf8').length)" "$F"`;
  assert.strictEqual(denied(cmd), null, JSON.stringify(denied(cmd)));
});

test('an absolute path outside the repo and its worktrees is not a risk area, whatever it ends in', () => {
  const cmd = `node -e "console.log(require('fs').readFileSync('${PUB}/lib/ui/auth/login.dart','utf8').length)"`;
  assert.strictEqual(denied(cmd), null, JSON.stringify(denied(cmd)));
});

test('staging and committing the slice do not write the files they name', () => {
  const cmd = `cd ${WT}; git add -- lib/ui test/ui; git status --short | head; git commit -q -m "wip(T-1): C1 green"`;
  assert.strictEqual(denied(cmd), null, JSON.stringify(denied(cmd)));
});

test('an interpreter program that writes into a risk area is refused', () => {
  for (const cmd of [
    `node -e "require('fs').writeFileSync('src/auth/tokens.js','x')"`,
    `python -c "open('src/auth/tokens.py','w').write('x')"`,
    `cd ${WT}; node -e "require('fs').writeFileSync('lib/ui/auth/login.dart','x')"`,
    `node -e "require('fs').writeFileSync('${WT}/src/auth/tokens.js','x')"`,
  ]) {
    const v = denied(cmd);
    assert.ok(v && /risk-tier/.test(v.reason), `should be refused as a risk write: ${cmd}\n${JSON.stringify(v)}`);
  }
});

// Directory tracking only ever relaxes a check for a statement it can place outside the repo. Each
// of these hides a write into a risk area behind a directory change it cannot follow, or climbs
// back into the repo, and each stays refused.
test('a write hidden behind a directory change the guard cannot follow stays refused', () => {
  for (const cmd of [
    `cd ${PUB}; popd; rm -rf src/auth`,
    `cd ${PUB}; cd -; rm -rf src/auth`,
    `cd ${PUB}; (cd ${REPO} && rm -rf src/auth)`,
    `cd ${PUB}; git -C ${REPO} checkout -- src/auth/tokens.js`,
    `cd ${PUB}; source ./setup.sh; rm -rf src/auth`,
    `cd "$HOME"; rm -rf src/auth`,
    `cd ${PUB}; rm -rf ../../../../../../../../work/app/src/auth`,
    `cd ${PUB}; cd ${REPO}; rm -rf src/auth`,
    `cd ${WT}/..; rm -rf app/src/auth/tokens.js`,
    `cd ${PUB}; rm -rf ../../../../../../../../work/app/.ag${STAR}`,
  ]) {
    assert.ok(denied(cmd), `should stay refused: ${cmd}`);
  }
});

// Through the hook, with a real repo, a worktree and an open run: the hook finds the repo and its
// worktrees itself, so a folder outside both is told apart from the worktree.
test('the hook tells a folder outside the repo from the run worktree', () => {
  const base = mkTmpDir('tl-fa');
  const main = path.join(base, 'main');
  const wt = path.join(base, 'wt');
  const outside = path.join(base, 'cache', 'kit');
  const git = (cwd, args) => assert.strictEqual(spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).status, 0);
  try {
    fs.mkdirSync(path.join(main, 'lib', 'auth'), { recursive: true });
    fs.mkdirSync(path.join(outside, 'lib', 'auth'), { recursive: true });
    spawnSync('git', ['init', '-q', '-b', 'main', main]);
    fs.mkdirSync(path.join(main, '.agents'));
    fs.writeFileSync(path.join(main, '.agents', 'ticket-loop.config.json'), JSON.stringify({ verify: { test: 'x' }, riskPaths: ['lib/auth/**'] }));
    fs.writeFileSync(path.join(main, '.gitignore'), '.agents/ticket-runs/\n');
    fs.writeFileSync(path.join(main, 'lib', 'auth', 'login.js'), '1\n');
    git(main, ['add', '-A']);
    git(main, ['commit', '-qm', 'base']);
    git(main, ['worktree', 'add', '-q', wt, '-b', 'ticket/T-1']);
    const runDir = path.join(main, '.agents', 'ticket-runs', 'T-1');
    fs.mkdirSync(runDir, { recursive: true });
    assert.strictEqual(ledger(main, ['init', runDir]).status, 0);
    const hook = (command) =>
      runScript(path.join(HOOKS_DIR, 'freeze_guard.js'), [], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: main }), cwd: main });
    const slash = (p) => p.replace(/\\/g, '/');
    assert.strictEqual(hook(`cd ${slash(outside)}; node -e "console.log(require('fs').readdirSync('lib/auth'))"`).status, 0, 'a folder outside the repo');
    assert.strictEqual(hook(`cd ${slash(wt)}; git add -- lib; git commit -q -m wip`).status, 0, 'staging in the worktree');
    assert.strictEqual(hook(`cd ${slash(wt)}; node -e "require('fs').writeFileSync('lib/auth/login.js','x')"`).status, 2, 'a write in the worktree risk area');
  } finally {
    spawnSync('git', ['-C', main, 'worktree', 'remove', '--force', wt]);
    rmDir(base);
  }
});

test('the writes next to the allowed cases stay refused', () => {
  for (const cmd of [
    `rm -rf .ag${STAR}`,
    `echo "$(rm -rf .ag${STAR})"`,
    `cd ${WT}; sed -i 's/a/b/' src/auth/tokens.js`,
    `git checkout -- src/auth/tokens.js`,
    `cd ${PUB}; rm -rf ${WT}/src/auth`,
    `cd ..; rm -rf app/src/auth/tokens.js`,
  ]) {
    assert.ok(denied(cmd), `should stay refused: ${cmd}`);
  }
});

test("the profile's check commands may name a folder above a risk area; a fix flag or a redirect may not", () => {
  const checks = { ...opts, checkCommands: ['dart analyze', 'flutter test --exclude-tags golden'] };
  const verdict = (cmd) => policy.commandVerdict(cmd, checks);
  for (const ok of ['dart analyze lib/ | grep -E "error|warning" | head -20', 'dart analyze lib 2>&1 | tail -5', 'flutter test --exclude-tags golden lib/ui']) {
    assert.strictEqual(verdict(ok), null, `${ok}: ${JSON.stringify(verdict(ok))}`);
  }
  assert.notStrictEqual(denied('dart analyze lib/ | grep error'), null, 'without the profile commands the old rule stands');
  for (const bad of ['dart analyze --fix lib/', 'dart analyze lib/ > lib/ui/auth/report.txt', 'dart analyze lib/ | tee lib/ui/auth/out.txt', 'dart format lib/', 'flutter test lib/ && rm -rf lib/ui/auth']) {
    assert.notStrictEqual(verdict(bad), null, `${bad} must stay refused`);
  }
});

test("a product's own ledger.js or chain.js is not the harness's, and the harness's own stays refused however it is spelled", () => {
  const { commandVerdict } = require(path.join(HOOKS_DIR, 'guard_policy.js'));
  const verdict = (cmd) => commandVerdict(cmd, { runActive: true, harnessDirs: [], cwd: 'C:/w/ticket-L03', shell: 'bash' });
  for (const cmd of [
    'sed -i s/a/b/ src/ledger.js',
    'cp /tmp/x.js ../ticket-L03/src/ledger.js',
    'node fix.js "src/ledger.js" src/refunds.js',
    'cp /tmp/x.js src\\domain\\chain.js',
  ]) assert.strictEqual(verdict(cmd), null, cmd);
  for (const cmd of [
    'sed -i s/a/b/ ledger.js',
    'sed -i s/a/b/ ./ledger.js',
    'sed -i s/a/b/ scripts/ledger.js',
    'sed -i s/a/b/ src/../ledger.js',
    'sed -i s/a/b/ scripts//ledger.js',
    'sed -i s/a/b/ scripts/./ledger.js',
    'sed -i s/a/b/ scr""ipts/ledger.js',
    'sed -i s/a/b/ s\\cripts/ledger.js',
    'sed -i s/a/b/ $D/ledger.js',
    'sed -i s/a/b/ s*/ledger.js',
    'sed -i s/a/b/ src/ledger.js scripts/chain.js',
    'cp /tmp/x.js src/validate_done.js',
  ]) assert.notStrictEqual(verdict(cmd), null, cmd);
});

test("the profile's own check aimed at a folder reads it, and one that rewrites files does not get the same pass", () => {
  const { commandVerdict } = require(path.join(HOOKS_DIR, 'guard_policy.js'));
  const verdict = (cmd, check) => commandVerdict(cmd, { runActive: true, riskPaths: ['server/auth/**'], checkCommands: [check], harnessDirs: [], cwd: 'C:/w/t', shell: 'bash' });
  for (const [cmd, check] of [
    ['npx eslint server', 'npx eslint .'],
    ['npx eslint server/auth server/app.ts', 'npx eslint .'],
    ['go vet ./server/...', 'go vet ./...'],
  ]) assert.strictEqual(verdict(cmd, check), null, cmd);
  for (const [cmd, check] of [
    ['npx eslint --fix server', 'npx eslint .'],
    ['npx eslint server --fix', 'npx eslint .'],
    ['npx eslint --fix server/auth', 'npx eslint --fix .'],
    ['npx prettier --write server/auth', 'npx prettier --write .'],
    ['npx eslint server > server/auth/out.txt', 'npx eslint .'],
    ['npx rimraf server', 'npx eslint .'],
  ]) assert.notStrictEqual(verdict(cmd, check), null, cmd);
});
