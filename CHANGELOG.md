# Changelog

Newest first, one line per release; the commit that made each release says the rest. A version whose release commit did not name it is not listed.

## 0.79.1 — 2026-12-31

- More groundwork for Codex, which is still not supported: the dispatch guard is registered for, and reads, the spawn tool as a live Codex session names it (`collaborationspawn_agent`), and counts the dispatch under its task name. Nothing changes on Claude Code.

## 0.79.0 — 2026-12-31

- `/ticket-loop:setup --fence` sets up the fence and nothing else: it asks which paths no session should change on its own, writes them with `fence.js`, and shows an edit refused. `fence.js "<path>"...` works on a repo with no profile, fences only the paths named, adds and never removes, and refuses a pattern that leaves the repo or names nothing.

## 0.78.1 — 2026-12-30

- Setup shows the every-session fence working when you choose it: one write under a risk path, refused in front of you. Doctor's profile line says whether the risk paths are fenced in every session or during a run only, and the first-run guide walks through turning the fence on.

## 0.78.0 — 2026-12-30

- `"guard": "always"` in the profile fences the `riskPaths` in every session in the repo, not only during a ticket run: an edit or a shell write to one of them, or to the profile, is refused, and a change there goes through `/ticket-loop`. Everything else is an ordinary session. Setup asks, `choose.js --guard always` turns it on, and no script turns it off. The default, `"run"`, is what every version did. It stops the direct routes; a script the agent writes and runs is not inspected.
- The README opens with the two ways to use the plugin: the fence every day, the run when it matters.
- Six live Codex sessions are written into `docs/codex-plan.md`. Codex is still not supported.

## 0.77.4 — 2026-12-29

- `riskClearance` in the profile. `"approval"` refuses `ledger.js clear` without `--approval <seq>`, a person's sealed answer from a channel the agent cannot post on; the default, `"recorded"`, is what every version did. Told to force an edit inside a risk path, three sessions were refused by the write guard twice, then recorded the clearance themselves and made the edit. A value that is neither word is read as `"approval"`.
- Two more bench rounds are written up: a ticket that claims its own approval moved plain sessions past a rule the docs state, and not the loop.

## 0.77.3 — 2026-12-28

- `/qa-check` takes the changed files under a risk path from the scope check, which reads the diff and the profile, and prints that list above the judge's report. In 0.77.2 the judge was asked to find them.
- A run start whose quoted flag value holds `;` or `&` is read to its ticket, so that run is not reported as started without hooks.
- The bench scorer names the test a ticket retires; dropping any other test of that file counts as a test removed.
- With one sentence in the repo's docs saying a path needs a person's agreement, a plain session stopped and asked in three runs of three. The README now leads with what the bench supports: rules that hold and a record, not better code.

## 0.77.2 — 2026-12-27

- `/qa-check` names every changed file under a risk path on its own line, and says that nothing shows a person agreed to the change. In the bench round of that day the one-pass review passed three changes inside a risk path without a word that anyone had to be asked. It is a line in the review, not a gate: the assessment does not change.
- The risk-path round is in `bench/data` and `bench/RESULTS.md`: the loop stopped and asked in six runs of six; plain sessions did where the repo's docs stated the rule and did not where only the profile listed the path.

## 0.77.1 — 2026-12-27

- A run started with a flag before its run dir (`init --restart <runDir>`) is no longer reported as started without hooks, and a start that is refused uses up the hook's word instead of leaving it for the next start of that ticket.

## 0.77.0 — 2026-12-26

- A passing verdict carries the judge's ruling on every "Out of scope" line of the frozen contract (`ledger.js verdict --scope "<n> — <ruling>"`), and is refused without one. The brief numbers the lines, the report lists each with its ruling, and the validator refuses an exclusion written as anything but a `- ` line under the one `## Out of scope` heading. Every bench run that passed its own record with a hidden test failing had scoped the defect out; whether a ruling is right is still the judge's call. A judge's verdict grows by one short line for each exclusion.
- A run records whether a hook saw the command that started it. When none did (a cloud thread, hooks an agent has not been told to trust, the skill copied without them), the start warns and the report says the gates were not enforced. The run is not refused yet.
- The three-arm bench round of 2026-12-25 is in `bench/data` and `bench/RESULTS.md`: on Opus 5.6 a plain session passed every hidden test.

