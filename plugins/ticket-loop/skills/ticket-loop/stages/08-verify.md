# Stage 8 — VERIFY

Every criterion with a shell `run:` is recorded in one call, after the suite (steps 1–2):
`node <SKILL_DIR>/scripts/ledger.js check <runDir> --all --cwd <wt>`
It runs each frozen command, seals each result as PASS or FAIL as its exit code decides, exits 1
if any failed, and names the criteria no command decides. Record those one at a time, naming how
each was established:
`node <SKILL_DIR>/scripts/ledger.js check <runDir> <C-id> PASS|FAIL|SKIPPED --by <method> "<note>"`
Methods: `command` (add `--cwd <wt>`: the ledger runs the frozen `run:` command at the worktree
root and prints the exit code that decides; a criterion with a shell `run:` passes no other
way), `observed` (the running system was exercised and seen; `playwright:`/`browser:` criteria),
`human` (a person confirmed; the only way a `(manual)` criterion passes), `asserted` (concluded
from source or a summary; can back only SKIPPED). The chain is the check history; do not copy
results into `ledger.md` by hand.

A pass by command is held against the tip of `ticket/<TICKET>`: it counts only while the tip's
tracked files are the ones the command ran on. Commit first, then check. After any later commit
that changes a file (a QA fix, a cleanup), run `check --all` again, not only the criteria
the change touched; `ledger.js verify` marks a pass the tip has moved past `"atHead": false`,
and the run does not pass while one is. With `commits: false` there is no commit: the "tip" is
the worktree's files, new ones included, so check after the last edit, and again after any later one.

Run `suite` (steps 1–2) before checking a criterion whose `run:` is the profile's `verify.test`
or `verify.analyze`: `check --by command` then takes that suite run when it saw the same files,
and runs nothing a second time. On a large suite that halves the time and the memory.

1–2. Commit, then `node <SKILL_DIR>/scripts/ledger.js suite <runDir> --cwd <wt>`: the ledger runs
   the whole `{verify.test}` and `{verify.analyze}` and compares them with the Stage 0 baseline.
   `clean` on both is the only pass. `regression` (green on the base, red now) and `new-issues`
   (analyzer findings the base did not have, each listed) are this change's → Stage 10. A suite
   `already-red` on the base is not this run's to fix: go on, and the report says the run could
   not show it broke nothing. The record is held against the branch tip like a criterion, and
   the verify gate refuses a run with none at the tip. Do not run the whole suite or the analyzer
   by hand as well; this is that run. Goldens or snapshots excluded from `{verify.test}` are
   SKIPPED (local-only convention) and go under "not verified", never inside COMPLETE.
3. Token criteria (when `designSource != none`): run their named test files.
4. A runtime criterion with a command (`| evidence: <glob>`) is checked `--by command` like any other: the
   ledger clears what the glob matches, runs it, and refuses a pass unless the run left that evidence.
   Runtime criteria with `playwright:` (SKIPPED when LOGIC-ONLY or Playwright is down): launch the app per the
   repo's run conventions, in a desktop browser context (set the viewport, and check the user
   agent is not a mobile one: some apps render a touch layout that ignores clicks); per
   criterion navigate to the route, require a clean
   `browser_console_messages` (no errors, no "RenderFlex overflowed"), assert key elements via
   `browser_snapshot`, and `browser_take_screenshot` at 1440px and 768px →
   `screenshots/runtime_<check>_<width>.png`. A launch that fails three times marks every
   runtime criterion SKIPPED (app launch failure); the run continues.
5. All green → `git -C <wt> commit` as `verify green` (not with `commits: false`) →
   `node <SKILL_DIR>/scripts/ledger.js gate <runDir> verify` → Stage 9. The gate refuses a run
   with no `ledger.js decision` recorded (Stage 7).
   Any FAIL → Stage 10.
