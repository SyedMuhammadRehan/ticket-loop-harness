'use strict';
// The invariant under test: the cap holds whether or not the skill makes its bookkeeping
// call, because this hook counts every subagent tool call itself.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { HOOKS_DIR, SCRIPTS_DIR, mkRun, rmDir, runScript, ledger, settleDispatches, writeReport } = require('./helpers.js');
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));
const { REQUIRED_LEDGER_PROTOCOL } = require(path.join(HOOKS_DIR, 'dispatch_guard.js'));

const SCRIPT = path.join(HOOKS_DIR, 'dispatch_guard.js');

// The hook locates ledger.js via CLAUDE_PLUGIN_ROOT / .claude/skills / its own ../skills.
// In-repo it resolves through the last of those, which is what a checkout looks like.
function dispatch(root, toolInput = { subagent_type: 'implementer', description: 'slice C1' }) {
  return runScript(SCRIPT, [], {
    input: JSON.stringify({ tool_input: toolInput, cwd: root }),
    cwd: root,
  });
}

function setup() {
  const { root, runDir } = mkRun({ verify: { test: 'node tests/run.js' } });
  assert.strictEqual(ledger(root, ['init', runDir, 'abc123']).status, 0);
  return { root, runDir };
}

// Only exit 0 may permit a dispatch. Enumerating the refusal codes instead (2 = cap,
// 4 = broken chain) fails open on every other one, so "the budget could not be recorded"
// would silently mean "proceed unbudgeted".
test('any non-zero ledger exit refuses the dispatch, not just the known refusals', () => {
  for (const code of [1, 3, 5, 17]) {
    const { root, runDir } = setup();
    try {
      const pluginRoot = path.join(root, `plugin-${code}`);
      const scripts = path.join(pluginRoot, 'skills', 'ticket-loop', 'scripts');
      fs.mkdirSync(scripts, { recursive: true });
      // Current protocol, so the hook gets past the version probe, then fails on dispatch.
      fs.writeFileSync(
        path.join(scripts, 'ledger.js'),
        `const c = process.argv[2];\n` +
          `if (c === 'protocol') { console.log('${REQUIRED_LEDGER_PROTOCOL}'); process.exit(0); }\n` +
          `console.error('ledger exploded');\n` +
          `process.exit(${code});\n`
      );
      const res = runScript(SCRIPT, [], {
        input: JSON.stringify({ tool_input: { subagent_type: 'implementer' }, cwd: root }),
        cwd: root,
        env: { CLAUDE_PLUGIN_ROOT: pluginRoot },
      });
      assert.strictEqual(res.status, 2, `exit ${code} from ledger.js must still block:\n${res.stderr}`);
      assert.strictEqual(JSON.parse(ledger(root, ['status', runDir]).stdout).dispatches, 0);
    } finally {
      rmDir(root);
    }
  }
});

// An unreadable status must not let a judge past the QA cap; other agents are still capped by
// `ledger dispatch` itself.
test('a judge is refused when the run status cannot be read; another agent is not', () => {
  const { root } = setup();
  try {
    const pluginRoot = path.join(root, 'plugin-slow-status');
    const scripts = path.join(pluginRoot, 'skills', 'ticket-loop', 'scripts');
    fs.mkdirSync(scripts, { recursive: true });
    fs.writeFileSync(
      path.join(scripts, 'ledger.js'),
      `const c = process.argv[2];\n` +
        `if (c === 'protocol') { console.log('${REQUIRED_LEDGER_PROTOCOL}'); process.exit(0); }\n` +
        `if (c === 'status') { console.error('status timed out'); process.exit(1); }\n` +
        `process.exit(0);\n`
    );
    const send = (toolInput) =>
      runScript(SCRIPT, [], { input: JSON.stringify({ tool_input: toolInput, cwd: root }), cwd: root, env: { CLAUDE_PLUGIN_ROOT: pluginRoot } });
    const judged = send({ subagent_type: 'ticket-loop:ticket-loop-qa', description: 'QA round 4', prompt: 'judge the contract' });
    assert.strictEqual(judged.status, 2, `a judge with no readable status must be refused:\n${judged.stderr}`);
    assert.match(judged.stderr, /QA cap/);
    const worker = send({ subagent_type: 'implementer', description: 'slice C1', prompt: 'implement C1' });
    assert.strictEqual(worker.status, 0, worker.stderr);
  } finally {
    rmDir(root);
  }
});

