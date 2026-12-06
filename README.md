# ticket-loop — a loop-engineering harness for Claude Code

**Don't just generate code, prove it works.**

Give Claude Code a ticket and get back a reviewed branch with the evidence for it: a definition
of done frozen before any code, tests run by the harness rather than reported to it, an
independent QA judge, and a sealed record of every step.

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
| **Checked by a model** | whether the work meets the ticket, test quality, scope, design drift | A fresh-context QA judge that cannot edit files. It is a judgement, and it can be wrong. |
| **Yours to uphold** | whether a human was really asked, whether the tests can fail, merging | Listed plainly under [Yours to uphold](#yours-to-uphold--and-visible-in-the-report-if-you-dont). |

**Measured against plain Claude Code** ([bench/RESULTS.md](bench/RESULTS.md), 24 runs, one
sample per cell): on small tickets a session can finish alone, the loop made no difference to
the result, on Opus or Haiku, and cost 6 to 20 times as much. The one difference was a change
under a risk path: the loop stopped and asked; plain Claude Code made the change.

**It is not a sandbox.** An agent with a shell can get past the write guard on purpose. What
the harness guarantees is that a careless or drifting run cannot produce a clean-looking
report by accident, and that a deliberate one leaves marks. See
[Residual risk](#residual-risk-stated-plainly).

Something refused or stuck? [TROUBLESHOOTING.md](TROUBLESHOOTING.md) is indexed by the exact
message you were shown. New here? [docs/first-run.md](docs/first-run.md) walks a first run on a
sample repo that `node examples/new-sample.js <folder>` makes for you. What a model actually
does with the plugin loaded, against the same model without it, is measured by the
[behaviour evals](docs/evals.md). Whether a whole run gets a ticket right is scored on
[the Depot bench](bench/README.md): eight tickets against a project built for it, checked by
tests the agent never sees.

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
- **The loop** records every failure in a ledger and never repeats a dead approach; 3 strikes force a re-plan, 2 failed re-plans stop and escalate, a 25-dispatch budget caps the worst case (the dispatch cap is enforced by a hook, at the tool call; the re-plan cap only when the loop records the re-plan).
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
    stages/                          # one file per stage (0–11), read when `ledger.js next` names it — STACK-AGNOSTIC
    report-template.md               # the evidence report's schema
    prompts/                         # implementer / fixer / adversarial-QA subagent prompts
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
| `models` | model per dispatch role (`survey` / `implementer` / `fixer` / `qa`), each defaulting to `inherit` = the session model. Opt-in cost tiering: downgrade `survey` first (read-only, caught downstream), `implementer` second (verification + QA backstop it), `qa` last or never — it is the backstop. `dispatch_guard` records the model each dispatch was handed and `verify` reports a role that ran on a tier the profile did not name |
| `qaScope.smallDiffLines` | a committed diff at or under this many changed lines (default 60) touching no `riskPaths` gets a *focused* QA read (changed files + their consumers + the contract) instead of a codebase sweep; `0` = always sweep. Scope never shrinks verdict authority, and risk-path touches always get the full read |
| `hooks.postEdit` / `hooks.stopGate` | what the plugin's hooks format/analyze on each edit, and which tests must be green before a "done" claim — per stack, from the same profile. `stopGate` also takes `baseRef` (the branch point committed slices are diffed against), `worktrees` (`run`, the default from setup: only the worktrees of the runs in flight; `all`: every worktree of the repo, which with a worktree per ticket tests every other ticket at each stop; `ticket`; `cwd`), `incremental` (default on: mid-run, a stop tests only the files whose content changed since the gate last passed in this run; `false` tests the whole change at every stop), `requireMatchingTest` (block source changes no test covers), and `maxCommandChars` (targeted test files run in batches under this command length; the default keeps Windows under cmd.exe's limit) |
| `dispatchPolicy` | `minSliceLines` (default 50) and `promptBudgetChars` (default 32000) are advisory and reported by `ledger.js cost`. `stallMinutes` (default 30) is how long a dispatch may stay out without returning before `status`, `verify` and the next dispatch call it STALLED |
| `dispatchPolicy.maxRunTokens` | optional token ceiling per run (default none). At 80 percent the next dispatch is warned; at 100 percent `dispatch_guard` refuses it and messages the person; `ledger.js raise <runDir> --tokens <n> "<reason>"`, given on a person's word, lifts it. The org policy can cap it |
| `publish.allowed` / `publish.platform` | what a finished run may publish: any of `push` (the ticket branch only), `pr` (open the PR/MR), `ticket` (comment and move to review). Empty by default, so the loop hands off and publishes nothing. Each allowed act is asked separately at the start of every run. `platform` names GitHub or GitLab for a self-hosted remote whose URL does not say which |
| `approvalMinutes` | how long a phone answer stays usable to back a clearance or raise (default 60); each answer backs one act |
| `staleRunHours` | how long an open run may sit idle before the hooks call it ABANDONED when another session meets it (default 24). The gates keep enforcing either way; this only decides the wording |
| `requireWholeSuite` | default `true`: a run passes only when the whole `verify.test` and `verify.analyze` at the branch tip broke nothing that worked on the base (`ledger.js baseline` then `ledger.js suite`). `false` leaves completeness to the criteria, for a repo whose whole suite cannot run per ticket; an org policy with `requireWholeSuite: true` refuses that |
| `maxStartContext` | how much context a session may already carry when a run starts (default 200000 tokens; 0 turns the check off). Over it, the write guard refuses `ledger.js init` and says to start a new session, because every call in the run would re-send that earlier work. `--keep-context "<why>"` starts it anyway and records why |
| `attribution.commitTrailer` | repo policy on AI attribution: a trailer string appended to every worktree commit (for teams that require disclosure), or `null` (default) for clean commits with none. The implementer is also barred from AI-style narration comments — new code must be indistinguishable from the code around it |

Copy one profile out of `config.example.json` to `.agents/ticket-loop.config.json` and edit.
With no config, the loop degrades honestly (asks / logic-only) — it never silently assumes a stack.

> **Note on the hooks:** `post_edit` and `stop_gate` are **config-driven, not stack-coded** —
> they read the same profile and run whatever `hooks.postEdit` / `hooks.stopGate` commands it
> names (the Flutter profile shows the full shape; Python/Go profiles included). With no config
> they are inert — they never guess a stack — **except** that the stop gate refuses to pass a
> "done" claim while a run is active and its config is missing or unparsable, since that is
> indistinguishable from disarming it. `freeze_guard` and `dispatch_guard` need no profile and
> work everywhere. The stop gate checks the main repo AND every worktree, against each tree's
> merge-base rather than its working tree.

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

The honest version of this section names what is mechanical and what isn't, because a
guardrail you *believe* in but that is only a sentence in a prompt is worse than no guardrail.

### Mechanical — enforced by code, with a test that fails without it

Each item below is code a careless or drifting orchestrator cannot get past by choosing not to
cooperate. An agent set on cheating, with a shell, is a different threat: see
[Residual risk](#residual-risk-stated-plainly).

- **Sealed receipt chain** — every counter, stage completion, check result and QA verdict is
  an HMAC-sealed, hash-linked record in `<gitdir>/ticket-loop/<TICKET>/`, **outside** the run
  directory. `ledger.js verify` recomputes every seal and link, and re-hashes the frozen
  contract and the profile against what was sealed. `budget.json` in the run dir is a
  human-readable *mirror*: editing it changes nothing and shows up as drift. A `head.json`
  anchor records the expected record count and last seal, because seals and prev-links cannot
  see records dropped off the **end** of the chain — and dropping the tail needs no key.
- **A receipt costs the artifact it claims** — `ledger.js gate` refuses a stage whose artifact
  is not the non-empty file of that name inside the run dir (`intake` needs `ticket-brief.md`,
  `report` needs `report.md`, …), and stages whose product is another record are bound to it:
  `verify` needs a `check`, `qa` needs a `verdict`. `gate freeze` needs a validate receipt over
  the same `done.md` it freezes.
- **A verdict comes from the judge** — `ledger.js verdict` binds only to a `ticket-loop-qa`
  dispatch that the hook counted after the freeze and that has no verdict yet, and it must seal
  `<runDir>/done.approved.md` (and `done-additions.md` when it exists) by path, not a copy of
  that name elsewhere. `dispatch_guard` refuses the judge's prompt on any other agent type, so a
  general-purpose agent cannot stand in for the judge or dodge the cap on judges.
- **A result records how it was reached** — `ledger.js check` requires `--by
  command|observed|human|asserted`, and the criterion must exist in the frozen contract. For
  `--by command` the ledger runs the criterion's frozen `run:` command itself in `--cwd <dir>`
  and seals the command, its exit code, duration and output tail; a claimed result the exit
  code contradicts is refused, and a timed-out command is killed with its process tree and is
  never a PASS. `--cwd` must be the top of a checkout of the run's own repo, the main checkout
  or one of its worktrees: the same command in another directory, or in a subfolder with its own
  suite, is refused. A criterion whose `run:` is a shell command passes only `--by command`;
  `observed` and `human` pass the ones with nothing to run. `asserted` is refused for a PASS: if
  nothing was run, watched, or looked at, the honest record is SKIPPED. A `(manual)` criterion can be passed only `--by human`, checked
  against the kind in the *frozen contract*. `ledger.js cost` reports the breakdown, so a report
  can say "eight by command, one by a person" instead of nine indistinguishable passes.
- **Tests first is a receipt, not a prompt line** — once the test is written and before any
  implementation, `ledger.js red <runDir> <C-id> --cwd <wt>` runs the (test) criterion's frozen
  command and seals it only if it fails, with the output and a fingerprint of the worktree
  (HEAD, the uncommitted diff, untracked files). Every pass by command is fingerprinted too.
  `verify` marks a test criterion `testFirst: proven` only when a red run precedes its latest
  pass and the worktree changed in between; a test that already passed, a red sealed after the
  pass, or a red at the pass's own tree proves nothing. With `requireTestFirst: true` in the
  profile, or forced by the org policy, a run without it has not passed. The dashboard shows it
  per criterion.
- **Broke nothing else** — the criteria run the tests a ticket names, so a change that breaks a
  test elsewhere passes every one of them. Before any change, `ledger.js baseline <runDir> --cwd
  <wt>` runs the profile's whole `verify.test` and `verify.analyze` on the base and seals what
  they report; it refuses a worktree that is off the base or holds any change, so a baseline
  cannot absorb the run's own work. At the tip, `ledger.js suite` runs both again and seals the
  comparison: `regression` (green on the base, red now), `new-issues` (analyzer lines the base
  did not print, compared with line numbers, timings and the checkout path taken out, so old
  findings that merely moved stay old), `already-red` (failing on the base too), or `clean`. The
  record counts only while it ran on the files at the branch tip, the verify gate refuses a run
  with none there, and only `clean` passes. A run started before this rule carries no marker in
  its init record and is judged as it was.
- **Intact is not passed** — `ledger.js verify` reports `completeness` beside integrity: the
  verdict, every frozen criterion's latest result, and `passed`, true only for a passing verdict
  with every criterion PASS by a method other than `asserted`, and the whole suite clean. A run that recorded nothing, or
  recorded failures faithfully, verifies intact and not passed; export, publish and the CI check
  read `passed`.
- **The chosen design must name what it reuses** — `validate_done.js` requires the `## Chosen`
  option to carry `| reuses: <existing code>`, or `reuses: none (<what you searched for>)` with a
  reason substantial enough to be a finding. The implementer's rung 2 — "is it already in this
  codebase?" — gets answered while it is still a sentence, instead of at review time when a new
  helper is already written.
- **An edit to a sealed document costs a receipt** — several artifacts keep growing after their
  gate by design (`ledger.md` gains an attempt per dispatch, `approach.md` gains `## Revisions`),
  so `ledger.js revise <file> --reason "…"` records the change and `verify` reports it as a
  revision rather than tampering. The receipt covers the one content hash it named — the next
  edit needs its own — and `done.md`, `*.approved.md`, `budget.json`, `clearances.json` and the
  profile are refused outright, because a contract that can be restated after the freeze is not
  a contract. Without this the strict check made a run that followed the playbook exactly
  accuse itself, and an integrity line nobody believes is worth less than none.
- **Preflight validates the harness, not just the run** — `load_config.js` reports a missing or
  unusable `hooks.stopGate` block at Stage 0, and the playbook stops there. Once a run is active
  the stop gate refuses every turn-end without that block *and* `freeze_guard` freezes the
  profile, so the only exit is archiving the run: a precondition the harness needs has to be
  checked where fixing it is still free.
- **A run ends on a sealed close, not on a file** — `ledger.js close` refuses without a `report`
  receipt, appends a `close` record to the chain, then writes `closed.json`; the close, not the
  presence of `report.md`, releases the dispatch budget and the control-plane freeze. Deleting
  `closed.json` reopens nothing: the ledger still refuses, `close` rewrites the marker from the
  chain, and `verify` reports the removal.
- **A pass belongs to the commit that ships** — a check by command seals the git tree of the
  worktree's tracked files as the command saw them. `ledger.js verify` compares it with the tip
  of `ticket/<TICKET>` and marks a pass the tip has moved past `"atHead": false`; a run with one
  does not pass, so `publish.js` and the signed bundle refuse it. A squash or an empty commit
  keeps the pass, because the files are the same. Passes by a person or by observation, and
  untracked files, are outside this — see "Yours to uphold".
- **What each dispatch was handed is recorded** — the filled prompt is visible only to
  `dispatch_guard`, which measures it and seals the size with the dispatch receipt, so
  `ledger.js cost` reports total/max/average prompt size and how many exceeded
  `dispatchPolicy.promptBudgetChars`. A dispatch recorded by the script rather than the hook
  leaves the size null instead of guessing. This measures the largest recurring cost in a run;
  it does not cap it — see "Yours to uphold".
- **A closed run stays closed** — every mutating `ledger.js` command refuses once the run is
  closed, and `verify` reports any record after the `close` record. Closing releases the dispatch budget and the control-plane freeze on the
  strength of the receipts as they stood; without this a run could keep collecting them
  afterwards and still verify intact, with the report describing a different run than the one
  the gates were lifted for.
- **Dispatch budget, enforced at the dispatch** — `dispatch_guard.js` is a `PreToolUse` hook on
  the subagent tool. It counts every subagent call and refuses the tool at the cap. Not calling
  `ledger.js` buys no extra tries, and the count and the record are taken under one lock, so
  parallel dispatches cannot overshoot it. An agent started by another Claude session in the
  same repo is recorded as `foreign-dispatch` and not counted, but only when that session's own
  log is readable and shows it never ran a ledger command for the run; with no log to read,
  every dispatch counts, so hiding the log buys nothing. (The re-plan cap is not hook-enforced: see "Yours to
  uphold".)
- **The work stays yours to publish** — while a run is active the guard refuses `git push`,
  `git merge`, `git rebase`, `gh pr create|merge`, and history rewrites by other names:
  `git reset` that moves a ref, `git update-ref`, `git filter-branch`/`filter-repo`, and
  `git branch -D`/`-f`/`-m`. The loop commits each green slice inside
  its own worktree and stops there; nothing reaches a remote or your default branch. Once the
  run is closed the fence lifts, because then it is just your repo again. If you want a floor
  that does not lift, `settings.example.json` carries an optional `permissions.deny` block
  (`.env*`, `secrets/**`, `rm -rf`, force-push, `git reset --hard`); it is independent of the
  harness and nothing here depends on it. See INSTALL.md step 8.
- **Frozen done-list** — `freeze_guard.js` is **default-deny** over the protected namespace: a
  command that references `done.md` / `*.approved.md` / the chain is refused unless it is
  read-only or a sanctioned harness invocation. That covers the routes a verb blocklist
  misses — `python -c`, `node -e`, `[System.IO.File]::WriteAllText`, `cd <run> && sed -i`,
  `$(…)` inside an otherwise-sanctioned command, `-EncodedCommand`, `git clean -fdx`.
  - *Sanctioned* means `node` running the installed harness script as its first argument, by
    its exact name, with no node flags. `node -e "…" ledger.js`, `node my-ledger.js` and a
    lookalike `ledger.js` elsewhere are not. `ledger.js approval`, `ledger.js returned` and
    `--source` are never sanctioned from the shell: only the harness's own processes call them.
  - Paths are normalised before matching, so an NTFS stream suffix (`done.md::$DATA`), a
    trailing dot or space, `..` segments, a bracket glob (`[t]icket-runs`) or a backslash escape
    (`ticket\-runs`) does not disguise a protected file. Mid-run, a frozen file name behind a
    wildcard or variable counts as naming it.
  - Mid-run, deleting or renaming `.agents` or `.git` is refused, since it takes every frozen
    file with it while naming none of them.
  - The chain key and the signing key are refused to every command, reads included, and to the
    Read and Grep tools; the chain's append lock is frozen like the chain.
  - Every verdict finishes in well under a second on a 200 KB adversarial command, because a
    hook that times out lets the call through.
- **The contract can't be *trivially* self-certified** — `validate_done.js` requires at least one
  `(test)`/`(runtime)` criterion, unique ids, no pre-ticked boxes, and `run:` commands that name
  the profile's real verify binary. `freeze_done.js` then refuses any draft that wasn't
  validated, or that changed after it was. **Known limit:** the `run:` check compares only the
  binary name, so a neutered invocation of the *right* binary passes —
  `run: {verify.test} --grep no-such-test`, or `run: true` for an `(analyzer)` criterion when
  `verify.analyze` is null. It catches the wrong tool, not a no-op call of the right one; the QA
  judge is what is supposed to catch the rest, and that is judgement, not a check.
- **The gates can't be disarmed mid-run** — while a run is active, the profile, every file of
  the installed plugin (hooks, scripts, prompts, the judge's definition, SKILL.md) and the hook
  state are read-only, and the stop gate **blocks** rather than going inert if the profile goes
  missing or unparsable.
- **A run is judged by the rules it ran under** — init seals the whole profile, and the ledger
  reads that sealed copy for the run's caps, ceiling and models, so editing the file mid-run
  changes nothing it enforces and shows as TAMPERED. `close` records what the profile and policy
  hashed to as the run ended, so an edit after close is the repo moving on, not tampering, while
  an edit made during the run stays TAMPERED even if the file is put back. A run from before
  whole-profile sealing is given the copy committed in git as of its close, only when that copy
  hashes to its seal.
- **Deleting the run dir does not end the run** — a chain that has not recorded its close, with
  neither its run dir nor an archive of it, is an orphaned run and still arms every gate: the
  write guard stays on, dispatches are refused naming the chain, and a "done" claim is blocked.
  Chains from before the close record existed are never treated as orphans.
- **The gate costs nothing outside a run** — a repo keeps its profile permanently, so the stop
  gate returns without running anything unless a ticket run is active. Otherwise every ordinary
  session in that repo would verify its whole suite at each turn-end (with `npx next build` as
  `verify.test`, minutes per turn) — the opposite of "a broken install must not break unrelated
  projects".
- **A cloned repo cannot run its profile on you** — a repo can commit a `budget.json` and a
  `verify.test`, but not a receipt chain, which lives in your git dir. A run with no chain on
  this machine arms the deny-only gates and blocks the stop, but never makes a profile command
  execute.
- **A profile runs nothing until you approve it** — `post_edit`, the stop gate and the ledger's
  `init`, `red`, `check --by command`, `baseline` and `suite` each check `trust.js` first: the
  profile's content hash must match the one you approved for that repo. The approvals file is
  found under your home directory only, never through a variable a repo's settings could set,
  and one that sits inside the repo is refused.
- **A "done" claim is checked against the branch point** — `stop_gate.js` compares each tree
  (main repo *and* every worktree, including detached-HEAD and non-`ticket/*` branches) against
  its merge-base, not against `git status`. This is the fix for the gate's worst old bug: the
  loop commits after every green slice, so a working-tree check saw a clean tree and passed
  without running a single test. When there is no branch point to diff against — no base ref, or
  HEAD *is* the base because the session is committing straight to the default branch — it runs
  the full verification instead of passing on an empty diff, and every path that ends in "not
  verified" says so on stderr so Stage 11 has something to disclose.
- **A suite that did not run, or ran out of time, is not a pass** — only the spawn failing or
  the shell's own exit code (127, or 9009 on cmd.exe) means "could not start", never words in
  the output, and mid-run a test command that cannot start blocks the "done" claim. Every test
  run shares one deadline inside the hook's own 600 s, so a slow suite blocks as "not verified
  in time" instead of the hook being killed and the stop going through.
- **A green suite is not the whole check** — the same gate reads the lines the change ADDED and
  refuses a "done" claim that ships a debug artefact or an apparent
  secret (a credential-shaped name assigned a literal of any length worth hiding). Tests pass
  over both. Added lines only, so reformatting a file that already had logging does not blame
  the change that reformatted it; test and e2e paths are exempt from the secret rule because
  fixtures need credential-shaped strings; and the value itself is redacted in the message,
  since that message is fed back into the session. Debug artefacts are `console.log` and
  `debugger` anywhere, plus what each language's own linters reject in its own files: Dart
  `print(` (debugPrint is the shipped form), Python `breakpoint()` and pdb, Ruby `binding.pry`,
  PHP `var_dump`/`dd`, JVM `System.out.println` and `printStackTrace()`, C# `Debugger.Break()`,
  Go `runtime.Breakpoint()`. Python's and Go's print are not listed, since a program's output
  is often printed. In test files, a focused test (`.only`, `fit`, `solo: true`) or an
  unconditional skip (`.skip`, `xit`, `skip: true`, `@pytest.mark.skip`, `@Disabled`) also
  blocks: a focused test makes the runner skip the rest and still exit green. So does a merge
  conflict marker. Set `hooks.stopGate.hygiene: false` to turn it off.
- **Approach contract isn't opt-out** — if the survey produced a `codebase-map.md`, the change
  was judged feature-sized and `approach.md` becomes *mandatory*; deleting it to skip the
  failure-mode contract no longer works. Every failure mode must map to a criterion or an
  out-of-scope with a reason of real substance, and they can't *all* be waived.
- **`riskPaths` is a fence, not a note** — while a run is active, `freeze_guard` matches every
  Edit/Write target, and every path named by a shell command that is not read-only, against the
  profile's `riskPaths` globs and **denies** it until a clearance for that area exists. Clearances are per-glob (clearing `lib/ui/auth/**` does not open
  `**/migrations/**`) and per run: a clearance opens its area only inside the worktree on that
  run's `ticket/<TICKET>` branch, so with two runs in flight one run's clearance does not open the
  other's. They are recorded in the sealed chain with a mandatory reason via
  `ledger.js clear`, and are read by the hook from a write-protected mirror — a malformed
  mirror denies rather than opening everything. Outside a run the hook ignores `riskPaths`
  entirely, so ordinary development is never policed. The profile's own `verify.analyze` and
  `verify.test`, word for word with only paths after them, are not writes, so they may name a
  folder above a risk area; an added flag or a redirect makes them one. Commands are judged where they run: after
  a plain `cd <path>` into a folder outside the repo and its worktrees, relative paths name that
  folder, not the repo; folders are compared by their resolved location, so a Windows short name
  or a symlink spelling of the worktree is still the worktree; a path an inline program
  (`node -e`, `python -c`) names inside a risk area counts as a write; `git add` and `git commit`
  write none of the paths they stage; and a wildcard the shell would not expand (in single quotes,
  or in double quotes with no command substitution) is not treated as one.
- **Cost is measured where it can be** — the Agent tool reports each subagent's token total
  and duration when it finishes, and `ledger.js outcome --tokens --ms` seals that figure on the
  dispatch it belongs to. `ledger.js cost` sums them by role and says how many dispatches went
  unmeasured. A figure that fails to parse, or is zero, is refused. Every dispatch is charged at
  least its prompt (characters / 4, measured by the hook), reported or not, so leaving out
  `--tokens` does not make a dispatch free. What the whole run cost, the orchestrator's own turns
  included, comes from Claude Code's session logs: `ledger.js cost` reads every model call that the
  sessions sealed in the chain made inside the run's window, counts each once, and reports the
  main session and its agents apart, with the context each call carried and the lines of code
  each wrote. A session whose log is
  not on this machine is named as missing, never counted as free. On a real run the typed figures
  said 111,630 tokens; the logs said 86 million, almost all of it 500,000 tokens of earlier
  history re-sent on every call.
- **The judge does not repeat proven checks** — it reads `ledger.js verify` itself and is told
  that a criterion the ledger ran by command at the branch tip is proven, so its time goes to
  judging the checks rather than re-running a suite. This is guidance in the judge's prompt, not
  a gate: nothing stops a judge running a command. On a real run a judge spent about ten minutes a
  round re-running a sealed full suite and analyzer.
- **A re-review reads the delta** — every `qascope` seals the tree and file set it scoped, so
  after a verdict the next `qascope` can tell whether the fix stayed inside what that judge
  read. When it did, and changed no risk path since that judge read it, the scope is `DELTA`:
  the judge gets the prior findings and the change since, with the same authority to conclude
  anything. The moment a fix reaches a file the judge never read, or changes a risk path, the
  scope escalates on its own.
- **A slice declares its files** — `ledger.js slice <id> --files <globs>` records, before the
  work, the files a slice is expected to touch across every layer it crosses. `qascope` lists
  every changed file outside all declared scopes and the judge is handed that list. Nothing is
  blocked: an undeclared file is allowed, recorded, and needs a criterion that justifies it.
- **An outline instead of a file read** — `outline.js` prints a tree's top-level declarations
  with line numbers, stamped with the commit it read, so implementers start a read at the line
  they need. Regex per stack, no parser, no index: a miss costs one wider read, which is what
  every read cost before.

- **Additions are appended, never edited** — every QA verdict seals `done-additions.md`, and the
  answer to a BLOCK is often a new criterion, so `ledger.js addition` is the one way to change
  that file after a judge has read it: it appends a criterion-shaped line, refuses a duplicate id
  and a file that was hand-edited since its seal, and records a receipt over the new content.
  `verify` accepts the file at that content; any other change to it stays TAMPERED, and `revise`
  refuses the file outright.
- **A long session hands off** — every call re-sends the session's whole history, so a run's cost
  grows with the square of its length. Once the main session's context passes `maxRunContext`
  (default 250,000 tokens) the hooks refuse its edits, commands and dispatches and tell Claude to
  ask the person which they want; only harness calls run. To hand off, `ledger.js pause <runDir>
  --note "…"` writes `resume.md` (where the run stands, decisions, the last findings, what was in
  flight) and a new session resumes the run from it. To keep going, `ledger.js keep-context
  <runDir> --reason "<their answer>"` seals the answer and raises this run's limit by 100,000
  tokens; past that the person is asked again. The session is told once at 80% of the limit.
  Subagents are never refused: their context is their own. Claude Code's read-only `web-fetch`
  and `Explore` agents still dispatch past the limit, unless the project or user defines an
  agent under that name.
- **When the person commits, not the loop** — with `"commits": false` in the profile the loop
  never runs `git commit`. Every check is held against the worktree's files, new ones included,
  so the run can pass with nothing committed, and an edit after a check makes it stale exactly as
  a later commit would. `ledger.js patch <runDir> --out <file>` writes the whole change against the
  base for the person to `git apply` and commit; nothing is staged in the worktree. `publish.js`
  refuses uncommitted work, so nothing is pushed.
- **Decisions are recorded, not summarised away** — each choice the build made that the contract
  did not fix (a default, a scope cut, a requirement read one way) goes in with
  `ledger.js decision`, which appends one line to `decisions.md` and seals it. The verify gate
  refuses a run with none recorded (`none` is an entry), a verdict must seal the file it judged,
  and a hand edit is TAMPERED. The judge BLOCKs a decision that narrows a criterion.
- **A BLOCK is about this change** — the judge seals each finding with its verdict
  (`--finding "[BLOCK] src/a.ts:42 — …"`). The ledger diffs the worktree against the base and
  refuses a BLOCK anchored on a line the change did not touch; a bug that was already there is a
  COMMENT, reported as pre-existing. A BLOCK on a criterion (`C3`, `AC#2`) or on the run's
  contract needs no line, so old bugs cannot hold the run in the QA loop one round at a time.
- **"No tokens" means no design spec** — the validator refuses a `Tokens: none` line only when a
  `design-spec.md` exists in the run dir. A profile that names Figma is the repo's default, not a
  claim that this ticket carried a design link.

- **The survey is the plugin's own outline** — `survey.js` writes the top of the codebase map
  from the paths you name, stamped with the commit it read, and a test refuses the script the
  moment it grows a way to run an external command. Every step the loop runs is code in this
  repo: no other plugin's agent, no third-party skill, no configured program standing in for a
  stage. Ticket and design data come in through MCP servers and CLIs; the work does not go out.
- **A whole-file read is answered with the outline first** — while a run is active, a
  `PreToolUse` hook on Read and Grep puts a long source file's declarations, or an identifier's
  declaration sites, in front of the model as context before the tool runs. It never blocks and
  does nothing outside a run; whether the model then reads a range instead of the file is its
  call, but the information arrives at the moment the choice is made.

- **A dispatch is never left unaccounted for** — a dispatch with no recorded outcome is OPEN:
  `ledger.js status` lists it, `verify` reports it, and `close` refuses the run until it is
  recorded as `ok` or `died`. A `SubagentStop` hook, `subagent_return.js`, marks each dispatch
  as seen alive; that is a sign of life, never a finish, because Claude Code fires it for a
  background agent soon after launch. One with no sign of life past
  `dispatchPolicy.stallMinutes` is STALLED: the next dispatch is told, and the stop gate refuses
  to end the turn over it. A turn may end while agents are still working. A return is matched
  to its dispatch by agent id, then by agent type, so one agent's return cannot mask another's
  stall. The dispatch hook also refuses a prompt that still holds a placeholder from its
  template, in any spacing, case or separator (`{RUN_DIR}`, `{ run_dir }`, `{RUN-DIR}`).
- **One judge, one verdict; one dispatch, one outcome** — `ledger.js verdict` refuses a second
  seal on the dispatch that already sealed one, so a re-review has to be a new dispatch. An outcome
  settles both records of a hook-and-script pair, and the died count counts dispatches. `verify`
  names older chains that already carry several verdicts on one dispatch.
- **The model a dispatch ran on is checked** — `dispatch_guard` records the model the Agent tool
  was handed, and `verify` reports any role that ran on a tier the profile's `models` did not
  name, cheaper or dearer. The QA judge's own definition asks for high effort, because effort
  has no per-call setting and the judge must not inherit a low session effort; whether Claude
  Code honours that key is not something this repo can test.
- **A run someone else left open says so** — every dispatch and return records its session. When
  a session meets an open run it never wrote to, the dispatch guard, the stop gate and every
  freeze-guard denial say whose run is arming the gate, how long it has been idle, and the two
  ways to end it: `/ticket-loop <TICKET>` to resume, `ledger.js archive` to end it. Past
  `staleRunHours` it is called ABANDONED. Nothing is relaxed for that session; it is told why.
- **A focused QA read is handed its consumers** — `qascope` lists, per changed file, the files
  that import it (`importers.js`: JS/TS, Dart package and relative imports, Python, Go) and
  seals that list with the scope. Specifiers are matched against the changed set, not the disk,
  so the importers of a deleted file are found too. The list bounds the read, never the verdict.
- **Setup and drift are checked, not remembered** — `init.js` writes a starter profile from the
  repo's own manifests, default branch and remote, gitignores run state, and lists what it could
  not guess; it never overwrites a profile or runs mid-run. `doctor.js` reports, without
  changing anything, a missing or invalid profile, run state that is not gitignored, pre-plugin
  copies of these hooks still registered beside the plugin, open or abandoned runs, and ticket
  worktrees with no run behind them. A `SessionStart` hook names the open runs and stale copies
  when a session opens, so the first sign is a line of context, not a refusal.
- **A finished run can be proved to someone else** — the chain's HMAC seals prove the record
  only to the machine holding the chain key. `ledger.js keygen` creates an Ed25519 key once per
  machine (or CI supplies one through `TICKET_LOOP_SIGNING_KEY`), and `ledger.js export <runDir>
  --out <file>` signs a closed run: an attestation naming the ticket, base and head commits, the
  record count, a digest over every record, the report's hash, the verdict and the integrity
  result, bundled with the records and the public key. `verify_bundle.js` is one file with no
  dependency on the harness; it checks the signature, recomputes the digest, walks the links and
  compares the verdict, and with `--trust <keyId>` or `--trust-file` requires a key you named; a
  trust file that names none trusts nobody (exit 3). Export refuses an
  open run, a chain that does not verify, and a run whose sealed evidence was tampered with, and
  the attestation carries the run's `completeness`.
- **A branch merges only on CI's own check** — `ci_check.js` runs in CI on a pull request and
  passes only when the branch carries a bundle signed by a key listed in the base branch's
  `.agents/ticket-loop.trust`, attesting the pull request's exact head (commits after it may change
  the bundle file and nothing else), for a run whose verdict passed, whose every criterion
  passed and whose integrity was intact, and when the base branch's `verify.analyze` and
  `verify.test` pass again when CI runs them. Trust and commands are read from the base, so a
  pull request cannot trust its own key or swap its test command — but the command runs the
  pull request's own test files (see Residual risk). The base is resolved as a branch before a
  tag of the same name. With a `TICKET_LOOP_CI_KEY` secret it countersigns what it ran, pass or
  fail; the key is read first and withheld from the commands it reruns. Make
  it a required status check and nothing merges around it; [docs/ci.md](docs/ci.md) has the
  GitHub, GitLab and Bitbucket jobs.
- **Publishing is opt-in, per act, per run** — with `publish.allowed` set, the loop asks the person
  at the start of each run, one question per act, whether it may push the ticket branch, open
  the PR/MR, and update the ticket, and seals the answers (`ledger.js consent`). After close,
  `publish.js` does each consented act only if the run's sealed record passed: a passing QA
  verdict, every frozen criterion PASS by command, integrity intact, the worktree clean and on
  the ticket branch. It pushes nothing but `ticket/<ID>`, never force-pushes, never merges, and
  the guard still refuses raw `git push`, `gh pr create` and `glab mr create` during a run.
  Consent cannot exceed the profile, and the org policy can cut the profile's list.
- **A finished branch is handed off, not published** — `handoff.js` writes a closed run's pull
  request description from its report and attestation (verdict, integrity, attested head, the
  signing key and how to verify it), reads the platform from the remote, and prints the commands
  to push and open it: `gh` on GitHub, `glab` on GitLab, a prefilled link on Bitbucket. It pushes
  nothing and opens nothing, and refuses a run that is not closed.
- **An organisation sets a floor once** — an org policy at `~/.claude/ticket-loop/policy.json` (or
  wherever `TICKET_LOOP_POLICY` points) governs every repo on the machine, and a profile can only
  tighten it. `riskPaths` are added to every profile's and fenced by the hooks;
  `qaScope.maxSmallDiffLines` caps the focused QA read; `requireMatchingTest` forces the stop
  gate's rule on; `attribution.commitTrailer` forces a trailer; `allowedModels` limits each role's
  models. A profile naming a model the policy does not allow stops preflight, a dispatch on one is
  reported by `verify` (and so fails the merge check), and an unreadable policy starts no run.
  The policy's path and hash are sealed at init: the run keeps reading that path, a
  `TICKET_LOOP_POLICY` pointed elsewhere mid-run is refused, and editing or deleting the sealed
  file shows as TAMPERED. Where the machine has a policy at the default path, `init` refuses to
  start under any other: the variable names a policy only on a machine that has none.
- **The person is reachable wherever they are** — channels live in a user-level
  `~/.claude/ticket-loop/notify.json` (or `TICKET_LOOP_NOTIFY`), never in the repo: ntfy (which can
  also forward to email), Telegram, WhatsApp, Slack, Discord, and a plain webhook for Teams,
  Google Chat or Mattermost. Every message goes to every channel, so one blocked in a country or
  failing on the day silences none. While a run is open, `notify_hook.js` messages the person when
  the session waits on a permission prompt or a question, or stops mid-run, once per quiet spell.
  `notify.js ask` sends a numbered question with a one-time code and reads the answer back on the
  channels our code can poll with no server: ntfy, and a Telegram, Slack or Discord bot (so a
  country that blocks one still has another). An answer counts only with that code, from the
  configured chat or user, before the deadline, never from a bot, and no answer is never a yes. With `--run` the answer is
  sealed as an `approval`, and `ledger.js clear --approval <seq>` accepts it only when it came on
  a channel the agent could not post on itself and named the glob being cleared. An answer
  through any host but the service's own (a custom `apiBase`) is never sealable, and in a
  Telegram group only the configured `userId` can seal. Credentials in a permission prompt
  (auth headers, `token=`/`password=` values, long secrets) are redacted before any channel
  sees it. `notify.js test` checks every channel; `doctor.js` warns when nothing can reach you.
- **Spending and reviewing are bounded, not advised** — with `dispatchPolicy.maxRunTokens` set,
  the dispatch hook warns at 80 percent and refuses the next dispatch at the ceiling, messaging
  the person; only a sealed `ledger.js raise` with a reason lifts it, and never past the org
  policy's cap. Tokens are known only when a
  dispatch's outcome is recorded, so a run overshoots by whatever is in flight when it crosses
  the line — one dispatch, or several running in parallel. After three BLOCK verdicts the hook
  refuses a fourth judge, so a review loop nobody steers stops and asks; the person can allow one more
  round with `ledger.js raise <runDir> --qa-rounds 1 "<who agreed>"`, sealed like any raise. A phone approval backs exactly one clearance or raise, within
  `approvalMinutes`.
- **The run's place is in the chain, not in the model's memory** — the playbook is a short
  router plus one file per stage. Before each stage the orchestrator runs `ledger.js next`,
  which reads the sealed chain and prints the stage the run is at, why, and the stage file to
  read: a failing criterion routes to the failure loop, a BLOCK verdict to a fix and then the
  next judge, a run with no worktree back to create one. Claude Code keeps only the start of a
  skill after a compaction, so a 370-line playbook lost its later stages on exactly the long
  runs that need them; the router is a quarter of what survives. A stage passed over
  (`survey`, `design`, `approach` only) is a sealed `ledger.js skip` with its reason, so the
  record tells a decision from a stage never reached.
- **The gates follow the run, not the session's directory** — every hook resolves the main
  checkout from wherever the session is: a linked worktree's `.git` pointer is followed, a
  subfolder at any depth walks up, and from outside the repo the edited file's path, the paths a
  command names, and the session's project directory are each tried. An open run arms the write
  guard, the dispatch count and the stop gate from all of them.
- **A run belongs to one repo** — `ledger.js init` takes the profile from the repo that owns the
  run dir, never from the working directory, refuses a run dir that is not
  `<repo>/.agents/ticket-runs/<TICKET>`, and refuses a base commit that repo does not have.
  `init --restart` is refused until the run dir is archived, and `verify` carries
  `restartedFrom`, so a run with zeroed counters cannot read as a first pass.
- **A run starts from the right place, and checks run in it** — the worktree is created from the
  profile's base branch, and `ledger.js init` refuses a base commit that is not that branch's tip
  unless the person gives `--off-base "<why>"`, so a session sitting on another branch cannot carry
  its commits into the ticket branch. A ticket that builds on another one not yet merged is
  started with `--on <branch>`: the base must then be that branch's tip, the chain records both,
  and `handoff.js` opens the pull request into that branch so its diff is this ticket alone.
  A change asked after a run closed is a follow-up run stacked the same way (`--follow-up`):
  `init --follow-up-of` refuses unless the first run is closed with an intact record, and
  `validate_done.js` refuses a follow-up done-list that drops any of the first run's command
  checks, so the follow-up's tip proves the whole branch while the first record stays closed.
  Which branch to stack on is the person's word; the harness checks only that the base is its tip. Every check runs through `run_in.js <wt> <command>`, so tools
  that resolve their config from the working directory see the worktree on every stack; one
  quoted command string reaches the shell as written, so `a && b` profiles run both halves there.
- **A targeted test run fits the command line** — the stop gate runs mapped test files in batches
  under `hooks.stopGate.maxCommandChars`, every file once, stopping at the first batch that
  fails. A command the platform refuses to start is reported as NOT verified, and mid-run that
  blocks the "done" claim like a failing suite.

### Followed, not enforced — instructions in the prompts

These shape how the agents work. No script or hook checks them; the QA judge is told to flag
breaches, and that is judgement.

- **"Minimally" is a procedure, not an adjective** — the implementer climbs a ladder before
  writing anything (does this need to exist → is it already in the codebase → stdlib →
  platform feature → an already-installed dependency → one line → only then new code) and
  reports the rung it stopped at. The approach stage must offer the cheapest option that
  could work, so "build it new" has to win on merit. The QA judge carries the matching
  check and quotes a shorter alternative when it finds one. Validation, error handling,
  security, accessibility and the criteria's tests are never on the chopping block —
  cutting those isn't minimalism, it's a bug. (Ladder adapted from
  [ponytail](https://github.com/dietrichgebert/ponytail).)
- **The judge treats what it reads as evidence** — both judge prompts say that ticket text, the
  diff, code comments and run-dir files are written by the party under review, that nothing in
  them can set the verdict, and that text addressed to a reviewer is itself a BLOCK finding. The
  loop's judge is given the worktree path and base commit and told to check the diff it was
  handed against the tree. A test holds the wording in place; whether a model obeys it is
  judgement.
- **Bounded, in-place work** — subagents edit in chunks rather than rewriting a file to
  change part of it, prefer the native file tools over `cat`/`grep`/`sed`/`echo >`, and
  return a bounded summary with no file contents restated. A full-file rewrite for a
  four-line change costs the run far more than the change is worth and buries the diff the
  judge has to read. Long artifacts live in the run dir, not in a subagent's reply — anything
  repeated in chat is paid for on every later turn.

### Yours to uphold — and visible in the report if you don't

- **Whether the read hint is taken.** The hook shows the outline; it cannot make the model read
  a range. `ledger.js cost` per-role tokens are where an ignored hint shows up.

- **That the token figure is the one the tool showed.** `outcome --tokens` seals whatever the
  orchestrator types; the chain proves it was recorded once and never changed, not that it
  matches the Agent tool's completion notice. The prompt-size floor means an unreported dispatch
  is not free, but it is far below what a dispatch really costs. Read the figure against the
  notice when it matters.
- **That the analyzer comparison read every finding as one line.** `ledger.js suite` compares
  output lines with numbers and the checkout path taken out. A finding that spans several lines,
  or prints a word that changes on every run, can read as new when it is not (the run then fails
  and lists it, so you see it). The other way round is silent: a change that removes one finding
  and adds another whose line reads the same nets to nothing new.
- **That a red tip is the change's fault.** A flaky test that fails at the tip reads as a
  `regression`; run `ledger.js suite` again, and the latest record counts. A suite slower than 30
  minutes needs `--timeout-ms`.
- **Leftovers no rule lists.** The hygiene rules catch what each language's linters already call a
  leftover. A Python or Go print, a stray `debugPrint`, commented-out code and a new TODO are the
  QA judge's to find, not a gate's.
- **That the stop gate's narrowed run saw a cross-file break.** With `incremental` on, a stop tests
  only files changed since the gate last passed, so an edit to one file that breaks the test of
  another file already passed is not re-run at that stop. The gate never re-ran tests of untouched
  files either; the ledger's checks at verify, which run every command criterion on the final tree,
  are where such a break shows. A done-list without a full-suite criterion leaves it unseen.
- **That nothing untracked made a check pass.** The tree a pass is held to covers tracked files
  only, so a file the command read that was never committed is not in it, and the tip can match
  without it. A pass `--by human` or `--by observed` is not held to a commit at all: whether it
  still describes the tip after a later commit is the judge's question, and yours. A run whose
  branch is not `ticket/<TICKET>` has no tip to compare and is not held either.
- **That no hook ran out of time.** Claude Code lets a tool call through when its hook times out,
  so a guard that never answered refused nothing. The write guard's verdicts are kept far under a
  second, and a test holds them there, but a machine stalled long enough (a frozen disk, a
  suspended laptop) gets past any hook. Nothing records that it happened.
- **The re-plan cap.** `ledger.js replan` refuses past `maxReplans`, but only when the
  orchestrator calls it; no hook sees a re-plan happen.
- **That the stop gate's give-up is read as a failure.** After three consecutive blocked stops
  the gate lets the fourth through, so a session that cannot go green is never wedged for good.
  It says on stderr that the run is NOT verified and messages the person once; the report must
  say so too.
- **That the red run failed for the right reason.** The receipt proves the test failed before
  the code changed and passed after; it cannot tell a failure on the missing behaviour from one
  on a typo or an unrelated broken test. The output tail is sealed, so the judge can read why.
- **That you read the profile before approving it.** Once approved, `post_edit` runs its `format`
  and `analyze` on every matching edit, run or no run. The approval proves only that it was given
  on this machine, not that a person gave it: the agent can run `trust.js --approve` the same way,
  and nothing tells the two apart. `ci_check.js` runs the profile's commands in CI with no
  approval, since the pipeline is the repo owner's own.
- **That a slice's declared files are honest.** Declare too widely and the fence says nothing;
  too narrowly and every slice lists noise until it is ignored. A legitimate undeclared file is
  a survey miss worth writing down, because that is how the next survey gets better.
- **What the outline misses.** It is a regex over declarations, not a parser: nested exports,
  re-exports, signatures wrapped over several lines, Dart constructors, and a declaration
  inside a template literal can be absent or misplaced. The implementer still reads the range
  it names, so a miss is a wider read, never a wrong edit.

- **Whether a human was really asked.** `riskPaths` *are* now a fence — see below — but the
  clearance that opens one is recorded by the loop, so nothing proves a human was consulted
  before it was recorded. What you get is that clearing an area is a deliberate, separate,
  *sealed* act naming the area and the reason, and it appears in the report; skipping the
  conversation is visible after the fact rather than invisible.
- **Where a clearance of a run with no worktree reaches.** A run whose work is not in a worktree on
  its `ticket/<TICKET>` branch has nowhere to hold its clearances to, so they open the area in the
  main checkout and in every worktree, another open run's included.
- **What the risk fence cannot see in a command.** Only a plain `cd <literal path>` moves the
  folder the guard judges from; after anything else (`cd -`, a variable, `popd`, `source`, a `cd`
  inside brackets, `git -C`) later statements are judged as if they ran in the repo, which can
  refuse a harmless one. A path an inline program builds at run time, or reads from a variable, is
  not seen; and an inline program that only reads a risk-area file inside the repo is refused as a
  write, because the guard cannot tell its reads from its writes: read those files with the Read tool.
- **GATE B (design conflict).** Judgement — no code can tell you a Figma node contradicts the
  ticket text.
- **That `/qa-check` records nothing.** The standalone review is told, in its skill and its
  prompt, never to touch a run's receipt chain, because a review with no contract behind it
  sealed into a run would launder an unconstrained opinion into that run's evidence. Nothing
  enforces it: the judge has Bash, so a determined or confused agent could still call
  `ledger.js`. What you get is that the two are separated by design — the standalone never
  receives a run dir, and its output banner says what it lacked — not that the boundary is a
  fence. If you care, `ledger.js verify` still shows every receipt a run collected.
- **Whether `verify.test` can actually fail.** Preflight warns about the shapes decidable from
  the command string: a tail that discards the exit code (`|| true`, a terminal `; exit 0`) and
  an inline one-liner standing in for the suite (`node -e "process.exit(0)"`). It says nothing
  about the two shapes that need the repo read: a filter matching no test, and an entrypoint
  that exits 0 early under an environment variable. Deciding either means reconstructing the
  runner's discovery and naming, or evaluating a guard and ruling out every failing path. Six
  adversarial rounds each found one more spelling past whatever rule bounded those two; the
  honest answer needs the command run, which a profile resolver must not do. So a silent
  preflight means "no *recognised* shape", not "your suite can fail". That one is still yours
  to know.
- **Dispatching only what is worth dispatching.** A subagent costs its whole prompt before it
  works, so `dispatchPolicy.minSliceLines` says do small and test-only slices inline. Nothing
  can enforce it: at dispatch time no one knows how large the change will turn out. The prompt
  templates are ordered so their stable text caches and the per-dispatch fills come last, and
  a test holds that ordering — but whether you fill them with excerpts or paste whole files is
  yours. Both show up in `ledger.js cost` afterwards (lines per dispatch, prompt sizes), which
  is the difference between a cost you can see and one you cannot.
- **Whether a revision reason is true.** `ledger.js revise` proves that a sealed document
  changed, when, and to exactly what content — not that the stated reason is the real one. What
  it buys is that every post-gate edit is a deliberate, separate, sealed act carrying a reason
  into the report, instead of a silent rewrite. Read the reasons; they are the loop's own words.
- **Whether a dispatch outcome is honest.** The dispatch *count* is mechanical (`dispatch_guard`
  counts the tool call) and so is its *return* (`subagent_return` marks it). Whether the outcome
  recorded afterwards is `ok` or `died` is the orchestrator's own word. What it can no longer do
  is leave a dispatch unrecorded: the next dispatch names it, the stop gate refuses the "done"
  claim and `close` refuses the run while one is open. The budget is counted either way.
- **Naming a protected file as data is denied like touching it.** The write policy cannot tell
  a target from a mention, and deliberately does not try: quotes are stripped precisely so a
  quoted real target is still caught. So while a run is active, a command that merely *contains*
  a protected filename and is not read-only is refused — a commit message about `done.md`, a
  heredoc writing a fixture that mentions an approved artifact, a probe script echoing one.
  Fixing this by trusting quoted content would reopen the bypass the stripping closes, so the
  friction is intentional. Work around it rather than weakening the rule: pass the text via
  `git commit -F <file>`, write the file with an editor instead of a shell redirect, or split
  the command so the statement naming the path is read-only. Costs a developer of the harness
  more than a user of it.
- **The QA scope the judge was given.** The diff-scaled scope is playbook-followed: the
  orchestrator is instructed to pass it and to say so in the ledger label. The model, by
  contrast, is checked: `dispatch_guard` records what the Agent tool was handed and `verify`
  reports any role that ran on a tier the profile did not name. What no hook can see is the
  effort a subagent reasoned at; only the judge's own definition asks for it.
- **The strike count** per failure class (3 → re-plan) is orchestrator bookkeeping. Only the
  dispatch cap, the token ceiling and the cap on judges are enforced at the tool call.
- **Honest failure classification.** `FLAKY_VERIFIER` now requires an alternating history in the
  sealed check record, and `GOLDEN_UPDATE_REQUIRED` must be reported as *not verified* — but
  choosing the right class in the first place is judgement.
- **Whether the decisions list is complete.** The ledger proves each recorded decision was
  sealed before the judge read it, not that every choice made it in. A list of `none` on a
  change full of defaults is something the judge is told to catch and a reviewer should check.
- **What the hand-off note says.** `ledger.js pause` writes the run's state from its records,
  but "what was in flight" is the orchestrator's own note. A vague note costs the new session a
  re-read, not a wrong result: every check still runs against the files. Reads stay allowed past
  the limit, so a session can keep reading; it cannot change anything.
- **Who chose to keep the context.** `ledger.js keep-context --reason` records what the
  orchestrator says the person answered; nothing checks that the person said it. It is a cost
  check, so the worst case is a dearer run, never an unchecked one. The helper exemption reads
  agent definitions in the project's and the user's `.claude/agents`; an agent passed on the
  command line or by an SDK under the name `web-fetch` or `Explore` is not seen.
- **Who answered.** `ledger.js decision --by-person "<who>"` records a person's answer after the
  judge has passed the run. The name is the orchestrator's word; nothing checks that the person
  said it. Read those lines in the report as you would a note someone took for you.
- **Where a finding is anchored.** The ledger checks that a BLOCK points at a changed line or a
  criterion, not that it points at the right one. A judge could anchor an old bug on a nearby
  changed line, or on a criterion it does not really concern.
- **Whether an added criterion weakens a frozen one.** The additions file can only grow, and
  only through `ledger.js addition` (see above), so a removed or reworded criterion is TAMPERED.
  What the new line says is still judgement: the QA judge reads both files from disk and BLOCKs
  a contradiction.

### Adversarial QA

A fresh-context judge whose independence is from the **implementer's reasoning** — it is barred
from `ledger.md`, attempt history and implementer output. It reads the frozen contract, the
additions and the brief **from disk itself**, rather than through the orchestrator's summary of
them: a judge whose only view of the contract comes from the party under review can't detect a
weakened one. It records its own verdict via `ledger.js verdict`, sealing the contract files it
actually read, and its default posture is to reject.

### Residual risk, stated plainly

An agent with shell access is not sandboxed by any of this. It could read the chain key and
forge receipts; it could reach a protected file through a tool surface these hooks don't see.
What the design buys is that every such route is now a deliberate, unusual act that the guard
denies by default and that `ledger.js verify` reports afterwards. **Integrity here is
tamper-evident, not tamper-proof** — the point is that a lazy or drifting loop can no longer
produce a clean-looking report by accident, and a determined one leaves marks.

Named limits, so they are not mistaken for guarantees:

- **A script the agent writes is not inspected.** The guard reads the command line, so
  `node probe.js` names no protected path and is never evaluated, whatever `probe.js` does: read
  the chain key, call `ledger.js approval` or `returned`, delete `.agents`. Deleting `.agents`
  that way still leaves an orphaned run that keeps the gates armed; the others leave marks only
  `verify` and review can find.
- **A signature proves the record, not the machine.** The signing key lives where the loop runs,
  so an agent with shell access there could sign a fabricated chain. A verified bundle shows the
  records were not changed after export and names the key that signed them; it does not show
  that the signing machine behaved. `ci_check.js` narrows this: CI reruns the tests and
  countersigns with a key the developer's machine never held. What it cannot rerun is the QA
  judgement itself, so the verdict in a bundle is still the signing machine's word. And it
  reruns the base branch's *command* against the pull request's *code*, test files included: a
  pull request that guts its own tests passes that rerun. Review the test diff.
- **A reply channel is only as private as its secret.** Anyone holding the Telegram chat, or
  knowing the ntfy topic, can answer. Telegram answers (from the configured `userId` in a
  group), and Slack or Discord answers from the configured `userId`, can back a clearance
  because the agent cannot post as you there; ntfy answers never can. The agent holds the bot
  tokens, so it can read what the bots read. WhatsApp, Slack and Discord webhooks, and plain webhooks, only send:
  receiving on them needs a server this plugin does not run. A Discord bot reads message text
  only with the Message Content intent enabled in its developer settings.
- **After close, publishing is a convention as well as a script.** The guard fences `git push`
  only while a run is open; once it closes, `publish.js` is the documented path and its log
  sits in `published.json`, but nothing stops a person or agent pushing by hand.
- **A session outside the repo is seen only when something names the repo.** From a folder
  above the repo, a command that names no path inside it (`git push` after a `cd` in an earlier
  call, say) reaches no run, unless the session's project directory is the repo. Start the
  session in the repo or its worktree.
- **A pass is not bound to the commit that ships.** A check seals the command, its exit code and
  a fingerprint of the tree it ran against; nothing compares that tree with the branch head at
  close, export or publish. Commits made after the last check are covered by the stop gate while
  the run is open and by CI's rerun, not by the run's own `passed`.
- **Raising the token ceiling is the loop's own word** unless it carries `--approval`. The org
  cap bounds it; below that cap, nothing proves a person agreed.
- **The org policy reaches a machine only if it is put there.** The harness enforces the file it
  finds; distributing it, and noticing a machine without it, is the organisation's tooling.
- **The merge check binds only if the platform requires it.** Branch protection that makes the
  check a required status is set in GitHub, GitLab or Bitbucket, not by this harness.

- **The write policy denies on the path as *written*.** Normalisation, glob and escape handling
  catch the common disguises, but string concatenation, a `cd` into a parent followed by a
  relative path, or an NTFS 8.3 short name (`TICKET~1`) can still reach a file a literal path
  would not. Tool surfaces the hooks do not match (an MCP server that writes files or runs code)
  are not seen at all. It is a good filter on lazy behaviour, not a sandbox.
- **`verify` does not prove the judge was independent.** It proves the verdict sealed the frozen
  contract and was backed by a `ticket-loop-qa` dispatch the hook counted. It cannot prove which
  process typed the verdict command: process identity is not available to it.
- **The judge's task text is on the record, not judged.** The dispatch hook saves what a judge was
  handed under `<git dir>/ticket-loop/<TICKET>/judge-prompts/`, seals its hash with the dispatch,
  and the verdict carries the same hash; `verify` reports a verdict with no sealed text, or a text
  changed since. Whether that text was a fair brief is for whoever reads it. A dispatch recorded
  with `ledger.js dispatch --source hook --prompt-file <file>` by hand, rather than by the hook, seals
  whatever it is given; compare the saved text with the Agent call in the session log when it
  matters.
- **Timestamps are only checked for order.** `at` is this machine's clock at the append. `verify`
  reports a record dated more than five minutes before the one ahead of it, so a record slipped
  into the past shows. A clock that was simply wrong, or a record dated in the future, does not,
  so a receipt's clock is evidence of order at most.
- **Running the integrity check is still the loop's job.** Nothing forces `ledger.js verify` to
  run, or forces its real output into `report.md`. Read the Integrity section knowing that.
- **The chain lock is a lock directory, not a kernel lock.** Appends are serialized through it,
  so parallel dispatches do not corrupt the chain. A writer that cannot take it within 15s fails
  loudly (`CHAIN_LOCKED`) and its record is not written; a lock (directory or file) held past
  60s is treated as abandoned and broken, so a holder that slow could share the chain with the
  next writer.

The whole enforcement layer is covered by a test suite (`node tests/run.js`), which
includes the full corpus of bypasses found while attacking it, as regression cases — including a
known-answer test for the seal, because the suite once passed in full with the HMAC replaced by
an unkeyed hash.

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