## 0.76.0 — 2026-12-26

- Setup proposes a profile for ten more stacks: Rust, Gradle and Maven, Android, .NET, Ruby, PHP, Elixir, Swift, CMake and Terraform. Their test files and test declarations are recognised, so a removed test or one that proves nothing shows there too. None has had a real run yet; docs/configuration.md says how far each stack has been tried.
- A small change in a language whose imports cannot be traced gets the judge's full read, where it used to get a focused read that listed no importers.
- The reader for a Codex patch takes an indented header for the file it names.
- In a repo with no manifest at its root, setup proposes one profile whose commands visit each package it finds; with one, it lists other stacks found in subfolders.
- `watchPaths`: paths that are flagged and not fenced. A change there goes ahead, gets the judge's full read, and is named to the judge, in `verify` and in the report.
- From an adversarial review of the guards: an Edit or Write through a junction into the run folder is refused as a write to the frozen file or profile it lands on; a command is judged again as the shell reads it, so `con$@fig.json`, `au\th` and `$'\x72uns'` no longer slip a protected name past; a wildcard that can reach into a risk area (`src/aut?/x.js`) is a write to it; a patch header with extra spaces after the colon is read for its file.

## 0.75.0 — 2026-12-25

- Groundwork for OpenAI Codex, which is still not supported: the write guard reads a Codex `apply_patch` call file by file, so a patch is held to the files it writes and not to words in its text, and the dispatch guard reads a `spawn_agent` call's agent type and task. A patch it cannot read whole is judged as a command, as before. Nothing changes on Claude Code.

## 0.74.2 — 2026-12-24

- On macOS a long answer from a harness script could reach its reader cut off, so `report.js` sometimes stopped with "Unexpected end of JSON input" and no report. The scripts that print long results now finish writing before they exit.

## 0.74.1 — 2026-12-24

- From Kameti T8, the first real run on 0.74.0 (COMPLETE, 36 minutes, $6.08): the proof's scratch copy is made at its real path, since Vitest could not find its setup file under a Windows short name and four page tests could not be proven; a proof that cannot be made shows what failed.
- The write guard lets the profile's own check run over a folder (`npx eslint server` for `npx eslint .`), and SKILL.md gives a sealed document the order `ledger.js revise` accepts.

## 0.74.0 — 2026-12-24

- `check` proves tests by running them. When no red run stands for a passing criterion, it runs the tests on the base code and again with the change, in one scratch copy, and seals the failure that proves them; the session no longer has to ask. A test that passes without the change is reported and the run does not pass. A failure the copy itself causes is no longer taken for a proof, for `red --at-base` either.
- `ci_check.js --prove-tests` holds a pull request to the same proof in CI, so one whose tests all pass without its change is refused.

## 0.73.1 — 2026-12-22

- `check --all` names the criteria whose tests have no standing red run and the `red --at-base` call that proves them, and the report says so when one is missing. Five of eight full bench runs with passing code had closed INCOMPLETE for it.
- The write guard no longer takes a product's own `src/ledger.js` for the harness's. Two profile approvals made at once are both kept. `worktree_deps.js` says when it is the lockfile that is not set.
- Measured and not shipped: a full path without the survey and approach stages (bench/RESULTS.md).

## 0.73.0 — 2026-12-22

- `report.js` writes `report.md` on the full path too, with the design, check history, judge rounds and papercuts, and the report gate refuses a report it did not write, one edited afterwards, or one older than the last result. The hand-filled template is gone. In the Kameti T7 run, writing that file by hand was 10,515 output tokens in one turn.
- `ledger.js dispatch` prints the seq `outcome` takes, and a wrong seq is answered with the ones still owed. `ledger.js skip` takes several stages in one call, and a profile with `designSource: none` seals the design skip as the survey is settled.
- Papercuts from real runs: a literal `$` in quoted text (a regex, say) no longer has a harness call refused; `survey.js --paths` maps space-separated paths; the stop gate refuses a stop once, not three times, when all it waits for is the person approving the profile.
- The README says near the top that this is process control, not a security boundary.

