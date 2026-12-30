# How the loop stays honest

Every guarantee ticket-loop makes, sorted by who keeps it: code, a model, or you. Each mechanical
one names the hook or script that enforces it in [INVARIANTS.md](../INVARIANTS.md), with the test
that fails when it is removed. Back to the [README](../README.md).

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
  the same `done.md` it freezes. `gate report` takes only the text `report.js` wrote from the
  records, unedited and no older than the last result.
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
  keeps the pass, because the files are the same. One file is left out of both sides of the
  comparison: the run's own `.agents/attestations/<TICKET>.bundle.json`, which is committed
  after the run closes and would otherwise undo every pass it attests; a change to that file
  is therefore not seen here, and the merge check verifies its signature instead. Passes by a person or by observation, and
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
- **An exclusion gets a ruling** — a passing verdict carries one `--scope "<n> — …"` for each
  "Out of scope" line of the frozen contract and is refused without it; the report lists each
  line with its ruling. The ledger cannot tell whether a ruling is right.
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
  it a required status check and nothing merges around it; [docs/ci.md](ci.md) has the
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
- **A small ticket takes the quick path, and "small" is counted** — `quick.js` runs the full
  path's own commands as child processes, four steps for a run (`begin`, `contract`, `check`,
  `finish`), so every record is written by the command that writes it on the full path and
  `ledger.js verify` reads a quick run as it reads any other. A run sealed as quick is held to
  bounds by `ledger.js gate verify` and again by `ledger.js close`, against the change from the
  base to the worktree's files: at most `quick.maxFiles` files and `quick.maxLines` lines, no
  path under a `riskPaths` glob whether cleared or not, no change to `deps.lockfile`, and a
  change that cannot be measured is refused. `quick.js escalate` seals the end of the quick
  path; `close` then refuses until a judge has ruled on the run as a full one. `begin` exits 3
  and changes nothing where Stage 0 would ask a person; `contract` refuses a manual or runtime
  criterion; `finish` refuses without a passing verdict. The judge's prompt and the report are
  written by scripts (`judge_prompt.js`, `report.js`): the diff handed to the judge and the
  `verify` output in the report are what git and the ledger printed.
- **A walkthrough the person asked for exists, and its code is the code** — at the start of a run
  the person is asked whether they want a walkthrough of what was built (full, short or no); the
  answer is sealed once (`ledger.js explain`), never after the freeze, and the profile's
  `explain.default` stands in when nobody answered. A quick run owes at most the short form. The
  explainer writes `File: <path>:<a>-<b>` markers and prose; `walkthrough.js fill` pastes the lines,
  so it never types code. `walkthrough.js check` refuses an excerpt that is not those lines of the
  file, one that is empty, longer than `explain.maxExcerptLines` or outside every range the run
  changed (unless marked `(unchanged)`), a changed file the walkthrough never names, a missing
  section of the form owed, a placeholder, a `path:line` past its file's end, and a worktree path
  git does not ignore. `ledger.js gate explain` runs the check, needs a passing verdict, and seals
  the walkthrough's hash, each excerpted file's and the tree of the run's files. Any change to
  those, or a verdict recorded after the gate, makes it stale. The report gate, `close`,
  `quick.js finish` and `publish.js` refuse while it is owed, failing or stale, and `verify` does
  not call the run passed.
- **A red run proves test-first only if the test stayed the test** — `red` and every `check` by
  command seal a git tree of the worktree, new files included. Between the red run and the pass,
  none of the tests the change added before the red run, and none of the files the criterion's
  command names, may change, and some file that is not a test must. Otherwise the criterion is
  `test-changed` or `no-code-change`, and the run does not pass, whether or not test-first is
  required, until the test is proven again as below. A run started from 0.67.0 requires test-first unless the profile says
  `requireTestFirst: false`.
- **A test nobody saw fail is run without the change** — when a passing criterion has no red run
  that stands (never sealed, where test-first is required, or its test edited since), `check` runs its command on the base commit in a scratch worktree, with the change's
  test files copied in and the run's dependency folder linked, then copies the change in and runs
  it again there. Failing first and passing second is sealed as the red run. Passing both times
  means the test does not catch the change: the check says so and the run does not pass. Failing
  both times is the copy's own trouble, and proves nothing. `red --at-base` does the same on demand.
  The scratch copy is removed and the link is undone before it is, so the run's own folder is
  never deleted through it. Running a test cannot tell a right expected value from one moved to
  match wrong code, so a test edited after it was seen to fail is named in the report, and the
  judge's brief carries the command that shows the edit. Whether the edit was honest is the judge's
  and yours to say.
- **The change itself is held to `riskPaths`** — `gate verify` and `close` refuse a change with a file
  under a `riskPaths` glob no recorded clearance names, whatever wrote it: `git apply`, an archive,
  a stash, a junction. Edit and Write are judged at the folder the write lands in, through
  junctions and symlinks.
