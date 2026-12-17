# Quick path — a small ticket in four calls

Take it only when ALL hold: (1) the change is describable in one sentence without an "and";
(2) it touches roughly one module, or is one mechanical edit repeated; (3) it adds no
dependency, API or contract surface, route, auth or permissions behaviour, and no `riskPaths`
file; (4) there is one obvious way to build it; and there is no `riskPaths` area, no design
source, nothing a person must answer. Any doubt: `00-preflight.md` and the full path.
`/ticket-loop <TICKET> --full` and `"quick": false` in the profile skip this file.

Each step is one bare command, run from the MAIN repo root. A step that stops prints the
failing command's output: fix that and run the same step again; it skips what is recorded.

1. **Begin.** Fetch the ticket as `01-intake.md` step 1 says for the `ticketSource`. Then
   `node <SKILL_DIR>/scripts/quick.js begin <TICKET> --why "<the one sentence, and why all four hold>"`
   If the profile's `publish.allowed` is not empty, first ask the person each allowed act
   separately and add `--push yes|no --pr yes|no --ticket yes|no --who "<who answered>"`. Ask whether
   they want a walkthrough of what was built (full, short or no) and add `--explain <answer>` with `--who`.
   Exit 3 means it is not a run to open alone: read the file it names. It prints `runDir`,
   `worktree`, the verify commands and any lessons.
2. **Contract.** Write `<runDir>/ticket-brief.md`: `**Summary:** <the ticket's title>`, the ACs
   numbered and verbatim, a RISK SCAN (every `riskPaths` area the ticket implies, and any test
   deleted or weakened), and a line `quick: <the sentence>`. Write `<runDir>/done.draft.md`:

   ```markdown
   # Done — <TICKET>
   ## Criteria
   - [ ] C1 (test): when <trigger>, the system shall <observable response> | run: {verify.test} <test file to be written>
   - [ ] C2 (analyzer): zero analyzer errors | run: {verify.analyze}
   ## Tokens
   - none (<why>)
   ## Out of scope
   - <explicit exclusions>
   ```

   Only `(test)` and `(analyzer)` criteria; every `run:` starts with the profile's
   `verify.test` or `verify.analyze` binary; state each one absolutely, never against a
   baseline. Then, naming every file the change may touch, tests included:
   `node <SKILL_DIR>/scripts/quick.js contract <runDir> --files "<glob>[,<glob>]"`
3. **Build**, inline, in the worktree. Write the failing test first, named for the behaviour;
   `node <SKILL_DIR>/scripts/ledger.js red <runDir> <C-id>[,<C-id>...] --cwd <wt>` must see each fail; then
   make the change, leaving that test as it was (an edit to it is `test-changed`; `red ... --at-base` re-proves it on the base code). Do not commit: `check` does. An edit the hook denies under a `riskPaths`
   glob is GATE C: stop and ask the person; never record a clearance to get past it.
4. **Check.** One `--decision` per choice the contract left open, or `--decision none`:
   `node <SKILL_DIR>/scripts/quick.js check <runDir> --decision "C<n>: <what was chosen> | why: <reason>"`
   It commits, runs the whole suite and every criterion, records the verify gate, and prints
   `subagent_type`, `description` and `prompt`. Dispatch ONE agent with exactly those three.
5. **Finish**, once the judge has sealed its verdict, with the token and time figures from
   the judge's result:
   `node <SKILL_DIR>/scripts/quick.js finish <runDir> --tokens <n> --ms <n> --summary "<what changed; what was not verified>"`
   While a walkthrough is owed it refuses, before recording anything: do `explain.md`, then finish again.
   It writes the report, closes the run and prints what is left for the person; after a BLOCK, the
   findings: fix them, run step 4 with `--tokens <n> --ms <n>` added, dispatch the judge it prints, then finish. A comment that asks the person something: ask,
   then `ledger.js decision <runDir> "C<n>: <their choice> | why: <reason>" --by-person "<who>"`.

**Leave the quick path** when a step names a bound (files, lines, a risk path, the lockfile),
one criterion fails twice, one fix does not clear a BLOCK, or a condition above turns out
false: `node <SKILL_DIR>/scripts/quick.js escalate <runDir> "<why>"`, then
`node <SKILL_DIR>/scripts/ledger.js next <runDir>` and the stage files it names. The skips and
the frozen done-list stand; new criteria go in with `ledger.js addition`.
