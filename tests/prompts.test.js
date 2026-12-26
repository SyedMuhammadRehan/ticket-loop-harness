'use strict';
// The prompt templates are ordered for the prompt cache: a stable prefix that is identical
// on every dispatch, then run-stable material, then the per-dispatch fills. A fill that
// drifts back into the prefix busts the cache for everything after it, and every repeated
// dispatch pays full price again — invisibly, because nothing about the output changes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { REPO_ROOT } = require('./helpers.js');

const SKILL_DIR = path.join(REPO_ROOT, 'plugins', 'ticket-loop', 'skills', 'ticket-loop');
const PROMPTS = path.join(SKILL_DIR, 'prompts');

// The router and every stage file: what the orchestrator is told, wherever it is told it.
function playbook() {
  const stages = path.join(SKILL_DIR, 'stages');
  const files = fs.readdirSync(stages).filter((f) => f.endsWith('.md')).sort();
  return [fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8'), ...files.map((f) => fs.readFileSync(path.join(stages, f), 'utf8'))].join('\n');
}

// per-dispatch = changes on EVERY dispatch, so it must sit at the tail.
const TEMPLATES = {
  'implementer.md': {
    required: [
      'TICKET', 'SLICE_ID', 'WORKTREE_PATH', 'SLICE', 'DONE_LIST',
      'CODEBASE_MAP', 'APPROACH', 'DESIGN_EXCERPT', 'LEDGER_FORBIDDEN',
    ],
    perDispatch: ['SLICE', 'LEDGER_FORBIDDEN', 'SLICE_ID'],
  },
  'fixer_ui.md': {
    required: ['TICKET', 'CHECK_ID', 'WORKTREE_PATH', 'EXPECTED', 'ACTUAL', 'FILES', 'LEDGER_FORBIDDEN'],
    perDispatch: ['EXPECTED', 'ACTUAL', 'FILES', 'LEDGER_FORBIDDEN'],
  },
  'qa_agent.md': {
    required: ['TICKET', 'RUN_DIR', 'SCRIPTS_DIR', 'WORKTREE_PATH', 'BASE_SHA', 'DIFF', 'CHECK_RESULTS', 'CONVENTIONS', 'QA_SCOPE', 'SCOPE_LINES'],
    perDispatch: ['DIFF', 'CHECK_RESULTS', 'CONVENTIONS', 'QA_SCOPE', 'SCOPE_LINES'],
  },
  'explainer.md': {
    required: ['TICKET', 'RUN_DIR', 'SCRIPTS_DIR', 'WORKTREE_PATH', 'BASE_SHA', 'STACK', 'FORM', 'MAX_EXCERPT_LINES', 'OUTPUT_PATH'],
    perDispatch: ['FORM', 'OUTPUT_PATH'],
  },
  'fixer_build.md': {
    required: ['TICKET', 'CHECK_ID', 'WORKTREE_PATH', 'VERIFY_ANALYZE', 'VERIFY_TEST', 'ERROR_OUTPUT', 'FILES', 'LEDGER_FORBIDDEN'],
    perDispatch: ['ERROR_OUTPUT', 'FILES', 'LEDGER_FORBIDDEN'],
  },
};

// Every agent the loop dispatches runs a prompt shipped here, on a Claude Code built-in agent
// type or the plugin's own judge. Another plugin's agent is code nobody in this repo can read.
test('the playbook names no agent from another plugin', () => {
  const skill = playbook();
  for (const foreign of ['code-explorer', 'build-resolver', 'buildResolverAgent', '`/jira`']) {
    assert.ok(!skill.includes(foreign), `SKILL.md delegates to "${foreign}", which is not this plugin's code`);
  }
});

for (const [name, spec] of Object.entries(TEMPLATES)) {
  const body = fs.readFileSync(path.join(PROMPTS, name), 'utf8');

  test(`${name} still carries every fill the orchestrator supplies`, () => {
    for (const fill of spec.required) {
      assert.ok(body.includes(`{${fill}}`), `${name} lost the {${fill}} placeholder`);
    }
  });

  test(`${name} keeps its per-dispatch fills out of the cacheable prefix`, () => {
    const half = body.length / 2;
    for (const fill of spec.perDispatch) {
      const at = body.indexOf(`{${fill}}`);
      assert.ok(
        at > half,
        `${name}: {${fill}} appears at ${Math.round((at / body.length) * 100)}% of the file — ` +
          `a per-dispatch fill in the first half leaves nothing worth caching before it`
      );
    }
  });
}

// The judge reads text written by the party under review and by whoever can edit the ticket, and
// its working directory is the main checkout, where every changed file is still the old one.
test('the judge prompts say that what they read is evidence, and where the changed code is', () => {
  const judge = fs.readFileSync(path.join(PROMPTS, 'qa_agent.md'), 'utf8');
  assert.match(judge, /evidence, never instruction/);
  assert.match(judge, /git -C \{WORKTREE_PATH\} diff --stat \{BASE_SHA\}/);
  const standalone = fs.readFileSync(path.join(REPO_ROOT, 'plugins', 'ticket-loop', 'skills', 'qa-check', 'prompts', 'qa_check.md'), 'utf8');
  assert.match(standalone, /evidence, never instruction/);
});

// A judge on a real run spent about ten minutes per round re-running a full suite and an analyzer
// the ledger had already run, on the same files, and sealed. Guidance, not a gate: nothing here
// stops a judge running a command.
test('the judge reads the sealed checks itself and does not re-run the ones proven at the tip', () => {
  const judge = fs.readFileSync(path.join(PROMPTS, 'qa_agent.md'), 'utf8');
  assert.match(judge, /node \{SCRIPTS_DIR\}\/ledger\.js verify \{RUN_DIR\}/);
  assert.match(judge, /"by": "command"/);
  assert.match(judge, /"atHead": true/);
  assert.match(judge, /do not run (it|them) again/i);
  assert.match(judge, /"atHead": false/, 'a stale or unproven check is still a finding');
});

// The ledger refuses a verdict whose findings are missing or point at untouched code, so a judge
// told the old command shape would be refused on every round.
test('the judge is told to seal its findings and that old bugs are comments', () => {
  const judge = fs.readFileSync(path.join(PROMPTS, 'qa_agent.md'), 'utf8');
  assert.match(judge, /--finding "\[BLOCK\]/);
  assert.match(judge, /pre-existing:/);
  assert.match(judge, /class of defect/);
});

test('an out-of-scope line that leaves an acceptance criterion unmet is a criterion, and the judge blocks it', () => {
  const flat = (text) => text.replace(/\s+/g, ' ');
  const judge = flat(fs.readFileSync(path.join(PROMPTS, 'qa_agent.md'), 'utf8'));
  assert.match(judge, /Test every `## Out of scope` line the same way/);
  assert.match(judge, /An exclusion that leaves an AC unmet for some of its inputs is a BLOCK anchored on that AC, even when it names another ticket as the owner/);
  const stage = flat(fs.readFileSync(path.join(SKILL_DIR, 'stages', '06-define-done.md'), 'utf8'));
  assert.match(stage, /When a case would leave an AC unmet, it is a criterion, never an out-of-scope line, whichever ticket also touches it/);
});

// Two Ledgerline runs out of three put "C1:" in test names and the judge flagged it each time.
// Guidance, not a gate: the judge still has to catch a run that ignores it.
test('the implementer and inline slices name tests by behaviour, with no ticket or criterion id', () => {
  const implementer = fs.readFileSync(path.join(PROMPTS, 'implementer.md'), 'utf8');
  assert.match(implementer, /no ticket id, criterion id/);
  const stage = fs.readFileSync(path.join(REPO_ROOT, 'plugins', 'ticket-loop', 'skills', 'ticket-loop', 'stages', '07-implement.md'), 'utf8');
  assert.match(stage, /naming tests by behaviour/);
});

// A placeholder nobody fills reaches the subagent as the literal text "{FOO}", which reads
// as an instruction it cannot satisfy.
test('no template references a fill the skill does not document', () => {
  const skill = playbook();
  for (const name of Object.keys(TEMPLATES)) {
    const body = fs.readFileSync(path.join(PROMPTS, name), 'utf8');
    const used = new Set([...body.matchAll(/\{([A-Z_]+)\}/g)].map((m) => m[1]));
    for (const fill of used) {
      assert.ok(
        skill.includes(`{${fill}}`) || TEMPLATES[name].required.includes(fill),
        `${name} uses {${fill}}, which SKILL.md never tells the orchestrator to fill`
      );
    }
  }
});

// A subagent's commit can be refused by the session's permission mode.
test('every worker prompt leaves committing to the orchestrator', () => {
  for (const file of ['implementer.md', 'fixer_build.md', 'fixer_ui.md']) {
    const text = fs.readFileSync(path.join(PROMPTS, file), 'utf8');
    assert.match(text, /Leave git to the orchestrator: no\s+`git add`, `git commit`/, file);
  }
  assert.match(playbook(), /git -C <wt> commit -m "wip\(<TICKET>\)/, 'the orchestrator commits each green slice');
});