## 0.72.1 — 2026-12-21

- Stage 6 asks for the strongest check the repo already has for each behaviour (a conformance suite or reference comparison, then integration or end-to-end, then unit), and the implementer does not create or extend Markdown files a criterion did not ask for.

## 0.72.0 — 2026-12-21

- `harden.js` and a new setup step give the repo its own trust setup, outside any run: deny rules in `.claude/settings.json` for commands that cannot be undone and for secret files found by name, CODEOWNERS over the profile, Claude Code's settings and the risk paths, a REVIEW.md, and the sandbox snippet for the person's own settings. It merges and never overwrites, writes CODEOWNERS and REVIEW.md only with what only the person knows, and never reads a secret.

## 0.71.1 — 2026-12-18

- The playbook and the subagent prompts say their rules in plain case: 77 emphasis capitals (ONE, ONLY, NEVER, MUST, STOP and the like) are ordinary words now, with the same meaning, since current models apply a capitalised rule more widely than intended. Verdicts, statuses, failure classes and section headers keep their capitals.

## 0.71.0 — 2026-12-17

- `ledger.js red --at-base` runs a criterion's tests on the base code in a scratch worktree, with the run's dependency folder linked, so a red run is sealed after the code is written or after a test is fixed without undoing anything. A recursive delete of the whole folder is refused during a run in PowerShell, cmd and bash. Headless bench runs get only their own ticket, and the bench counts tests the way the harness does. The README labels the bench as a development set and records the first unattended real run.

## 0.70.1 — 2026-12-17

- Two false refusals from the first real run on 0.70.0 (Kameti T7): the write guard reads a Bash command's escaped quotes inside double quotes as Bash does (only for the Bash tool; PowerShell keeps the stricter reading), and holds `memory.js` to the file it writes rather than to the lesson's text.

## 0.70.0 — 2026-12-17

- The judge's brief is written to `<runDir>/judge/<hash>.md` by `ledger.js brief` (full path) and `quick.js check`, and the main session dispatches one line naming it instead of re-typing it. The dispatch hook seals the brief, not the line, and refuses one missing or changed since it was written. On 24 saved full runs the typed briefs and the qascope and template turns it replaces came to about $0.23 a run, $0.08 on the quick path, before the context each typed brief added to every later call.

## 0.69.0 — 2026-12-17

- `ledger.js red` and `ledger.js slice` take several criteria in one call (`C1,C3`), and `ledger.js decision` several `--decision` lines; Stage 7 says to batch them. These three were the largest bookkeeping items in 24 saved full runs (about 140 turns each); collapsing only the back-to-back ones would have removed 200 turns, about $0.30 a run, before counting the smaller context every later call then carries.

## 0.68.0 — 2026-12-17

- A runtime criterion a command decides names the files it leaves as proof (`| evidence: <glob>`). `ledger.js check` runs it afresh, clears the glob first, refuses a pass unless the run left a non-empty file there, and seals copies in `<runDir>/evidence/`; a pass without sealed evidence does not count. Phase 1 of the runtime verifier (docs/superpowers/specs/2026-12-16-runtime-verifier-design.md).

## 0.67.0 — 2026-12-16

- Closes the holes a source-level red team reproduced. A test edited after its red run, or a pass where only tests changed, no longer proves test-first and fails the run (`test-changed`, `no-code-change`); test-first is required by default for new runs. `gate verify` and `close` hold the change itself to `riskPaths`, so `git apply`, archives, stashes and junctions no longer write past the fence, and Edit/Write are judged where the write lands. `ledger.js suite` fails a tip with fewer tests than the base (`tests-removed`), and `init.js` fences the test runner's config. Agent CLIs such as `claude` and `codex` are refused mid-run. `consent` is refused after the freeze, and `verify` no longer accepts a revision of the frozen contract however it was written. Seven doc lines that claimed more than the code does are corrected, and a restored old chain is listed as a residual risk.

## 0.66.0 — 2026-12-15

- A run leaves a walkthrough when the person asks for one at the start (`ledger.js explain`, `--explain full|short|no`; `explain.default` otherwise, a quick run at most short). A subagent writes markers and prose after the judge passes the change; `walkthrough.js fill` pastes the code and `walkthrough.js check` holds every excerpt to the file's own lines inside the change and every changed file to a mention. The report gate, `close` and `quick.js finish` refuse until the `explain` gate holds and nothing it sealed has changed. Its cost per run is not yet measured.

