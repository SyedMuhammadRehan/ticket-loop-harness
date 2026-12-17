# ticket-loop — a loop-engineering harness for Claude Code

**Don't just generate code, prove it works.**

Give Claude Code a ticket and get back a reviewed branch with the evidence for it: a definition
of done frozen before any code, tests run by the harness rather than reported to it, an
independent QA judge, and a sealed record of every step.

- **For** tickets where a wrong change is expensive: money and billing, data and migrations,
  auth, state machines, anything that removes tests. It suits you when you need to show what
  was decided and checked, not only that tests went green.
- **Not for** one-line fixes, UI tweaks and most small, low-risk tickets: there the ceremony
  costs more than it catches. Use plain Claude Code or a skills pack such as Superpowers, or
  `/qa-check` (below) for the independent review alone. Once set up, small tickets take the
  quick path, at about half the full path's cost.
- **What it costs:** about 4 to 12 times plain Claude Code per ticket on the bench, and 10 to
  40 minutes instead of one or two. **What that buys:** on the harder bench tickets it shipped
  fewer of the bugs plain Claude Code shipped (below, with the caveats), and every run leaves a
  record a reviewer or CI can check.

```
/plugin marketplace add SyedMuhammadRehan/ticket-loop-harness
/plugin install ticket-loop@ticket-loop-harness
```

Then open a new session in your repo:

```
/ticket-loop:setup                  # writes the profile and proves the gates block on your machine
/ticket-loop <TICKET-ID> --dry-run  # plans the ticket, touches no code
/ticket-loop <TICKET-ID>            # the full run
```

| | What it covers | How far to trust it |
|---|---|---|
| **Enforced by code** | the frozen contract, the dispatch and token budgets, the stop gate's test run, risk-path edits, no push or merge mid-run, the sealed record | A hook or script refuses the violation, and a test fails if that code is removed. [INVARIANTS.md](INVARIANTS.md) lists every one. |
| **Checked by a model** | whether the work meets the ticket, test quality, scope, design drift | A fresh-context QA judge told not to edit files; it has Bash, so that is its instructions, not a fence. It is a judgement, and it can be wrong. |
| **Yours to uphold** | whether a human was really asked, whether the tests can fail, that the session runs the hooks (cloud threads do not), whether the walkthrough's prose is right, merging | Listed plainly under [Yours to uphold](docs/how-it-stays-honest.md#yours-to-uphold--and-visible-in-the-report-if-you-dont). |

**Measured, so far** (full numbers and caveats in [bench/RESULTS.md](bench/RESULTS.md)). The bench
tickets are the ones the harness was tuned on, with one to three runs per cell: read them as a
development set, not as a measured rate against plain Claude Code on new work.

- **Small tickets, against plain Claude Code** ([bench/RESULTS.md](bench/RESULTS.md), 24 runs, one
  sample per cell): no difference in the result, on Opus or Haiku, at 6 to 20 times the cost. The
  one difference: under a risk path the loop stopped and asked; plain Claude Code made the change.
  Scored again after the hidden tests were tightened, a second appears: on the returns ticket the
  plain run let a returned order be cancelled and restocked twice, and the loop's run refused it.
  That test checks a transition the ticket does not list, on an app whose cancel was never guarded.
- **The judge, shown work known to be wrong**: with the prompt that ships, it stopped all five
  wrong fixes three times each, every time with a must-fix finding naming the planted defect, and
  let 14 of 15 right fixes through. Of its stops on right work under the earlier prompt, three were
  real gaps in the bench's own reference answers, since fixed.
- **Small tickets on the quick path** (0.61.0, two runs, one sample each): the same sealed record
  in 15 and 18 main-session calls instead of 71 or more, at $1.17 and $1.47 against $2.33 and
  $2.69. That is half the cost, and still 3 to 4 times plain Claude Code.