// A run cannot be active and unbudgeted at the same time: hiding ledger.js would otherwise
// buy unlimited dispatches. Outside a run the hook has already returned, so this cannot
// block anyone who is not running a ticket.
test('a missing ledger during an active run refuses the dispatch', () => {
  const { root } = setup();
  try {
    // Run the hook from a copy that has no sibling scripts/ tree, so every candidate in
    // findLedger misses — otherwise it resolves this checkout's own ledger and the case
    // under test never happens.
    const isolated = path.join(root, 'isolated-hooks');
    fs.mkdirSync(isolated, { recursive: true });
    for (const f of ['dispatch_guard.js', 'hook_lib.js', 'agent_host.js', 'start_context.js']) {
      fs.copyFileSync(path.join(HOOKS_DIR, f), path.join(isolated, f));
    }
    const emptyPluginRoot = path.join(root, 'no-scripts-here');
    fs.mkdirSync(emptyPluginRoot, { recursive: true });

    const res = runScript(path.join(isolated, 'dispatch_guard.js'), [], {
      input: JSON.stringify({ tool_input: { subagent_type: 'implementer' }, cwd: root }),
      cwd: root,
      env: { CLAUDE_PLUGIN_ROOT: emptyPluginRoot },
    });
    assert.strictEqual(res.status, 2, `an unenforceable budget must refuse:\n${res.stderr}`);
    assert.ok(/cannot be found|cannot be enforced/i.test(res.stderr), res.stderr);
  } finally {
    rmDir(root);
  }
});

test('no active run means the hook stays out of the way', () => {
  const { root } = mkRun({ verify: { test: 'node tests/run.js' } });
  try {
    assert.strictEqual(dispatch(root).status, 0);
  } finally {
    rmDir(root);
  }
});

test('a dispatch is counted in the sealed chain without the skill calling ledger.js', () => {
  const { root, runDir } = setup();
  try {
    assert.strictEqual(dispatch(root).status, 0);
    const status = JSON.parse(ledger(root, ['status', runDir]).stdout);
    assert.strictEqual(status.dispatches, 1);
    assert.strictEqual(status.dispatchesByHook, 1);
    assert.strictEqual(status.dispatchesByScript, 0);
  } finally {
    rmDir(root);
  }
});

test('the label records what was dispatched, for the report', () => {
  const { root, runDir } = setup();
  try {
    assert.strictEqual(dispatch(root, { subagent_type: 'code-reviewer', description: 'adversarial QA' }).status, 0);
    assert.strictEqual(chain.last(runDir, 'dispatch').payload.label, 'code-reviewer: adversarial QA');
  } finally {
    rmDir(root);
  }
});

test('the cap is enforced at the tool call, not by asking nicely', () => {
  const { root, runDir } = setup();
  try {
    for (let i = 0; i < 25; i++) {
      assert.strictEqual(dispatch(root).status, 0, `dispatch ${i + 1} should be allowed`);
    }
    const blocked = dispatch(root);
    assert.strictEqual(blocked.status, 2);
    assert.ok(blocked.stderr.includes('BLOCKED'));
    assert.ok(blocked.stderr.includes('HARD BUDGET'));
    assert.strictEqual(JSON.parse(ledger(root, ['status', runDir]).stdout).dispatches, 25);
  } finally {
    rmDir(root);
  }
});

test('a broken receipt chain stops dispatches rather than being ignored', () => {
  const { root, runDir } = setup();
  try {
    dispatch(root);
    const chainFile = path.join(root, '.git', 'ticket-loop', 'T-1', 'chain.jsonl');
    const lines = fs.readFileSync(chainFile, 'utf8').trim().split('\n');
    const rec = JSON.parse(lines[1]);
    rec.payload.label = 'rewritten';
    lines[1] = JSON.stringify(rec);
    fs.writeFileSync(chainFile, lines.join('\n') + '\n');

    const res = dispatch(root);
    assert.strictEqual(res.status, 2);
    assert.ok(res.stderr.includes('CHAIN BROKEN'));
  } finally {
    rmDir(root);
  }
});