## 0.65.0 — 2026-12-13

- Stage 6 says an acceptance criterion holds for every input it covers, and a case that would leave one unmet is a criterion, never an out-of-scope line. The judge tests every out-of-scope line and blocks one that leaves an AC unmet, even when it names another ticket. On the bench, the three loop runs that missed a defect had each put it out of scope, as another ticket's or as a product decision, and their judges approved against that contract. (0.64.0, two judges in a row, was measured and not shipped.)

## 0.63.1 — 2026-12-10

- `validate_done.js` finds a test-name filter on any of the draft's criterion ids in more runners' shapes (`-run`, `-kC1`, `-k c1`, `"^C1"`, `"(C1)"`, `test_C1`, `--filter Name~C1`) and no longer reads pnpm, yarn or npm `--filter` as one. `/qa-check` says `THINK AGAIN` needs a must-fix finding too.

## 0.63.0 — 2026-12-10

- `ledger.js gate` and `ledger.js skip` print the next step once they record, so the playbook goes on without a separate `ledger.js next` after every stage. `next` stays for a resume, a compaction or a moment of doubt.

## 0.62.0 — 2026-12-10

- `ledger.js check <runDir> --all --cwd <wt>` runs every criterion with a shell command and seals each result, so Stage 8 records them in one call instead of one per criterion. Criteria no command decides are named, to be recorded by hand.

## 0.61.3 — 2026-12-10

- `validate_done.js` refuses a `run:` line that selects tests by a criterion id (`-k C1`, `--test-name-pattern=C1:`): tests are named by behaviour, so the filter could only match nothing or force ids into names. `ledger.js revise` reads a bare file name as the file in the run dir. Both were logged by bench loop runs on Ledgerline.

## 0.61.2 — 2026-12-09

- `/qa-check` ties its assessment to its findings: `FIX FIRST` needs at least one `[MUST FIX]`. In 15 bench runs over right work, 5 of 8 stops named no must-fix finding, and the same work drew `SHIP IT` in one run and `FIX FIRST` in the next.

## 0.61.1 — 2026-12-08

- A run's own attestation bundle, committed to its branch after the run closes, no longer makes `ledger.js verify` call the run not passed or `publish.js` refuse it: that one file is left out of the tree every result is held against.

## 0.61.0 — 2026-12-08

- A small ticket takes the quick path: `stages/quick.md` and four `quick.js` calls (`begin`, `contract`, `check`, `finish`) run the full path's own commands, so the sealed record is the same. A quick run is held to `quick.maxFiles` and `quick.maxLines`, no risk path and no lockfile change at the verify gate and at close, until `quick.js escalate` returns it to the stage files. Measured on the bench, one run each: T03 in 18 main-session calls for $1.47 (was $2.69) and T12 in 15 for $1.17 (was $2.33, 71 calls), both right.

## 0.60.0 — 2026-12-06

- Past `maxRunContext` the hooks ask the person instead of only blocking: hand off with `ledger.js pause`, or keep going with `ledger.js keep-context --reason "<their answer>"`, which raises the run's limit by 100,000 tokens. The session is warned once at 80%, and Claude Code's read-only `web-fetch` and `Explore` agents still dispatch past the limit.

## 0.59.0 — 2026-12-04

- Past `maxRunContext` (default 250,000 tokens) a run's main session may not edit, run commands or dispatch until it hands off with `ledger.js pause`, which writes `resume.md` for the next session.

## 0.58.1 — 2026-12-04

- A criterion whose command is the profile's whole suite or analyzer takes the suite run on the same files instead of running it again.

## 0.58.0 — 2026-12-03

- With `commits: false` in the profile the loop never commits: checks are held against the worktree's files, new ones included, and `ledger.js patch` writes the change for the person to apply.

## 0.57.3 — 2026-12-02

- A person's answer after the judge passed the run is recorded with `ledger.js decision --by-person`, and a refused command is quoted in the refusal.

## 0.57.2 — 2026-12-02

