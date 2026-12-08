# Quick mode: the same record for a small ticket, in a quarter of the calls

2026-12-07. Target release 0.61.0.

## Why

On the Depot bench a small ticket costs about $2.50 through the loop and $0.40 in plain Claude
Code, with the same result. The loop's judge is about 5% of that. The rest is the number of
main-session calls: 71 to 83 against 10, each re-sending a context that averages 74,000 tokens.

Counted in the T12 run (71 calls):

| Part of the run | Calls | What they were |
|---|---|---|
| Opening | 10 | `next`, stage file, config, worktree, deps, `init`, `baseline` |
| Intake | 8 | `next`, two stage files, brief, assumptions, gate |
| Skipped stages | 9 | `next`, read the stage file, `skip`, three times |
| Done-list | 6 | `next`, stage file, draft, validate, freeze, gate |
| Build | 10 | `next`, two stage files, `slice` twice, `red`, the edits, commit |
| Verify | 6 | `check` four times, `suite`, gate |
| Judge | 13 | `next`, stage file, `qascope`, judge prompt file, diff, `dispatch`, the judge, `status`, `outcome`, gate, `require` |
| Report | 9 | `next`, stage file, template, `cost`, `verify`, write the report, gate, `close`, `handoff` |

About 12 of the 71 are the work. The rest is one small harness step per call.

## Goal

A small ticket closes with the same sealed record as today in about 18 main-session calls.
Measured, not estimated: T03 and T12 are run again on the bench before this merges, and the
numbers go in `bench/RESULTS.md`.

## Not goals

- No guarantee is dropped. The frozen done-list, the failing test first, the whole suite against
  the base, the risk-path fence, the judge, the sealed verdict and `ledger.js verify` all hold,
  through the same code as today.
- The full path does not change. A run that is not quick reads the same stage files and makes
  the same calls.
- Quick mode does not publish. `finish` prints the `publish.js` commands for the acts consented to.

## What must never happen

- A large or risky change closing as a quick run. Today "is this small?" is four conditions in
  prose (Stage 2). Quick mode makes the measurable part of them code.
- A quick run's record meaning less than a full run's.
- A person's decision being taken by the script: anything that needs an answer sends the run to
  the full path, which asks.

## Approaches considered

- **A. Same guarantees, bigger steps (chosen).** One script composes the existing commands, so
  each harness step is one call instead of five. Chosen because the cost is the call count, and
  this removes calls without removing checks.
- **B. Drop pieces for small tickets** (no worktree, no failing test first, no frozen list).
  Cheaper again, but "passed" would mean two different things depending on the path.
- **C. Plain Claude plus `/qa-check`.** Already exists and is the cheapest. No sealed record and
  no risk-area stop, which was the one difference the bench found (T04).

## Design

### One script, four steps

`scripts/quick.js` runs the existing scripts as child processes, in order, stopping at the first
that fails and printing its output. It holds no enforcement of its own: every record is written
by the command that writes it today, so a quick run's chain has the same record kinds as a full
run's, plus the two new ones below.

| Step | Replaces | Does |
|---|---|---|
| `quick.js begin <TICKET> --why "<one sentence, and why it is small>"` | Stage 0, the three skips | checks the profile, creates the worktree from `baseRef`, links or installs dependencies, `init`, `baseline`, seals a `quick` record, seals `skip` for survey, design and approach, prints the profile's verify commands, the run dir, the worktree and any memory lessons |
| `quick.js contract <runDir> --files <glob>[,<glob>]` | Stages 1 and 6 gates | gate `intake` on `ticket-brief.md`, `validate_done`, `freeze_done`, gate `validate`, one `slice` covering every criterion. Refuses a done-list with a `(manual)` or `(runtime)` criterion, which needs a person or a browser: escalate |
| `quick.js check <runDir> --decision "<line>"... [--tokens <n> --ms <n>]` | Stage 8, Stage 9 steps 1–2 | `outcome` for a judge still open from a BLOCK (its figures are required then), commit (not with `commits: false`), `suite`, `check --by command` for every command criterion, the decisions, gate `verify`, `qascope`, then prints the judge's prompt, filled, with the agent type and description to dispatch it under |
| `quick.js finish <runDir> --tokens <n> --ms <n> --summary "<two lines>"` | Stage 9 steps 3–4, Stage 11 | checks the bounds first, then `outcome` for the judge, gate `qa`, `require qa`, writes `report.md` from the records, gate `report`, `close`, with a signing key `export` and the attestation commit (not with `commits: false`), prints the hand-off or patch commands |

Between them the orchestrator does only the work: read the ticket and the code, write
`ticket-brief.md` and `done.draft.md`, write the failing test, `ledger.js red`, make the change,
dispatch the judge. `ledger.js red` stays its own call because it has to run between the test and
the fix.

`begin` changes nothing and exits 3 with the reason when the run is not one it can open alone:
no profile or an unapproved one, a profile warning that stops Stage 0, a newer plugin version
installed, the worktree or branch already existing, `designSource` other than `none`,
`quick: false` in the profile, `publish.allowed` set and no consent flags passed, or `--on`,
`--follow-up` or `--dry-run` asked for. The message names the stage file to read instead.
`begin` takes `--push`, `--pr`, `--ticket` and `--who` for `ledger.js consent`, and
`--keep-context "<the person's reason>"` for `init`. The start-context limit, which today keys on
the `ledger.js init` command, reads `quick.js begin` the same way.