// No file the loop writes as ordinary work may end a run. If "report.md exists" meant "the
// run is over", an orchestrator at the cap could write one unprotected file and keep
// dispatching, uncounted and invisible to `verify`.
test('writing report.md does NOT release the budget — only a sealed close does', () => {
  const { root, runDir } = setup();
  try {
    for (let i = 0; i < 25; i++) dispatch(root);
    assert.strictEqual(dispatch(root).status, 2);

    fs.writeFileSync(path.join(runDir, 'report.md'), '# report\n');
    const stillCapped = dispatch(root);
    assert.strictEqual(stillCapped.status, 2, 'report.md must not be an off switch for the cap');
    assert.ok(stillCapped.stderr.includes('HARD BUDGET'));

    // Closing needs a receipt for the report, not just the file.
    const noReceipt = ledger(root, ['close', runDir]);
    assert.strictEqual(noReceipt.status, 3, noReceipt.stderr);
    assert.ok(noReceipt.stderr.includes('no sealed "report" gate receipt'), noReceipt.stderr);
    assert.strictEqual(dispatch(root).status, 2, 'a failed close must not release anything');

    writeReport(root, runDir);
    assert.strictEqual(
      ledger(root, ['gate', runDir, 'report', '--evidence', path.join(runDir, 'report.md')]).status,
      0
    );
    settleDispatches(root, runDir);
    assert.strictEqual(ledger(root, ['close', runDir]).status, 0);
    assert.strictEqual(dispatch(root).status, 0, 'a properly closed run releases the budget');
  } finally {
    rmDir(root);
  }
});

test('the close marker is write-protected, so the run cannot be ended by hand', () => {
  const policy = require(path.join(HOOKS_DIR, 'guard_policy.js'));
  for (const p of [
    '.agents/ticket-runs/T-1/closed.json',
    '.agents/ticket-runs/T-1/budget.json',
    '.agents/ticket-runs/T-1/done.md',
  ]) {
    assert.ok(policy.pathVerdict(p, { runActive: true }), `${p} must not be writable`);
    assert.ok(policy.pathVerdict(p, { runActive: false }), `${p} must not be writable when idle either`);
  }
  // report.md stays writable — it is the deliverable. It just no longer ends the run.
  assert.strictEqual(policy.pathVerdict('.agents/ticket-runs/T-1/report.md', { runActive: true }), null);
});

test('close refuses twice, so a run cannot be re-closed to paper over a re-open', () => {
  const { root, runDir } = setup();
  try {
    writeReport(root, runDir);
    ledger(root, ['gate', runDir, 'report', '--evidence', path.join(runDir, 'report.md')]);
    assert.strictEqual(ledger(root, ['close', runDir]).status, 0);
    const again = ledger(root, ['close', runDir]);
    assert.strictEqual(again.status, 1);
    assert.ok(again.stderr.includes('already closed'));
  } finally {
    rmDir(root);
  }
});

test('malformed stdin never wedges a dispatch', () => {
  assert.strictEqual(runScript(SCRIPT, [], { input: 'not json' }).status, 0);
});

// Pin the resolution order explicitly: reading CLAUDE_PLUGIN_ROOT from the ambient
// environment makes this file test the INSTALLED plugin when the suite runs inside Claude
// Code, i.e. a different version of the harness than the checkout.
test('findLedger prefers CLAUDE_PLUGIN_ROOT, then falls back to the checkout layout', () => {
  const { findLedger } = require(SCRIPT);
  const saved = process.env.CLAUDE_PLUGIN_ROOT;
  const { root } = mkRun({});
  try {
    delete process.env.CLAUDE_PLUGIN_ROOT;
    const found = findLedger(path.join(HOOKS_DIR, '..', '..', '..'));
    assert.ok(found, 'ledger.js must be discoverable or the budget silently stops being enforced');
    assert.strictEqual(path.resolve(found), path.resolve(path.join(SCRIPTS_DIR, 'ledger.js')));

    // An installed plugin root wins, which is correct: the hook and the scripts must be
    // version-matched, and they ship together.
    const pluginRoot = path.join(root, 'plugin');
    const installed = path.join(pluginRoot, 'skills', 'ticket-loop', 'scripts');
    fs.mkdirSync(installed, { recursive: true });
    fs.writeFileSync(path.join(installed, 'ledger.js'), '// installed copy\n');
    process.env.CLAUDE_PLUGIN_ROOT = pluginRoot;
    assert.strictEqual(path.resolve(findLedger(root)), path.resolve(path.join(installed, 'ledger.js')));
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_PLUGIN_ROOT;
    else process.env.CLAUDE_PLUGIN_ROOT = saved;
    rmDir(root);
  }
});