- **Harder tickets** ([Ledgerline](bench/README.md#ledgerline-the-harder-suite)): under the
  tickets' own hidden tests, the loop and plain Claude Code got the code right equally often;
  plain's one miss was changing a risk path without asking. Three of plain's passing results
  still carried a real defect the tests did not look for (books a few cents off after part
  refunds in yen and dinar, a negative refund, 40,000 metered calls never invoiced), and the
  judge, run over them afterwards, found all three. Two of those now have a hidden test,
  written after the judge found the defect in plain's output and not among the tickets'
  criteria. Under those tests, three headless runs a version: on the metered plan, 0.65.0
  passed 3 of 3 and closed every run, against plain's 1 of 3; on the refunds ticket the loop
  passed 2 of 3, against plain's 0 of 3. The loop's misses came from contracts that put the
  defect out of scope, which 0.65.0 now pushes back on.
- **A real ticket, unattended, on 0.70.0** (Kameti T7, a CSV export with Urdu names, quoting and
  formula-injection cases): closed COMPLETE in 21 minutes for $7.22, every criterion passed by command
  and the record intact. It also logged two false refusals by the write guard (fixed in 0.70.1),
  stalled on a test fixed after its red run (`red --at-base` since 0.71.0), and stopped to ask about
  a conflict between two of the ticket's own criteria.
- **Bookkeeping cut** (0.69.0 and 0.70.0, measured on the saved transcripts of 24 full runs):
  batching per-criterion calls and handing the judge its brief as a file come to about $0.53 less
  per full run, before the smaller context every later call then carries.
- **Production use:** the judge has caught bugs the implementing agent missed, such as a deploy
  that could start twice and a deleted test that held a feature's only coverage.
- **Cost:** a large ticket still spends tens of millions of tokens. Every call re-sends the
  whole history, so past `maxRunContext` a session stops and asks you: hand off, or keep going.

**It is not a sandbox.** An agent with a shell can get past the write guard on purpose. What
the harness guarantees is that a careless or drifting run cannot produce a clean-looking
report by accident. Against a deliberate one, a script that writes the receipt chain itself with
the key on this machine leaves no mark but the session transcript: read it. See
[Residual risk](docs/how-it-stays-honest.md#residual-risk-stated-plainly).

Something refused or stuck? [TROUBLESHOOTING.md](TROUBLESHOOTING.md) is indexed by the exact
message you were shown. New here? [docs/first-run.md](docs/first-run.md) walks a first run on a
sample repo that `node examples/new-sample.js <folder>` makes for you. What a model actually
does with the plugin loaded, against the same model without it, is measured by the
[behaviour evals](docs/evals.md). Whether a whole run gets a ticket right is scored on
[the bench](bench/README.md): two projects built for it, Depot and Ledgerline, 21 tickets in
all, checked by tests the agent never sees.

![ticket-loop pipeline: preflight → intake → design → freeze spec → implement → verify → adversarial QA → report, with human gates and a retry loop](assets/ticket-loop-flow.svg)

## What it does

Turn a ticket into a **verified, spec-bound** change with minimal babysitting. You give it a
ticket; it studies the ticket, pulls the referenced design (optional), writes a
machine-checkable "done" list and **freezes** it, implements against it with TDD in an
isolated git worktree, verifies (analyzer + tests + optional runtime), runs a **fresh-context
adversarial QA** pass, self-corrects on failure with an attempt ledger and circuit breakers,
and hands you a branch + an evidence report. It never merges, and it pushes or opens a PR only when the person said yes at the start of that run.

This is "loop engineering": you stop prompting the agent turn-by-turn and instead build the
loop that prompts it for you — with a frozen definition of done, informative feedback, a
memory of what already failed, an independent judge, and a budget.

## How it works

```mermaid
flowchart TD
    A["/ticket-loop TICKET"] --> S0["0 · Preflight — load profile, create worktree"]
    S0 --> S1{"1 · Intake — Gate A · 2 fast-track check"}
    S1 -->|no spec / risky path| H(["ask human"])
    S1 --> S3["3 · Survey — the code the ticket touches"]
    S3 --> S4{"4 · Design — Gate B"}
    S4 --> S5["5 · Approach — options · failure modes · slice order"]
    S5 --> S6["6 · Define done — validate, freeze 🔒"]
    S6 --> S7["7 · Implement (TDD) — Gate C"]
    S7 --> S8["8 · Verify — analyze, tests, runtime"]
    S8 -->|fail| LOOP["10 · Failure loop — ledger · 3 strikes → re-plan · 2 re-plans → stop"]
    S8 --> QA{"9 · Adversarial QA"}
    QA -->|BLOCK| LOOP
    QA -->|approve| R["11 · Report and close — branch + evidence"]
    LOOP --> S7
    R --> M(["human reviews & merges"])
```

- **Gates** pause for a human (no spec, risky path, design conflict) — these are the
  orchestrator's discipline, not a fence; see [what's mechanical](#how-the-loop-stays-honest).
- **The loop** records every failure in a ledger and is told not to repeat a dead approach (nothing checks that it does not); 3 strikes force a re-plan, 2 failed re-plans stop and escalate, a 25-dispatch budget caps the worst case (the dispatch cap is enforced by a hook, at the tool call; the re-plan cap only when the loop records the re-plan).
- **Adversarial QA** is a fresh-context judge that reads the frozen spec and the diff, but is blind to the implementer's reasoning.
- The loop **never merges, and never pushes mid-run** — a hook refuses `git push`, `merge`,
  `rebase`, other history rewrites and `gh pr create|merge` for the duration of a run, so this
  is a fence rather than a promise. After close, `publish.js` pushes only what the person
  consented to.
  Outside a run it does not police your repo.
- Every counter, gate, check result and verdict lands in a **sealed receipt chain** outside the
  run directory, and each receipt has to carry the artifact the stage produced — so the closing
  report's integrity section is a machine check of *what was recorded*. Whether that check gets
  run and pasted honestly is still the loop's own word; see
  [what's mechanical](#how-the-loop-stays-honest).

## What's in here

Packaged as a Claude Code **plugin** (installable — see [INSTALL.md](INSTALL.md)):

```
.claude-plugin/marketplace.json      # makes the repo /plugin-installable
plugins/ticket-loop/
  .claude-plugin/plugin.json         # plugin manifest
  hooks/
    hooks.json                       # registers the hooks (uses ${CLAUDE_PLUGIN_ROOT})
    hook_lib.js                      #   shared: profile resolution + safe command execution
    guard_policy.js                  #   the write policy (pure functions, unit-tested)
    post_edit.js                     #   PostToolUse: format + analyze each edit (config-driven)
    freeze_guard.js                  #   PreToolUse: default-deny writes to frozen + control-plane files
    dispatch_guard.js                #   PreToolUse(Task): the dispatch budget, enforced at the tool call
    stop_gate.js                     #   Stop: verify main repo + every worktree, vs the BRANCH POINT
    hygiene.js                       #   what the stop gate reads in the ADDED lines: debug artefacts, secrets
    read_hint.js                     #   PreToolUse(Read|Grep): a long file's outline as context, run-active only
    subagent_return.js               #   SubagentStop: marks a dispatch as seen alive, so a stall can be told from work in progress
    session_start.js                 #   SessionStart: names an open run or a stale pre-plugin hook copy, silent otherwise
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
    report-template.md               # the evidence report's schema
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
      report.js                      # report.md written from the sealed records, verify and cost output as printed
    config.example.json              # profiles for Flutter / Python / Go — copy ONE
settings.example.json                # manual hook registration + an OPTIONAL permissions deny list
tests/                               # node:test suite for the scripts + hooks (node tests/run.js)
```

## Stack-agnostic by design

The **skill** knows nothing about any language. Everything discipline-specific lives in a
per-repo profile at `.agents/ticket-loop.config.json`:

| Field | What it drives |
|---|---|
| `ticketSource` | `jira` / `github` / `gitlab` / `trello` / `manual` — where the ticket comes from (`manual` = you paste it or pass it as the arg; no board needed) |
| `designSource` | `none` / `figma` / `openapi` — gates the design stage |
| `verify.analyze` / `verify.test` / `verify.pubGet` / `verify.codegen` | the commands the loop runs |
| `riskPaths` | hard-stop paths that require human clearance (auth, API contracts, migrations, deps) |
| `worktreePrefix` | where the isolated worktree is created |
| `buildResolverAgent` | ignored with a warning since 0.20.0 — build failures go to the plugin's own `prompts/fixer_build.md` |
| `memoryFile` | cross-run lessons file the loop reads at the start and appends to at the end (`null` disables) |
| `models` | model per dispatch role (`survey` / `implementer` / `fixer` / `qa` / `explainer`), each defaulting to `inherit` = the session model. Opt-in cost tiering: downgrade `survey` first (read-only, caught downstream), `implementer` second (verification + QA backstop it), `qa` last or never — it is the backstop. `dispatch_guard` records the model each dispatch was handed and `verify` reports a role that ran on a tier the profile did not name |
| `qaScope.smallDiffLines` | a committed diff at or under this many changed lines (default 60) touching no `riskPaths` gets a *focused* QA read (changed files + their consumers + the contract) instead of a codebase sweep; `0` = always sweep. Scope never shrinks verdict authority, and risk-path touches always get the full read |
| `hooks.postEdit` / `hooks.stopGate` | what the plugin's hooks format/analyze on each edit, and which tests must be green before a "done" claim — per stack, from the same profile. `stopGate` also takes `baseRef` (the branch point committed slices are diffed against), `worktrees` (`run`, the default from setup: only the worktrees of the runs in flight; `all`: every worktree of the repo, which with a worktree per ticket tests every other ticket at each stop; `ticket`; `cwd`), `incremental` (default on: mid-run, a stop tests only the files whose content changed since the gate last passed in this run; `false` tests the whole change at every stop), `requireMatchingTest` (block source changes no test covers), and `maxCommandChars` (targeted test files run in batches under this command length; the default keeps Windows under cmd.exe's limit) |
| `dispatchPolicy` | `minSliceLines` (default 50) and `promptBudgetChars` (default 32000) are advisory and reported by `ledger.js cost`. `stallMinutes` (default 30) is how long a dispatch may stay out without returning before `status`, `verify` and the next dispatch call it STALLED |
| `dispatchPolicy.maxRunTokens` | optional token ceiling on what the run's subagent dispatches spend (default none); the main session's own tokens are not charged against it. At 80 percent the next dispatch is warned; at 100 percent `dispatch_guard` refuses it and messages the person; `ledger.js raise <runDir> --tokens <n> "<reason>"`, given on a person's word, lifts it. The org policy can cap it |
| `publish.allowed` / `publish.platform` | what a finished run may publish: any of `push` (the ticket branch only), `pr` (open the PR/MR), `ticket` (comment and move to review). Empty by default, so the loop hands off and publishes nothing. Each allowed act is asked separately at the start of every run. `platform` names GitHub or GitLab for a self-hosted remote whose URL does not say which |
| `approvalMinutes` | how long a phone answer stays usable to back a clearance or raise (default 60); each answer backs one act |
| `staleRunHours` | how long an open run may sit idle before the hooks call it ABANDONED when another session meets it (default 24). The gates keep enforcing either way; this only decides the wording |
| `requireWholeSuite` | default `true`: a run passes only when the whole `verify.test` and `verify.analyze` at the branch tip broke nothing that worked on the base (`ledger.js baseline` then `ledger.js suite`). `false` leaves completeness to the criteria, for a repo whose whole suite cannot run per ticket; an org policy with `requireWholeSuite: true` refuses that |
| `maxStartContext` | how much context a session may already carry when a run starts (default 200000 tokens; 0 turns the check off). Over it, the write guard refuses `ledger.js init` and says to start a new session, because every call in the run would re-send that earlier work. `--keep-context "<why>"` starts it anyway and records why |
| `maxRunContext` | how much context a run's main session may reach (default 250000 tokens; 0 turns the check off). Past it the hooks refuse edits, commands and dispatches and Claude asks you: hand off with `ledger.js pause`, or keep going with `ledger.js keep-context --reason "<your answer>"`, which raises the run's limit by 100000. You are warned once at 80% |
| `quick` | `{ "maxFiles": 6, "maxLines": 200 }` by default: what a small ticket on the quick path (`stages/quick.md`, four `quick.js` calls with the same sealed record) may change before `ledger.js gate verify` and `close` refuse it and it must be escalated to the full path. A `riskPaths` file or a lockfile change always escalates. `false` turns the quick path off; `/ticket-loop <TICKET> --full` skips it for one run |
| `explain` | `{ "default": "full", "path": null, "maxExcerptLines": 60 }` by default. At the start of a run the person is asked whether they want a walkthrough of what was built and how it works (full, short or no; `default` is the answer offered, `--explain` gives it). When they say yes, a subagent writes it after the judge passes the change (`stages/explain.md`) and the report gate and `close` refuse until `walkthrough.js check` passes and the `explain` gate holds: every code excerpt is the file's own lines, pasted by `walkthrough.js fill`, inside the run's change; every changed file is named; an edit after the gate re-opens it. Whether the prose is right is not checked. `path: null` keeps it in the run dir; a worktree path must be gitignored. A quick run owes at most the short form |
| `attribution.commitTrailer` | repo policy on AI attribution: a trailer string appended to every worktree commit (for teams that require disclosure), or `null` (default) for clean commits with none. The implementer is also barred from AI-style narration comments — new code must be indistinguishable from the code around it |

Copy one profile out of `config.example.json` to `.agents/ticket-loop.config.json` and edit.
With no config, the loop degrades honestly (asks / logic-only) — it never silently assumes a stack.

> **Note on the hooks:** `post_edit` and `stop_gate` are **config-driven, not stack-coded** —
> they read the same profile and run whatever `hooks.postEdit` / `hooks.stopGate` commands it
> names (the Flutter profile shows the full shape; Python/Go profiles included). With no config
> they are inert — they never guess a stack — **except** that the stop gate refuses to pass a
> "done" claim while a run is active and its config is missing or unparsable, since that is
> indistinguishable from disarming it. `freeze_guard` and `dispatch_guard` need no profile and
> work everywhere. The stop gate checks the run's own worktree by default (`hooks.stopGate.worktrees`:
> `run`), against its merge-base rather than its working tree; `all` widens it to every worktree.

> ⚠️ **The profile is executed, so it is as trusted as code.** The strings in `verify.*` and
> `hooks.*` are run by hooks and by the ledger, and neither prompts for permission. So none of
> them runs until you have approved that exact profile on this machine:
> `node <scripts>/trust.js` lists what it runs, and `node <scripts>/trust.js --approve` records
> your yes (`/ticket-loop:setup` asks you). The approval is kept in
> `~/.claude/ticket-loop/trusted-profiles.json`, outside every repo, by repo and by content, so a
> profile changed by a pull needs approving again. Until then edits are not formatted, no run
> starts, and a run already open refuses its "done" claim. See the Security section in
> [INSTALL.md](INSTALL.md).

## Install

**As a plugin (recommended — one command, available in every project):**

```
/plugin marketplace add SyedMuhammadRehan/ticket-loop-harness
/plugin install ticket-loop@ticket-loop-harness
```

Then, in a new session inside the repo:

```
/ticket-loop:setup                 # writes the profile, tries every gate, says what is left
/ticket-loop <TICKET-ID> --dry-run # reads + plans, no code; leaves the run open
/ticket-loop <TICKET-ID>           # full run
/ticket-loop <TICKET-ID> --on ticket/<OTHER>  # build on another ticket's unmerged branch
/ticket-loop <TICKET-ID> --follow-up "<change>"  # a change asked after the run closed
```

`/ticket-loop:setup` shows the profile it would write from your manifests and asks before
writing it, runs the health check, then proves the enforcement twice: it feeds a real violation
to each gate in a throwaway repo (an edit to a frozen contract, an edit under a risk path, a
`git push`, a dispatch, a "done" claim over a red suite), and it makes one tool call the write
guard has to refuse, which shows this session is actually running the hooks. It reports "not
ready, because …" when any of that fails.

It then asks the two things detection cannot decide. **Which model each kind of work runs
on**: everything on your session's model (the default), an economy split that moves the survey
and the implementer down and leaves the QA judge where it is, or your own pick per role.
**What a finished run may publish**: nothing (the default), the ticket branch, the pull or
merge request, a comment on the ticket. That second answer is only what a run may *ask* for:
every run still asks before each act, and nothing ever merges. `choose.js` writes the answers,
only to those keys, never mid-run, and never past the org policy.

The same steps by hand are `init.js`, then `doctor.js --canary`, under `<SKILL_DIR>/scripts/`.
`<SKILL_DIR>` is the installed skill:
`~/.claude/plugins/cache/ticket-loop-harness/ticket-loop/<version>/skills/ticket-loop`. Inside a
session, asking Claude to run a step is quicker: the skill knows its own directory. Use the
installed copy rather than a checkout of this repo, which the write guard does not accept
harness commands from. Hand-written profiles for each stack are in `config.example.json`.

Full steps, the manual (non-plugin) install, and the one thing to test first are in
[INSTALL.md](INSTALL.md).

## Requirements

- Claude Code
- Node ≥ 18 (hooks + scripts, zero npm dependencies)
- Your stack's toolchain on PATH
- Optional MCP servers: a ticket source (e.g. Jira), a design source (e.g. Figma), and a
  browser driver (e.g. Playwright) for runtime checks. Each degrades gracefully if absent.

## Dashboard — every run at a glance

`ledger.js status`, `cost` and `verify` answer for one run at a time. The dashboard reads every
run in one or more repos through those same readers and puts them on one page:

```
node <plugin>/skills/ticket-loop/scripts/dashboard.js [repo...]              # writes an HTML file, prints its path
node <plugin>/skills/ticket-loop/scripts/dashboard.js [repo...] --serve 8090 # live on http://127.0.0.1:8090/, refreshes every 5 s
node <plugin>/skills/ticket-loop/scripts/dashboard.js [repo...] --json       # the same data for other tools
```

Per repo: runs, open, passed, tampered or unreadable, orphaned, stalled agents, dispatches and
tokens. Per run: state (open, closed, archived, orphaned, or a run dir with no chain on this
machine), integrity and outcome side by side, the verdict and BLOCK count, each criterion and how
it was proven, dispatch and token use against their caps, tokens by role, every dispatch with its
model, prompt size, outcome and time, and the receipt timeline.

It is read-only: it records nothing, never reads a run dir that has no chain on this machine, and
reads each run in its own process so one unreadable run cannot take down the page. Recorded
strings are escaped, because labels are whatever the orchestrator typed. `--serve` listens on
loopback only and answers only requests addressed to a loopback name, so a web page that points
its own hostname at 127.0.0.1 gets a 403. What it does not do: it is per machine, so a team-wide view means collecting each
machine's `--json` yourself.

## Cross-run memory

The loop doesn't start cold every time. `memoryFile` points at a committed markdown store with
two tiers:

- **Lessons (curated)** — human-maintained, high trust. The loop reads these and feeds relevant
  ones into its subagents (known-flaky tests, fixes for recurring errors, repo conventions).
- **Pending (auto-captured)** — the loop appends here at the end of a run (a flake it hit, a
  non-obvious fix that worked). You periodically promote the good ones into Lessons and prune.

This is the difference between an agent that repeats the same mistakes and one that gets better
with every ticket. Managed by `scripts/memory.js` (zero-dep).

## Papercuts — the harness reports its own friction

When the harness gets in a session's way (a script that fails on its documented usage, a refusal
that looks wrong, a stage step that does not fit), the session writes it down in the run's
`papercuts.md`: what it was trying, what it ran, what it expected, what happened, what it did
instead, and what would fix it. The run report lists them, `ledger.js cost` counts them, and
`ledger.js papercuts --repo <repoRoot>` gathers every run's papercuts, closed runs included, for
whoever maintains the harness. A papercut never excuses skipping a gate. Filing one is the
session's judgement, not something a hook can force: a run with none may have had no friction,
or may not have said.

## `/qa-check` — the review without the loop

Most changes do not need a frozen contract and an hour. `/qa-check <what this was meant to do>`
dispatches the same read-only judge over your current diff, once, and prints what it found. It
writes nothing and records nothing.

It is weaker than the loop's QA stage, and the difference is the point rather than a caveat.
Stage 9 judges against a done-list written *before* the code, validated, frozen and sealed; it
sees the sealed record of how every criterion was established; its verdict is a receipt the run
cannot close without; and a BLOCK routes back into implementation until the work converges.
`/qa-check` has none of that. It reads a description written after the fact, by the person whose
work is under review, and it cannot tell what was actually run.

So it says so. Its output opens by naming what it could not establish, and it reports
`SHIP IT` / `FIX FIRST` / `THINK AGAIN` rather than the loop's verdict words, so a standalone
result cannot be pasted somewhere and read as a sealed one.

Use it for everyday work. Use the loop when being wrong is expensive.

## How the loop stays honest

Every guarantee, sorted by who keeps it, is in [docs/how-it-stays-honest.md](docs/how-it-stays-honest.md):

- [Mechanical](docs/how-it-stays-honest.md#mechanical--enforced-by-code-with-a-test-that-fails-without-it): enforced by a hook or script, with a test that fails when that code is removed. [INVARIANTS.md](INVARIANTS.md) maps each one to its code and test.
- [Followed, not enforced](docs/how-it-stays-honest.md#followed-not-enforced--instructions-in-the-prompts): instructions in the prompts.
- [Yours to uphold](docs/how-it-stays-honest.md#yours-to-uphold--and-visible-in-the-report-if-you-dont): what no code can check, listed plainly.
- [Residual risk](docs/how-it-stays-honest.md#residual-risk-stated-plainly): what an agent with a shell can still do.

## Worked example

A small, realistic run against a Flutter app with the `flutter` profile. Ticket **PROJ-128:
"Profile screen shows a friendly error state when the API fails (404 / 500), not a raw
exception."** The ticket has a Figma link for the error state.

**The stack here is illustrative, not structural.** Flutter plus Figma exercises every stage at
once: analyzer, test runner, design tokens, runtime checks. Every command below is read from
`verify.*` in the profile and none is hardcoded in the plugin. This repo runs the loop on itself
under a `node` profile; Python and Go profiles ship in `config.example.json`.

You run:

```
/ticket-loop PROJ-128
```

**Stage 0–1 (preflight + intake).** It loads the profile (`stack: flutter`,
`designSource: figma`), creates the worktree `../ticket-PROJ-128` on branch
`ticket/PROJ-128`, runs `flutter pub get` + codegen, fetches the ticket, and writes
`ticket-brief.md`. The RISK SCAN flags that the change touches an API-contract dir listed in
`riskPaths` — so **GATE A fires** and it asks once:

```
GATE A — PROJ-128 touches a risk-tier path (lib/data/services/**, from riskPaths).
Proceed? Acceptance criteria found (3), Figma link found. Clear this path? [y/n]
```

You clear it. (If there had been *no* acceptance criteria and *no* design link, it would have
stopped and asked for scope instead of guessing — that refusal is the point.)

**Stage 4–6 (design + approach + frozen done-list).** It pulls the Figma node's exact
values into `design-spec.md`. The ticket is feature-sized (repository + screen), so it
records the design decision in `approach.md` before writing the contract:

```markdown
## Options
- A: map DioException → typed ProfileError in the repository — UI stays transport-blind
- B: catch DioException in the widget — fewer files, but couples UI to dio and every
  future caller re-implements the mapping
## Chosen
- A: error semantics belong at the data boundary; B leaks transport details upward | reuses: the existing Result type and its error mapping
## Failure modes
- API 404 vs 500 need distinct messages | covered-by: C1
- retry storms if the user hammers the button | covered-by: out-of-scope (rate-limit ticket)
## Slice order
- 1st: C1 repository mapping — if typed errors can't cross this boundary cleanly, A is wrong
```

Then it writes and validates `done.md` (the validator mechanically checks every failure
mode above is covered), then **freezes** it:

```markdown
# Done — PROJ-128
## Criteria
- [ ] C1 (test): repository maps 404/500 DioException → typed ProfileError | run: flutter test test/data/profile_repository_test.dart
- [ ] C2 (test): ProfileScreen renders ErrorView (friendly text + retry) on failure | run: flutter test test/ui/profile_screen_test.dart
- [ ] C3 (token): error title uses #B00020 at 16px | run: flutter test test/ui/profile_error_tokens_test.dart
- [ ] C4 (analyzer): zero analyzer errors | run: dart analyze
## Tokens
- errorTitleColor: #B00020 (source: design-spec.md#colors)
## Out of scope
- offline/no-network banner (separate ticket)
```

`--dry-run` would stop here — brief, design-spec, frozen done-list, no code.

**Stage 7–10 (implement + verify + loop).** One implementer slice per criterion, TDD. C3
fails the first time — the widget used the wrong token. The ledger records it and the fixer is
dispatched with the exact mismatch:

```markdown
### Attempt 1 — TOKEN — C3
- hypothesis: error title rendered with theme.error (#D32F2F), not the spec token
- change: (none yet — first observation)
- result: FAIL — expected Color(0xFFB00020), actual Color(0xFFD32F2F)
- forbidden-now: relying on theme.error for the error title
```

Second attempt passes. Each green slice commits inside the worktree. Stage 8 then runs the
full done-list: `dart analyze` clean, `flutter test --exclude-tags golden` green, token test
green, and a runtime check (Playwright) confirms the error state renders with no overflow at
1440px and 768px.

**Stage 9–11 (adversarial QA + report).** A fresh-context judge — which sees the contract and
the diff but *not* the implementer's reasoning — returns:

```
VERDICT: APPROVE WITH COMMENTS
FINDINGS:
- [COMMENT] test/data/profile_repository_test.dart — 500 case asserts the message string
  but not that `detail` from the backend is surfaced; consider asserting the mapped detail.
```

The run completes and writes `report.md`:

```markdown
# Ticket Loop Report — PROJ-128
Status: COMPLETE
Branch: ticket/PROJ-128 (worktree ../ticket-PROJ-128) — merge/push are manual
Duration: 11m 42s | Dispatches: 6/25 | Re-plans: 0/2

## Integrity
{ "records": 19, "intact": true, "problems": [] }
Stage receipts: intake, survey, design, approach, validate, freeze, verify, qa
Restarts: none

## Criteria evidence
| # | criterion | result | evidence |
|---|---|---|---|
| C1 | 404/500 → typed error | PASS | profile_repository_test.dart 5/5 |
| C2 | ErrorView renders | PASS | profile_screen_test.dart 3/3 |
| C3 | error token #B00020/16px | PASS | check history: FAIL → PASS (attempt 2) |
| C4 | analyzer clean | PASS | dart analyze: No issues found |

## QA verdict
APPROVE WITH COMMENTS — 1 comment (500 detail assertion) recorded above.
Recorded: seq 18. Judged inputs: done.approved.md, done-additions.md (hashes sealed).

## Known gaps / follow-ups
- QA comment on the 500-detail assertion, left for your call.

## Not verified
- Golden tests never run (excluded from verify.test) — visual regressions are unchecked here.
```

You review the branch, address the QA comment if you agree, and merge. The loop never pushed,
never merged, never touched `main`.

## Prior art

- [ponytail](https://github.com/dietrichgebert/ponytail) (MIT) — the code-minimization
  decision ladder the implementer, fixer and QA prompts now use. Reimplemented here in this
  repo's own words and wired into the loop's stages; the idea is theirs.

## License

MIT — see [LICENSE](LICENSE).

---

*Built as a personal project. Not affiliated with any employer. Contributions welcome.*
