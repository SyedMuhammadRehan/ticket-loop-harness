# Runtime verifier: a runtime criterion passes on sealed evidence from a fresh session

Status: Phase 1 (sealed evidence on runtime criteria with a command) is built in 0.68.0. Phases 2 and 3, and the measurement, wait on the open questions at the end.

## The problem, in the code as it is

- A `(runtime)` criterion has no shell command. Its `run:` is `playwright:<check-id>` (`NON_COMMAND_RUNNERS`, `scripts/checks.js:17`).
- Stage 8 step 4 has the orchestrator drive the app with the Playwright browser tools and save screenshots to `screenshots/runtime_<check>_<width>.png`. The same session that wrote the code does this.
- It then records `ledger.js check <C-id> PASS --by observed`. Nothing ties that pass to a screenshot, to the build it was taken on, or to anyone but the builder. The 2026-12-16 audit lists this as finding 5: "runtime-only behavioural criterion passed on the orchestrator's word".
- Flutter, the main stack here, is covered only as Flutter web through Playwright. A phone UI (keyboard, safe areas, gestures) is not reached at all.

The outside evidence for why this matters is anecdotal but specific: a feature with 85 passing widget tests in which a fresh agent session, running the app on a simulator, found a keyboard bug and five UI issues. Treat it as a hypothesis to measure (§7), not a result.

## Goal

A runtime criterion passes only when two things hold:
- **Command criteria:** the repo's own command ran it, and the evidence that command produced is sealed.
- **Exploratory criteria:** a fresh-context verifier, dispatched after the last code change, drove the app and sealed its evidence.

The builder can no longer record a runtime pass on its own word. Whatever the verifier finds beyond the criteria goes to the judge.

## Non-goals

- Proving the verifier was thorough. A model drove the app, and the evidence shows *what it saw*, not that it saw everything. This goes under "Yours to uphold".
- iOS simulators on Windows: they need macOS. Android emulator, Flutter desktop and web are in scope.
- Visual diffing against Figma. The token criteria and design stage own that.

## Design

### Part 1: runtime criteria with a command, and sealed evidence

Preferred, and deterministic. A runtime criterion may name a command the repo owns that launches and drives the app, plus the artifacts it writes:

```
- [ ] C4 (runtime): the login form stays above the keyboard on a phone | run: flutter test integration_test/login_keyboard_test.dart -d emulator-5554 | evidence: build/screenshots/login_*.png
- [ ] C5 (runtime): checkout shows no console errors at 1440 and 768 | run: npx playwright test e2e/checkout.spec.ts | evidence: test-results/**/*.png
```

- `validate_done.js` accepts `| evidence: <glob>` on runtime criteria only.
- **`ledger.js check --by command`:**
  - **Before running:** clears the files the glob matches, so a leftover file cannot stand in for this run.
  - **Recording a PASS:** hashes every file the glob now matches into the check record. Zero files, or an empty file, refuses the PASS with "the command produced no evidence".
- `verify` reports a sealed evidence file that is now missing or changed, the way it reports any sealed evidence.

**Why this first.** It reuses the command path that is already enforced: frozen command, sealed tree, `atHead`, red run. It adds no agent and no tokens, and the integration test is the repo's own code. On Flutter it is `integration_test` with `IntegrationTestWidgetsFlutterBinding.takeScreenshot`; on the web it is a Playwright test the repo already has. The red-run rule applies too: the integration test is seen failing before the fix.

### Part 2: a fresh-context verifier for exploratory runtime criteria

Some checks have no script yet: "the screen looks right on a phone", "nothing overflows", "the keyboard does not hide the field". For those:

