# Architecture

What each part is, and which file holds it. For what is guaranteed and by whom, read
[how the loop stays honest](how-it-stays-honest.md); for each guarantee's code and test, [INVARIANTS.md](../INVARIANTS.md).
Back to the [README](../README.md).

## The lifecycle

```mermaid
flowchart TD
    T["/ticket-loop TICKET"] --> P["0 Preflight<br/>open the run, make a worktree,<br/>run the suite on the base"]
    P --> I{"1 Intake, 2 Fast-track check<br/>criteria? risk path?"}
    I -->|"no criteria, or a risk path"| H(["ask the person"])
    H --> I
    I -->|full path| S["3 Survey, 4 Design, 5 Approach"]
    T -->|small ticket| Q["Quick path<br/>same record, fewer steps"]
    S --> D["6 Define done<br/>validate, then freeze"]
    D --> B["7 Implement<br/>see each test fail, then build"]
    B --> V["8 Verify<br/>the ledger runs every command"]
    V --> J{"9 Adversarial QA<br/>fresh-context judge"}
    Q --> J
    V -->|fail| F["10 Failure loop<br/>3 strikes: re-plan, 2 re-plans: stop"]
    J -->|BLOCK| F
    F --> B
    J -->|approve| R["11 Report and close"]
    R --> M(["a person reviews and merges"])
```

`ledger.js next` reads the sealed record and names the stage a run is at and the file to read for it, so a
session that is compacted, interrupted or replaced picks up where the record says, not where it remembers.

## Who enforces what

```mermaid
flowchart TD
    O["Orchestrator<br/>follows the stage files"]
    A["Subagents<br/>implementer, fixer, judge"]
    subgraph hooks["Hooks: can refuse a call"]
        G["dispatch_guard<br/>budget, who the judge is"]
        W["freeze_guard<br/>writes, commands, secrets"]
        E["stop_gate<br/>no done claim on a red suite"]
    end
    L["ledger.js, quick.js<br/>run the checks, seal the results"]
    C[("Receipt chain<br/>inside the git directory")]
    X["report.js, publish.js"]
    CI["ci_check.js on the pull request"]
    O -->|dispatch| G
    G -->|allowed| A
    O -->|edit or command| W
    A -->|edit or command| W
    O -->|stop| E
    W -->|allowed| L
    G -->|counted| C
    L --> C
    C --> X
    X -->|signed bundle| CI
```

- **The playbook** (`skills/ticket-loop`) is instructions to a model. A model can ignore it, so nothing listed as
  enforced rests on it.
