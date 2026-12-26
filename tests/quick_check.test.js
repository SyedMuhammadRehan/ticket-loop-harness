'use strict';
// `quick.js contract` freezes a small ticket's done-list and `quick.js check` verifies the change
// and hands back the judge's prompt, each through the commands the full path runs one by one.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { rmDir, judge, ledger, draftOf, PASSES, FAILS, SCRIPTS_DIR, HOOKS_DIR } = require('./helpers.js');
const { TICKET, FIX, git, profileOf, begun, built } = require('./quick_helpers.js');
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));
const { unfilledPlaceholders } = require(path.join(HOOKS_DIR, 'dispatch_guard.js'));

const PLACEHOLDER = /\{[A-Z][A-Z0-9_]{2,}\}/;

// The brief the printed dispatch names, as the judge will read it.
function promptOf(stdout) {
  const m = /\nprompt: Your whole task is the judge brief at (\S+\.md)\./.exec(stdout);
  assert.ok(m, `no brief named in:\n${stdout}`);
  return fs.readFileSync(m[1], 'utf8');
}

test('contract gates the brief, validates, freezes and scopes every criterion in one call', () => {
  const env = begun();
  try {
    const res = env.contract(['--files', 'src/**,tests.js']);
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.deepStrictEqual(env.gates(), ['intake', 'freeze', 'validate']);
    assert.deepStrictEqual(
      chain.ofKind(env.runDir, 'slice').map((r) => [r.payload.id, r.payload.files]),
      [['C1', ['src/**', 'tests.js']], ['C2', ['src/**', 'tests.js']]]
    );
    assert.ok(fs.existsSync(path.join(env.runDir, 'done.approved.md')));
    assert.match(res.stdout, /next: .*ledger\.js red .*quick\.js check/);
  } finally {
    rmDir(env.parent);
  }
});

test('contract refuses a manual or runtime criterion and freezes nothing', async (t) => {
  const extra = { manual: '- [ ] C3 (manual): the total looks right on the invoice', runtime: '- [ ] C3 (runtime): no console errors on /invoice | run: playwright:invoice' };
  for (const [kind, line] of Object.entries(extra)) {
    await t.test(kind, () => {
      const env = begun({ draft: draftOf().replace('## Tokens', `${line}\n## Tokens`) });
      try {
        const res = env.contract();
        assert.strictEqual(res.status, 1, res.stdout + res.stderr);
        assert.match(res.stderr, new RegExp(`C3 .*${kind}`));
        assert.match(res.stderr, /quick\.js escalate/);
        assert.deepStrictEqual(env.gates(), []);
        assert.strictEqual(fs.existsSync(path.join(env.runDir, 'done.approved.md')), false);
      } finally {
        rmDir(env.parent);
      }
    });
  }
});

test('contract needs the files the change may touch, and a run to freeze', () => {
  const env = begun();
  try {
    for (const args of [[env.runDir], [path.join(env.root, '.agents', 'ticket-runs', 'NOPE'), '--files', 'src/**']]) {
      const res = env.quick('contract', args);
      assert.strictEqual(res.status, 1, res.stdout + res.stderr);
    }
    assert.deepStrictEqual(env.gates(), []);
  } finally {
    rmDir(env.parent);
  }
});

test('contract run again after the freeze records nothing twice', () => {
  const env = begun();
  try {
    assert.strictEqual(env.contract().status, 0);
    const before = env.kinds();
    const again = env.contract();
    assert.strictEqual(again.status, 0, again.stdout + again.stderr);
    assert.deepStrictEqual(env.kinds(), before);
  } finally {
    rmDir(env.parent);
  }
});