test('the ledger exposes a protocol number for the hook to check', () => {
  const { REQUIRED_LEDGER_PROTOCOL } = require(SCRIPT);
  const res = runScript(path.join(SCRIPTS_DIR, 'ledger.js'), ['protocol']);
  assert.strictEqual(res.status, 0, res.stderr);
  assert.ok(parseInt(res.stdout.trim(), 10) >= REQUIRED_LEDGER_PROTOCOL);
});

// The bug this closes: a stale plugin cache meant dispatch_guard called an OLD ledger.js,
// which accepted the dispatch, wrote pre-chain state, and left the cap unenforced — silently.
test('a ledger too old to have a protocol is refused loudly, not called', () => {
  const { root, runDir } = setup();
  try {
    // Stand up a fake "installed plugin" whose ledger.js predates the chain.
    const pluginRoot = path.join(root, 'stale-plugin');
    const scripts = path.join(pluginRoot, 'skills', 'ticket-loop', 'scripts');
    fs.mkdirSync(scripts, { recursive: true });
    fs.writeFileSync(
      path.join(scripts, 'ledger.js'),
      `const c=process.argv[2];
       if(c==='protocol'){console.error('unknown command "protocol"');process.exit(1);}
       require('fs').writeFileSync(require('path').join(process.argv[3],'budget.json'),'{"dispatches":99}');
       console.log('ledger: dispatch OK');\n`
    );

    const res = runScript(SCRIPT, [], {
      input: JSON.stringify({ tool_input: { subagent_type: 'implementer' }, cwd: root }),
      cwd: root,
      env: { CLAUDE_PLUGIN_ROOT: pluginRoot },
    });

    // A run is active and the budget cannot be enforced, so the dispatch is refused. Failing
    // open here would make downgrading ledger.js a way to buy unlimited dispatches; the cost
    // is bounded because this hook has already returned for anyone not inside a run.
    assert.strictEqual(res.status, 2, 'an unenforceable budget must refuse the dispatch');
    assert.ok(res.stderr.includes('cannot be enforced'), res.stderr);
    assert.ok(res.stderr.includes('stale plugin cache'), res.stderr);

    // Crucially, the stale script was never invoked, so it wrote nothing.
    const mirror = JSON.parse(fs.readFileSync(path.join(runDir, 'budget.json'), 'utf8'));
    assert.notStrictEqual(mirror.dispatches, 99, 'the old ledger must not have run');
    assert.strictEqual(JSON.parse(ledger(root, ['status', runDir]).stdout).dispatches, 0);
  } finally {
    rmDir(root);
  }
});

// The hook is the only place that sees the filled prompt, so it is the only place that can
// measure it. Without this the report can say how many dispatches ran but not how much
// context each one was handed.
test('the hook records how large the prompt it let through was', () => {
  const { root, runDir } = setup();
  try {
    const prompt = 'x'.repeat(1234);
    const res = dispatch(root, { subagent_type: 'implementer', description: 'slice C1', prompt });
    assert.strictEqual(res.status, 0, res.stderr);
    const cost = JSON.parse(ledger(root, ['cost', runDir]).stdout);
    assert.strictEqual(cost.subagentPrompts.measured, 1);
    assert.ok(
      cost.subagentPrompts.max >= prompt.length,
      `expected >= ${prompt.length}, got ${cost.subagentPrompts.max}`
    );
  } finally {
    rmDir(root);
  }
});

// --- unresolved dispatches, named where the next slot is about to be spent ---

function hasContext(res) {
  const out = res.stdout.trim();
  if (!out) return null;
  return JSON.parse(out).hookSpecificOutput.additionalContext;
}

test('the next dispatch says nothing about agents still working, even ones already seen', () => {
  const { root, runDir } = setup();
  try {
    assert.strictEqual(ledger(root, ['dispatch', runDir, 'implementer: C1']).status, 0);
    assert.strictEqual(hasContext(dispatch(root)), null, 'a dispatch just labelled and not yet back is not unresolved');
    assert.strictEqual(ledger(root, ['returned', runDir, '--agent', 'a1']).status, 0);
    assert.strictEqual(hasContext(dispatch(root)), null, 'a background agent seen at launch is working, and recording its outcome now would be invented');
  } finally {
    rmDir(root);
  }
});

