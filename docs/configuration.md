# Configuration

Everything about your stack lives in one file per repo, `.agents/ticket-loop.config.json`, called the profile.
The playbook itself names no language, test runner or framework. `/ticket-loop:setup` writes a starter
profile from your manifests; [config.example.json](../plugins/ticket-loop/skills/ticket-loop/config.example.json) has hand-written ones for Flutter, Python and
Go. Back to the [README](../README.md).

A small Node profile:

```json
{
  "stack": "node",
  "ticketSource": "github",
  "verify": { "analyze": "npm run lint", "test": "npm test" },
  "riskPaths": ["src/auth/**", "migrations/**", "package.json"],
  "worktreePrefix": "../my-app-ticket-",
  "memoryFile": ".agents/ticket-loop-memory.md",
  "hooks": { "stopGate": { "extensions": [".js"], "mode": "full", "baseRef": "main" } }
}
```

With no profile the loop asks or falls back to logic-only checks. It never assumes a stack.

## Stacks

Any stack works once `verify.test` is a command that exits non-zero on failure. What differs is how much setup
finds for you and how much has been tried.

| Stack | Setup detects it from | How far it has been tried |
|---|---|---|
| Node, TypeScript | `package.json` | real runs, and the bench |
| Flutter, Dart | `pubspec.yaml` | real runs |
| Python | `pyproject.toml`, `requirements.txt`, `setup.py` | tests of the scripts only |
| Go | `go.mod` | tests of the scripts only |
| Rust | `Cargo.toml` | detection only |
| Kotlin and Java (Gradle, Maven), Android | `build.gradle*`, `settings.gradle*`, `pom.xml` | detection only |
| .NET | `*.sln`, `*.csproj`, `*.fsproj` | detection only |
| Ruby | `Gemfile` | detection only |
| PHP | `composer.json` | detection only |
| Elixir | `mix.exs` | detection only |
| Swift packages | `Package.swift` | detection only |
| C and C++ with CMake | `CMakeLists.txt` | detection only |
| Terraform | `*.tf` | detection only |

"Detection only" means setup proposes the commands and nobody has yet taken a ticket through the loop on that stack.
Read the proposed profile before you approve it, and expect to adjust it. Three things are narrower outside the first four rows:

- **The judge always reads the whole change.** The focused read lists who imports a changed file, and imports are traced only for
  JavaScript and TypeScript, Dart, Python and Go.
- **Read hints** for long files cover the same four.
- **Tests that live inside source files**, as Rust unit tests do, are not seen as test files, so the proof that a test fails without the
  change covers tests in their own files.

### Monorepos

- **A manifest at the root** (a JavaScript workspace, say): setup proposes the root's commands, and lists any other stack it finds in
  a subfolder so you can add its commands.
- **No manifest at the root:** setup looks in the top-level folders and in `apps`, `packages`, `services`, `libs`, `modules` and `crates`,
  and proposes one command that visits each package in turn: `cd services/api && go test ./... && cd ../.. && cd web && npm test`.
  A criterion's `run:` line then starts with `cd <package> &&` and that package's test command.

Every check runs every package's tests, which is slow in a large repo. Per-package commands chosen by what a ticket touches are not
built yet.

## Fields