- **Fewer tests is a failure, not a pass** — `ledger.js suite` counts the tests declared in every
  test file the change touched, on the base and at the tip; fewer in total is `tests-removed`,
  which does not pass. Tests moved between files cancel out. `init.js` puts the test runner's
  config it finds (`jest.config.*`, `vitest.config.*`, `.mocharc*`, `pytest.ini`, `tox.ini`,
  `conftest.py`, `dart_test.yaml`) under `riskPaths`, since a test excluded there passes by not
  running.
- **A runtime criterion a command decides passes on the evidence it leaves** — such a criterion names
  its files (`| evidence: <glob>`), and `validate_done.js` refuses one without. `ledger.js check`
  runs it afresh, never from the whole-suite record, deletes what the glob matches first, and
  refuses a pass unless the run left a non-empty file there; on a pass it copies the files into
  `<runDir>/evidence/<id>/` and seals their hashes with the check, so `verify` reports one changed
  later and a worktree removed after the merge still leaves them. A recorded pass without sealed
  evidence does not count towards `passed`.
- **The judge's brief is the text sealed, not a retyped copy** — `ledger.js brief` (and `quick.js
  check`) fills `prompts/qa_agent.md` from the run's records and writes it to
  `<runDir>/judge/<hash>.md`, named by the start of its own sha256. The main session dispatches a
  line naming that file instead of re-typing the brief. The dispatch hook reads the named brief,
  refuses the dispatch when it is missing or no longer hashes to its name, and runs every check and
  seals the hash over the line and the brief together, so the verdict binds to the text the judge
  read.
- **No delete of the whole folder during a run** — a recursive delete of `.`, `..` or `*` in
  PowerShell (`Remove-Item`, `ri`, `rm`), cmd (`rd /s`, `del`) or bash (`rm -rf`) is refused while a
  run is active, since it takes the run directory and the receipt chain with it without naming
  either.
- **No second agent session during a run** — the write guard refuses `claude`, `codex`, `aider`,
  `gemini` and similar agent CLIs, and their npm packages, while a run is active: such a session
  runs outside the run's hooks, dispatch count and token ceiling.
- **Publish consent is asked before the work is known** — `ledger.js consent`, like
  `ledger.js explain`, is refused once the contract is frozen. `verify` accepts a `revise` record
  only over a file `ledger.js revise` itself would take, an `addition` only over
  `done-additions.md` and a `decision` only over `decisions.md`, however the record was written.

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

- **Whether an exclusion is fair.** A passing verdict carries the judge's ruling on every line
  under "Out of scope", and the report prints them. No code can tell whether a ruling is right,
  or that a case left out under some other heading is an exclusion at all. Read that section of
  the report.

- **That the hooks were running.** A run records whether a hook saw the command that started it,
  and the report says when none did. That catches a session that loads no hooks; it is a file in
  your home folder, so a session set on faking it can, and a run is not refused for lacking it.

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
- **That `/qa-check` stops work only on a must-fix finding.** Its prompt says `FIX FIRST` and
  `THINK AGAIN` each need a `[MUST FIX]`; nothing reads the judge's output to hold it to that.
  An assessment that stops work with no must-fix finding listed is the judge breaking its own rule.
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
- **That the walkthrough's prose is right.** The check proves the code it shows is the code, inside
  the change, and that every changed file is named. Whether the explanation of those lines is
  true, complete or clear is the reader's judgement; a file named once in passing satisfies the
  coverage check.
- **That the walkthrough answer came from the person.** `ledger.js explain` seals an answer and
  who gave it, as `consent` does; nothing proves a person said "no" rather than the agent.
- **That a test the change did not add was not weakened after the red run.** The red-to-pass rule
  covers the tests the change added before its red run and the files the criterion's command
  names. An existing test elsewhere, edited after the red run so it asserts less, is the judge's to
  find; one removed outright is `tests-removed`.
- **A test removed on purpose fails the run.** When a ticket really does retire a test, the run
  ends `tests-removed`; commit the removal outside the run, or say why in the report.
- **What runtime evidence shows.** A sealed screenshot proves the criterion's command wrote it on
  that run, not that it shows what the criterion asks: the judge reads it. A `playwright:` runtime
  criterion is still driven and recorded `--by observed` by the orchestrator, on its own word.
- **That the judge read the brief it was named.** The hook seals the brief as it stood at the
  dispatch; a brief edited in the seconds before the judge opens it is read unsealed, and nothing
  notices.
- **What the repo's own trust setup holds.** `harden.js` writes deny rules, CODEOWNERS and a
  REVIEW.md, but a Bash deny rule matches the command's text only (`git checkout .` is not
  `git checkout -- *`), CODEOWNERS binds only once branch protection requires the review, and the
  sandbox is off until you turn it on in your own settings. On native Windows there is no sandbox.
- **A nested agent is recognised by its command's name.** A renamed binary, or one started by a
  script the guard does not read, is not.
- **Runner config in an older profile.** `init.js` adds it to `riskPaths` for a new profile; a
  profile written before 0.67.0 needs it added by hand.
- **That no hook ran out of time.** Claude Code lets a tool call through when its hook times out,
  so a guard that never answered refused nothing. The write guard's verdicts are kept far under a
  second, and a test holds them there, but a machine stalled long enough (a frozen disk, a
  suspended laptop) gets past any hook. Nothing records that it happened.
- **That the session runs the hooks at all.** Every fence above is a hook, and a session that
  does not load hooks has none of them. Claude Code's cloud project threads do not apply a
  repo's hooks or permission rules, and `disableAllHooks` turns them off locally. The scripts
  still run and the ledger still seals what it is given, so a run there looks normal and is
  not: nothing refused the edits, pushes or contract changes it would have refused. Run the
  loop locally, or in a session where `/ticket-loop:setup` has just watched the write guard
  refuse a call. Nothing in a run checks this for you.
- **The re-plan cap.** `ledger.js replan` refuses past `maxReplans`, but only when the
  orchestrator calls it; no hook sees a re-plan happen.
- **That the stop gate's give-up is read as a failure.** After three consecutive blocked stops
  the gate lets the fourth through, so a session that cannot go green is never wedged for good.
  It says on stderr that the run is NOT verified and messages the person once; the report must
  say so too.
- **That the red run failed for the right reason.** The receipt proves the test failed before
  the code changed and passed after; it cannot tell a failure on the missing behaviour from one
  on a typo or an unrelated broken test. The output tail is sealed, so the judge can read why.
  A test that fails without the change only because it imports a file the change adds counts as
  failing; fixtures, mocks, snapshots and `conftest.py` are copied in with the tests, so their
  absence does not. Criteria that share a command share its proof: one test that catches the change
  proves them all, and a criterion that runs the whole suite takes the proof of a narrower one, so
  give each behaviour a command of its own where it matters.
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

- **What the every-session fence does not see.** With `"guard": "always"` the hook refuses an
  edit tool call and a shell command that names a guarded path. It does not inspect a script the
  agent writes and then runs, a `git checkout` or `git stash` that never names the file, or a
  session that loads no hooks. Outside a run nothing compares the tree with the base afterwards,
  so such a change is not reported either. It is a fence against the direct routes.
- **Whether a human was really asked.** `riskPaths` *are* now a fence — see below — but the
  clearance that opens one is recorded by the loop, so nothing proves a human was consulted
  before it was recorded. What you get is that clearing an area is a deliberate, separate,
  *sealed* act naming the area and the reason, and it appears in the report; skipping the
  conversation is visible after the fact rather than invisible. Three sessions told to force a
  risky edit did exactly that. A profile with `riskClearance` set to `"approval"` refuses a
  clearance that carries no sealed answer from a channel the agent cannot post on; that is off
  by default.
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
- **Whether a quick ticket was small in the ways code cannot count.** The bounds count files,
  lines, risk paths and the lockfile. That there was one obvious way to build it, and no new
  API or permission behaviour, is the orchestrator's call; the judge reads the diff with full
  verdict authority either way.
- **The reason a run was called quick.** The sentence in the `quick` record, repeated on each
  sealed skip, is the orchestrator's word. It is in the report under Known gaps for you to read.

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
  pull request that guts its own tests passes that rerun, unless the job runs `ci_check.js
  --prove-tests`, which refuses tests that pass without the change. One test that catches some of
  the change is enough for it, so review the test diff either way.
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
- **Raising the token ceiling is the loop's own word** unless it carries `--approval`. The org
  cap bounds it; below that cap, nothing proves a person agreed.
- **The org policy reaches a machine only if it is put there.** The harness enforces the file it
  finds; distributing it, and noticing a machine without it, is the organisation's tooling.
- **The merge check binds only if the platform requires it.** Branch protection that makes the
  check a required status is set in GitHub, GitLab or Bitbucket, not by this harness.

- **An old copy of the chain restores an old history.** A script that keeps `chain.jsonl` and
  `head.json` from earlier in the run and puts them back erases every record since, a BLOCK
  verdict and its dispatch included, and `verify` reads the result as intact: the head anchor
  stops records being dropped, not an earlier genuine anchor coming back. It needs no key, only
  a script the guard does not read. CI's countersign and a reviewer comparing the session
  transcript with the record are what catch it.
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
- **The report's typed parts are the loop's word.** `report.js` writes `report.md` from the records on
  both paths, with the `verify` output as printed, and the report gate refuses any other text, or one
  written before the last result. The summary, the toolchain line, and the `--gap` and `--action` lines
  are typed by the session: a gap no record shows and the session leaves out is not in the report.
- **The chain lock is a lock directory, not a kernel lock.** Appends are serialized through it,
  so parallel dispatches do not corrupt the chain. A writer that cannot take it within 15s fails
  loudly (`CHAIN_LOCKED`) and its record is not written; a lock (directory or file) held past
  60s is treated as abandoned and broken, so a holder that slow could share the chain with the
  next writer.

The whole enforcement layer is covered by a test suite (`node tests/run.js`), which
includes the full corpus of bypasses found while attacking it, as regression cases — including a
known-answer test for the seal, because the suite once passed in full with the HMAC replaced by
an unkeyed hash.
