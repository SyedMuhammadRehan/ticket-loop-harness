# Beyond the main run

The commands and tools around a ticket run. Back to the [README](../README.md).

## The fence without a run

Most sessions need no ticket run. With `"guard": "always"` in the profile, the paths under `riskPaths`
are refused to every session in the repo, whether it edits with a tool or through the shell, and so is the
profile that says so. Reading them is allowed, and so is everything outside them, at no extra cost.

```json
{ "riskPaths": ["src/auth/**", "migrations/**"], "guard": "always" }
```

`/ticket-loop:setup --fence` asks which paths, writes them and shows an edit refused; by hand it is
`node <scripts>/fence.js "src/auth/**" "migrations/**"`, which adds paths and never removes one.

When a change has to go inside one of those paths, start a run for it: `/ticket-loop <ticket>` stops at
its first gate, a person clears the area, and the change is built and recorded. To turn the fence off, edit
the profile yourself; no script of the plugin does it, so an agent cannot be talked into it that way.
[What it does not see](how-it-stays-honest.md) is listed with the other limits. In a live session on 0.78.0 the fence let an
ordinary edit through and refused the guarded file by the edit tool and by `sed`, and refused an edit that tried to turn it off.

## `/qa-check` — the review without the loop

Most changes do not need a frozen contract and a full run. `/qa-check <what this was meant to do>`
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

## A sandbox under the hooks

The hooks refuse the writes and commands they recognise. They do not contain the agent: it runs
as you, on your machine, and a script it writes is not inspected. A boundary the agent cannot
argue with has to come from outside the plugin:

- Claude Code's own sandbox (`/sandbox`), which limits what shell commands can write and reach.
- A dev container or a throwaway VM that holds only this repository, with no credentials the
  ticket does not need.

Either way the receipt chain's key sits where the agent can read it, so the record stays
tamper-evident and not tamper-proof. Nothing in this repository tests the loop inside a sandbox;
try `--dry-run` there first, since a sandbox that blocks `git worktree` or the profile's test
command stops a run at its first gate. A sandbox that hides your home folder from the hooks or
from the run's commands makes the report say no hook answered, when one did.
