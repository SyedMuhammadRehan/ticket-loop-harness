'use strict';
// A quick run is driven through quick.js, so every guard that recognises the harness by a
// ledger.js call has to recognise quick.js too: the write guard, the check that a session is
// working the run, and the limit on the context a run starts with.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { HOOKS_DIR, SCRIPTS_DIR, mkRun, rmDir, runScript, ledger } = require('./helpers.js');

const FREEZE = path.join(HOOKS_DIR, 'freeze_guard.js');
const DISPATCH = path.join(HOOKS_DIR, 'dispatch_guard.js');
const QUICK = path.join(SCRIPTS_DIR, 'quick.js');
const REPORT = path.join(SCRIPTS_DIR, 'report.js');

function openRun() {
  const made = mkRun({ verify: { test: 'node tests/run.js' } });
  assert.strictEqual(ledger(made.root, ['init', made.runDir, 'abc123']).status, 0);
  return made;
}

const bash = (root, command, extra = {}) =>
  runScript(FREEZE, [], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: root, session_id: 's1', ...extra }), cwd: root });

function toolLog(root, name, commands) {
  const file = path.join(root, `${name}.jsonl`);
  const lines = commands.map((command, i) =>
    JSON.stringify({ type: 'assistant', message: { id: `m${i}`, content: [{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command } }] } })
  );
  fs.writeFileSync(file, lines.join('\n'));
  return file;
}

function contextLog(root, context) {
  const file = path.join(root, `ctx-${context}.jsonl`);
  fs.writeFileSync(file, JSON.stringify({ type: 'assistant', isSidechain: false, message: { id: 'm1', usage: { input_tokens: 3, cache_read_input_tokens: context - 3, cache_creation_input_tokens: 0 } } }));
  return file;
}

test('the write guard lets quick.js and report.js run while a run is open, and nothing chained after them', () => {
  const { root, runDir } = openRun();
  try {
    assert.strictEqual(bash(root, `node ${QUICK} contract ${runDir} --files src/**`).status, 0);
    assert.strictEqual(bash(root, `node ${REPORT} ${runDir} --summary "done"`).status, 0);
    const chained = bash(root, `node ${QUICK} contract ${runDir} && rm -rf ${runDir}`);
    assert.strictEqual(chained.status, 2);
    const copy = bash(root, `node ${path.join(root, 'quick.js')} contract ${runDir}`);
    assert.strictEqual(copy.status, 2, 'a script of that name outside the plugin is not the harness');
  } finally {
    rmDir(root);
  }
});

test('a session that only called quick.js has its judge counted against the run', () => {
  const { root, runDir } = openRun();
  try {
    const dispatch = (session, log) =>
      runScript(DISPATCH, [], {
        input: JSON.stringify({ tool_input: { subagent_type: 'general-purpose', description: 'look something up' }, cwd: root, session_id: session, transcript_path: log }),
        cwd: root,
      });
    const count = () => JSON.parse(ledger(root, ['status', runDir]).stdout).dispatches;

    const byRunDir = dispatch('s-contract', toolLog(root, 'contract', [`node ${QUICK} contract ${runDir} --files src/**`]));
    assert.strictEqual(byRunDir.status, 0, byRunDir.stderr);
    assert.doesNotMatch(byRunDir.stdout, /not counted/);
    assert.strictEqual(count(), 1);

    const byBegin = dispatch('s-begin', toolLog(root, 'begin', [`node ${QUICK} begin T-1 --why "one-line fix"`]));
    assert.doesNotMatch(byBegin.stdout, /not counted/);
    assert.strictEqual(count(), 2, 'begin names the ticket, not the run dir');

    const other = dispatch('s-other', toolLog(root, 'other', [`node ${QUICK} begin T-10 --why "another ticket"`, 'git status']));
    assert.match(other.stdout, /not counted against run T-1/);
    assert.strictEqual(count(), 2, 'a quick run of another ticket is another run');
  } finally {
    rmDir(root);
  }
});

test('a session over the start limit may not begin a quick run, and may with the person\'s reason', () => {
  const { root } = mkRun({ verify: { test: 'x' } });
  try {
    const begin = `node ${QUICK} begin T-9 --why "one-line fix"`;
    const full = bash(root, begin, { transcript_path: contextLog(root, 380000) });
    assert.strictEqual(full.status, 2, full.stderr);
    assert.match(full.stderr, /already carries 380,000 tokens/);
    assert.strictEqual(bash(root, begin, { transcript_path: contextLog(root, 120000) }).status, 0, 'a fresh session begins');
    const kept = bash(root, `${begin} --keep-context "the person said to stay here"`, { transcript_path: contextLog(root, 380000) });
    assert.strictEqual(kept.status, 0, kept.stderr);
    const other = bash(root, `node ${QUICK} check ${path.join(root, '.agents', 'ticket-runs', 'T-1')}`, { transcript_path: contextLog(root, 380000) });
    assert.doesNotMatch(other.stderr, /already carries/, 'only the start of a run is judged on its starting context');
  } finally {
    rmDir(root);
  }
});

test('quick.js with no step it knows prints its usage, exits 1 and records nothing', () => {
  const { root, runDir } = openRun();
  try {
    const before = fs.readFileSync(path.join(root, '.git', 'ticket-loop', 'T-1', 'chain.jsonl'), 'utf8');
    for (const args of [[], ['archive', runDir], ['close', runDir]]) {
      const res = runScript(QUICK, args, { cwd: root });
      assert.strictEqual(res.status, 1);
      assert.match(res.stderr, /usage: quick\.js begin/);
    }
    assert.strictEqual(fs.readFileSync(path.join(root, '.git', 'ticket-loop', 'T-1', 'chain.jsonl'), 'utf8'), before);
  } finally {
    rmDir(root);
  }
});