| Field | What it drives |
|---|---|
| `ticketSource` | `jira` / `github` / `gitlab` / `trello` / `manual` — where the ticket comes from (`manual` = you paste it or pass it as the arg; no board needed) |
| `designSource` | `none` / `figma` / `openapi` — gates the design stage |
| `verify.analyze` / `verify.test` / `verify.pubGet` / `verify.codegen` | the commands the loop runs |
| `riskPaths` | hard-stop paths that require human clearance (auth, API contracts, migrations, deps) |
| `guard` | `"run"` (default): `riskPaths` are fenced only while a ticket run is open. `"always"`: in every session in the repo, an edit or a shell write to a `riskPaths` file or to the profile is refused, run or no run; such a change goes through a ticket run, and the profile is edited by a person by hand. Setup can turn it on (`choose.js --guard always`) and no script turns it off |
| `riskClearance` | `"recorded"` (default): the loop records that a person agreed, and nothing proves they did. `"approval"`: `ledger.js clear` is refused without `--approval <seq>`, the sealed answer to a `notify.js ask` on a channel the agent cannot post on, so a run with nobody reachable stays parked. Needs a notify channel ([INSTALL.md](../INSTALL.md#every-install--do-these-once-per-repo)) |
| `watchPaths` | paths that are not fenced but are flagged: a change there goes ahead, gets the judge's full read, and is named in the report and in `verify`. For a team trying the loop that is not ready to be stopped, or for areas worth a second look but not a person's sign-off. Empty by default |
| `worktreePrefix` | where the isolated worktree is created |
| `buildResolverAgent` | ignored with a warning since 0.20.0 — build failures go to the plugin's own `prompts/fixer_build.md` |
| `memoryFile` | cross-run lessons file the loop reads at the start and appends to at the end (`null` disables) |
| `deps.dir` / `deps.lockfile` | where installed dependencies live (`node_modules`, `package-lock.json`), so a new worktree reuses the main checkout's copy when the lockfile is byte-identical. Both `null` (the default) means every worktree installs its own |
| `commits` | default `true`: the loop commits each green slice on the ticket branch. `false` means you commit by hand: checks are held against the worktree's files, and the run leaves a patch |
| `requireTestFirst` | on for new runs: a run passes only when each test criterion's test was seen to fail without the change. `false` records the gap without failing the run; an org policy can force it on |
| `models` | model per dispatch role (`survey` / `implementer` / `fixer` / `qa` / `explainer`), each defaulting to `inherit` = the session model. Opt-in cost tiering: downgrade `survey` first (read-only, caught downstream), `implementer` second (verification + QA backstop it), `qa` last or never — it is the backstop. `dispatch_guard` records the model each dispatch was handed and `verify` reports a role that ran on a tier the profile did not name |
| `qaScope.smallDiffLines` | a committed diff at or under this many changed lines (default 60) touching no `riskPaths` gets a *focused* QA read (changed files + their consumers + the contract) instead of a codebase sweep; `0` = always sweep. Scope never shrinks verdict authority, and risk-path touches always get the full read |
| `hooks.postEdit` / `hooks.stopGate` | what the plugin's hooks format/analyze on each edit, and which tests must be green before a "done" claim — per stack, from the same profile. `stopGate` also takes `baseRef` (the branch point committed slices are diffed against), `worktrees` (`run`, the default from setup: only the worktrees of the runs in flight; `all`: every worktree of the repo, which with a worktree per ticket tests every other ticket at each stop; `ticket`; `cwd`), `incremental` (default on: mid-run, a stop tests only the files whose content changed since the gate last passed in this run; `false` tests the whole change at every stop), `requireMatchingTest` (block source changes no test covers), and `maxCommandChars` (targeted test files run in batches under this command length; the default keeps Windows under cmd.exe's limit) |
| `dispatchPolicy` | `minSliceLines` (default 50) and `promptBudgetChars` (default 32000) are advisory and reported by `ledger.js cost`. `stallMinutes` (default 30) is how long a dispatch may stay out without returning before `status`, `verify` and the next dispatch call it STALLED |
| `dispatchPolicy.maxRunTokens` | optional token ceiling on what the run's subagent dispatches spend (default none); the main session's own tokens are not charged against it. At 80 percent the next dispatch is warned; at 100 percent `dispatch_guard` refuses it and messages the person; `ledger.js raise <runDir> --tokens <n> "<reason>"`, given on a person's word, lifts it. The org policy can cap it |
| `publish.allowed` / `publish.platform` | what a finished run may publish: any of `push` (the ticket branch only), `pr` (open the PR/MR), `ticket` (comment and move to review). Empty by default, so the loop hands off and publishes nothing. Each allowed act is asked separately at the start of every run. `platform` names GitHub or GitLab for a self-hosted remote whose URL does not say which |
| `approvalMinutes` | how long a phone answer stays usable to back a clearance or raise (default 60); each answer backs one act |
| `staleRunHours` | how long an open run may sit idle before the hooks call it ABANDONED when another session meets it (default 24). The gates keep enforcing either way; this only decides the wording |
| `requireWholeSuite` | default `true`: a run passes only when the whole `verify.test` and `verify.analyze` at the branch tip broke nothing that worked on the base (`ledger.js baseline` then `ledger.js suite`). `false` leaves completeness to the criteria, for a repo whose whole suite cannot run per ticket; an org policy with `requireWholeSuite: true` refuses that |
| `maxStartContext` | how much context a session may already carry when a run starts (default 200000 tokens; 0 turns the check off). Over it, the write guard refuses `ledger.js init` and says to start a new session, because every call in the run would re-send that earlier work. `--keep-context "<why>"` starts it anyway and records why |
| `maxRunContext` | how much context a run's main session may reach (default 250000 tokens; 0 turns the check off). Past it the hooks refuse edits, commands and dispatches and Claude asks you: hand off with `ledger.js pause`, or keep going with `ledger.js keep-context --reason "<your answer>"`, which raises the run's limit by 100000. You are warned once at 80% |
| `quick` | `{ "maxFiles": 6, "maxLines": 200 }` by default: what a small ticket on the quick path (`stages/quick.md`, four `quick.js` calls with the same sealed record) may change before `ledger.js gate verify` and `close` refuse it and it must be escalated to the full path. A `riskPaths` file or a lockfile change always escalates. `false` turns the quick path off; `/ticket-loop <TICKET> --full` skips it for one run |
| `explain` | `{ "default": "full", "path": null, "maxExcerptLines": 60 }` by default. At the start of a run the person is asked whether they want a walkthrough of what was built and how it works (full, short or no; `default` is the answer offered, `--explain` gives it). When they say yes, a subagent writes it after the judge passes the change (`stages/explain.md`) and the report gate and `close` refuse until `walkthrough.js check` passes and the `explain` gate holds: every code excerpt is the file's own lines, pasted by `walkthrough.js fill`, inside the run's change; every changed file is named; an edit after the gate re-opens it. Whether the prose is right is not checked. `path: null` keeps it in the run dir; a worktree path must be gitignored. A quick run owes at most the short form |
| `attribution.commitTrailer` | repo policy on AI attribution: a trailer string appended to every worktree commit (for teams that require disclosure), or `null` (default) for clean commits with none. The implementer is also barred from AI-style narration comments — new code must be indistinguishable from the code around it |

## The profile is executed

**The profile is executed, so it is as trusted as code.** The strings in `verify.*` and
`hooks.*` are run by hooks and by the ledger, and neither prompts for permission. So none of
them runs until you have approved that exact profile on this machine:
`node <scripts>/trust.js` lists what it runs, and `node <scripts>/trust.js --approve` records
your yes (`/ticket-loop:setup` asks you). The approval is kept in
`~/.claude/ticket-loop/trusted-profiles.json`, outside every repo, by repo and by content, so a
profile changed by a pull needs approving again. Until then edits are not formatted, no run
starts, and a run already open refuses its "done" claim. See the Security section in
[INSTALL.md](../INSTALL.md).

## How the hooks read it

`post_edit` and `stop_gate` are **config-driven, not stack-coded** —
they read the same profile and run whatever `hooks.postEdit` / `hooks.stopGate` commands it
names (the Flutter profile shows the full shape; Python/Go profiles included). With no config
they are inert — they never guess a stack — **except** that the stop gate refuses to pass a
"done" claim while a run is active and its config is missing or unparsable, since that is
indistinguishable from disarming it. `freeze_guard` and `dispatch_guard` need no profile and
work everywhere. The stop gate checks the run's own worktree by default (`hooks.stopGate.worktrees`:
`run`), against its merge-base rather than its working tree; `all` widens it to every worktree.