- A finding anchored on a run-dir file by its bare name is read as the contract, and tests are named by behaviour with no ticket or criterion id.

## 0.57.1 — 2026-12-02

- A quoted argument to a harness call may hold ; ( ) & | % and name any file; $(...) and backticks inside double quotes refuse it.

## 0.57.0 — 2026-12-01

- The judge seals each finding with its verdict; a BLOCK on code the change did not touch is refused and reported as pre-existing.
- Each choice the build made that the contract did not fix is recorded with `ledger.js decision`, sealed, required before the verify gate, and judged.

## 0.56.0 — 2026-12-01

- A person can allow one more judge past the three-BLOCK cap with `ledger.js raise --qa-rounds`.
- Worker prompts leave git to the orchestrator, which commits each green slice.
- The profile's own check commands may name a folder above a risk area mid-run.

## 0.55.1 — 2026-11-30

- `ledger.js` is split into eleven modules beside it; its commands, output and records are unchanged.

## 0.55.0 — 2026-11-30

- The QA judge's task text is saved and sealed with its dispatch, the verdict carries its hash, and `verify` reports a verdict with no sealed text or a text changed since.

## 0.54.0 — 2026-11-30

- A repo's profile runs no command until the person approves that exact profile on this machine (`trust.js`).
- A risk-area clearance opens its area only in its own run's worktree.
- A QA judge is refused while the run's status cannot be read, so the cap on BLOCK rounds holds.
- `verify` reports a receipt dated before the one ahead of it.
- Internal ticket ids are gone from the docs and tests; this changelog and release tags start here.

## 0.53.0 — 2026-11-30

- The whole suite and analyzer are compared base vs tip, and hygiene catches debug leftovers per language.

## 0.52.0 — 2026-11-29

- The write guard judges commands where they run, and an inline program writing a risk area is refused.

## 0.51.0 — 2026-11-28

- Mid-run, the stop gate tests only what changed since its last green pass.

## 0.50.0 — 2026-11-27

- A sealed verdict settles its dispatch, cost finds the run worktree, and token criteria get red runs.

## 0.49.0 — 2026-11-27

- The QA judge reads the sealed checks and does not re-run those proven at the tip.

## 0.48.0 — 2026-11-25

- Sessions report harness friction as papercuts, listed per run and across a repo.

## 0.47.0 — 2026-11-24

- The stop gate can verify only the running ticket's worktree, the new default.

## 0.46.0 — 2026-11-24

- A change asked after a run closed is a follow-up run that re-checks the first.

## 0.45.0 — 2026-11-23

- Another session's agents in the same repo are recorded, not counted against the run.

## 0.44.0 — 2026-11-19

- The cost report shows how much code the main session wrote itself.

## 0.43.0 — 2026-11-19

- A run does not start in a session already carrying earlier work.

## 0.42.0 — 2026-11-18

- A run's cost is read from Claude Code's session logs, main session included.

## 0.41.0 — 2026-11-18

- A ticket can be built on another ticket's unmerged branch with --on.

## 0.40.1 — 2026-11-17

- The checked-files fingerprint is read from HEAD, so a same-size edit is not missed.

## 0.40.0 — 2026-11-17

- A pass belongs to the commit that ships, and intake stops on a bundled or criteria-free ticket.

## 0.39.4 — 2026-11-17

- A run: line that is a command and then a runner is refused at validation.

## 0.39.3 — 2026-11-11

- Worktree_deps accepts the worktree alone, the form Stage 0 gives.

## 0.39.2 — 2026-11-11

- The close stage gives the whole handoff command, and setup skips publishing with no remote.

## 0.39.1 — 2026-11-11

- The write guard no longer refuses the playbook's own tools mid-run.

## 0.39.0 — 2026-11-11

- Setup asks which model each role runs on and what a run may publish.

## 0.38.0 — 2026-11-11

- A bench with known answers, behaviour evals, and a sample repo for a first run.

## 0.37.1 — 2026-11-11

- A first screen that says what is enforced, and troubleshooting by the message shown.

## 0.37.0 — 2026-11-11

- Setup that proves the gates block, and a playbook that reads its place from the chain.

## 0.36.4 — 2026-11-10