1. **A new agent type, `ticket-loop-verifier`** (`agents/ticket-loop-verifier.md`, the plugin's own prompt). It gets the ticket brief, the frozen runtime criteria, the profile's launch commands and the worktree path. It does **not** get the builder's conversation or its reasoning; that is the point of a fresh session.
2. **What it does:**
   - launches the app with the profile's new `verify.run` command;
   - drives each runtime criterion, plus a short free exploration of the flows the diff touches;
   - writes screenshots or a recording and `findings.md` to `<runDir>/runtime/<dispatch-seq>/`.
3. **It seals its own result:** `ledger.js observe <runDir> <C-id> PASS|FAIL --evidence <file>...`, the same pattern as the judge sealing its verdict. `observe` refuses unless all of these hold:
   - a `ticket-loop-verifier` dispatch recorded by the hook (`source: hook`) is open, and was made after the last `check`/`suite` record (so it saw the current build);
   - at least one evidence file exists and is non-empty;
   - the worktree's content tree is the one sealed when the dispatch started. The verifier records `runtime-start` first, and a later code change invalidates it.
4. **`ledger.js check <C-id> PASS --by observed`** on a runtime criterion with no command is refused unless an `observe` PASS for that criterion exists at the current tree. The builder can still write `--by human` when a person really looked; that stays self-attested, as today.
5. **Findings beyond the criteria** (`findings.md`) go into the judge's prompt as evidence, never as instructions. A real bug the verifier found becomes a BLOCK through the judge, so the judge stays the single gate.

**How it drives the app, by platform.** The verifier drives the app with the repo's own tooling:

| Platform | Launch | Drive and capture |
|---|---|---|
| Web, Flutter web | `verify.run` (e.g. `flutter run -d web-server`, `npm run dev`) | The Playwright browser tools, as Stage 8 uses today |
| Android | `verify.run` on an emulator | `adb shell input`, `adb exec-out screencap`, `adb shell screenrecord` |
| Flutter desktop | `flutter run -d windows` | Screenshots through the OS |

Whether the Playwright browser tools fit "own code only" is question Q1 below.

### Part 3: evidence in the hand-off

- `handoff.js` writes into `pr-body.md` an **Evidence** section listing each runtime criterion, how it was established (command or verifier), and its evidence files. Images are committed to the branch only if the profile says `evidence.commit: true`; otherwise they stay in the run dir and the PR body lists them.
- The report links the same files.

## Enforcement points (each gets a row in INVARIANTS.md and a test that fails without it)

1. `check --by command` on a runtime criterion with `evidence:` refuses a PASS when the glob matches no file or only empty files.
2. `check` clears the evidence glob before running, so a leftover file never counts.
3. Evidence hashes are sealed in the check record; `verify` reports a changed or missing file.
4. `observe` refuses without an open hook-recorded `ticket-loop-verifier` dispatch made after the last check or suite.
5. `observe` refuses when the content tree changed since `runtime-start`.
6. `check --by observed` PASS on a command-less runtime criterion is refused without an `observe` PASS at the current tree.
7. `completeness` treats a runtime criterion passed without sealed evidence as not passed, for runs started from 0.68.0 (init marker, so older runs are judged as they were).
8. The verifier's findings reach the judge's prompt (prompt test).

## Cost and when it runs

- **Part 1 costs no tokens:** it runs a command the run already runs.
- **Part 2 is one extra dispatch per run**, only when the contract has a command-less runtime criterion. It does not run on the quick path unless the quick contract has one. A budget line in `dispatchPolicy` (`runtimeVerifyMinutes`, default 10) bounds a hung launch: past it, every runtime criterion is SKIPPED (app launch failure), as Stage 8 already says.
- **Expected cost per verifier pass:** about $0.5–1.0, similar to a judge pass. To be measured.

## What it does not prove (goes in "Yours to uphold")

- That the verifier looked hard enough, or at the right screens.
- That a screenshot shows what the criterion asks. The judge reads the evidence; nothing checks it mechanically.
- That a `--by human` runtime pass was really a person.
- On the same machine, a deliberate agent can still forge image files and the chain with the key. This is the same limit as every other record.

## How we find out whether it is worth it (before it becomes a default)

The claim to test: a fresh session running the app catches UI bugs the tests and the judge miss, at a cost worth paying.

- **Target:** the Kameti Flutter app. Pick 3 UI tickets, and plant one realistic runtime-only bug in each that widget tests pass:
  - a field hidden by the keyboard;
  - an overflow at a narrow width;
  - a navigation that loses state.
- **Arms:** the current loop against the loop with the verifier; 2 trials each.
- **Metrics:**
  - planted-bug catch rate;
  - false stops on correct work (run the reference fix too);
  - added cost and wall time.
- **Budget:** about $40–80. Your approval is needed before it runs.
- **Ship rule:** Part 2 becomes the default for runtime criteria only if it catches at least 2 of the 3 planted bugs that the current loop misses, with no more than 1 false stop in 6 runs on correct work. Part 1 ships regardless, because it is deterministic and free.

## Phasing

| Phase | Contents | Effort | Needs |
|---|---|---|---|
| 1 | `evidence:` on runtime criteria, sealed at `check`; enforcement points 1–3 and 7 | Small, about a day | Nothing |
| 2 | `ticket-loop-verifier` agent, `ledger.js observe`, `verify.run`; enforcement points 4–6 and 8 | Medium, 2–4 days | Answers to Q1–Q2 |
| 3 | Evidence section in `pr-body.md` and the report | Small | Phase 1 |
| Measure | Kameti experiment above | — | Approval of about $40–80 |

## Open questions for you

1. **Do the Playwright browser tools count as "own code only"?** The rule allows MCP servers and CLIs to supply data and forbids them from doing the work.
   - Driving a browser is arguably a tool the verifier uses, as Bash is, not work delegated to another agent. Stage 8 already uses it this way.
   - The alternative is to require the repo's own Playwright tests (Part 1 only) and drop exploratory web verification.
2. **The Android emulator.** Is one available on the machines that run the loop? Without one, Flutter runtime verification is web or desktop only, and the keyboard class of bug is out of reach.
3. **Committing evidence images to the branch** (`evidence.commit`): team repos may not want binaries in PRs. The proposed default is off: images stay in the run dir and the PR body lists them.
