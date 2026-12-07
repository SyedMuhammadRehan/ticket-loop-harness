# Quick Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A small ticket closes with the same sealed record as a full run in about 18 main-session calls instead of 71 to 83.

**Architecture:** `scripts/quick.js` runs the existing harness scripts as child processes, one step per stage group, and writes no record itself except through `ledger.js`. Two new record kinds (`quick`, `quick-end`) mark a quick run, and `ledger.js gate verify` and `close` hold such a run to size and risk bounds. `scripts/report.js` writes `report.md` from the chain.

**Tech Stack:** Node 18+ standard library only. Tests are `node:test`, real scripts against temp git repos (`tests/helpers.js`).

**Spec:** `docs/superpowers/specs/2026-12-07-quick-mode-design.md`

## Global Constraints

- Zero runtime dependencies; Windows and POSIX both.
- Every new guarantee gets an INVARIANTS.md row naming its symbol and its test; `tests/invariants.test.js` checks both exist.
- Each new guard is mutation-checked: break it, see its test go red, restore.
- Comments: one plain line stating the constraint, or none. No change narration.
- Files stay under 800 lines; `ledger.js` is at 778, so new commands live in new modules and `ledger.js` gains only the `case` lines.
- `SKILL.md` stays within 90 lines (`tests/playbook.test.js`).
- Defaults: `quick.maxFiles` 6, `quick.maxLines` 200. `begin` exits 3 when it cannot open the run alone.
- Version 0.61.0 in `package.json`, `plugins/ticket-loop/.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`.
- `node tests/run.js` green and `claude plugin validate .` passing before each commit. No push or merge without the person asking.

## Review Focus

- A ticket id or `--why` text with spaces, quotes or shell characters: `quick.js` passes arguments as an argv array to `spawnSync` without a shell, so they arrive intact. Test in Task 3.
- A worktree with untracked new files under `commits: false`: the bounds count them (`contentOf(wt, { untracked: true })`). Test in Task 1.
- A binary file in the change (`-` in numstat): counts as one file and zero lines. Test in Task 1.
- `quick.js check` run twice with nothing changed: the second run records nothing that contradicts the first and still prints the judge prompt. Test in Task 4.
- A step interrupted half-way (the session dies between two child commands): running the same step again finishes it, because each child command is skipped when its record already exists. Test in Task 3 for `begin` after `init`, Task 4 for `contract` after `freeze`.

---

### Task 1: The quick record, its bounds, and escalation

**Files:**
- Create: `plugins/ticket-loop/skills/ticket-loop/scripts/quick_bounds.js`
- Modify: `plugins/ticket-loop/skills/ticket-loop/scripts/ledger.js` (cases `quick`, `escalate`; the bounds call inside `cmdGate` for `verify`), `scripts/verdict_close.js` (`cmdClose`), `scripts/load_config.js` (`DEFAULTS.quick`, validation)
- Test: `tests/quick_bounds.test.js`

**Interfaces:**
- Produces, from `quick_bounds.js`:
  - `isQuick(runDir): boolean` — a `quick` record exists and no `quick-end` follows it.
  - `changeOf(runDir): { files: string[], lines: number } | null` — base to the worktree's files via `git diff --numstat <baseSha> <contentOf(wt, { untracked: true })>`; null when the worktree or base cannot be read.
  - `boundsProblem(runDir): string | null` — null when the run is not quick; otherwise the first breach: unreadable change, more than `maxFiles`, more than `maxLines`, a path under a `riskPaths` glob, a change to `deps.lockfile`. The text ends with `quick.js escalate <runDir> "<why>"`.
  - `cmdQuick(runDir, why)` — refuses an empty `why`, a run that already has `quick`, or one with a `freeze` gate; appends `quick` `{ why }`.
  - `cmdEscalate(runDir, why)` — refuses unless `isQuick`; refuses an empty `why`; appends `quick-end` `{ why }`.
  - `escalatedAfterVerdict(runDir): boolean` — a `quick-end` record with a higher seq than the last `verdict`.
- CLI: `ledger.js quick <runDir> "<why>"`, `ledger.js escalate <runDir> "<why>"`.
- `ledger.js verify` output gains `"quick": true|false` and `"quickEnded": "<why>"|null` in `completeness`.

