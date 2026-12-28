'use strict';
// A run starts in a session that is not already carrying earlier work: every later call re-sends
// that context, so it is the largest cost a run can carry and adds nothing to the ticket.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { HOOKS_DIR, SCRIPTS_DIR, runScript, mkRun, rmDir, ledger, TEST_HOME } = require('./helpers.js');
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));

const GUARD = path.join(HOOKS_DIR, 'freeze_guard.js');

// A session log whose last main-session call carried `context` tokens; an agent's call after it
// does not count, because it is not this session's context.
function sessionLog(dir, context) {
  const file = path.join(dir, 'session.jsonl');
  const call = (id, ctx, sidechain) =>
    JSON.stringify({
      type: 'assistant',
      isSidechain: sidechain,
      timestamp: new Date().toISOString(),
      message: { id, usage: { input_tokens: 3, cache_read_input_tokens: ctx - 3, cache_creation_input_tokens: 0, output_tokens: 10 } },
    });
  fs.writeFileSync(file, [call('m1', 90000, false), call('m2', context, false), call('a1', 5000, true), 'not json'].join('\n'));
  return file;
}

function startRun(root, runDir, transcript, extraArgs = []) {
  const command = `node ${path.join(SCRIPTS_DIR, 'ledger.js')} init ${runDir} abc ${extraArgs.join(' ')}`.trim();
  return runScript(GUARD, [], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: root, session_id: 's1', transcript_path: transcript }),
    cwd: root,
  });
}

test('a run does not start in a session already carrying earlier work', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' } });
  try {
    const res = startRun(root, runDir, sessionLog(root, 380000));
    assert.strictEqual(res.status, 2, res.stderr);
    assert.match(res.stderr, /already carries 380,000 tokens/);
    assert.match(res.stderr, /new session/);
  } finally {
    rmDir(root);
  }
});

test('a fresh session starts a run, and so does any other command in a full one', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' } });
  try {
    assert.strictEqual(startRun(root, runDir, sessionLog(root, 120000)).status, 0, 'a fresh session is under the limit');
    const status = `node ${path.join(SCRIPTS_DIR, 'ledger.js')} status ${runDir}`;
    const other = runScript(GUARD, [], {
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: status }, cwd: root, transcript_path: sessionLog(root, 900000) }),
      cwd: root,
    });
    assert.strictEqual(other.status, 0, 'only the start of a run is judged on context');
  } finally {
    rmDir(root);
  }
});

test('a missing or unreadable session log never stops a run', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' } });
  try {
    assert.strictEqual(startRun(root, runDir, path.join(root, 'no-such.jsonl')).status, 0);
    const garbage = path.join(root, 'garbage.jsonl');
    fs.writeFileSync(garbage, '{{{{ not a log');
    assert.strictEqual(startRun(root, runDir, garbage).status, 0);
    assert.strictEqual(startRun(root, runDir, undefined).status, 0);
  } finally {
    rmDir(root);
  }
});

test('the limit comes from the profile, and 0 turns the check off', () => {
  const low = mkRun({ verify: { test: 'x' }, maxStartContext: 100000 });
  const off = mkRun({ verify: { test: 'x' }, maxStartContext: 0 });
  try {
    assert.strictEqual(startRun(low.root, low.runDir, sessionLog(low.root, 120000)).status, 2);
    assert.strictEqual(startRun(off.root, off.runDir, sessionLog(off.root, 900000)).status, 0);
  } finally {
    rmDir(low.root);
    rmDir(off.root);
  }
});

test('a reason to keep the context lets the run start, and the record keeps the reason', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' } });
  try {
    const why = '"the person asked to keep the design discussion"';
    assert.strictEqual(startRun(root, runDir, sessionLog(root, 380000), ['--keep-context', why]).status, 0);
    const init = ledger(root, ['init', runDir, 'abc', '--keep-context', 'the person asked to keep the design discussion']);
    assert.strictEqual(init.status, 0, init.stderr);
    assert.strictEqual(chain.first(runDir, 'init').payload.keptContext, 'the person asked to keep the design discussion');
  } finally {
    rmDir(root);
  }
});

test('a run records whether a hook saw the command that started it, and its report says when none did', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' } });
  const other = path.join(path.dirname(runDir), 'T-2');
  fs.mkdirSync(other, { recursive: true });
  const hookAnswered = (dir) => chain.first(dir, 'init').payload.hookAnswered;
  try {
    assert.strictEqual(startRun(root, runDir, null).status, 0);
    const unseen = ledger(root, ['init', other, 'base1']);
    assert.strictEqual(unseen.status, 0, unseen.stderr);
    assert.match(unseen.stderr, /WARNING: no hook answered/, 'word left for another ticket does not count');
    assert.strictEqual(hookAnswered(other), false);

    assert.strictEqual(startRun(root, runDir, null).status, 0);
    const seen = ledger(root, ['init', runDir, 'base1']);
    assert.strictEqual(seen.status, 0, seen.stderr);
    assert.doesNotMatch(seen.stderr, /no hook answered/);
    assert.strictEqual(hookAnswered(runDir), true);

    runScript(path.join(SCRIPTS_DIR, 'report.js'), [other, '--worktree', root, '--summary', 'fixture change'], { cwd: root });
    runScript(path.join(SCRIPTS_DIR, 'report.js'), [runDir, '--worktree', root, '--summary', 'fixture change'], { cwd: root });
    assert.match(fs.readFileSync(path.join(other, 'report.md'), 'utf8'), /^Hooks: none answered when this run started/m);
    assert.doesNotMatch(fs.readFileSync(path.join(runDir, 'report.md'), 'utf8'), /^Hooks: none answered/m);
  } finally {
    rmDir(root);
  }
});