`check` after a BLOCK is the same call: it re-runs everything and prints the next judge's prompt
(`qascope` decides DELTA or FULL, as today). `finish` refuses unless the last verdict passes.

### One playbook file

`stages/quick.md`, about 50 lines: the four conditions, the four steps, what to write between
them, and when to leave. `ledger.js next` for a ticket with no run names it first, ahead of
`00-preflight.md`; a ticket that fails a condition goes to Stage 0 from there. For an open quick
run `next` names `quick.md` and which of the four steps comes next, worked out from the chain as
now. Stage 2 (fast-track inside a full run) stays as it is.

### What makes "small" mechanical

A run with a sealed `quick` record and no later `quick-end` is held to bounds, checked by
`ledger.js gate verify` and again by `ledger.js close`, against the change from the base to the
worktree's files:

- at most `quick.maxFiles` changed files (default 6)
- at most `quick.maxLines` added plus removed lines (default 200)
- no changed path under a `riskPaths` glob, cleared or not
- no change to `deps.lockfile`

Past any of them the gate refuses and names the way on: `quick.js escalate <runDir> "<why>"`
seals `quick-end`, after which the bounds no longer apply, `next` returns to the stage files,
`qascope` returns FULL, and the report says the run started quick and why it stopped being so.
As with Stage 2's fast-track today, the three skips and the frozen done-list stand: new criteria
go in with `ledger.js addition`. `close` refuses a run whose `quick-end` is later than its last
verdict, so an escalated run is always ruled on by a judge that saw it as a full one.
The orchestrator also escalates when a criterion fails twice or a BLOCK is not resolved by one
fix; that part stays prose, and Stage 10 takes over.

The bounds live in `ledger.js`, not `quick.js`, so a quick run finished by hand with the
single commands is held to them as well.

### The report is written by the script

`scripts/report.js` builds `report.md` from the chain: status from `ledger.js verify`, every
criterion with its result and method, the whole-suite result, the verdict and its findings,
decisions, assumptions verbatim, skipped stages, the `cost` and `verify` output verbatim, what
was not verified (every SKIPPED criterion and every non-clean suite part), and the summary line
passed to `finish`. It follows the template's short form. Pasting `verify` verbatim moves from
something the orchestrator is trusted to do to something the script does.

### Profile

```json
"quick": { "maxFiles": 6, "maxLines": 200 }
```

`"quick": false` turns quick mode off for a repo. `load_config.js` validates both numbers as whole
numbers of one or more. `/ticket-loop <TICKET> --full` skips the quick decision for one run.

### Guards that must learn the new script

- `guard_policy.js` lists the scripts a run may call; `quick.js` and `report.js` join it.
- `dispatch_guard.js` knows a session is working a run by a `ledger.js` call naming it; a
  `quick.js` call counts the same, or the judge of a quick run would be recorded as foreign.
- `gate verify` and `close` find the worktree by the ticket branch (`runWorktree` in
  `run_core.js`); a quick run whose worktree cannot be found is refused, not waved through.

## What this does not guarantee

For "Yours to uphold":

- Whether the ticket was small in the ways code cannot count: one obvious way to build it, no
  new API or permission behaviour. The size and risk bounds catch the measurable part; the judge
  reads the rest.
- The one-sentence reason in the `quick` record is the orchestrator's word.

## Tests

`tests/quick.test.js`, real scripts against temp repos, each named for its invariant and
mutation-checked:

- a quick run from `begin` to `finish` passes `ledger.js verify`, and its chain holds every record
  kind a full run's does
- each step stops at the first failing command and records nothing after it
- `begin` changes nothing and exits 3 for each case it cannot open alone
- `gate verify` and `close` refuse a quick run past each bound, and accept it after `escalate`
- a risk-path change refuses even when cleared
- `close` refuses a run escalated after its last verdict
- `contract` refuses a manual or runtime criterion
- `check` after a BLOCK refuses without the open judge's figures
- the start-context limit refuses `quick.js begin` in a session over it
- a session that only called `quick.js` has its judge counted against the run
- `finish` refuses without a passing verdict
- the written report carries the `verify` output byte for byte
- `next` names `quick.md` before a run exists and for an open quick run, and the stage files
  after `escalate`

New INVARIANTS rows for each. `playbook.test.js` learns `quick.js` and `quick.md`.

## Measuring it

Before merging: T03 and T12, loop arm, Opus, through `bench/run.js` with this branch as the
plugin. Report calls, average context and cost beside the 0.55.1 numbers. If a run is not
under half the old cost, find out where the calls went before shipping.

## Order of work

1. `quick` and `quick-end` records, the bounds in `gate verify` and `close`, `escalate`.
2. `quick.js begin`, `contract`, `check`.
3. `report.js` and `quick.js finish`.
4. `stages/quick.md`, `next`, SKILL.md and Stage 2's wording.
5. Bench runs, RESULTS, README, INVARIANTS, CHANGELOG, 0.61.0.

## Left for later

- Having the dispatch hook fill the judge's prompt, so the orchestrator sends one line instead of
  the whole prompt. It needs the hook to rewrite a tool's input, and the sealed prompt hash has to
  be of what the judge received.
- The combined `check` and the written report for full runs.