- [ ] **Step 1: Write the failing tests** in `tests/quick_bounds.test.js`, each on a real worktree made with `git worktree add` in a temp repo:
  - `a quick run past the file bound is refused at the verify gate and at close` — 7 changed files; `gate verify` exits 1 and stderr matches `/7 files.*6/`; with the bound raised in the profile to 7 it passes.
  - `a quick run past the line bound is refused` — 201 added lines, stderr `/201 lines.*200/`.
  - `a quick run that touches a risk path is refused even when cleared` — `riskPaths: ['src/auth/**']`, a `ledger.js clear` recorded, a change under it; stderr names the path.
  - `a quick run that changes the lockfile is refused`.
  - `new untracked files count under commits: false`, `a binary file counts as one file and no lines`.
  - `a quick run whose worktree cannot be found is refused` — worktree removed.
  - `after escalate the bounds no longer apply, and close refuses until a judge rules again` — escalate after an APPROVE; `close` exits 1 with `/escalated after its last verdict/`; after a second verdict it closes.
  - `a run that is not quick is held to no bound` — 50 files, no `quick` record, `gate verify` passes.
  - `quick needs a reason and cannot be declared after the freeze`.
  - `quick.maxFiles and quick.maxLines must be whole numbers of one or more` — `resolve()` warns and falls back to 6 and 200; `quick: false` resolves to `false`.
- [ ] **Step 2: Run** `node --test tests/quick_bounds.test.js`. Expected: every test fails on `unknown command "quick"`.
- [ ] **Step 3: Implement** `quick_bounds.js` and wire it: `cmdGate` calls `boundsProblem` for stage `verify` and refuses with it; `cmdClose` calls `boundsProblem` and `escalatedAfterVerdict`; `load_config.js` validates `quick`.
- [ ] **Step 4: Run** the file, then `node tests/run.js`. Expected: all pass.
- [ ] **Step 5: Mutate** — make `boundsProblem` return null; remove each of the four checks in turn; remove the `cmdClose` call. Each must turn a named test red.
- [ ] **Step 6: Commit** `feat: a quick run is sealed as quick and held to size and risk bounds at the verify gate and at close`.

### Task 2: Guards learn the new scripts

**Files:**
- Modify: `plugins/ticket-loop/hooks/guard_policy.js` (`RUN_SCRIPTS` gains `quick.js`, `report.js`), `hooks/dispatch_guard.js` (`sessionTouchedRun`), `hooks/start_context.js` (`RUN_START`)
- Create: `plugins/ticket-loop/skills/ticket-loop/scripts/quick.js` with only a usage message, so the guards have a real file to resolve
- Test: `tests/quick_guards.test.js`

**Interfaces:**
- Produces: the write guard passes `node <scripts>/quick.js <args>` and `node <scripts>/report.js <args>` as one bare command while a run is open; `sessionTouchedRun` returns true for a `quick.js ... ticket-runs/<T>` tool call and for `quick.js begin <T>`; `startVerdict` refuses `quick.js begin` in a session over `maxStartContext` unless the command carries `--keep-context`.

- [ ] **Step 1: Write the failing tests:**
  - `the write guard lets quick.js and report.js run while a run is open, and nothing chained after them`.
  - `a session that only called quick.js has its judge counted against the run` — the transcript holds one `quick.js contract <runDir>` tool call; a judge dispatch leaves `dispatches` at 1 and prints no "not counted" note.
  - `a session over the start limit may not begin a quick run, and may with the person's reason`.
- [ ] **Step 2: Run**, expected FAIL: the guard refuses `quick.js`.
- [ ] **Step 3: Implement** the three pattern changes.
- [ ] **Step 4: Run** the file and the whole suite.
- [ ] **Step 5: Mutate** each of the three changes back.
- [ ] **Step 6: Commit** `feat: the write guard, the session check and the start limit know quick.js`.

### Task 3: `quick.js begin`

**Files:**
- Modify: `plugins/ticket-loop/skills/ticket-loop/scripts/quick.js`
- Test: `tests/quick_begin.test.js`