test('the word a hook leaves starts one run, not the next', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' } });
  try {
    assert.strictEqual(startRun(root, runDir, null).status, 0);
    assert.strictEqual(ledger(root, ['init', runDir, 'base1']).status, 0);
    assert.strictEqual(ledger(root, ['archive', runDir]).status, 0);
    const again = ledger(root, ['init', runDir, 'base1', '--restart']);
    assert.strictEqual(again.status, 0, again.stderr);
    assert.strictEqual(chain.first(runDir, 'init').payload.hookAnswered, false);
  } finally {
    rmDir(root);
  }
});

test('only a command that starts a run leaves word, and only for the ticket it names', () => {
  const { noteRunStart, seenFile } = require(path.join(HOOKS_DIR, 'start_context.js'));
  const home = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tl-seen-'));
  const start = 'node "C:/plugin/scripts/ledger.js" ' + 'init';
  try {
    noteRunStart(`grep -n "${start}" notes/T-1.md`, home);
    assert.ok(!fs.existsSync(seenFile('T-1', home)), 'a search for the words is not a run start');
    noteRunStart(`${start} "C:\\repo\\runs\\T-10\\" abc --keep-context "the person said so"`, home);
    assert.ok(fs.existsSync(seenFile('T-10', home)));
    assert.ok(!fs.existsSync(seenFile('T-1', home)), 'T-10 is not T-1');
    assert.doesNotMatch(fs.readFileSync(seenFile('T-10', home), 'utf8'), /repo|person/, 'the command is not kept');
    noteRunStart('node C:/plugin/scripts/quick.js begin PROJ-7 --why "one line"', home);
    assert.ok(fs.existsSync(seenFile('PROJ-7', home)));
  } finally {
    rmDir(home);
  }
});

test('word from a hook goes stale, and two runs started together each find their own', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' } });
  const { seenFile } = require(path.join(HOOKS_DIR, 'start_context.js'));
  const other = path.join(path.dirname(runDir), 'T-2');
  fs.mkdirSync(other, { recursive: true });
  const hookAnswered = (dir) => chain.first(dir, 'init').payload.hookAnswered;
  try {
    assert.strictEqual(startRun(root, runDir, null).status, 0);
    assert.strictEqual(startRun(root, other, null).status, 0);
    assert.strictEqual(ledger(root, ['init', runDir, 'base1']).status, 0);
    const file = fs.readdirSync(path.dirname(seenFile('T-2', TEST_HOME))).map((f) => path.join(path.dirname(seenFile('T-2', TEST_HOME)), f))[0];
    assert.strictEqual(hookAnswered(runDir), true);
    fs.writeFileSync(file, JSON.stringify({ at: Date.now() - 2 * 60 * 60 * 1000 }));
    assert.strictEqual(ledger(root, ['init', other, 'base1']).status, 0);
    assert.strictEqual(hookAnswered(other), false, 'word two hours old is not this start');
  } finally {
    rmDir(root);
  }
});

test('the ticket is read past the flags of a run start, and a refused start uses the word up', () => {
  const { startedTicket } = require(path.join(HOOKS_DIR, 'start_context.js'));
  const start = 'node C:/plugin/scripts/ledger.js ' + 'init';
  assert.strictEqual(startedTicket(`${start} --restart runs/T-1 abc`), 'T-1');
  assert.strictEqual(startedTicket(`${start} --off-base "a hotfix branch" --restart "runs/T 2/" abc`), 'T 2');
  assert.strictEqual(startedTicket(`${start} --keep-context 'they said so' --follow-up-of T-1 runs/T-3`), 'T-3');
  assert.strictEqual(startedTicket('node C:/plugin/scripts/quick.js begin --why "one small line" PROJ-7'), 'PROJ-7');
  assert.strictEqual(startedTicket(`${start} --keep-context "they said; keep & go" runs/T-4 abc; echo done`), 'T-4');
  assert.strictEqual(startedTicket(`${start} --restart`), null);

  const { root, runDir } = mkRun({ verify: { test: 'x' } });
  try {
    assert.strictEqual(ledger(root, ['init', runDir, 'base1']).status, 0);
    assert.strictEqual(startRun(root, runDir, null).status, 0);
    assert.notStrictEqual(ledger(root, ['init', runDir, 'base1']).status, 0, 'a chain is already there');
    assert.strictEqual(ledger(root, ['archive', runDir]).status, 0);
    assert.strictEqual(ledger(root, ['init', runDir, 'base1', '--restart']).status, 0);
    assert.strictEqual(chain.first(runDir, 'init').payload.hookAnswered, false);
  } finally {
    rmDir(root);
  }
});