- **The hooks** run outside the model. They refuse with exit code 2, and return at once when no run is open.
- **The scripts** run the checks themselves and append each result to the chain. A gate wants the artifact it claims.
- **The chain** is HMAC-sealed and hash-linked, and lives outside the run directory. It is tamper-evident, not
  tamper-proof: see [residual risk](how-it-stays-honest.md#residual-risk-stated-plainly).

## How work is routed

| Decision | Made by | On what |
|---|---|---|
| Quick or full path | the session; `quick_bounds.js` holds it to the choice | one sentence, about one module, no risk path. A quick run past its file or line limit cannot close until it is escalated |
| How much the judge reads | `qa_scope.js` | FOCUSED for a small diff off the risk paths, FULL otherwise, DELTA after a fix |
| Inline or dispatched | the session | a small slice is built inline, since a dispatch pays for its whole prompt |
| Which model | the profile's `models` | per role; the default is the session's model for every role |

## The files

```
.claude-plugin/marketplace.json      # makes the repo /plugin-installable
plugins/ticket-loop/
  .claude-plugin/plugin.json         # plugin manifest
  hooks/
    hooks.json                       # registers the hooks (uses ${CLAUDE_PLUGIN_ROOT})
    hook_lib.js                      #   shared: profile resolution + safe command execution
    agent_host.js                    #   another host's tool call read into the shape the guards judge (Codex's apply_patch, spawn_agent)
    guard_policy.js                  #   the write policy (pure functions, unit-tested)
    post_edit.js                     #   PostToolUse: format + analyze each edit (config-driven)
    freeze_guard.js                  #   PreToolUse: default-deny writes to frozen + control-plane files
    dispatch_guard.js                #   PreToolUse(Task): the dispatch budget, enforced at the tool call
    stop_gate.js                     #   Stop: verify main repo + every worktree, vs the BRANCH POINT
    hygiene.js                       #   what the stop gate reads in the ADDED lines: debug artefacts, secrets
    read_hint.js                     #   PreToolUse(Read|Grep): a long file's outline as context, run-active only
    subagent_return.js               #   SubagentStop: marks a dispatch as seen alive, so a stall can be told from work in progress
    session_start.js                 #   SessionStart: names an open run or a stale pre-plugin hook copy, silent otherwise
    start_context.js                 #   how much a session may already carry when a run starts, and the run's own limit
    notify_hook.js                   #   Notification + Stop: messages the person when a run stalls, silent outside a run
  agents/
    ticket-loop-qa.md                # the adversarial QA judge — granted no Write or Edit, pinned at high effort
  skills/qa-check/
    SKILL.md                         # /qa-check: one adversarial pass over the current diff
    prompts/qa_check.md              #   judged against a description, not a contract
  skills/setup/
    SKILL.md                         # /ticket-loop:setup: profile, health check, and both canaries
  skills/ticket-loop/
    SKILL.md                         # the playbook's router: the loop and the rules that hold in every stage
    stages/                          # one file per stage (0–11), quick.md and explain.md, read when `ledger.js next` names it — STACK-AGNOSTIC
    prompts/                         # implementer / fixer / adversarial-QA / walkthrough subagent prompts
    scripts/
      load_config.js                 # zero-dep profile resolver
      chain.js                       # HMAC-sealed receipt chain (lives OUTSIDE the run dir)
      validate_done.js               # done-list + approach contract validator → validation receipt
      freeze_done.js                 # draft → frozen done.md + done.approved.md (receipt-gated)
      ledger.js                      # the ledger's command line, and the stage, dispatch and criterion records
      run_core.js                    #   what every ledger command reads: run files, caps, profile, frozen contract
      init_run.js                    #   a run's start: base, repo and ticket checks, and the sealed init record
      checks.js                      #   red runs, checks by command, the whole suite at base and tip
      criterion_runner.js            #   runs a check's command to its deadline and fingerprints the worktree
      dispatches.js                  #   dispatches paired with outcomes; open, stalled, on the wrong model
      budget.js                      #   caps, tokens and the cost report
      approvals.js                   #   phone approvals, publish consent, raises and clearances
      qa_scope.js                    #   how much of the change a QA round re-reads
      verdict_close.js               #   the judge's verdict, close and archive
      integrity.js                   #   `ledger.js verify`: integrity, unbacked claims, completeness
      export_run.js                  #   a closed run as a signed bundle
      trust.js                       # the person's approval of a repo's profile, kept under the home directory
      regression.js                  # the whole suite and analyzer at the tip against the base: what this change broke
      base_copy.js                   # the tests on the base code, in a scratch worktree: does a test fail without the change?
      test_files.js                  # which changed files are tests, and how many tests each declares
      evidence.js                    # the files a runtime criterion must leave behind, sealed
      decisions.js                   # the choices the build made that the contract did not fix
      findings.js                    # the judge's findings: about this change, or older than it
      scope_rulings.js               # the contract's out-of-scope lines, and the judge's ruling on each
      run_context.js                 # how much context a run's main session may carry
      transcript_cost.js             # what a run cost, read from the session logs
      papercuts.js                   # the friction a session met in the harness itself
      dashboard.js                   # every run in one or more repos on one read-only page
      harden.js                      # the repo's own deny rules, CODEOWNERS and REVIEW.md
      memory.js                      # cross-run lessons store
      verify_falsifiable.js          # preflight: can verify.test actually fail?
      worktree_deps.js               # reuse the main repo's dependencies when the lockfile is identical
      outline.js                     # declarations with line numbers, stamped with HEAD, for range reads
      survey.js                      # codebase-map.md as the outline of the named paths, stamped with HEAD
      importers.js                   # which files import the changed files (JS/TS, Dart, Python, Go), for QA scope
      init.js                        # writes a starter profile detected from the repo; never overwrites one
      doctor.js                      # read-only health check: profile, gitignore, stale hook copies, open runs, worktrees
      canary.js                      # tries each gate against a real violation in a throwaway repo (doctor.js --canary)
      choose.js                      # writes the person's model-per-role and publishing choices into the profile
      fence.js                       # fences the paths named in every session; adds, never removes
      next.js                        # where a run stands and which stage file to read, from the sealed chain (ledger.js next)
      attest.js                      # Ed25519 signing key and signatures for run attestations (Node crypto)
      verify_bundle.js               # self-contained: checks a signed run bundle with no secret and no harness
      ci_check.js                    # the merge check CI runs on a pull request (see docs/ci.md)
      handoff.js                     # a closed run's pull request description and the commands to open it; pushes nothing
      policy.js                      # the org policy: a floor under every repo's profile
      publish.js                     # push the ticket branch, open the PR/MR, update the ticket — only on consent
      run_in.js                      # run a check command with the worktree as its directory, any stack
      notify.js                      # reach the person on every channel they set up; ask, and seal the answer
      quick.js                       # the quick path for a small ticket: begin, contract, check, finish, escalate
      quick_bounds.js                # what a quick run may change, held at the verify gate and at close
      walkthrough.js                 # the walkthrough: fill pastes the excerpts, check proves them against the change
      judge_prompt.js                # the QA judge's prompt filled from the run's records
      report.js                      # report.md written from the sealed records; the report gate takes no other
    config.example.json              # profiles for Flutter / Python / Go — copy ONE
settings.example.json                # manual hook registration + an OPTIONAL permissions deny list
tests/                               # node:test suite for the scripts + hooks (node tests/run.js)
```