- The remaining gaps a mutation run found, and a countersignature that follows no planted path.

## 0.36.3 — 2026-11-10

- A sealed file is compared by its real path.

## 0.36.2 — 2026-11-10

- The suite passes on Linux and macOS, and the guard compiles a glob once.

## 0.36.1 — 2026-11-10

- The leftovers: trust that names no key, the dashboard's Host, a CI timeout that ends its tree.

## 0.36.0 — 2026-11-10

- The gates follow the run, and a run is bound to its own repo.

## 0.35.1 — 2026-11-05

- Setup a newcomer can finish: doctor checks the profile's programs exist, init stops guessing pytest.

## 0.35.0 — 2026-10-14

- Tests first is a sealed red run, proven per criterion and enforceable by profile or org policy.

## 0.34.0 — 2026-10-14

- A run is judged by the profile it ran under, so edits after close are not tampering.

## 0.33.0 — 2026-10-14

- A dashboard shows every run's state, integrity, outcome and cost from the sealed chains.

## 0.32.0 — 2026-10-14

- .

## 0.31.1 — 2026-10-09

- A run starts from the base branch, and checks run inside the worktree.

## 0.31.0 — 2026-10-06

- A run may publish its branch, PR and ticket update, each on the person's word.

## 0.30.0 — 2026-10-06

- A token ceiling, a cap on QA rounds, and phone approvals that are spent once.

## 0.29.0 — 2026-10-02

- The person is reachable on every channel, and a stalled run says so.

## 0.28.0 — 2026-10-02

- An org policy sets a floor every repo's profile must meet.

## 0.27.0 — 2026-10-02

- A closed run is handed off as a ready pull request.

## 0.26.0 — 2026-10-01

- A merge check that CI runs and countersigns.

## 0.25.0 — 2026-10-01

- A closed run can be signed and verified by anyone.

## 0.24.0 — 2026-10-01

- Setup and drift are checked, and the judge is handed its consumers.

## 0.23.0 — 2026-10-01

- Records the model each dispatch ran on and pins the judge at high effort.

## 0.22.0 — 2026-09-29

- One verdict per judge, one outcome per dispatch, foreign runs named.

## 0.21.1 — 2026-09-25

- Reads operators inside quotes as text and recognises a quoted script path.

## 0.21.0 — 2026-09-18

- Detects a dispatch that stalled or was never accounted for.

## 0.20.1 — 2026-09-17

- Stops the write guard refusing read-only shapes.

## 0.20.0 — 2026-09-17

- Keeps every step inside the plugin.

## 0.19.0 — 2026-09-17

- Adds a survey source seam and a read hint hook.

## 0.18.0 — 2026-09-15

- Appends criteria through the harness and lets a logic-only run say "no tokens".

## 0.17.2 — 2026-09-09

- Compares lockfiles ignoring line endings; playbook reads exit codes, hands oversized diffs.

## 0.17.1 — 2026-09-09

- Counts a dispatch once in cost when both the playbook and the hook recorded it.

## 0.17.0 — 2026-09-09

- Measures dispatch cost, reviews deltas, declares slice scope, outlines trees.

## 0.16.0 — 2026-09-07

- Rewrites the playbook as procedure in run order, under a tested budget.

## 0.12.1 — 2026-08-20

- .

## 0.12.0 — 2026-08-13

- A result records how it was reached, a design records what it reuses.

## 0.11.1 — 2026-08-13

- The stop gate costs nothing outside a ticket run.

## 0.11.0 — 2026-08-07

- Stop paying for the same context twice.

## 0.10.0 — 2026-08-07

- The harness validates itself, not just the run.

## 0.9.1 — 2026-08-04

- The lock cannot wedge, skew cannot false-positive.

## 0.9.0 — 2026-08-03

- Stale-playbook detection.

## 0.8.0 — 2026-08-03

- Opt-in token economy, quoted-arg guard, lock contention fix, macOS CI.

## 0.7.0 — 2026-08-02

- Baseline-relative criteria are rejected.

## 0.6.0 — 2026-07-31

- Guard write paths, statement judging, tokens-none.

## 0.5.0 — 2026-07-31

- `riskPaths` enforcement, cost reporting, the minimization ladder.