test("check commits, runs the suite and every criterion, records the decisions and the verify gate, and prints the judge's prompt", () => {
  const env = built({ profile: profileOf({ attribution: { commitTrailer: 'Assisted-by: the loop' } }) });
  try {
    const res = env.check(['--decision', 'C1: half-cents round up | why: the ticket says nearest', '--decision', 'C2: no new lint rule | why: none is asked for']);
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.strictEqual(git(env.wt, ['status', '--porcelain']), '');
    assert.strictEqual(git(env.wt, ['log', '-1', '--format=%s']), `wip(${TICKET}): quick`);
    assert.match(git(env.wt, ['log', '-1', '--format=%b']), /Assisted-by: the loop/);
    assert.strictEqual(env.count('suite'), 1);
    assert.deepStrictEqual(chain.ofKind(env.runDir, 'check').map((r) => [r.payload.id, r.payload.result, r.payload.by]), [['C1', 'PASS', 'command'], ['C2', 'PASS', 'command']]);
    assert.strictEqual(env.count('decision'), 2);
    assert.deepStrictEqual(env.gates(), ['intake', 'freeze', 'validate', 'verify']);
    assert.strictEqual(env.count('scope'), 1);

    assert.match(res.stdout, /^subagent_type: ticket-loop:ticket-loop-qa$/m);
    assert.match(res.stdout, /^description: qa: contract \[focused\]$/m);
    const prompt = promptOf(res.stdout);
    assert.doesNotMatch(prompt, PLACEHOLDER);
    assert.deepStrictEqual(unfilledPlaceholders({ prompt, description: 'qa: contract [focused]' }), []);
    // The judge runs these in bash, where a backslash is an escape; git names the worktree by its real path.
    const slashed = (p) => p.replace(/\\/g, '/');
    assert.doesNotMatch(prompt.slice(0, prompt.indexOf('## What you are judging')), /\\/, 'no path in the instructions carries a backslash');
    assert.doesNotMatch(prompt, /ledger\.js verdict [^\n]*\\[A-Za-z]/);
    for (const part of [slashed(env.runDir), slashed(fs.realpathSync.native(env.wt)), env.base, slashed(SCRIPTS_DIR), TICKET, '+module.exports = (n) => Math.round(n * 100) / 100;', 'C1 PASS by command', 'skip the wider sweep']) {
      assert.ok(prompt.includes(part), `the prompt lacks "${part}"`);
    }
  } finally {
    rmDir(env.parent);
  }
});

test('check with commits off commits nothing and holds the checks against the files', () => {
  const env = built({ profile: profileOf({ commits: false }) });
  try {
    const res = env.check();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.strictEqual(git(env.wt, ['rev-parse', 'HEAD']), env.base);
    assert.notStrictEqual(git(env.wt, ['status', '--porcelain']), '');
    assert.ok(env.gates().includes('verify'));
    assert.ok(promptOf(res.stdout).includes('+module.exports = (n) => Math.round(n * 100) / 100;'));
  } finally {
    rmDir(env.parent);
  }
});

