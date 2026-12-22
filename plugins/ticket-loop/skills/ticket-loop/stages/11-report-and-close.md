# Stage 11 — REPORT AND CLOSE

1. If `memoryFile` is set, add reusable lessons with `memory.js add`. Then have the report written from the records:
   `node <SKILL_DIR>/scripts/report.js <runDir> --worktree <wt> --summary "<what changed>" --toolchain "<Stage 0 version line>"
   --gap "<not verified, or left open>" --action "<left for the person>"` (`--gap` and `--action` repeat). It runs
   `verify` and `cost` itself and fills in criteria, findings, decisions, assumptions, papercuts and skips. Give a `--gap`
   for what no record shows: FLAKY and GOLDEN flags, a stop_gate "NOT verified" note, the visual and contract checks
   of a LOGIC-ONLY run; an `--action` for each lesson to promote. Do not write or edit `report.md`: the gate refuses
   it. To change it, run the command again. `Integrity: TAMPERED` → escalate with the problems verbatim.
2. With `--update-jira`, post the Summary as a comment via the configured source (Atlassian MCP,
   `gh issue comment`, `glab issue note`, Trello MCP); skip for `manual`. Transition ticket
   status only through step 3's `--act ticket`.
3. `node <SKILL_DIR>/scripts/ledger.js gate <runDir> report --evidence <runDir>/report.md`
   then `ledger.js close <runDir>`, last (abandoned: `ledger.js archive`). With a key, `ledger.js export
   <runDir> --out <wt>/.agents/attestations/<TICKET>.bundle.json`; commit it alone: `chore(<TICKET>): attest`. Then,
   for each act consented to, in order push, pr, ticket: `node <SKILL_DIR>/scripts/publish.js <runDir> --worktree <wt> --act <act>`.
   With `commits: false` nothing is published and nothing is committed: `ledger.js patch <runDir>
   --out <runDir>/<TICKET>.patch` writes the whole change, new and deleted files included, for the
   person to apply with `git apply` and commit.
4. Final message, also sent with `notify.js send "<status, branch, what waits on you>"`: status (COMPLETE, or INCOMPLETE and why), report path, branch name, the
   integrity line `report.js` printed, what `publish.js` did or refused (when nothing was pushed, or a push failed,
   `node <SKILL_DIR>/scripts/handoff.js <runDir> --worktree <wt> --out <runDir>/pr-body.md` prints the commands
   to push and open it), that merge and golden regeneration are manual, and plainly what was not verified: excluded goldens, every SKIPPED criterion, every
   stop_gate "NOT verified" note, and on a LOGIC-ONLY run every visual and contract check.