**Interfaces:**
- Consumes: `ledger.js quick` (Task 1); existing `load_config.js` `resolve`, `trust.js`, `worktree_deps.js`, `ledger.js init|consent|baseline|skip`, `memory.js read`.
- Produces: `quick.js begin <TICKET> --why "<text>" [--push yes|no --pr yes|no --ticket yes|no --who "<who>"] [--keep-context "<reason>"]`.
  - A shared helper `runStep(label, argv, opts): void` spawns `process.execPath` with an argv array and no shell, prints `ok <label>` on success or the child's full output on failure, and exits with the child's status. `done(runDir, kind, match)` says whether the chain already holds that record, so a repeated step skips what is recorded.
  - Exit 3, nothing changed, with `not quick: <reason>; read <SKILL_DIR>/stages/00-preflight.md`, for: no profile; an unapproved profile; a `hooks.stopGate` or `POLICY` warning; `_meta.newerVersionInstalled`; `verify.test` null; `quick: false`; `designSource` other than `none`; the worktree directory or the branch `ticket/<TICKET>` existing while no chain does; `publish.allowed` non-empty without all of its consent flags and `--who`.
  - On success, in order: `git worktree add <wt> -b ticket/<TICKET> <baseRef>`; dependencies per `worktree_deps.js` (`install` runs `verify.pubGet`, then `verify.codegen` when set); `ledger.js init <runDir> <base sha>`; `consent` when flags were given; `ledger.js quick`; `skip survey|design|approach` each with reason `quick: <why>`; `baseline --cwd <wt>`; memory lessons when `memoryFile` is set. Last, it prints `runDir`, `worktree`, `test`, `analyze`, and the line `next: write <runDir>/ticket-brief.md and <runDir>/done.draft.md, then quick.js contract`.

- [ ] **Step 1: Write the failing tests:**
  - `begin opens a quick run in one call: worktree, init, baseline, the quick record and three sealed skips` — chain kinds include `init`, `quick`, three `skip`, `baseline`; the worktree exists on `ticket/<T>` at `baseRef`'s tip.
  - `begin changes nothing and exits 3 when it cannot open the run alone` — one case per reason above; after each, no chain, no worktree, no branch.
  - `begin run again after init finishes the rest without a second init`.
  - `a reason with quotes and shell characters is sealed as given` — `--why 'fix "tax" && rounding; $(x)'`.
  - `begin stops at the first failing command and records nothing after it` — `baseRef` naming no branch: exit non-zero, no chain.
- [ ] **Step 2: Run**, expected FAIL on the usage message.
- [ ] **Step 3: Implement** `begin`.
- [ ] **Step 4: Run** the file and the whole suite.
- [ ] **Step 5: Mutate** — skip the eligibility check; drop one `skip`; drop the `done()` test.
- [ ] **Step 6: Commit** `feat: quick.js begin opens a small ticket's run in one call`.

### Task 4: `quick.js contract` and `quick.js check`

**Files:**
- Modify: `plugins/ticket-loop/skills/ticket-loop/scripts/quick.js`
- Create: `plugins/ticket-loop/skills/ticket-loop/scripts/judge_prompt.js`
- Test: `tests/quick_check.test.js`

**Interfaces:**
- Consumes: `runStep`, `done` (Task 3); `validate_done.js`, `freeze_done.js`, `ledger.js gate|slice|suite|check|decision|outcome|qascope|status`, `prompts/qa_agent.md`.
- Produces:
  - `quick.js contract <runDir> --files <glob>[,<glob>]` — refuses, naming `quick.js escalate`, a draft with a `(manual)` or `(runtime)` criterion; then `gate intake --evidence <runDir>/ticket-brief.md`, `validate_done.js`, `freeze_done.js`, `gate validate`, and `ledger.js slice <runDir> <id> --files <globs>` for each criterion id.
  - `quick.js check <runDir> --decision "<line>"... [--tokens <n> --ms <n>]` — refuses with no `--decision` (the literal `none` is a decision). When a judge dispatch is open it requires `--tokens` and `--ms` and records `outcome <seq> ok`. Then: commit `wip(<TICKET>): quick` when the profile commits and the worktree is dirty; `suite --cwd <wt>`; `check <id> PASS --by command --cwd <wt>` for every criterion; each decision; `gate verify`; `qascope`; and prints three labelled blocks: `subagent_type: ticket-loop:ticket-loop-qa`, `description: <qascope label>`, `prompt:` followed by the filled prompt.
  - `judge_prompt.js` exports `fillJudgePrompt({ runDir, worktree, scriptsDir, baseSha, scope, status }): string` — `prompts/qa_agent.md` with every `{PLACEHOLDER}` filled; `{DIFF}` is the diff text up to `dispatchPolicy.promptBudgetChars`, else the `--stat` and the three git commands for the judge to run; `{QA_SCOPE}` worded per FOCUSED, FULL or DELTA exactly as `stages/09-adversarial-qa.md` gives them.