test('a change too large to paste reaches the judge as a summary and the commands to read it', () => {
  const env = built({ profile: profileOf({ dispatchPolicy: { promptBudgetChars: 200 }, quick: { maxFiles: 6, maxLines: 5000 } }) });
  try {
    env.edit(`${FIX}${Array.from({ length: 300 }, (_, i) => `// row ${i} of the rounding table\n`).join('')}`);
    const res = env.check();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    const prompt = promptOf(res.stdout);
    assert.ok(!prompt.includes('row 250 of the rounding table'), 'the diff itself is left out');
    assert.ok(prompt.includes('src/tax.js'), 'the stat names the file');
    assert.ok(prompt.includes(`diff ${env.base}..HEAD`), 'and the judge is given the command');
  } finally {
    rmDir(env.parent);
  }
});

test('check stops at a failing criterion, records the FAIL and no verify gate', () => {
  const env = built({ draft: draftOf(FAILS, PASSES) });
  try {
    const res = env.check();
    assert.notStrictEqual(res.status, 0);
    assert.match(res.stderr, /C1/);
    assert.deepStrictEqual(chain.ofKind(env.runDir, 'check').map((r) => [r.payload.id, r.payload.result]), [['C1', 'FAIL']]);
    assert.ok(!env.gates().includes('verify'));
    assert.strictEqual(env.count('scope'), 0);
    assert.doesNotMatch(res.stdout, /prompt:/);

    const again = env.check();
    assert.notStrictEqual(again.status, 0, 'the suite ran on these files, and they are still not verified');
    assert.doesNotMatch(again.stdout, /prompt:/);
    assert.ok(!env.gates().includes('verify'));
  } finally {
    rmDir(env.parent);
  }
});

test('check with no decision is refused', () => {
  const env = built();
  try {
    const before = env.kinds();
    const res = env.check([]);
    assert.strictEqual(res.status, 1);
    assert.match(res.stderr, /--decision/);
    assert.deepStrictEqual(env.kinds(), before);
    assert.strictEqual(git(env.wt, ['rev-parse', 'HEAD']), env.base, 'nothing was committed');
  } finally {
    rmDir(env.parent);
  }
});

test("check after a BLOCK refuses without the open judge's figures, and with them records the outcome and prints a DELTA prompt", () => {
  const env = built();
  try {
    assert.strictEqual(env.check().status, 0);
    const blocked = judge(env.root, env.runDir, 'BLOCK');
    assert.strictEqual(blocked.status, 0, blocked.stderr);
    env.edit(`${FIX}// half-cents round up\n`);

    const before = env.kinds();
    const bare = env.check();
    assert.strictEqual(bare.status, 1, bare.stdout + bare.stderr);
    assert.match(bare.stderr, /--tokens .*--ms/);
    assert.deepStrictEqual(env.kinds(), before);

    const res = env.check(['--decision', 'none', '--tokens', '1200', '--ms', '3400']);
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    const outcome = chain.last(env.runDir, 'outcome');
    assert.deepStrictEqual([outcome.payload.outcome, outcome.payload.tokens, outcome.payload.ms], ['ok', 1200, 3400]);
    assert.strictEqual(outcome.payload.dispatchSeq, chain.last(env.runDir, 'dispatch').seq);
    assert.match(res.stdout, /^description: qa: contract \[delta\]$/m);
    const prompt = promptOf(res.stdout);
    assert.doesNotMatch(prompt, PLACEHOLDER);
    assert.ok(prompt.includes('fixture finding'), 'the prior findings are given verbatim');
    assert.ok(prompt.includes(`verdict seq ${chain.last(env.runDir, 'verdict').seq}`));
    assert.ok(prompt.includes('+// half-cents round up'));
    assert.strictEqual(env.count('gate', (r) => r.payload.stage === 'verify'), 2);
  } finally {
    rmDir(env.parent);
  }
});

test('check run twice on unchanged files adds no second verify gate', () => {
  const env = built();
  try {
    assert.strictEqual(env.check().status, 0);
    const again = env.check();
    assert.strictEqual(again.status, 0, again.stdout + again.stderr);
    assert.strictEqual(env.count('gate', (r) => r.payload.stage === 'verify'), 1);
    assert.strictEqual(env.count('suite'), 1);
    assert.strictEqual(env.count('check'), 2);
    assert.strictEqual(env.count('decision'), 1);
    assert.doesNotMatch(promptOf(again.stdout), PLACEHOLDER);
  } finally {
    rmDir(env.parent);
  }
});

test('check on a quick run past a bound stops at the verify gate with the escalate message', () => {
  const env = built();
  try {
    for (let i = 0; i < 7; i++) env.edit('module.exports = 1;\n', `src/extra${i}.js`);
    const res = env.check();
    assert.notStrictEqual(res.status, 0);
    assert.match(res.stderr, /8 files.*6/);
    assert.match(res.stderr, /quick\.js escalate/);
    assert.ok(!env.gates().includes('verify'));
    assert.doesNotMatch(res.stdout, /prompt:/);
  } finally {
    rmDir(env.parent);
  }
});

test('escalate ends the quick path: the run is sealed as no longer quick and the quick steps refuse it', () => {
  const env = built();
  try {
    assert.strictEqual(env.quick('escalate', [env.runDir]).status, 1, 'a reason is needed');
    const res = env.quick('escalate', [env.runDir, 'the fix needs a schema change']);
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.strictEqual(chain.last(env.runDir, 'quick-end').payload.why, 'the fix needs a schema change');
    assert.match(res.stdout, /next: .*ledger.js next/);
    const before = env.kinds();
    for (const refused of [env.check(), env.contract(), env.quick('escalate', [env.runDir, 'said twice, to be sure'])]) {
      assert.strictEqual(refused.status, 1, refused.stdout + refused.stderr);
      assert.match(refused.stderr, /not on the quick path/);
    }
    assert.deepStrictEqual(env.kinds(), before);
  } finally {
    rmDir(env.parent);
  }
});

test('after escalate the next judge reads the whole change, not the part since the last verdict', () => {
  const { ledger } = require('./helpers.js');
  const env = built();
  try {
    assert.strictEqual(env.check().status, 0);
    assert.strictEqual(judge(env.root, env.runDir, 'BLOCK').status, 0);
    env.edit(`${FIX}// half-cents round up\n`);
    const scopeOf = () => JSON.parse(ledger(env.root, ['qascope', env.runDir, '--worktree', env.wt]).stdout);
    assert.strictEqual(scopeOf().scope, 'DELTA', 'while quick, a fix inside the judged files is a delta');
    assert.strictEqual(env.quick('escalate', [env.runDir, 'the fix needs a schema change']).status, 0);
    const scope = scopeOf();
    assert.strictEqual(scope.scope, 'FULL');
    assert.match(scope.why.join(' '), /left the quick path/);
  } finally {
    rmDir(env.parent);
  }
});

test('a diff holding text the dispatch hook reads as an unfilled placeholder reaches the judge as commands', () => {
  const env = built();
  try {
    env.edit(`${FIX}const url = \`\${API_URL}/tax\`; // Hello {USER_NAME}\n`);
    const res = env.check();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    const prompt = promptOf(res.stdout);
    assert.deepStrictEqual(unfilledPlaceholders({ prompt, description: 'qa: contract [focused]' }), []);
    assert.ok(!prompt.includes('{USER_NAME}'));
    assert.ok(prompt.includes('src/tax.js') && prompt.includes(`diff ${env.base}..HEAD`), 'the judge is told what changed and how to read it');
  } finally {
    rmDir(env.parent);
  }
});

test('check with nothing to commit but an excluded golden still prints the prompt', () => {
  const env = built();
  try {
    assert.strictEqual(env.check().status, 0);
    fs.mkdirSync(path.join(env.wt, 'test', 'golden'), { recursive: true });
    env.edit('pixels\n', 'test/golden/a.txt');
    const again = env.check();
    assert.strictEqual(again.status, 0, again.stdout + again.stderr);
    assert.match(again.stdout, /\nprompt: Your whole task is the judge brief at /);
  } finally {
    rmDir(env.parent);
  }
});

test('contract refuses a run whose begin did not finish', () => {
  const { ledger } = require('./helpers.js');
  const { setupRepo, BRANCH, WHY, BRIEF } = require('./quick_helpers.js');
  const env = setupRepo();
  try {
    git(env.root, ['worktree', 'add', '-q', env.wt, '-b', BRANCH, 'main']);
    for (const args of [['init', env.runDir, env.base], ['quick', env.runDir, WHY], ['skip', env.runDir, 'survey', `quick: ${WHY}`]]) {
      assert.strictEqual(ledger(env.root, args).status, 0);
    }
    fs.writeFileSync(path.join(env.runDir, 'ticket-brief.md'), BRIEF);
    fs.writeFileSync(path.join(env.runDir, 'done.draft.md'), draftOf());
    const res = env.quick('contract', [env.runDir, '--files', 'src/**']);
    assert.strictEqual(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stderr, /quick\.js begin/);
    assert.deepStrictEqual(env.gates(), []);
  } finally {
    rmDir(env.parent);
  }
});

test('a change under a watched path goes ahead, and is named to the judge, in verify and in the report', () => {
  const env = built({ profile: profileOf({ watchPaths: ['src/**'] }) });
  try {
    const res = env.check();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /^description: qa: contract \[full\]$/m, 'a watched path is read in full');
    assert.match(promptOf(res.stdout), /paths this repo watches: src\/tax\.js/);
    assert.deepStrictEqual(JSON.parse(ledger(env.root, ['verify', env.runDir]).stdout).completeness.watched, ['src/tax.js']);
    assert.strictEqual(judge(env.root, env.runDir, 'APPROVE').status, 0);
    assert.strictEqual(env.finish().status, 0);
    assert.match(fs.readFileSync(path.join(env.runDir, 'report.md'), 'utf8'), /^Watched paths changed, with no clearance asked: src\/tax\.js$/m);
  } finally {
    rmDir(env.parent);
  }
});

test('a run that touches no watched path says nothing of them', () => {
  const env = built({ profile: profileOf({ watchPaths: ['docs/**'] }) });
  try {
    assert.strictEqual(env.check().status, 0);
    assert.strictEqual('watched' in JSON.parse(ledger(env.root, ['verify', env.runDir]).stdout).completeness, false);
  } finally {
    rmDir(env.parent);
  }
});
