# Ticket Loop Report — {TICKET}

> **Size the report to the run.** A FAST-TRACK run writes the SHORT FORM: the header, Integrity,
> Criteria evidence, QA verdict, Known gaps and Manual actions, and nothing else. The omitted
> sections are the ones that carry no information on a fast-track run — there was no approach
> record to summarise, no attempt history, and one verification pass makes a check-history table
> a list of one. Give Cost a single line rather than the full block.
>
> This is a limit on words, never on evidence. Every criterion still appears with its result and
> how it was reached, the `verify` output still goes in verbatim, and everything not verified is
> still named. A hundred lines nobody reads is not more evidence than fifteen lines someone does.
> Any run that is not fast-track writes the full report below.

Status: {COMPLETE | INCOMPLETE — <why>}   ← the WORK: COMPLETE only when `ledger.js verify` says `"passed": true`
Branch: {BRANCH} (worktree {WORKTREE}) — merge/push are manual
Duration: {WALL_CLOCK} | Dispatches: {N}/{MAX} ({N} died, {N} over prompt budget — see Cost; {foreignDispatches} from other sessions, not counted) | Re-plans: {N}/{MAX}
Toolchain: {TOOLCHAIN_LINE from stage 0}
Profile: stack={STACK}, ticketSource={TICKET_SOURCE}, designSource={DESIGN_SOURCE}
Verify commands: analyze=`{VERIFY_ANALYZE}` test=`{VERIFY_TEST}`
Walkthrough: {the file in `completeness.explain` (full|short, check passed) | not asked for}

## Integrity

Paste the output of `node <SKILL_DIR>/scripts/ledger.js verify <runDir>` verbatim. It is the
machine check that the receipt chain is intact, that the frozen contract still matches what
was sealed at the freeze, that the profile has not drifted mid-run, and that budget.json
agrees with the sealed counters.

```
{LEDGER_VERIFY_OUTPUT}
```

Evidence: {from the Cost section's `evidence` — e.g. "8 by command, 1 observed, 1 by a person, 0 asserted". Any criterion whose result was SKIPPED --by asserted is not verified; name it here and in Known gaps}
Broke nothing else: {from `completeness.wholeSuite`: "whole suite and analyzer clean against the base" | "REGRESSION — <the tests that passed on the base and fail now>" | "NEW ANALYZER FINDINGS — <each one>" | "suite already red on the base: this run cannot show it broke nothing" | "not held to it (requireWholeSuite: false)"}
Integrity: {INTACT | TAMPERED — list every problem line above and stop}   ← the HISTORY: can
the results above be trusted. Separate from Status on purpose: "every criterion passed but the
receipts are unreliable" and "the receipts are clean but three criteria failed" need different
things from the human, and one combined verdict hides which one happened.
Stage receipts: {list of recorded gates, e.g. intake, design, approach, validate, freeze, verify, qa}
Revisions: {none | one line per entry in the verify output's `revisions`: <file> — <reason>}
Restarts: {none | retired chain.N.jsonl at <seal> — say why the run was restarted}

## Cost

Paste the output of `node <SKILL_DIR>/scripts/ledger.js cost <runDir> --worktree {WORKTREE}`.
Lead with one line from its `sessionLogs`: `Tokens: <main.total> main session (<main.calls> calls,
<main.contextAvg> context per call) + <agents.total> agents`. That is read from Claude Code's own
logs for the run's window. A `missing` session is named, not counted. A main-session
`contextAvg` above 200,000 means the run carried history from earlier work: say so, because
starting each ticket in a new session removes that cost without touching any check. The
`tokens` block is the figures typed on dispatch outcomes. Add a second line: `Code written:
<main.linesWritten> lines by the main session, <agents.linesWritten> by agents`. Every line the
main session writes is re-sent on each of its later calls; when it wrote a feature-sized slice
itself (more than `dispatchPolicy.minSliceLines`), say which slices and why they were not
dispatched. Everything else is a proxy from the
sealed chain and git. Never add a figure of your own.

```
{LEDGER_COST_OUTPUT}
```

`linesPerDispatch` is the number to watch across runs: it falls when implementers reuse what
already exists and rises when they rewrite. A `diffVsBase` far larger than the criteria
warranted is a finding, not a triumph — and the QA judge's avoidable-code check should
already have said so.

## Criteria evidence

Every criterion from done.approved.md plus every entry in done-additions.md. No criterion may
be omitted; SKIPPED requires a reason.

| # | criterion | result | evidence |
|---|---|---|---|
| C1 | {criterion text} | PASS \| FAIL \| SKIPPED | {test file + counts, or command output line, or reason} |

Criteria added after the freeze (from done-additions.md): {none | list with why each was added}

## Check history

From the sealed `check` receipts (`ledger.js status`), oldest→newest per check. This is what
substantiates any FLAKY_VERIFIER claim — an alternating history must be visible here, not
asserted in prose.

| check | results | classification |
|---|---|---|
| C3 | FAIL → PASS | fixed on attempt 2 |

## QA verdict

Verdict: {APPROVE | APPROVE WITH COMMENTS | BLOCK}
Recorded: {seq + timestamp of the sealed verdict receipt}
Judged inputs: {the files sealed in the verdict receipt — this shows which contract was judged,
and that it was the frozen one rather than a summary of it. It does not show which process
recorded the verdict: if `ledger.js verify` reported the judge's independence as unverified,
say so here in those words.}

Rounds: {one line per verdict: seq, scope (FOCUSED | FULL | DELTA since <sha>), verdict}
Changed outside every declared slice scope: {none | not declared | the files, with the
criterion that justified each or the judge's finding}

Findings (the sealed `findings` in `ledger.js status`, from the last verdict):
- [{COMMENT|BLOCK}] {anchor} — {finding, verbatim} ({origin: introduced | criterion | contract})

Pre-existing (in code this change did not touch; not fixed by this run):
- {anchor} — {finding, verbatim} | none

## Assumptions

Echoed verbatim from assumptions.md (do not paraphrase):

- Q: {question} → default: {choice} (risk: low)

## Design decisions

{From approach.md: the chosen option and why the alternative lost. "n/a — trivial ticket" if
Stage 5 was skipped. Include any `## Revisions` entries — a re-plan is a design change and
belongs in the record.}

## Decisions the build made

Echoed verbatim from decisions.md — what the contract left open and how it was settled. Read
these before merging; a summary that says everything went well does not show them.

- {C<n>: choice | why: reason} | none

## Known gaps / follow-ups

- {QA comments left for the human's call}
- {GOLDEN_UPDATE_REQUIRED flags — goldens are not run by the loop; regeneration is manual}
- {FLAKY_VERIFIER flags, with the check history above as evidence}
- {anything marked SKIPPED and why: LOGIC-ONLY run, Playwright unavailable, app launch failure}

## Papercuts

From `node <SKILL_DIR>/scripts/ledger.js papercuts <runDir>`: one line per entry,
`<title>: <happened> → <fix>`, and every `malformed` entry named with what it is missing. "None"
when the count is 0. Never leave one out: they are how the harness gets fixed.

## Manual actions still required

- Review the branch and merge (the loop never pushes or merges)
- {Regenerate goldens, if flagged}
- {Promote any captured memory Pending items into Lessons: list what was captured}