// A field run handed a re-review judge a prompt still carrying a literal {RUN_DIR}.
test('a prompt with an unfilled template placeholder is refused and not counted', () => {
  const { root, runDir } = setup();
  try {
    const res = dispatch(root, { subagent_type: 'ticket-loop-qa', description: 'QA delta', prompt: 'Do NOT read {RUN_DIR}/ledger.md. Judge the diff.' });
    assert.strictEqual(res.status, 2, res.stderr);
    assert.match(res.stderr, /\{RUN_DIR\}/);
    assert.strictEqual(JSON.parse(ledger(root, ['status', runDir]).stdout).dispatches, 0);
    assert.strictEqual(dispatch(root, { subagent_type: 'ticket-loop-qa', description: 'QA', prompt: 'Read .agents/ticket-runs/T-1/done.md; JSON like {"a":1} and {lower} are fine.' }).status, 0);
  } finally {
    rmDir(root);
  }
});

// The names come from the templates, so a leftover is caught however it was mangled; a one-word
// name in lower case is ordinary code in a filled diff and stays allowed.
test('a template placeholder left in any spacing, case or separator is refused', () => {
  const { root, runDir } = setup();
  try {
    for (const leftover of ['{ RUN_DIR }', '{run-dir}', '{Run_Dir}', '{worktree_path}', '{ SCRIPTS - DIR }']) {
      const res = dispatch(root, { subagent_type: 'general-purpose', description: 'C1', prompt: `cd ${leftover} and fix it` });
      assert.strictEqual(res.status, 2, `${leftover} reached a subagent:\n${res.stderr}`);
      assert.ok(res.stderr.includes(leftover), res.stderr);
    }
    assert.strictEqual(JSON.parse(ledger(root, ['status', runDir]).stdout).dispatches, 0);
    const code = dispatch(root, { subagent_type: 'general-purpose', description: 'C1', prompt: 'const { files } = scan(diff);' });
    assert.strictEqual(code.status, 0, code.stderr);
  } finally {
    rmDir(root);
  }
});

// The QA cap and the verdict both key on the judge agent; the judge's prompt on another agent type
// would be a judge nobody counts.
test('the judge prompt dispatched on any agent but the judge is refused, not counted', () => {
  const { root, runDir } = setup();
  try {
    const prompt = 'Judge the diff. As your LAST action run:\nnode /plugin/scripts/ledger.js verdict .agents/ticket-runs/T-1 <BLOCK|APPROVE> --inputs done.md';
    for (const subagent_type of ['general-purpose', 'code-reviewer', 'my-ticket-loop-qa', undefined]) {
      const res = dispatch(root, { subagent_type, description: 'QA round 1', prompt });
      assert.strictEqual(res.status, 2, `${subagent_type}: ${res.stderr}`);
      assert.match(res.stderr, /ticket-loop:ticket-loop-qa/);
    }
    assert.strictEqual(JSON.parse(ledger(root, ['status', runDir]).stdout).dispatches, 0);
    assert.strictEqual(dispatch(root, { subagent_type: 'ticket-loop:ticket-loop-qa', description: 'QA round 1', prompt }).status, 0);
  } finally {
    rmDir(root);
  }
});

test('a dispatch open past the stall threshold is named as STALLED at the next dispatch', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' }, dispatchPolicy: { stallMinutes: 0 } });
  try {
    assert.strictEqual(ledger(root, ['init', runDir, 'abc']).status, 0);
    assert.strictEqual(dispatch(root).status, 0);
    const context = hasContext(dispatch(root));
    assert.ok(context && context.includes('seq 2') && context.includes('STALLED'), context);
  } finally {
    rmDir(root);
  }
});

// --- a run this session did not start ---
//
// Every dispatch in the repo is counted against the open run, whoever opened it. That is right
// for a resumed run and a tax on everything else, so the orchestrator is told which it is.

const fromSession = (root, sid) =>
  runScript(SCRIPT, [], {
    input: JSON.stringify({ tool_input: { subagent_type: 'Explore', description: 'x' }, cwd: root, session_id: sid }),
    cwd: root,
  });

test('a dispatch into a run this session did not start is told so, and a run of its own is not', () => {
  const { root } = setup();
  try {
    assert.strictEqual(hasContext(fromSession(root, 's1')), null, 'the first writer owns the run');
    assert.strictEqual(hasContext(fromSession(root, 's1')), null);
    const other = fromSession(root, 's2');
    assert.strictEqual(other.status, 0, 'never blocks: a resumed run is a new session by design');
    const context = hasContext(other);
    assert.ok(context && context.includes('another session') && context.includes('archive'), context);
    assert.strictEqual(hasContext(fromSession(root, 's2')), null, 'once it has written, the run is its too');
  } finally {
    rmDir(root);
  }
});