- [ ] **Step 1: Write the failing tests:**
  - `contract gates the brief, validates, freezes and scopes every criterion in one call` — gates `intake`, `freeze`, `validate`; one `slice` per criterion.
  - `contract refuses a manual or runtime criterion and freezes nothing`.
  - `contract run again after the freeze records nothing twice`.
  - `check commits, runs the suite and every criterion, records the decisions and the verify gate, and prints the judge's prompt` — the prompt holds no `{`+capitals+`}` placeholder, names the run dir, the worktree and the base sha, and the hook's `unfilledPlaceholders` accepts it.
  - `check stops at a failing criterion, records the FAIL and no verify gate` — criterion command `FAILS`.
  - `check with no decision is refused`.
  - `check after a BLOCK refuses without the open judge's figures, and with them records the outcome and prints a DELTA prompt`.
  - `check run twice on unchanged files adds no second verify gate`.
  - `check on a quick run past a bound stops at the verify gate with the escalate message`.
- [ ] **Step 2: Run**, expected FAIL: unknown subcommand.
- [ ] **Step 3: Implement** both steps and `judge_prompt.js`.
- [ ] **Step 4: Run** the file and the whole suite.
- [ ] **Step 5: Mutate** — drop the manual/runtime refusal; drop the decision requirement; drop the open-judge requirement; leave one placeholder unfilled.
- [ ] **Step 6: Commit** `feat: quick.js contract and check, and the judge's prompt filled by the script`.

### Task 5: `report.js` and `quick.js finish`

**Files:**
- Create: `plugins/ticket-loop/skills/ticket-loop/scripts/report.js`
- Modify: `plugins/ticket-loop/skills/ticket-loop/scripts/quick.js`
- Test: `tests/quick_finish.test.js`

**Interfaces:**
- Consumes: `boundsProblem`, `isQuick` (Task 1); `ledger.js verify|cost|status|outcome|gate|require|close|export|patch`, `handoff.js`.
- Produces:
  - `report.js <runDir> --worktree <wt> --summary "<text>"` writes `<runDir>/report.md` and exports `buildReport({ ticket, status, verify, verifyText, costText, brief, assumptions, decisions, summary, quick }): string`. Sections, in the template's short-form order: the header lines (`Status:`, `Branch:`, `Duration:`, `Profile:`, `Verify commands:`), `## Summary`, `## Integrity` with `verifyText` in a fenced block unchanged, `## Criteria evidence` (id, kind, result, method, at tip), `## QA verdict` with every finding and its origin, `## Decisions`, `## Assumptions` verbatim, `## Known gaps` (every SKIPPED criterion, every whole-suite part that is not `clean`, every skipped stage with its reason, and `started quick, escalated: <why>` when so), `## Cost` with `costText` unchanged, `## Manual actions`. `Status:` is `COMPLETE` only when `verify.passed` is true.
  - `quick.js finish <runDir> --tokens <n> --ms <n> --summary "<text>"` — refuses without a passing last verdict, printing the BLOCK findings; refuses on `boundsProblem`; then `outcome <seq> ok` for the open judge, `gate qa`, `require qa`, `report.js`, `gate report --evidence <runDir>/report.md`, `close`; with a signing key `export` and the attestation commit (not with `commits: false`); with `commits: false`, `patch --out <runDir>/<TICKET>.patch`; last, the `handoff.js` output and one `publish.js` line per consented act.

- [ ] **Step 1: Write the failing tests:**
  - `a quick run from begin to finish passes ledger verify, and its chain holds every record kind a full run's does` — after `finish`, `ledger.js verify` reports `passed: true`, `quick: true`; kinds include `init`, `baseline`, `gate` for intake, freeze, validate, verify, qa, report, `red`, `check`, `suite`, `decision`, `dispatch`, `verdict`, `close`.
  - `the written report carries the verify output byte for byte` — the fenced block equals `ledger.js verify` stdout taken at the same chain length.
  - `the report names every skipped criterion, non-clean suite part and skipped stage under Known gaps`.
  - `finish refuses without a passing verdict and writes no report` — after a BLOCK; and with no verdict at all.
  - `finish on a run that outgrew a bound after the verdict writes no report and names escalate`.
  - `with commits: false finish writes the patch and commits nothing`.