test('a foreign run idle past staleRunHours is named ABANDONED', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' }, staleRunHours: 0 });
  try {
    assert.strictEqual(ledger(root, ['init', runDir, 'abc']).status, 0);
    fromSession(root, 's1');
    const context = hasContext(fromSession(root, 's2'));
    assert.ok(context && context.includes('ABANDONED'), context);
  } finally {
    rmDir(root);
  }
});

test('the hook records the model the Agent tool was handed, and null for the session model', () => {
  const { root, runDir } = setup();
  try {
    assert.strictEqual(dispatch(root, { subagent_type: 'general-purpose', description: 'C1', model: 'haiku' }).status, 0);
    assert.strictEqual(chain.last(runDir, 'dispatch').payload.model, 'haiku');
    assert.strictEqual(dispatch(root).status, 0);
    assert.strictEqual(chain.last(runDir, 'dispatch').payload.model, null);
  } finally {
    rmDir(root);
  }
});

// --- the token ceiling and the QA cap are refusals at the dispatch, not advice ---

test('a run at its token ceiling is refused its next dispatch, warned at 80 percent, and freed by a raise', () => {
  const { root, runDir } = mkRun({ verify: { test: 'x' }, dispatchPolicy: { maxRunTokens: 1000 } });
  try {
    assert.strictEqual(ledger(root, ['init', runDir, 'abc']).status, 0);
    assert.strictEqual(dispatch(root).status, 0);
    assert.strictEqual(ledger(root, ['outcome', runDir, '2', 'ok', '--tokens', '850']).status, 0);
    const warned = dispatch(root);
    assert.strictEqual(warned.status, 0);
    assert.match(hasContext(warned), /850 of the run's 1000-token ceiling is spent/);
    assert.strictEqual(ledger(root, ['outcome', runDir, '4', 'ok', '--tokens', '200']).status, 0);
    const refused = dispatch(root);
    assert.strictEqual(refused.status, 2, refused.stderr);
    assert.match(refused.stderr, /1050 of its 1000-token ceiling/);
    assert.strictEqual(JSON.parse(ledger(root, ['status', runDir]).stdout).dispatches, 2, 'the refused dispatch was not counted');
    assert.strictEqual(ledger(root, ['raise', runDir, '--tokens', '500', 'agreed to finish C4']).status, 0);
    assert.strictEqual(dispatch(root).status, 0);
  } finally {
    rmDir(root);
  }
});

test('after three BLOCK verdicts a fourth judge is refused, while other work still dispatches', () => {
  const { root, runDir } = setup();
  try {
    for (let i = 0; i < 3; i++) chain.append(runDir, 'verdict', { verdict: 'BLOCK', inputs: [], dispatchSeq: 1, dispatchSource: 'hook' });
    const judge = dispatch(root, { subagent_type: 'ticket-loop:ticket-loop-qa', description: 'QA round 4' });
    assert.strictEqual(judge.status, 2, judge.stderr);
    assert.match(judge.stderr, /3 QA verdicts in this run were BLOCK/);
    assert.strictEqual(dispatch(root, { subagent_type: 'general-purpose', description: 'fix C2' }).status, 0);
  } finally {
    rmDir(root);
  }
});

test('a person can allow one more judge past the cap, and a later BLOCK caps it again', () => {
  const { root, runDir } = setup();
  const block = () => chain.append(runDir, 'verdict', { verdict: 'BLOCK', inputs: [], dispatchSeq: 1, dispatchSource: 'hook' });
  const judge = () => dispatch(root, { subagent_type: 'ticket-loop:ticket-loop-qa', description: 'QA round' });
  try {
    for (let i = 0; i < 3; i++) block();
    const refused = judge();
    assert.strictEqual(refused.status, 2);
    assert.match(refused.stderr, /raise .* --qa-rounds 1/, 'the refusal says how the person lifts it');

    assert.notStrictEqual(ledger(root, ['raise', runDir, '--qa-rounds', '1']).status, 0, 'a raise names who agreed');
    assert.notStrictEqual(ledger(root, ['raise', runDir, '--qa-rounds', '0', 'Rehan']).status, 0);
    const raised = ledger(root, ['raise', runDir, '--qa-rounds', '1', 'Rehan agreed in chat to one more round']);
    assert.strictEqual(raised.status, 0, raised.stderr);
    assert.strictEqual(judge().status, 0, 'one more judge is allowed');

    block();
    assert.strictEqual(judge().status, 2, 'a fourth BLOCK uses the round up');
  } finally {
    rmDir(root);
  }
});