- [ ] **Step 2: Run**, expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file and the whole suite.
- [ ] **Step 5: Mutate** — reorder the bounds check after the report; drop the passing-verdict check; alter the verify block by one byte.
- [ ] **Step 6: Commit** `feat: quick.js finish, and a report written from the sealed records`.

### Task 6: The playbook

**Files:**
- Create: `plugins/ticket-loop/skills/ticket-loop/stages/quick.md` (at most 60 lines)
- Modify: `scripts/next.js` (`nextStep`, `render`), `SKILL.md` (stage table row, the loop's step 1 wording, within 90 lines), `stages/02-fast-track-check.md` (one line: a ticket that meets the four conditions before any run exists takes `quick.md`), `skills/ticket-loop/config.example.json` (`quick`)
- Test: `tests/quick_playbook.test.js`; extend `tests/playbook.test.js` to read `quick.md` as part of the playbook

**Interfaces:**
- Consumes: `isQuick` (Task 1), the four `quick.js` steps.
- Produces: `next` for a ticket with no chain lists `stages/quick.md` first and `00-preflight.md` second, with `why: no run has been started; quick.md decides whether this is a small ticket`. For an open quick run `next` lists only `quick.md` and adds a line `quick step: contract|build|check|judge|finish`, derived from the same state `decide()` reads (no freeze → contract; no check results → build; no verify gate or a BLOCK re-checked → check; no verdict → judge; else finish). With `--full` in the command, or `quick: false`, or after `quick-end`, it lists the stage files as today.
- `quick.md` content: the four conditions from Stage 2 verbatim plus "no `riskPaths` area, no design source, nothing a person must answer"; the call sequence; what `ticket-brief.md` must hold (numbered ACs verbatim, the risk scan, `quick: <sentence>`); the done-list rules by reference to Stage 6's format block reproduced in full; the red run; inline implementation rules from Stage 7 (tests named by behaviour, GATE C stops and asks); when to escalate (a bound, a second failure of one criterion, a BLOCK one fix does not resolve, any doubt about the conditions) and that after `quick.js escalate` the next call is `ledger.js next`.

- [ ] **Step 1: Write the failing tests:**
  - `next names quick.md first for a ticket with no run, and only the stage files with --full or quick: false`.
  - `next names quick.md and the step for an open quick run` — one assertion per step, each on a chain built to that point.
  - `after escalate next names the stage files`.
  - `quick.md fits in 60 lines and every quick.js subcommand it names exists` — parsed from `quick.js`'s `case` labels.
- [ ] **Step 2: Run**, expected FAIL.
- [ ] **Step 3: Implement** and write `quick.md`.
- [ ] **Step 4: Run** the file, `tests/playbook.test.js`, the whole suite, `claude plugin validate .`.
- [ ] **Step 5: Mutate** — make `nextStep` ignore `isQuick`.
- [ ] **Step 6: Commit** `feat: stages/quick.md, and next routes a small ticket to it`.

### Task 7: Measure, document, release

**Files:**
- Modify: `INVARIANTS.md` (a section "A small ticket takes the quick path", one row per test above), `README.md` (profile table row `quick`; the cost line under "what was measured"), `docs/how-it-stays-honest.md` (the mechanism; two "Yours to uphold" items from the spec), `CHANGELOG.md`, the three version files, `bench/RESULTS.md`

- [ ] **Step 1:** `node tests/run.js`, `claude plugin validate .`, `node tests/invariants.test.js`. All green.
- [ ] **Step 2:** Ask the person before spending, then run `node bench/run.js` for T03 and T12, loop arm, Opus, with this branch as the plugin directory; score both with `bench/score.js`.
- [ ] **Step 3:** With the cost script used for the 0.55.1 runs, record calls, average context and cost for each run beside the old figures in `bench/RESULTS.md` under a dated heading, one sample per cell stated.
- [ ] **Step 4:** If either run is not under half its 0.55.1 cost, or is not scored right, list where its calls went and fix that before going on.
- [ ] **Step 5:** Write the docs, bump to 0.61.0, add the CHANGELOG line with the measured figures.
- [ ] **Step 6:** One independent review of the whole branch diff against the spec; fix what it finds.
- [ ] **Step 7: Commit** `feat: 0.61.0 quick mode: a small ticket closes with the same record in about a quarter of the calls`. Stop; merge and push wait for the person.
