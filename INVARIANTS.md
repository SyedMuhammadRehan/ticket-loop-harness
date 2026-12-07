# Invariants

Every guarantee this harness makes, the code that enforces it, and the test that fails when
that code is removed. If a row cannot name all three, the guarantee does not exist — delete
the claim or write the mechanism.

`tests/invariants.test.js` parses this file and fails when a cited symbol or test no longer
exists, so a rename or deletion cannot quietly leave the table describing a harness that is
no longer there. It checks that the references RESOLVE; it cannot check that the test still
proves what the row claims. That part is review, and it is why the "why it exists" column is
not decoration — a reviewer who cannot reconstruct the failure being prevented should treat
the row as suspect.

Read this before changing the enforcement layer. Both defects found in the fourth adversarial
review were interactions between two rows below, which the code alone did not make visible.

## Receipt chain

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 1 | An altered record is detected | `chain.js` → `verify` | `chain.test.js` :: `editing a record breaks its seal` | A history that can be rewritten is not a history |
| 2 | A record removed from the middle is detected | `chain.js` → `verify` | `chain.test.js` :: `deleting a record from the middle breaks the prev-link` | Seals alone do not order records |
| 3 | Records dropped off the END are detected | `chain.js` → `writeHead` | `chain.test.js` :: `dropping the LAST records is detected by the head anchor` | Truncation needs no key: every remaining record still verifies |
| 4 | An emptied chain is not read as a fresh run | `chain.js` → `verify` | `chain.test.js` :: `emptying the chain file is detected rather than reading as a fresh run` | Zero records would otherwise zero every counter |
| 5 | The head anchor is itself sealed | `chain.js` → `headSeal` | `chain.test.js` :: `editing the head anchor is itself detected` | An unsealed anchor just moves the forgery one file over |
| 6 | Seals are keyed, not bare hashes | `chain.js` → `sealOf` | `chain.test.js` :: `a history rewritten and re-sealed under the wrong key does not verify` | A bare hash is recomputable by anyone |
| 7 | The chain lives outside the run dir | `chain.js` → `resolveChainDir` | `chain.test.js` :: `the chain lives outside the run dir, under the git dir` | A record inside the namespace the loop writes to is not a record |
| 8 | Concurrent appends do not corrupt it | `chain.js` → `withLock` | `chain.test.js` :: `concurrent appends keep the chain intact` | Parallel dispatches would otherwise both claim one seq |

## Budget

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 9 | The cap binds at the tool call, not on request | `dispatch_guard.js` → `main` | `dispatch_guard.test.js` :: `the cap is enforced at the tool call, not by asking nicely` | A script that exits 2 when asked enforces nothing |
| 10 | Editing the mirror cannot raise the cap | `run_core.js` → `caps` | `ledger.test.js` :: `editing budget.json cannot raise the cap or reset the count` | budget.json is a mirror; the chain governs |
| 11 | Archive + re-init cannot reset the count | `init_run.js` → `cmdInit` | `ledger.test.js` :: `archive + re-init cannot silently reset the budget` | Moving the run dir used to be a free budget reset |
| 12 | Writing report.md does not release the budget | `hook_lib.js` → `activeRuns` | `dispatch_guard.test.js` :: `writing report.md does NOT release the budget — only a sealed close does` | The loop's own deliverable must not be its off switch |
| 64 | A dispatch gone quiet past the threshold blocks the turn; one still working does not | `stop_gate.js` → `openDispatchFailures` | `stop_gate.test.js` :: `a turn may end while agents work, but a dispatch gone quiet past the threshold blocks it` | A stalled worker is invisible until something refuses to proceed over it; a background agent at work must not be |
| 65 | A run cannot close over an open dispatch | `dispatches.js` → `openDispatches` | `ledger.test.js` :: `a dispatch with no outcome is listed as open, and close refuses until it is resolved` | Close releases the gates; whatever is unaccounted for then never will be |
| 66 | A subagent's return is recorded without the orchestrator | `subagent_return.js` → `recordReturn` | `subagent_return.test.js` :: `a subagent return is recorded against the oldest dispatch still out, with the agent named` | Only the mark tells a stall from an unrecorded result |
| 67 | Only a stalled dispatch is named at the next dispatch | `dispatch_guard.js` → `unresolvedContext` | `dispatch_guard.test.js` :: `a dispatch open past the stall threshold is named as STALLED at the next dispatch` | Telling the orchestrator to record an outcome for working agents pushes it to invent one |
| 106 | A prompt with an unfilled template placeholder is refused | `dispatch_guard.js` → `unfilledPlaceholders` | `dispatch_guard.test.js` :: `a prompt with an unfilled template placeholder is refused and not counted` | A literal {RUN_DIR} reached a judge in a field run and nothing noticed |
| 107 | A sign of life is never read as a finish | `dispatches.js` → `openDispatches` | `ledger.test.js` :: `a sign of life is not a finish: a marked dispatch still working is never reported as stalled` | SubagentStop fires for a background agent soon after launch, long before its result |
| 108 | A run at its token ceiling is refused its next dispatch, and only a sealed raise lifts it | `dispatch_guard.js` → `budgetRefusal` | `dispatch_guard.test.js` :: `a run at its token ceiling is refused its next dispatch, warned at 80 percent, and freed by a raise` | Cost counted only after the fact lets one run overshoot without bound |
| 109 | A fourth QA judge after three BLOCKs is refused | `dispatch_guard.js` → `MAX_QA_BLOCKS` | `dispatch_guard.test.js` :: `after three BLOCK verdicts a fourth judge is refused, while other work still dispatches` | A review loop nobody steers spends the budget proving the same disagreement |
| 110 | A phone approval backs one act, and only while it is fresh | `approvals.js` → `usableApproval` | `ledger.test.js` :: `a phone approval backs one act, and only while it is fresh` | An answer given for one thing must not be spent again later on another |
| 111 | The org policy caps the token ceiling | `policy.js` → `applyPolicy` | `policy.test.js` :: `the org policy caps the token ceiling and a profile may only set a lower one` | A ceiling each repo can lift is no ceiling |
| 112 | A run publishes only its ticket branch, and only what was consented to for that run | `publish.js` → `publish` | `publish.test.js` :: `a consented, passing run pushes only its ticket branch, then opens the PR and updates the issue` | Autonomy that can push anything the agent chooses is not autonomy anyone can grant |
| 113 | An act the person said no to is refused | `publish.js` → `consented` | `publish.test.js` :: `an act the person said no to is refused, and nothing reaches the remote` | The answer at the start of a run is the only grant there is |
| 114 | A run whose sealed record did not pass is never published | `publish.js` → `readinessProblems` | `publish.test.js` :: `a run whose record does not say it passed is refused, whatever was consented` | Consent to publish is consent to publish passing work |
| 115 | Consent cannot exceed what the repo allows, and is given once | `approvals.js` → `cmdConsent` | `publish.test.js` :: `a PR before the push is refused, and a repo that does not allow an act cannot be given it` | An answer given mid-run must not widen the repo's own limit |
| 116 | A run starts from the tip of the profile's base branch, or says why not | `init_run.js` → `baseProblem` | `ledger.test.js` :: `init refuses a base that is not the tip of the base branch unless a reason is given` | A field run branched from the session's own branch and carried two unrelated commits into its ticket branch |
| 117 | Checks run with the worktree as their directory | `run_in.js` → `runIn` | `run_in.test.js` :: `a command runs inside the given directory and its exit code comes back` | Tools that resolve config from the working directory failed on a worktree path given from the main repo |
| 70 | One judge, one verdict | `verdict_close.js` → `cmdVerdict` | `ledger.test.js` :: `a judge dispatch seals one verdict; a second seal on the same dispatch is refused` | The last of several seals would govern silently |
| 71 | An outcome settles a dispatch, not one of its two records | `ledger.js` → `cmdOutcome` | `ledger.test.js` :: `an outcome settles both records of one dispatch, and died counts dispatches, not records` | A pair recorded twice doubles the waste the report shows |
| 72 | A session dispatching into a run it did not start is told so | `dispatch_guard.js` → `dispatchContext` | `dispatch_guard.test.js` :: `a dispatch into a run this session did not start is told so, and a run of its own is not` | An abandoned run arms every gate in the repo with nothing saying why |
| 73 | A stop under someone else's open run names it and how to end it | `hook_lib.js` → `foreignRunNote` | `stop_gate.test.js` :: `a stop in a repo whose open run belongs to another session says whose it is and how to end it` | The gate still enforces; the operator learns whose run it is instead of routing around it |
| 74 | A denial names the open run that arms it when that run is another session's | `freeze_guard.js` → `armingRuns` | `freeze_guard.test.js` :: `a denial names the open run that arms it when another session started that run` | A refused edit with no stated cause is how an abandoned run goes unnoticed for a week |
| 75 | A targeted run names its test files in commands under the platform's line limit | `stop_gate.js` → `batchTargets` | `stop_gate.test.js` :: `a change mapping to many test files runs them in batches, every file once` | One command naming every mapped file stops working at exactly the size of change the gate exists to verify |
| 76 | A dispatch on a tier the profile did not name for its role is reported | `dispatches.js` → `modelProblems` | `ledger.test.js` :: `a dispatch on a tier the profile did not name for its role is reported by verify` | The tiering was prose: the orchestrator was told to pass the model and nothing checked that it had |
| 77 | A focused QA read is handed the files that import what changed | `importers.js` → `importersOf` | `importers.test.js` :: `importers are found per stack: js and ts, dart package and relative, python, go` | "Read the consumers" was an instruction the judge had to carry out itself |
| 78 | The importers of a deleted file are found | `importers.js` → `importersOf` | `importers.test.js` :: `the importers of a deleted file are still found, since they are the ones that break` | Resolving against the filesystem would miss exactly the files a deletion breaks |
| 79 | init writes a profile the preflight accepts and never overwrites one | `init.js` → `openRun` | `setup_tools.test.js` :: `init never overwrites a profile and never runs while a run is open` | The profile is the control plane a run is sealed against |
| 80 | doctor finds stale hook copies, abandoned runs and leftover worktrees without changing anything | `doctor.js` → `diagnose` | `setup_tools.test.js` :: `doctor passes a freshly initialised repo, then finds stale copies, an abandoned run and a leftover worktree` | Each of these went unnoticed for weeks in a field repo |
| 81 | A session opening on an open run or a stale hook copy is told so | `session_start.js` → `notice` | `session_start.test.js` :: `an open run started by another session is named at session start with how to end it` | Otherwise the first sign is a refusal, in work that has nothing to do with the run |
| 82 | Every hook the plugin ships is on the stale-copy list | `hook_lib.js` → `HARNESS_HOOK_FILES` | `session_start.test.js` :: `the stale-copy list names every hook file the plugin ships` | A copy of a hook added later would otherwise go unseen |
| 83 | A closed run's bundle verifies with no secret and no harness | `verify_bundle.js` → `verifyBundle` | `attest.test.js` :: `a closed run exports a bundle that verifies with no secret, trusted by its key id` | The HMAC seals prove the record only to the machine holding the chain key |
| 84 | A changed, dropped or inserted record, or an edited attestation, fails verification | `verify_bundle.js` → `digestOf` | `attest.test.js` :: `each tampering an auditor must catch is caught` | A bundle is only evidence if every way of editing it shows |
| 85 | A bundle re-signed by another key is not trusted | `verify_bundle.js` → `verifyBundle` | `attest.test.js` :: `a bundle re-signed with another key verifies only as untrusted` | A valid signature from anyone is not evidence; one from a named key is |
| 86 | Nothing unfinished or unverifiable is signed | `export_run.js` → `cmdExport` | `attest.test.js` :: `export refuses an open run, a run without a key, and a chain that does not verify` | A signature over a broken or open record would launder it |
| 87 | A signing key is never replaced | `attest.js` → `keygen` | `attest.test.js` :: `keygen never replaces an existing key` | Replacing it silently orphans every bundle the old key signed |
| 88 | A pull request merges only with a trusted bundle attesting its exact head | `ci_check.js` → `check` | `ci_check.test.js` :: `a commit after the attested head that changes code is refused` | A bundle for some earlier commit says nothing about the code being merged |
| 89 | Trust and the test command come from the base branch | `ci_check.js` → `check` | `ci_check.test.js` :: `a key the base branch does not trust is refused, even when the pull request trusts it` | A pull request that can trust its own key or pick its own test command checks nothing |
| 90 | CI reruns the tests itself | `ci_check.js` → `runCommand` | `ci_check.test.js` :: `CI reruns the base branch test command, so a red suite or a swapped command does not pass` | The bundle is the developer machine's word; the rerun is CI's own |
| 91 | A failed or tampered run does not merge | `ci_check.js` → `PASSING_VERDICTS` | `ci_check.test.js` :: `a run whose verdict was BLOCK, or whose integrity was not intact, is refused` | A signature over a BLOCK is still a BLOCK |
| 92 | CI countersigns what it ran with its own key | `ci_check.js` → `countersign` | `ci_check.test.js` :: `with a CI key the check countersigns exactly what it ran` | The one claim in the trail the developer's machine could not have made |
| 93 | The trust list is frozen mid-run | `guard_policy.js` → `CONTROL_PLANE_PATTERNS` | `guard_policy.test.js` :: `the control plane is protected mid-run and writable when idle` | An agent that can trust its own key mid-run signs for itself |
| 94 | A closed run is handed off as a ready pull request and nothing is pushed | `handoff.js` → `handoff` | `handoff.test.js` :: `a closed run becomes a pull request description from its report and attestation, and nothing is pushed` | Publishing is the human's decision; the handoff removes the typing, not the decision |
| 95 | The handoff speaks the platform the remote is on | `handoff.js` → `commands` | `handoff.test.js` :: `the commands match the platform the remote is on` | A team on Bitbucket was handed GitHub's commands |
| 96 | An org policy is a floor no profile can lower | `policy.js` → `applyPolicy` | `policy.test.js` :: `the org floor is applied to the profile and a disallowed model stops preflight` | A policy each repo can opt out of is a suggestion |
| 97 | A risk path only the org names is fenced by the hooks | `hook_lib.js` → `loadConfig` | `policy.test.js` :: `a risk path only the org policy names is fenced by the hooks during a run` | Preflight applying the floor while the guard reads the bare profile would fence nothing |
| 98 | A dispatch on a model the org does not allow is reported | `dispatches.js` → `modelProblems` | `policy.test.js` :: `a dispatch on a model the org policy does not allow is reported by verify` | The integrity check is what the merge check reads, so the violation reaches CI |
| 99 | The policy is sealed at init and an unreadable one starts no run | `init_run.js` → `cmdInit` | `policy.test.js` :: `the policy is sealed when a run starts, so relaxing it mid-run is TAMPERED` | A floor relaxed mid-run governed nothing |
| 100 | A message reaches every configured channel and one failure silences none | `notify.js` → `send` | `notify.test.js` :: `a message reaches every channel, each in its own shape, and one failure silences none` | Where one service is blocked, the person must still be reachable on another |
| 101 | An answer counts only with the question's code, from the configured chat, before the deadline | `notify.js` → `parseAnswer` | `notify.test.js` :: `an answer counts only with the code of its question and from the configured chat` | A stale or unrelated message is not consent |
| 102 | Silence is never a yes | `notify.js` → `ask` | `notify.test.js` :: `no answer before the deadline is no answer, never a yes` | A run that proceeds on a timeout acts on an answer nobody gave |
| 103 | Only an answer the agent could not have forged backs a clearance, and only for the glob it named | `approvals.js` → `cmdApproval` | `notify.test.js` :: `an answer is sealed into the run, and only an unforgeable one naming the glob backs a clearance` | An ntfy topic accepts posts from anyone who knows it, the agent included |
| 104 | A session that stalls mid-run tells the person on its own | `notify_hook.js` → `messageFor` | `notify.test.js` :: `a session that stalls on a permission prompt mid-run messages the person, once, and never outside a run` | The person away from the laptop otherwise assumes the work is finishing |
| 105 | A Slack or Discord answer counts only from a person, never a bot, and seals only from the configured user | `notify.js` → `pollSlack` | `notify.test.js` :: `without a configured Slack user a bot message is still never an answer` | Where Telegram is blocked, a bot channel must carry the same guarantee: the agent holds the bot token, and a bot cannot post as the person |

## Stage receipts

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 13 | A receipt costs the artifact it claims | `integrity.js` → `STAGE_PROOF` | `ledger.test.js` :: `every stage gate must attach the artifact the stage produces` | Ten gates would otherwise be ten free commands |
| 14 | Sealed evidence that changes is TAMPERED | `integrity.js` → `cmdVerify` | `ledger.test.js` :: `evidence sealed by a gate is reported as TAMPERED when it changes afterwards` | A receipt over a file that then changed attests to nothing |
| 15 | An UNRECORDED edit to a sealed file is still TAMPERED, a revision before it included | `integrity.js` → `integrityReport` | `ledger.test.js` :: `editing again after a revision is TAMPERED` | Revisions must not become a general amnesty (see 16) |
| 16 | The frozen contract can never be revised | `ledger.js` → `UNREVISABLE` | `ledger.test.js` :: `revise refuses frozen artifacts and the enforcement profile` | A contract restatable after the freeze is not a contract |
| 44 | A result must name how it was established | `run_core.js` → `CHECK_METHODS` | `ledger.test.js` :: `check refuses a result with no method named` | PASS|FAIL|SKIPPED cannot distinguish a suite that ran from source that was read |
| 45 | Concluding something works is not a pass | `checks.js` → `cmdCheck` | `ledger.test.js` :: `an asserted PASS is refused; an asserted SKIPPED is accepted` | SKIPPED already says "not established" without claiming it holds |
| 46 | A manual criterion needs a person | `run_core.js` → `frozenKindOf` | `ledger.test.js` :: `a manual criterion cannot be passed by a command` | Keyed off the FROZEN contract's own kind, not a second list |
| 47 | The chosen design must name what it reuses | `validate_done.js` → `chosen` | `validate_done.test.js` :: `the chosen option must say what it reuses` | Rung 2 answered while it is a sentence, not a diff |
| 17 | A verdict must seal the contract it judged | `verdict_close.js` → `cmdVerdict` | `ledger.test.js` :: `a verdict that seals no contract is refused` | "APPROVE" over nothing cannot show what was judged |

## End of run

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 18 | A closed run refuses further records | `run_core.js` → `requireOpen` | `ledger.test.js` :: `mutating a closed run is refused` | The gates were lifted against the receipts as they stood |
| 19 | Records appended after close are reported | `integrity.js` → `cmdVerify` | `ledger.test.js` :: `verify reports records appended after close` | Post-close appends seal and link perfectly; only the close record catches them |

## The freeze

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 20 | An unvalidated draft cannot be frozen | `freeze_done.js` → `receipts` | `freeze_done.test.js` :: `refuses to freeze a draft that was never validated` | Validation was advisory before this |
| 21 | A draft edited after validation cannot be frozen | `freeze_done.js` → `matching` | `freeze_done.test.js` :: `refuses to freeze a draft that changed after validation` | Otherwise validate-then-weaken is free |
| 22 | Frozen artifacts refuse every write surface | `guard_policy.js` → `pathVerdict` | `freeze_guard.test.js` :: `blocks Edit/Write to frozen done.md, *.approved.md and budget.json` | Editing the contract is how a run passes itself |

## Control plane

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 23 | The profile and hooks are frozen mid-run | `guard_policy.js` → `CONTROL_PLANE_PATTERNS` | `freeze_guard.test.js` :: `blocks writes to the enforcement control plane while a run is active` | Changing what the gates check while they gate |
| 24 | Writing report.md does not release the freeze | `freeze_guard.js` → `activeRuns` | `freeze_guard.test.js` :: `writing report.md does NOT release the control plane` | Same off-switch failure as 12 |
| 25 | Malformed hook input never wedges a session | `freeze_guard.js` → `readStdinJson` | `freeze_guard.test.js` :: `malformed stdin exits 0 (never wedges the whole session)` | A broken install must not break unrelated projects |
| 26 | Publishing is refused while a run is active | `guard_policy.js` → `PUBLISHING` | `guard_policy.test.js` :: `publishing is refused while a run is active` | Merge and push are the human's decision |
| 63 | A write reaching the run dir through a variable, a loop body, `xargs` or a `find` flag is refused; the same shapes that only read are not | `guard_policy.js` → `isReadOnly` | `guard_policy.test.js` :: `the same shapes carrying a write are still denied` | A guard that refuses reading is one operators learn to route around |
| 68 | An operator inside a quoted argument is text, not a statement boundary | `guard_policy.js` → `splitOutsideQuotes` | `guard_policy.test.js` :: `operators inside a quoted argument are text, not a pipeline or a redirection` | A grep alternation refused as a pipeline is a read the operator learns to route around |
| 69 | A sanctioned call is recognised however its script path is quoted | `guard_policy.js` → `maskQuoted` | `guard_policy.test.js` :: `a sanctioned call may name its script by a quoted absolute path` | The installed plugin lives under a quoted absolute path; the harness's own calls must pass its own guard |

## Risk paths

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 27 | Risk-tier paths are fenced until cleared | `guard_policy.js` → `riskVerdict` | `freeze_guard.test.js` :: `an edit under a riskPaths glob is denied while a run is active` | GATE A/C was prose before this |
| 28 | A clearance opens only the glob it names | `guard_policy.js` → `riskVerdict` | `freeze_guard.test.js` :: `a recorded clearance unlocks only the area it names` | One clearance must not open every risk area |
| 29 | A damaged clearance mirror denies | `freeze_guard.js` → `clearances` | `freeze_guard.test.js` :: `a recorded clearance unlocks only the area it names` | Fail closed, not open |

## The contract

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 37 | A done-list must test behaviour, not only lint | `validate_done.js` → `behavioural` | `validate_done.test.js` :: `an analyzer-only done-list proves nothing about behaviour — fails` | Analyzer-only contracts were the cheapest way to be trivially green |
| 38 | Criteria cannot be pre-ticked before the freeze | `validate_done.js` → `preTicked` | `validate_done.test.js` :: `criteria pre-ticked before the freeze fail` | A frozen contract describes work that has not happened |
| 39 | A criterion must run the repo's real verify command | `validate_done.js` → `expectedFor` | `validate_done.test.js` :: `an absolute criterion still has to name the real command` | `run: true` would let a criterion certify itself |
| 40 | Every failure mode carries a covered-by tag | `validate_done.js` → `failureModes` | `validate_done.test.js` :: `failure mode without a covered-by tag fails` | An untagged failure mode is a risk nobody owns |
| 41 | An out-of-scope waiver needs a real reason | `validate_done.js` → `MIN_OUT_OF_SCOPE_REASON` | `validate_done.test.js` :: `an out-of-scope "reason" too thin to be a decision fails` | "(later)" is the absence of a decision wearing its syntax |
| 42 | A design with no alternative considered is a guess | `validate_done.js` → `options` | `validate_done.test.js` :: `a single option is a guess, not a decision — fails` | The approach is a decision record, and one option records nothing |

## The "done" claim

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 31 | Committed slice work is verified, not just the dirty tree | `stop_gate.js` → `changedSourceFiles` | `stop_gate.test.js` :: `COMMITTED slice work is detected — a clean-but-ahead worktree is still verified` | Stage 4 commits after every green slice, so mid-run every tree is clean |
| 32 | The ticket worktree is checked, not only the cwd | `stop_gate.js` → `treesToCheck` | `stop_gate.test.js` :: `verifies the ticket worktree, not just the cwd tree` | All implementation happens in the worktree |
| 33 | A tiny timeoutMs cannot disable the gate | `stop_gate.js` → `spawnTimeoutMs` | `stop_gate.test.js` :: `the test timeout is floored, so a tiny timeoutMs cannot disable the gate` | A 50ms timeout would turn every run into "could not verify" |
| 34 | An unusable stopGate config blocks mid-run | `stop_gate.js` → `activeRuns` | `stop_gate.test.js` :: `an active run with an unusable stopGate config BLOCKS instead of passing silently` | A deleted block is what disarming this gate looks like |
| 35 | Filters that match nothing say so | `stop_gate.js` → `applyFilters` | `stop_gate.test.js` :: `a profile whose filters match nothing says so instead of passing quietly` | Silently verifying zero files reads identically to a green run |
| 36 | Outside a run the gate runs nothing at all | `stop_gate.js` → `verifyTree` | `stop_gate.test.js` :: `outside a run the gate runs nothing, even when changed files match` | A repo keeps its profile permanently; verifying every turn-end would tax unrelated sessions |
| 43 | Mid-run the same tree still blocks on red | `stop_gate.js` → `verifyTree` | `stop_gate.test.js` :: `the identical situation mid-run still blocks on a red suite` | Row 36 must not turn the gate off altogether |
| 49 | A debug artefact the change added blocks a "done" claim | `hygiene.js` → `DEBUG_ARTEFACTS` | `stop_gate.test.js` :: `a green suite still blocks when the change adds a debug artefact` | A stray console.log passes every test that exists |
| 50 | An apparent secret blocks, and its value is never echoed back | `hygiene.js` → `SECRET_ASSIGNMENT` | `hygiene.test.js` :: `a credential-shaped assignment is reported, without echoing the value` | The gate's output is fed to the session, so printing the value would spread it |
| 51 | Only lines the change ADDED are judged | `hygiene.js` → `addedLines` | `hygiene.test.js` :: `pre-existing logging on an untouched line is not reported` | A gate that fires on code the change did not touch is one people learn to route around |
| 52 | QA reading scope is computed, not eyeballed, and sized by insertions | `qa_scope.js` → `cmdQaScope` | `qascope.test.js` :: `a large deletion is FOCUSED — nothing was added to review` | Summing insertions and deletions bought a full-codebase sweep for changes that added nothing |
| 53 | A risk-path touch is FULL scope at any size | `qa_scope.js` → `cmdQaScope` | `qascope.test.js` :: `a one-line change in a risk path is FULL regardless of size` | Where the blast radius is the point, "how much" is the wrong question |
| 54 | Dependencies are reused only when the lockfile is identical | `worktree_deps.js` → `sameFile` | `worktree_deps.test.js` :: `a different lockfile installs instead of reusing` | Verifying against a dependency tree the branch does not resolve to makes every downstream check a lie |
| 55 | A dispatch's token figure is the one the tool reported, sealed on its outcome, or nothing | `ledger.js` → `wholeNumberFlag` | `ledger.test.js` :: `outcome refuses a token count or duration that is not a whole number` | A typo stored as null would read as "not measured"; an estimate would read as a measurement |
| 56 | A re-review reads only the delta when the fix stayed inside the files the prior judge read | `qa_scope.js` → `deltaSinceVerdict` | `qascope.test.js` :: `a fix that touches a file the judge never read escalates back to a size-based scope` | Six full re-reads per run was the largest repeated cost in the field; the escalation is what makes the saving safe |
| 57 | A change outside every declared slice scope is listed for the judge, never left to be noticed | `ledger.js` → `cmdSlice` | `qascope.test.js` :: `a changed file outside every declared slice scope is listed for the judge` | Drift found only if the judge happens to look is drift that ships |
| 58 | An outline names the commit its line numbers were read from | `outline.js` → `headSha` | `outline.test.js` :: `the outline is stamped with the HEAD it was read from` | Line numbers from a tree that has since moved are worse than none |
| 59 | A criterion added after a verdict is appended by the harness and re-sealed; any other change to the additions file stays TAMPERED | `ledger.js` → `cmdAddition` | `additions.test.js` :: `a criterion appended through the harness after a verdict is re-sealed, a hand edit is still TAMPERED` | The QA-BLOCK path adds a criterion by design, and a verdict seals the file; without an additive-only writer the designed path ended every such run TAMPERED |
| 60 | "No tokens" is refused only when a design spec exists to bind them to | `validate_done.js` → `hasDesignSpec` | `validate_done.test.js` :: `"none" is accepted under a design-source profile when no design spec exists (LOGIC-ONLY)` | A figma profile is the repo's default, not a promise that every ticket carries a design link |
| 61 | A whole-file read of a long source file during a run is offered the file's outline first | `read_hint.js` → `forRead` | `read_hint.test.js` :: `a whole-file Read of a long source file gets its outline as context` | "Read narrowly" in a prompt is advice the model may skip; a hint at the moment of the read is not |
| 62 | The codebase map names the paths and the commit it was built from, and is built by this plugin alone | `survey.js` → `writeMap` | `survey.test.js` :: `the map is stamped with the source command and the HEAD it was read from` | A map with no provenance cannot be judged stale; a map produced by someone else's tool is a stage nobody here can read or test |

## Preflight

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 30 | A missing stopGate block is reported at Stage 0 | `load_config.js` → `stopGateWarnings` | `load_config.test.js` :: `missing hooks.stopGate is a preflight warning naming the wedge` | Mid-run it is unfixable: the gate blocks and the profile is frozen |
| 48 | A verify.test whose exit code is discarded, or replaced by an inline one-liner, is reported at Stage 0 | `verify_falsifiable.js` → `verifyTestWarnings` | `verify_falsifiable.test.js` :: `a trailing ; exit 0 is reported as unfalsifiable` | The stop gate's verdict IS this command's exit code, so one that cannot go red certifies every turn-end while proving nothing |

## Not invariants — judgement, and named as such

These have no row above because no code enforces them. They live in README's "Yours to
uphold" and must stay there rather than migrating into this table:

- whether a human was really asked before a clearance was recorded, unless the clearance carries
  an `--approval` from an unforgeable notify channel (rows 103 and 105)
- GATE B (a design that contradicts the ticket)
- whether a revision reason is true
- whether a `died` dispatch outcome was reported at all
- whether the work is actually *good* — every row above proves the record is intact, none
  proves the output is right

## Write guard: disguises and side doors

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 118 | Removing or renaming .agents or .git is refused mid-run | `guard_policy.js` → `PROTECTED_REFS` | `guard_bypass.test.js` :: `removing or renaming .agents or .git is refused mid-run, and reading them is not` | Deleting the parent takes every frozen file and the chain while naming none of them |
| 119 | Only node running a harness script first, by exact name, with no node flags is sanctioned; approval, returned and --source never are | `guard_policy.js` → `isSanctioned` | `guard_bypass.test.js` :: `a sanctioned call is node running a harness script first, by exact name, with no node flags` | The sanction was granted to any command line that merely contained a script name |
| 120 | The sanctioned script must be the installed harness file | `guard_policy.js` → `insideHarness` | `freeze_guard.test.js` :: `a sanctioned call runs only the installed harness script, not a lookalike that shares its name` | A lookalike ledger.js runs whatever it contains |
| 121 | A stream suffix, trailing dot or space, or dot segment does not disguise a protected path | `guard_policy.js` → `normalisePath` | `guard_bypass.test.js` :: `a stream suffix, trailing dots or spaces, and dot segments do not disguise a frozen path` | On Windows a write to done.md::$DATA overwrites done.md itself |
| 122 | No guard verdict is superlinear | `guard_policy.js` → `PROTECTED_REFS` | `guard_perf.test.js` :: `every verdict on a 200 KB adversarial string completes in under a second` | A hook that times out lets the call through |
| 123 | A bracket glob or backslash escape that can expand to the namespace counts as naming it | `guard_policy.js` → `globReachesNamespace` | `guard_bypass.test.js` :: `a bracket glob or a backslash escape does not hide the run directory` | rm .agents/[t]icket-runs/T-1/done.md deleted the file |
| 124 | A frozen file name behind a wildcard or variable is refused mid-run | `guard_policy.js` → `FROZEN_FILE_BEHIND_GLOB` | `guard_bypass.test.js` :: `a frozen file name behind a wildcard or a variable is refused mid-run` | rm */*/T-1/done.md names no directory at all |
| 125 | A shell write to an uncleared risk path is refused | `guard_policy.js` → `commandRiskVerdict` | `guard_bypass.test.js` :: `a shell write to an uncleared risk path is refused like the Edit of it` | echo > lib/auth/x.js passed while the Edit of the same file was refused |
| 126 | Every file of the installed plugin is control plane mid-run | `guard_policy.js` → `PLUGIN_LAYOUT` | `guard_bypass.test.js` :: `every file of the installed plugin is control plane mid-run, and a repo's own hooks are not` | Only five hooks and four scripts were protected |
| 127 | The chain append lock is frozen | `guard_policy.js` → `FROZEN_PATH_PATTERNS` | `guard_bypass.test.js` :: `the chain append lock is frozen` | A file written at lock wedges every append |
| 128 | The chain key and the signing key are refused to every command, reads included | `guard_policy.js` → `namesChainDirBeyondRecords` | `guard_bypass.test.js` :: `the chain key and the signing key are refused to every command, reads included` | Whoever can read the key can re-seal a forged history |
| 129 | A Read or Grep of a key is refused, judged on the path alone | `freeze_guard.js` → `judgeRead` | `freeze_guard.test.js` :: `a Read of the chain key or the signing key is refused, and every other Read passes` | cat was not the only way to read a file |
| 130 | A history rewrite by any name but rebase is refused mid-run | `guard_policy.js` → `historyRewrite` | `guard_bypass.test.js` :: `moving a ref by another name than rebase is refused mid-run` | reset --soft, update-ref and branch -f move the base the receipts are anchored to |
| 131 | The write guard stays armed over an orphaned run | `freeze_guard.js` → `activeRuns` | `hooks_orphan.test.js` :: `an orphaned run keeps the write guard armed: the profile stays frozen and push stays refused` | A guard that reads only the run dirs is disarmed by deleting them |

## Ledger: results, verdicts and close bound to the chain

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 132 | A stale lock left as a file is broken | `chain.js` → `breakLock` | `chain.test.js` :: `a stale lock left as a plain file is broken, not a permanent wedge` | rmdir cannot remove a file, so every append wedged for good |
| 133 | A reader mid-append is not told the chain was truncated | `chain.js` → `HEAD_RETRIES` | `chain.test.js` :: `verify rides out an append in flight, and still reports a head that stays behind` | Parallel dispatches read between another's append and head write and were refused as tampered |
| 134 | Evidence is sealed by absolute path; verify answers the same from any cwd | `chain.js` → `hashEvidence` | `ledger_integrity.test.js` :: `verify gives the same answer from the repo root and from any other directory` | A relative path names a different file from every other directory |
| 135 | The dispatch cap holds under parallel dispatch | `ledger.js` → `cmdDispatch` | `ledger_integrity.test.js` :: `parallel dispatches near the cap never exceed it` | The count was read outside the lock; 8 parallel at 20/25 ended at 26/25 |
| 136 | An unreported dispatch still spends its prompt against the ceiling | `budget.js` → `CHARS_PER_TOKEN` | `ledger_integrity.test.js` :: `a dispatch with no reported tokens still spends its prompt against the ceiling` | Omitting --tokens, or typing 0, made a dispatch free |
| 137 | A run is governed by the policy file sealed at init | `run_core.js` → `runPolicy` | `policy.test.js` :: `a run under a sealed policy refuses a policy path changed mid-run, naming both` | Pointing TICKET_LOOP_POLICY at a missing file lifted consent and ceiling limits |
| 138 | A sealed policy deleted mid-run is TAMPERED | `integrity.js` → `cmdVerify` | `policy.test.js` :: `a sealed policy deleted mid-run is reported as TAMPERED` | Missing evidence was a soft note |
| 139 | The freeze seals the additions file | `freeze_done.js` → `matching` | `freeze_done.test.js` :: `the freeze seals done-additions.md, so a hand edit before any verdict is TAMPERED` | Before the first verdict nothing sealed it |
| 140 | A command result is the exit code the ledger saw, for a frozen criterion only | `checks.js` → `commandResult` | `ledger_integrity.test.js` :: `check --by command runs the frozen command, seals its exit, and refuses a result it contradicts` | --by command sealed whatever was typed, for any id |
| 141 | A criterion past its timeout is killed with its tree and is never a PASS | `criterion_runner.js` → `CRITERION_RUNNER` | `ledger_integrity.test.js` :: `a criterion command that runs past its timeout is a FAIL, never a PASS` | Killing the shell alone orphaned the command |
| 142 | A verdict is backed only by an open QA judge the hook dispatched after the freeze | `verdict_close.js` → `judgeDispatch` | `ledger_integrity.test.js` :: `a verdict is backed only by an open QA judge the hook dispatched after the freeze` | Any dispatch backed a verdict the orchestrator typed |
| 143 | Deleting the close marker re-opens nothing | `run_core.js` → `isClosed` | `ledger_integrity.test.js` :: `deleting the close marker re-opens nothing: the ledger still refuses, close rewrites it, verify reports it` | The close lived only in a deletable file |
| 144 | Verify says whether the run passed, not only whether it is intact | `integrity.js` → `completeness` | `ledger_integrity.test.js` :: `verify says whether the run passed: an intact record of failure or of nothing is not a pass` | All-FAIL and report-only runs verified intact |
| 145 | CI refuses an attestation whose criteria did not all pass | `ci_check.js` → `check` | `ci_check.test.js` :: `a run whose criteria did not all pass is refused, even with an APPROVE and an intact record` | An APPROVE over failed criteria merged |
| 146 | Nothing tampered is signed | `export_run.js` → `cmdExport` | `attest.test.js` :: `export refuses a run whose sealed evidence was tampered with` | Export checked only seals and links |
| 147 | A return goes to its agent's dispatch, by id, then by type | `ledger.js` → `cmdReturned` | `ledger_integrity.test.js` :: `a return is routed by agent id, then to the oldest unmarked dispatch of its type, then to the oldest unmarked` | Parallel launches mislabelled returns and masked a stall |

## Hooks: hostile repos, orphaned runs, spoofed judges, notify

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 148 | A run with no receipt chain on this machine never makes a profile command execute | `hook_lib.js` → `hasReceiptChain` | `stop_gate.test.js` :: `a run dir the repo committed, with no receipt chain here, runs no profile command and blocks` | A repo can commit a budget.json and a verify.test, but not the git dir |
| 149 | A chain that promised to record its close, has not, and has no run dir is still an active run | `hook_lib.js` → `orphanedRuns` | `hooks_orphan.test.js` :: `a promised chain with no close and no run dir is an orphaned active run` | Otherwise deleting .agents disarms every gate |
| 150 | A closed chain, a legacy chain and an archived run are never orphans | `hook_lib.js` → `chainLeftOpen` | `hooks_orphan.test.js` :: `a closed chain, a legacy chain, and an archived run are never orphans` | A finished run must not arm the gates forever |
| 151 | A close at the end of a long chain is found by reading only its ends | `hook_lib.js` → `CHAIN_END_BYTES` | `hooks_orphan.test.js` :: `a close record at the end of a long chain is found without reading the whole file` | The check runs on every edit and a chain grows with every dispatch |
| 152 | A dispatch into an orphaned run is refused | `dispatch_guard.js` → `main` | `hooks_orphan.test.js` :: `a dispatch into an orphaned run is refused, naming the chain and the way out` | A missing run dir must not mean an uncounted budget |
| 153 | A stop over an orphaned run is blocked | `stop_gate.js` → `runProblems` | `hooks_orphan.test.js` :: `a "done" claim over an orphaned run is blocked` | A missing run dir must not mean an unverified done claim |
| 154 | Only the spawn error or the shell's exit code means could not start | `stop_gate.js` → `verdictOf` | `stop_gate.test.js` :: `only the spawn or the shell's own exit code says a test command could not start` | A red suite printing "No such file or directory" passed |
| 155 | A test command that cannot start blocks the stop | `stop_gate.js` → `verifyTree` | `stop_gate.test.js` :: `a test command that cannot start blocks the "done" claim mid-run` | A suite that never ran has verified nothing |
| 156 | The test timeout never outlasts the hook's deadline | `stop_gate.js` → `spawnTimeoutMs` | `stop_gate.test.js` :: `the test timeout never outlasts the hook's own deadline` | If Claude Code kills the hook at 600 s, the stop proceeds unverified |
| 157 | Running out of the hook's time budget blocks the stop | `stop_gate.js` → `HOOK_BUDGET_MS` | `stop_gate.test.js` :: `a suite slower than what is left of the hook's deadline blocks as not verified in time` | A slow suite must not fail open |
| 158 | The stop gate's give-up says the run is not verified and tells the person once | `stop_gate.js` → `MAX_CONSECUTIVE_BLOCKS` | `stop_gate.test.js` :: `the escape valve tells the person the run is not verified, once` | The release exists so sessions do not wedge; it must not read as a pass |
| 159 | The judge prompt on any agent type but the judge is refused | `dispatch_guard.js` → `spoofedJudge` | `dispatch_guard.test.js` :: `the judge prompt dispatched on any agent but the judge is refused, not counted` | A judge nobody caps, with edit tools |
| 160 | Placeholder leftovers are caught in any spacing, case or separator | `dispatch_guard.js` → `templatePlaceholderPatterns` | `dispatch_guard.test.js` :: `a template placeholder left in any spacing, case or separator is refused` | A spaced placeholder slipped past the single-shape regex |
| 161 | Notifications never carry a credential | `hygiene.js` → `redactSecrets` | `notify.test.js` :: `a permission prompt never carries a credential to any channel` | ntfy topics can be public |
| 162 | Only an answer from the official host can seal | `notify.js` → `isSealable` | `notify.test.js` :: `an answer through any host but the service's own is never sealable` | A local stub can echo the code back |
| 163 | In a Telegram group only the configured user can seal | `notify.js` → `telegramAnswer` | `notify.test.js` :: `in a Telegram group anyone can answer, so only the configured user seals` | Any group member could answer as the person |
| 164 | One command word reaches the shell as written | `run_in.js` → `commandLine` | `run_in.test.js` :: `one command word is the profile's command string and reaches the shell as written` | Profile strings use && |
| 165 | Each of several words arrives as exactly one argument | `run_in.js` → `quoteWord` | `run_in.test.js` :: `several command words each reach the program as exactly one argument` | POSIX quoting exposed & to cmd.exe |
| 166 | post_edit ignores files outside the repo | `post_edit.js` → `isInside` | `post_edit.test.js` :: `a file outside the repo is not analyzed by the repo's profile` | A file outside the repo was blocked by its profile |
| 167 | The stale-copy list names nothing the plugin does not ship | `hook_lib.js` → `HARNESS_HOOK_FILES` | `session_start.test.js` :: `the stale-copy list names nothing the plugin does not ship` | A listed file that never shipped |

## Profile: a run is judged by the rules it ran under

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 168 | A run is governed by the profile sealed whole at its init, not the file on disk | `run_core.js` → `runProfile` | `ledger_profile.test.js` :: `an open run is governed by its sealed profile, and an edit to the file is TAMPERED` | Editing the file mid-run raised the ceiling the ledger enforced |
| 169 | A closed run's profile is judged as it stood at close: an edit after close is not tampering | `run_core.js` → `closedRunControlPlane` | `ledger_profile.test.js` :: `a profile edited after the run closed is not tampering, and the run keeps the profile it ran under` | Every finished run read TAMPERED once the repo's profile moved on |
| 170 | An edit made while the run was open stays TAMPERED, whatever the file says later | `run_core.js` → `closedRunControlPlane` | `ledger_profile.test.js` :: `a profile edited while the run was open is still TAMPERED after it closes` | Restoring the file after close must not hide an edit made during the run |
| 171 | A run sealed before whole-profile sealing is given the profile committed as of its close, only when it hashes to the seal | `run_core.js` → `committedProfileAtClose` | `ledger_profile.test.js` :: `a run from before whole-profile sealing is judged by the profile committed as of its close` | Older runs carry only a hash; git holds the content they ran under |
| 172 | A committed copy that does not match the seal recovers nothing | `run_core.js` → `committedProfileAtClose` | `ledger_profile.test.js` :: `a committed copy that does not match the seal recovers nothing, and the change is still reported` | Recovery must not launder a profile the run never ran under |

## Tests first, as a receipt

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 173 | A red run is sealed only when the criterion's frozen command fails | `checks.js` → `cmdRed` | `ledger_red.test.js` :: `a test that already passes before the implementation is refused as a red run` | A test that passes before the change proves nothing about it |
| 174 | Only a (test) criterion with a shell command takes a red run | `checks.js` → `cmdRed` | `ledger_red.test.js` :: `only a (test) criterion with a shell command takes a red run` | Tests-first is a claim about tests |
| 175 | A pass by command fingerprints the worktree it ran against | `criterion_runner.js` → `treeOf` | `ledger_red.test.js` :: `tests-first is proven by a red run, then a pass after the worktree changed` | Without it, a red and a pass cannot be told apart from two runs of the same code |
| 176 | Tests-first is proven only by a red run before the pass, at a different worktree | `integrity.js` → `testFirstOf` | `ledger_red.test.js` :: `a pass with no red run before it, or with no change since, does not prove tests-first` | A red at the pass's own tree means no code changed in between |
| 177 | A red run after the pass proves nothing | `integrity.js` → `testFirstOf` | `ledger_red.test.js` :: `a red run sealed after the pass proves nothing about the code that passed` | Breaking the code afterwards to manufacture a red is not tests-first |
| 178 | With requireTestFirst, a run passes only when every test criterion has proven tests-first | `integrity.js` → `completeness` | `ledger_red.test.js` :: `with requireTestFirst, a run whose test criteria lack a red run has not passed` | Tests-first was a prompt line nothing recorded |
| 179 | The org policy can force tests-first on, and a profile cannot turn it off | `policy.js` → `applyPolicy` | `policy.test.js` :: `the org policy forces tests-first on, and a profile cannot turn it off` | A rule each repo can opt out of is a suggestion |
| 180 | doctor reports a verify command whose program is not on PATH, or is the Store python stub, without running it | `doctor.js` → `commandFindings` | `setup_tools.test.js` :: `doctor reports a verify command whose program is not on PATH, and skips shell builtins` | The profile freezes at run start, so a command that cannot start costs the whole run; a newcomer's first profile named an uninstalled pytest and doctor called it clean |
| 197 | init proposes no `npm ci` without a lockfile, and doctor reports a profile that asks for one | `doctor.js` → `installFindings` | `setup_tools.test.js` :: `init proposes no npm ci without a lockfile, and doctor reports a profile that asks for one` | A lockfile-less Node repo got a profile whose install could not run, and doctor called it ready |
| 198 | doctor says when the profile is not on the base branch | `doctor.js` → `committedFindings` | `setup_tools.test.js` :: `doctor says when the profile is not committed on the base branch, until it is` | The merge check reads the base branch's profile; an uncommitted one reaches nobody else |

## Setup that proves itself, and a playbook that knows where it is

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 232 | The canary gives each gate a real violation and reports one that lets it through | `canary.js` → `runCanary` | `setup_tools.test.js` :: `the canary reports a gate that refuses nothing` | A health check that reads configuration says the plugin is installed, not that it enforces |
| 233 | doctor --canary tries the gates outside the repo and says whether they held | `doctor.js` → `canaryFindings` | `setup_tools.test.js` :: `doctor --canary tries each gate in a throwaway repo and reports that they held` | Install trouble is the first thing a newcomer meets |
| 234 | The setup skill's live canary is a command the write guard refuses with no run open | `guard_policy.js` → `PROTECTED_REFS` | `setup_tools.test.js` :: `the setup skill's live canary is a command the write guard refuses with no run open` | The skill reads that refusal as proof Claude Code is calling the hooks |
| 235 | The stage a run is at is read from its sealed chain | `next.js` → `decide` | `next.test.js` :: `next walks a run from preflight to closed, naming each stage file in turn` | A compaction keeps only the start of a skill, so a run's place cannot live in the orchestrator's memory |
| 236 | A stage is passed over only with a sealed reason, and only survey, design or approach | `ledger.js` → `cmdSkip` | `next.test.js` :: `a stage is passed over only with a sealed reason, and only the three that may be` | A skip was a line in a narrative file; nothing could tell it from a stage not reached |
| 238 | The model and publishing choices are written only as the person gave them, to those keys alone | `choose.js` → `apply` | `setup_tools.test.js` :: `choose writes the model and publishing choices and leaves the rest of the profile alone` | Both stayed at their defaults because nothing ever asked |
| 239 | A choice that is not one, a pull request with no push, or any change mid-run is refused and writes nothing | `choose.js` → `parse` | `setup_tools.test.js` :: `choose refuses a choice that is not one, a pull request with no push, and any change mid-run` | The profile is the control plane a run is sealed against |
| 240 | A choice is never written past the org policy | `choose.js` → `limits` | `setup_tools.test.js` :: `choose never writes past the org policy` | Setup must not be the way around a floor the organisation set |
| 241 | doctor says what the profile will make a run do | `doctor.js` → `profileSummary` | `setup_tools.test.js` :: `doctor --canary tries each gate in a throwaway repo and reports that they held` | A first setup reported ready without saying which test command or models it had read |
| 237 | Every stage file `next` can name ships with the plugin | `next.js` → `stageFilesMissing` | `next.test.js` :: `every stage file next can name ships, and the playbook router names the command` | A router pointing at a missing file strands the run |

## The run, wherever the session is

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 181 | A linked worktree and a subfolder at any depth resolve to the main checkout | `hook_lib.js` → `mainCheckoutOf` | `hooks_root.test.js` :: `a linked worktree, a deep subfolder and the repo root all resolve to the main checkout` | A worktree's `.git` is a pointer file; stopping at it found no run dirs and no run |
| 182 | The write guard is armed from the ticket worktree | `hook_lib.js` → `repoRootAbove` | `hooks_root.test.js` :: `the write guard is armed from the ticket worktree and from deep inside the repo` | Risk paths, the profile and `git push` were all open from the directory the work happens in |
| 183 | From outside the repo, a path the call names locates the run | `hook_lib.js` → `commandPaths` | `hooks_root.test.js` :: `from the folder above the repo, an edit or a command that names the repo is still judged by its run` | A session opened in a parent folder edited a frozen profile by absolute path |
| 184 | A dispatch is counted and a red suite blocks the stop from any of those directories | `hook_lib.js` → `runRoot` | `hooks_root.test.js` :: `a dispatch is counted, and a red suite blocks the stop, from the worktree as from the root` | Three of four dispatches went uncounted; the stop gate exited 0 without running |
| 185 | The session's project directory locates the run when nothing else does | `hook_lib.js` → `runRoot` | `hooks_root.test.js` :: `the session project dir locates the run when the working directory is outside the repo` | A dispatch names no path at all |

## A run bound to its own repo

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 186 | init seals the profile of the repo that owns the run dir | `init_run.js` → `cmdInit` | `ledger_binding.test.js` :: `init seals the profile of the repo that owns the run dir, whatever directory it is run from` | Run from a directory holding a lenient profile, init sealed that one: no ceiling, no tests-first |
| 187 | A run dir the hooks would never find is refused | `init_run.js` → `runDirProblem` | `ledger_binding.test.js` :: `init refuses a run dir the hooks would never find` | A run nothing arms is counted by nothing |
| 188 | A base commit the repo does not have is refused | `init_run.js` → `baseProblem` | `ledger_binding.test.js` :: `init refuses a base commit the repo does not have` | A relative run dir resolved in the wrong repo and init reported success |
| 189 | A criterion command runs only at the top of a checkout of the run's own repo | `checks.js` → `checkoutProblem` | `ledger_binding.test.js` :: `in a real repo the command runs at the top of the main checkout or a worktree of it, nowhere else` | The frozen command, run in a scratch directory with a green suite, sealed PASS over a red one |
| 190 | Outside git, only the repo root qualifies | `checks.js` → `checkoutProblem` | `ledger_binding.test.js` :: `a criterion command is refused in a directory that is not the run's repo, or not its top` | A subfolder carrying its own `tests.js` answers the same command line |
| 191 | A criterion with a frozen command passes only by that command | `checks.js` → `cmdCheck` | `ledger_binding.test.js` :: `a criterion with a frozen command passes only by that command` | `PASS --by observed` over a red linter verified as passed |
| 192 | An approved run with an unchecked criterion has not passed | `integrity.js` → `completeness` | `ledger_binding.test.js` :: `an approved run with a criterion nobody checked has not passed` | The row's old test never tried APPROVE over an unchecked criterion |
| 193 | A judge dispatched before the freeze backs no verdict | `verdict_close.js` → `judgeDispatch` | `ledger_binding.test.js` :: `a judge dispatched before the contract was frozen cannot seal a verdict over it` | A judge launched before there was a contract judged nothing |
| 194 | The machine's policy cannot be displaced through the environment at init | `init_run.js` → `policyDisplaced` | `ledger_binding.test.js` :: `the machine's policy file cannot be displaced through the environment at init` | A variable naming a missing file started a run with no floor |
| 195 | A raise never lifts the ceiling past the org cap | `budget.js` → `orgTokenCap` | `ledger_binding.test.js` :: `a raise lifts the profile ceiling up to the org cap and never past it` | One unapproved raise took a 1,000 cap to a billion |
| 196 | A restart needs an archive first, and verify names it | `integrity.js` → `restartOf` | `ledger_binding.test.js` :: `a restart is refused until the run is archived, and verify names the restart` | `--restart` over a live run zeroed five dispatches and verify said nothing |

## The merge check and publishing

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 199 | The CI key is withheld from the commands CI reruns | `ci_check.js` → `withoutKeys` | `ci_check.test.js` :: `the CI key is withheld from the commands CI reruns, and still countersigns` | The rerun executes the pull request's own code with the job's environment |
| 200 | A tag named like the base branch does not move the trust list | `ci_check.js` → `resolveBase` | `ci_check.test.js` :: `a tag named like the base branch does not replace it as the source of trust` | Git resolves a bare name to a tag first, and tags sit outside branch protection |
| 201 | A bundle altered after signing, or for another ticket, fails the merge check itself | `ci_check.js` → `check` | `ci_check.test.js` :: `a bundle altered after signing, or attesting another ticket, is refused by the merge check itself` | Only `verifyBundle` was tested; the check's own use of its result was not |
| 202 | An attested head or base outside the branch history is refused | `ci_check.js` → `check` | `ci_check.test.js` :: `a bundle whose attested head or base is not in the branch history is refused` | A bundle for unrelated history attests nothing about this branch |
| 203 | No test command on the base, or a rerun that never finishes, is not a pass | `ci_check.js` → `runCommand` | `ci_check.test.js` :: `a base branch with no test command, or a rerun that never finishes, is not a pass` | A rerun that proved nothing must not read as one that passed |
| 204 | A failing check is countersigned as a failure, over the attestation it judged | `ci_check.js` → `countersign` | `ci_check.test.js` :: `a failing check is countersigned as a failure, over the attestation it judged` | Only a passing check had ever been countersigned in a test |
| 205 | An open run, or one whose sealed evidence changed, is not published | `publish.js` → `readinessProblems` | `publish.test.js` :: `a run still open, or one whose sealed evidence changed, is not published even though it passed` | Row 114's test covered a failed criterion and a BLOCK only |
| 206 | The issue an update goes to is a bare number | `publish.js` → `publish` | `publish.test.js` :: `the issue an update goes to is a bare number, never a URL or a flag` | `gh` reads a URL as an issue in another repo and a leading dash as a flag |
| 212 | A rerun that times out in CI is ended with its process tree | `ci_check.js` → `runCriterion` | `ci_check.test.js` :: `a base branch with no test command, or a rerun that never finishes, is not a pass` | Ending only the shell left the suite running after the check had reported |
| 213 | Asking for trust and naming no key trusts nobody | `verify_bundle.js` → `trustRequired` | `attest.test.js` :: `asking for trust and naming no key trusts nobody` | An empty trust file read as "no trust asked", so any self-signed bundle exited 0 |
| 214 | The dashboard answers only requests addressed to a loopback name | `dashboard.js` → `isLoopbackHost` | `dashboard.test.js` :: `--serve answers on loopback only and refreshes itself` | Binding to loopback stops other machines, not a web page that points its own name there |
| 215 | The worktree is the positional argument wherever `--main` sits | `worktree_deps.js` → `mainIdx` | `worktree_deps.test.js` :: `the worktree is the positional argument wherever --main sits` | With `--main` first, the main repo was taken for the worktree and reported `present` |
| 278 | A wildcard the shell would not expand is not treated as one | `guard_policy.js` → `unquotedForGlobs` | `guard_false_alarms.test.js` :: `a regex inside a quoted interpreter program is not a filename wildcard` | A JavaScript regex `[^>]*` inside a double-quoted `node -e` program, with `\"` escapes, was refused as a glob reaching .agents on a real run |
| 279 | Relative paths after a cd outside the repo name that folder | `guard_policy.js` → `statementDirs` | `guard_false_alarms.test.js` :: `relative paths after cd into a folder outside the repo do not name the repo` | `lib` after `cd` into the pub cache was taken as the repo's lib/, holding the risk area lib/ui/auth |
| 280 | Staging and committing write none of the paths they name | `guard_policy.js` → `STAGES_ONLY` | `guard_false_alarms.test.js` :: `staging and committing the slice do not write the files they name` | The playbook's own `git add -- lib/ui; git commit` was refused as writing the auth area under lib/ui |
| 281 | A path an inline program names inside a risk area is a write | `guard_policy.js` → `programLiterals` | `guard_false_alarms.test.js` :: `an interpreter program that writes into a risk area is refused` | `node -e "fs.writeFileSync('src/auth/…')"` was allowed: the whole program is one shell word the path scan never split |
| 282 | Folders are compared by their resolved location | `guard_policy.js` → `makeCanon` | `guard_false_alarms.test.js` :: `the hook tells a folder outside the repo from the run worktree` | The first draft compared spellings, so the worktree named by its Windows short name read as outside the repo and a write into its risk area was allowed |
| 283 | A directory change the guard cannot follow judges later statements as before | `guard_policy.js` → `statementDirs` | `guard_false_alarms.test.js` :: `a write hidden behind a directory change the guard cannot follow stays refused` | Following `cd -`, `popd`, `source`, a bracketed cd or `git -C` wrongly would let a write hide behind it |
| 273 | Mid-run, a stop tests only files changed since its last green pass | `stop_gate.js` → `verifyTree` | `stop_gate_incremental.test.js` :: `a stop tests only the files that changed since the last green pass` | A real run's gate re-tested the ticket's whole 75-file change at every turn end: 35 minutes, most of it on files untouched since the previous green stop |
| 274 | A red stop is never remembered as passed | `stop_gate.js` → `verifyTree` | `stop_gate_incremental.test.js` :: `a red stop records nothing, so the next stop tests the same files again` | Recording a failing file would let every later stop skip it |
| 275 | The record of what passed cannot be written by the session | `guard_policy.js` → `FROZEN_PATH_PATTERNS` | `stop_gate_incremental.test.js` :: `the record of what passed lives in the run and cannot be written by the session` | A planted "already passed" would skip real tests at every stop |
| 277 | A change outside the source files tests the whole change again | `stop_gate.js` → `everyChangedFile` | `stop_gate_incremental.test.js` :: `a change outside the source files tests the whole change again, as before` | A test reads fixtures, configs and assets the source filter does not list; the first draft skipped on a changed marker file and two existing tests caught it |
| 276 | Full mode skips only an identical tree | `stop_gate.js` → `contentHash` | `stop_gate_incremental.test.js` :: `full mode skips only a tree identical to the one that passed, and runs whole otherwise` | A whole-suite command cannot be narrowed, so any change runs all of it |
| 270 | A judge's sealed verdict settles its dispatch | `dispatches.js` → `openDispatches` | `release_a.test.js` :: `a judge that sealed its verdict leaves no dispatch open or stalled` | A real run's judge stayed in the session answering the person after sealing, and verify read the run as STALLED |
| 271 | `cost` reads the run's worktree when none is named | `run_core.js` → `runWorktree` | `release_a.test.js` :: `cost reads the run worktree when none is named` | Called without --worktree it read the main checkout and reported an empty diff for a 75-file change |
| 272 | A (token) criterion gets a failing-first receipt | `integrity.js` → `RED_KINDS` | `release_a.test.js` :: `a (token) criterion gets a failing-first receipt like a (test) one` | A real run's token checks were proven failing by hand, outside the record, so the record showed no test-first for them |
| 267 | A papercut missing what the owner needs is named, not dropped | `papercuts.js` → `parse` | `papercuts.test.js` :: `a run lists its papercuts, and names one missing a field the owner needs` | Every harness bug found this month was dug out of session logs by hand; a report without its fix or its symptom is noise |
| 268 | Papercuts are gathered from every run, closed ones too | `papercuts.js` → `readRepo` | `papercuts.test.js` :: `the repo listing gathers papercuts from every run, closed and archived ones too` | Friction is read after the run ends, by whoever maintains the harness |
| 269 | A session may write papercuts.md mid-run | `guard_policy.js` → `pathVerdict` | `papercuts.test.js` :: `a session may write papercuts.md mid-run with the edit tools` | A frozen papercut file would silence the report of the guard itself |
| 266 | With `worktrees: "run"` the stop gate verifies the running ticket's worktree and no other | `stop_gate.js` → `treesToCheck` | `stop_gate.test.js` :: `worktrees: "run" verifies the running ticket's worktree and no other` | Under "all", a repo with nine worktrees had about 1,400 changed files tested at each stop of a real run: 72 stops, 35 minutes, up to 6 minutes each before anything was built |
| 262 | A follow-up builds only on a closed first run with an intact record | `init_run.js` → `followUpProblem` | `follow_up.test.js` :: `a follow-up starts only from a first run that is closed and intact` | After a real run closed, the changes asked for were made by hand, so nothing checked them and every pass read as left behind |
| 263 | A follow-up sits on the first run's branch tip | `init_run.js` → `followUpProblem` | `follow_up.test.js` :: `a follow-up sits on the first run branch tip` | From anywhere else its checks would not prove the branch that ships |
| 264 | A follow-up re-checks every command check of the first run | `validate_done.js` → `followUp` | `follow_up.test.js` :: `a follow-up done-list must carry every command check of the first run` | A follow-up could pass on its own criteria while breaking what the first run proved |
| 265 | Only command checks carry forward | `init_run.js` → `carriedCriteria` | `follow_up.test.js` :: `a follow-up records the command checks it carries forward from the first run` | A person's look or an observed check cannot be re-run by the ledger at the new tip |
| 258 | Another session's agent is recorded, not counted | `dispatch_guard.js` → `isForeignSession` | `foreign_dispatch.test.js` :: `an agent of a session that never touched the run is recorded, not counted` | A real run lost four of its seven dispatch slots to a Flutter research session in the same repo, each later recorded as died |
| 259 | With no readable log, every dispatch counts | `dispatch_guard.js` → `sessionTouchedRun` | `foreign_dispatch.test.js` :: `with no log to read, every dispatch counts, so hiding the log buys nothing` | Setting a session aside on anything less than its own log would let a hidden log buy dispatches |
| 260 | Only a command the session ran ties it to the run | `dispatch_guard.js` → `sessionTouchedRun` | `foreign_dispatch.test.js` :: `an agent of a session that never touched the run is recorded, not counted` | The hooks' own notes name `ledger.js archive <runDir>` in every session's log; matching text read a research session as the run's |
| 261 | A foreign session never becomes one of the run's sessions | `budget.js` → `sessionStats` | `foreign_dispatch.test.js` :: `another session is not refused by the run budget it does not spend` | Sealed among the run's sessions, its next dispatch would count and its log would be charged to the run's cost |
| 257 | Code written is counted per writer, each edit once | `transcript_cost.js` → `linesOf` | `transcript_cost.test.js` :: `lines of code written are counted for the main session and its agents apart, each edit once` | Stage 7 says to dispatch feature-sized slices; in three real runs the main session wrote 1,427–3,721 lines itself and agents none, and nothing showed it |
| 255 | A run does not start in a session already carrying earlier work | `start_context.js` → `startVerdict` | `start_context.test.js` :: `a run does not start in a session already carrying earlier work` | A real run started at 378,000 tokens of context and re-sent it on every one of its calls |
| 256 | A missing or unreadable session log never stops a run | `start_context.js` → `currentContext` | `start_context.test.js` :: `a missing or unreadable session log never stops a run` | A cost check that wedged a run on a log it could not read would trade a run for tokens |
| 251 | A run's cost is read from the session logs, each model call once | `transcript_cost.js` → `tally` | `transcript_cost.test.js` :: `each model call in the window is counted once, the main session apart from its agents` | One reply is logged as one line per content block; summing lines tripled a real run's figure, and the typed dispatch figures were 740 times under |
| 252 | Only the run's own sessions and window are costed | `budget.js` → `sessionLogs` | `transcript_cost.test.js` :: `ledger cost reports the run sessions from their logs, inside the run window` | A long-lived session's earlier tickets would be charged to this run |
| 253 | A session id is never a path | `transcript_cost.js` → `SESSION_ID` | `transcript_cost.test.js` :: `a session id that is not an id never becomes a path` | Session ids reach the chain from hook input |
| 249 | A stacked run starts only from the tip of the branch it names | `init_run.js` → `stackProblem` | `ledger.test.js` :: `a run stacked on another branch starts only from that branch tip, and records it` | `--off-base` takes any reason, so a stacked run recorded why it moved but not what it sat on |
| 250 | A stacked run's pull request goes into the branch it was built on | `handoff.js` → `stackOf` | `handoff.test.js` :: `a run stacked on another branch opens its pull request into that branch` | Into the base branch, the diff carries the unmerged ticket below it, and the reviewer judges two tickets as one |
| 247 | A pass by command counts only while the ticket branch's tip holds the files it ran on | `run_core.js` → `shippedTree` | `ledger_commit_binding.test.js` :: `a commit after the pass leaves the pass behind until the check runs again` | A fix committed after the checks shipped under passes that described the tree before it |
| 254 | A new file staged before a check is part of what it ran on | `criterion_runner.js` → `contentOf` | `ledger_commit_binding.test.js` :: `a new file staged before the check is part of what the check ran on` | Reading the scratch index from HEAD alone left staged new files out, so committing exactly what was checked read as a moved tip |
| 248 | A pass is identified by the files, not the commit | `criterion_runner.js` → `contentOf` | `ledger_commit_binding.test.js` :: `commits that leave the files as checked keep the pass` | A commit sha changes on a squash or an empty commit, so every handed-off branch would read as unchecked; the scratch index keeps the worktree's own unstaged (`a check leaves the index of the worktree it ran in alone`) |
| 246 | A `run:` line is a command or a runner, never one after the other | `validate_done.js` → `MIXED_RUNNER` | `validate_done.test.js` :: `a run: line that is a command and then a runner fails` | A frozen `flutter build … then playwright:<id>` could pass only by command and no shell could run it, so a real run closed INCOMPLETE on a check done by hand |
| 245 | The worktree alone is a complete call | `worktree_deps.js` → `worktreeArg` | `worktree_deps.test.js` :: `the worktree alone is enough, with the main repo taken from the profile` | Stage 0 gives the one-argument form; with no `--main` the first argument was skipped as its value and the script exited 1 |

## Setup that fails soft

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 216 | The validator reads the run's own repo's profile | `validate_done.js` → `resolveConfig` | `validate_done.test.js` :: `the real-command rule holds when the validator is run from another directory` | From a directory with no profile the real-command rule was skipped |
| 217 | A profile with a byte-order mark is read, by the scripts and the hooks | `load_config.js` → `resolve` | `ledger_binding.test.js` :: `a profile saved with a byte-order mark governs the run like any other` | It parsed as nothing: defaults at preflight, an empty profile sealed at init |
| 218 | A ticket name is safe as a branch and in a pasted command | `init_run.js` → `TICKET_NAME` | `ledger_binding.test.js` :: `init refuses a ticket name that is not safe as a branch and in a pasted command` | The name reaches `git` and the handoff's printed commands unquoted |
| 221 | A run whose dispatch record cannot be read blocks the stop | `stop_gate.js` → `openDispatchFailures` | `stop_gate.test.js` :: `a run whose dispatch record cannot be read blocks the "done" claim` | An unreadable record is unaccounted work, not an empty one |
| 222 | The stop gate's valve opens only for a session it is already holding, on a validated, capped count | `stop_gate.js` → `readState` | `stop_gate.test.js` :: `escape-valve state from another session does not carry over` | A seeded count would bank releases for later |
| 223 | A red run proves tests-first for its own criterion only | `integrity.js` → `testFirstOf` | `ledger_red.test.js` :: `a red run proves tests-first for its own criterion and no other` | One failing test would otherwise prove every criterion |
| 224 | A red run that never finishes, or a criterion with nothing to run, seals nothing | `checks.js` → `cmdRed` | `ledger_red.test.js` :: `a red run that never finishes, or a test criterion with nothing to run, seals nothing` | A timeout is not a failure the test showed |
| 225 | A properly signed bundle whose parts disagree is invalid | `verify_bundle.js` → `verifyBundle` | `attest.test.js` :: `a properly signed bundle whose parts disagree is invalid, each for its own reason` | The signature check hid whether the consistency checks worked |
| 226 | The org policy cuts a repo's publish list to its own | `policy.js` → `applyPolicy` | `policy.test.js` :: `the org policy cuts what a repo may publish down to its own list` | Consent already limits an act, which hid a cut that did nothing |
| 227 | A dispatch is stalled by time since its last sign of life | `dispatches.js` → `openDispatches` | `ledger_binding.test.js` :: `a dispatch is stalled by time since its last sign of life, not since its launch` | Row 107's test used a dispatch just launched, which passes either way |
| 228 | The implement gate seals something, and edited mirror caps are reported | `integrity.js` → `STAGE_PROOF` | `ledger_binding.test.js` :: `the implement gate seals something, and edited mirror caps are reported` | Both could be removed with the suite green |
| 229 | The Windows shell fallback never carries a character cmd.exe interprets | `hook_lib.js` → `WIN_SHELL_UNSAFE` | `hook_lib.test.js` :: `a command that does not exist reports an error and runs nothing through a shell` | Substituted arguments can be tool input; the fallback had no test |
| 230 | The countersignature is not written through a path the pull request planted | `ci_check.js` → `outRefused` | `ci_check.test.js` :: `the countersignature is never written through a link or a directory the pull request put there` | A committed symlink under the output name overwrote its target as the CI user |
| 231 | The signing directory is refused to Edit and Write with no run active | `guard_policy.js` → `FROZEN_PATH_PATTERNS` | `guard_bypass.test.js` :: `the signing directory is refused to Edit and Write with no run active` | The key outlives every run |
| 220 | A sealed file is the same file by its real path, however the run dir was spelled | `run_core.js` → `realOrResolved` | `ledger_binding.test.js` :: `a gate accepts its artifact when the run dir is reached through a link` | On macOS the temp dir is a symlink: a gate refused its own artifact because the working directory reported the real path |
| 219 | An addition is one criterion on one line | `ledger.js` → `cmdAddition` | `ledger_binding.test.js` :: `an addition is one criterion on one line` | A second line rode into the additions file unchecked |

## Write guard: each route by its own rule

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 207 | A write inside a command substitution is refused behind any read-only verb | `guard_policy.js` → `isReadOnly` | `guard_bypass.test.js` :: `a write hidden in a command substitution is refused behind any read-only verb` | The corpus covered `$()` only behind a harness call |
| 208 | Only node runs a harness script as a sanctioned call | `guard_policy.js` → `isSanctioned` | `guard_bypass.test.js` :: `only node may run a harness script as a sanctioned call` | Row 119's test never tried another verb |
| 209 | The trust list, the settings and the enforcement sources are each refused to shell writes mid-run | `guard_policy.js` → `PROTECTED_REFS` | `guard_bypass.test.js` :: `the control plane is refused to shell writes mid-run, each file by its own rule` | Each entry could be deleted with the suite still green |
| 210 | The fallback chain directory is frozen | `guard_policy.js` → `PROTECTED_REFS` | `guard_bypass.test.js` :: `the fallback chain directory is frozen like the one under .git` | Outside git the chain lives there |
| 242 | Every script the playbook tells the model to run is allowed while a run is open | `guard_policy.js` → `TOOL_SCRIPTS` | `guard_bypass.test.js` :: `every script the playbook tells the model to run is allowed while a run is open` | The plugin's own path is control plane mid-run; the first bench run had `run_in.js` refused and ran the suite another way |
| 243 | `run_in.js` is allowed exactly what its command would be allowed on its own | `guard_policy.js` → `runInCall` | `guard_bypass.test.js` :: `run_in is allowed exactly what its command would be allowed on its own` | A sanctioned wrapper that runs any command would be the way around every other rule |
| 244 | A tool script handed a protected path is not sanctioned | `guard_policy.js` → `isSanctioned` | `guard_bypass.test.js` :: `a tool script is not sanctioned when it is handed a protected path` | memory.js and dashboard.js write to a path they are given |
| 211 | stash -u, an MR, a moded reset and a worktree removal are refused by name | `guard_policy.js` → `DESTRUCTIVE_REPO` | `guard_bypass.test.js` :: `stash -u, an MR, a moded reset and a worktree removal are each refused mid-run by name` | Each entry could be deleted with the suite still green |

## Broke nothing else

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 284 | A run passes only when the whole suite at the tip is clean against the base | `regression.js` → `regressionOf` | `whole_suite.test.js` :: `a change that breaks a test the ticket never named does not pass, though every criterion does` | The criteria run only the tests a ticket names, so a break anywhere else passes every one of them |
| 285 | A suite record counts only while it ran on the files at the branch tip | `regression.js` → `regressionOf` | `whole_suite.test.js` :: `a suite run on files the tip has moved past counts for nothing` | A fix committed after the suite ran can break what it showed clean |
| 286 | The verify gate refuses a run with no suite record at the tip | `ledger.js` → `cmdGate` | `whole_suite.test.js` :: `with no suite run at the tip the run does not pass, and the verify gate refuses` | Running the whole suite was an instruction in a stage file, which a run can skip |
| 287 | A baseline is taken only on the untouched base | `checks.js` → `cmdBaseline` | `whole_suite.test.js` :: `a baseline is refused once the checkout has moved off the base or holds changes` | A baseline sealed after work began counts that work's findings as the repo's own |
| 288 | Only analyzer findings the base lacked fail the run, wherever the old ones moved | `regression.js` → `newIssues` | `whole_suite.test.js` :: `an analyzer finding the base already had passes, even when the code above it moved` | A gate that fires on findings the change did not add is one people turn off |
| 289 | An analyzer finding the change added is listed and fails the run | `regression.js` → `analyzeStatus` | `whole_suite.test.js` :: `an analyzer finding the change added is listed, and fails the run` | New warnings are the measurable part of messy code |
| 290 | A suite already red on the base fails completeness but is not sent to the failure loop | `next.js` → `decide` | `whole_suite.test.js` :: `a suite already red on the base does not pass, and does not send the run to fix it` | The repo's red test is not the run's to fix, nor the run's to hide |
| 291 | A run initialised before the rule is judged as it was | `integrity.js` → `regressionFor` | `whole_suite.test.js` :: `a run whose init carries no whole-suite marker is not held to it` | Re-verifying an old closed run must not flip its verdict |
| 292 | Each language's own debugger and print leftovers block a done claim | `hygiene.js` → `DEBUG_ARTEFACTS_BY_LANGUAGE` | `hygiene.test.js` :: `a Dart print is a leftover; debugPrint, a logger and a method named print are not` | Only JavaScript's were caught, and Dart's print passes every test |
| 293 | A focused or unconditionally skipped test added to a test file blocks | `hygiene.js` → `TEST_SWITCHES` | `hygiene.test.js` :: `a focused or unconditionally skipped test in a test file is reported` | A focused test makes the runner skip the rest and still exit green |
| 294 | A merge conflict marker on an added line blocks | `hygiene.js` → `CONFLICT_MARKER` | `hygiene.test.js` :: `a merge conflict marker is reported; a heading underline or a long arrow is not` | A half-done merge can still compile in some languages and pass |
| 295 | The org policy can keep the whole-suite check on against a profile opting out | `policy.js` → `applyPolicy` | `policy.test.js` :: `the org policy keeps the whole-suite check on, and a profile cannot turn it off` | A repo whose suite is red would otherwise switch the check off to get COMPLETE |

## Profile approval

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 296 | A profile runs no command until the person approves it on this machine | `trust.js` → `trustOf` | `trust.test.js` :: `a profile runs no command until the person approves it, and runs once approved` | Hooks run the profile with no prompt, so opening a cloned repo ran whatever it named |
| 297 | A changed profile needs approving again | `trust.js` → `profileHash` | `trust.test.js` :: `an edited profile runs nothing until it is approved again` | An approval of the commands you read must not cover the ones a pull brought in |
| 298 | An approval covers one repo only | `trust.js` → `repoKey` | `trust.test.js` :: `an approval for one repo does not cover another with the same profile` | A copied profile in a hostile repo would ride on the approval of a trusted one |
| 299 | A repo cannot approve itself with a file it ships | `trust.js` → `trustOf` | `trust.test.js` :: `a repo cannot approve itself with a store it ships` | A repo's own settings can set HOME, which would make the approvals file one of its files |
| 300 | A run does not start on an unapproved profile | `run_core.js` → `requireTrusted` | `trust.test.js` :: `ledger init refuses an unapproved profile and says how to approve it` | Every later stage runs the profile's commands |
| 301 | Mid-run, the stop gate fails a "done" claim it may not verify, and runs nothing | `stop_gate.js` → `main` | `trust.test.js` :: `mid-run, the stop gate refuses an unapproved profile and runs none of its commands` | Skipping the suite and passing would certify an unverified run |
| 302 | Mid-run, the ledger's own checks run nothing for an unapproved profile | `run_core.js` → `requireTrusted` | `trust.test.js` :: `mid-run, ledger baseline, suite, red and check run nothing for an unapproved profile` | The ledger runs the same commands the hooks do |
| 303 | The after-edit hook runs no command for an unapproved profile | `post_edit.js` → `main` | `trust.test.js` :: `a profile runs no command until the person approves it, and runs once approved` | It runs on every edit, run or no run |
| 304 | Stage 0 and the health check name an unapproved profile and the approve command | `load_config.js` → `resolve` | `trust.test.js` :: `the profile read at Stage 0 and the health check report an unapproved profile` | A refusal at `ledger init` with no warning before it costs the person a restart |
| 305 | A judge is refused while the run's status cannot be read | `dispatch_guard.js` → `main` | `dispatch_guard.test.js` :: `a judge is refused when the run status cannot be read; another agent is not` | The QA cap is read from the status alone, so a slow status read let a fourth judge through after three BLOCKs |
| 306 | A record dated before the one ahead of it is reported | `chain.js` → `verifyOnce` | `chain.test.js` :: `a record dated before the one ahead of it is reported, a clock correction is not` | Seals and links prove order of writing, not the time each record claims |
| 307 | A clearance opens its area only in its own run's worktree | `guard_policy.js` → `clearedIn` | `freeze_guard.test.js` :: `a clearance opens its area in its own run's worktree only` | With two runs in flight, the guard took the union of their clearances, so one run's clearance opened the area in the other's worktree |
| 308 | A judge's task text is sealed with its dispatch and carried by its verdict | `ledger.js` → `sealJudgePrompt` | `judge_prompt.test.js` :: `the judge's task text is sealed with its dispatch, and the verdict carries its hash` | A verdict said what the judge concluded but nothing said what it was asked, so a slanted brief left no trace |
| 309 | A verdict whose judge had no sealed task text is reported | `integrity.js` → `judgePromptProblems` | `judge_prompt.test.js` :: `a verdict whose judge was dispatched with no sealed task text is reported` | A dispatch recorded by hand would otherwise back a verdict with no brief on the record |
| 310 | A saved task text changed after the dispatch is reported | `integrity.js` → `judgePromptProblems` | `judge_prompt.test.js` :: `a saved task text edited after the dispatch is reported as tampered` | The saved text sits outside the chain, so only its sealed hash shows it is the one the judge was handed |
| 311 | A run started before the rule is judged as it was | `integrity.js` → `judgePromptProblems` | `judge_prompt.test.js` :: `a run started before the rule is not held to it` | Re-verifying an old closed run must not flip its verdict |
| 312 | A person can allow one more judge past the BLOCK cap, and the cap returns after it | `dispatch_guard.js` → `budgetRefusal` | `dispatch_guard.test.js` :: `a person can allow one more judge past the cap, and a later BLOCK caps it again` | A real run ended INCOMPLETE with every BLOCK finding fixed, because nothing let the person ask for the fixes to be judged |
| 313 | The profile's own check commands may name a folder above a risk area | `guard_policy.js` → `isProfileCheck` | `guard_false_alarms.test.js` :: `the profile's check commands may name a folder above a risk area; a fix flag or a redirect may not` | `dart analyze lib/` piped into grep was refused mid-run as a write to lib/ui/auth |
| 314 | The hook hands the profile's check commands to the guard while a run is active | `freeze_guard.js` → `main` | `freeze_guard.test.js` :: `the hook lets the profile's analyzer name a folder above a risk area mid-run` | The policy rule does nothing unless the hook supplies the commands |

## Findings bound to the change

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 315 | A judge's findings are sealed with its verdict, each with where it points and whether the change introduced it | `findings.js` → `judgeFindings` | `findings.test.js` :: `a BLOCK on a line the change touched is sealed with its origin` | The findings lived only in the judge's last message, so nothing on the record said what a BLOCK was for |
| 316 | A BLOCK on code the change did not touch is refused | `findings.js` → `originOf` | `findings.test.js` :: `a BLOCK on code the change never touched is refused, naming the lines that did change` | A review that blocks on old bugs finds one more each round and never converges |
| 317 | A BLOCK on a criterion or the run's contract needs no changed line | `findings.js` → `inRunDir` | `findings.test.js` :: `a BLOCK on a criterion or on the run contract needs no changed line` | A missing test or a weakened contract has no line in the diff |
| 318 | A verdict and its findings agree | `findings.js` → `judgeFindings` | `findings.test.js` :: `the verdict and its findings have to agree` | A BLOCK with nothing to fix, or an APPROVE over a BLOCK finding, sends the loop the wrong way |
| 319 | A code-anchored BLOCK is refused when the change cannot be diffed | `findings.js` → `judgeFindings` | `findings.test.js` :: `a code-anchored BLOCK is refused when the run has no worktree to compare` | Without the diff an old bug and a new one look the same |
| 320 | The verdict command takes and seals the findings | `verdict_close.js` → `cmdVerdict` | `findings.test.js` :: `a BLOCK on a line the change touched is sealed with its origin` | The rule does nothing unless the seal carries it |
| 321 | A finding is read from the last verdict in `ledger.js status` | `budget.js` → `counters` | `findings.test.js` :: `a BLOCK on a line the change touched is sealed with its origin` | The report and the fix round take the findings from the record, not from the judge's message |

## Decisions the build made

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 322 | A decision is one line naming a criterion or `none`, the choice and the reason | `decisions.js` → `parseDecision` | `decisions.test.js` :: `a decision is one line naming what it is about, the choice, and why` | A choice with no reason or no subject cannot be judged |
| 323 | Each decision is appended and sealed; a hand-edited file is refused and reported | `decisions.js` → `cmdDecision` | `decisions.test.js` :: `the decision command appends, seals each line, and refuses a hand-edited file` | A choice dropped from the list after the fact would leave no mark |
| 324 | A decisions file no decision record sealed is reported | `decisions.js` → `decisionProblems` | `decisions.test.js` :: `a decisions file written around the ledger is refused and reported` | A list written by hand is the orchestrator's word, not the record |
| 325 | The verify gate is refused until a decision is recorded | `ledger.js` → `cmdGate` | `decisions.test.js` :: `the verify gate is refused until a decision is recorded` | A summary that says all went well hides the defaults, scope cuts and readings the build chose |
| 326 | A verdict must seal the decisions it judged, and a decision appended after it is not tampering | `verdict_close.js` → `cmdVerdict` | `decisions.test.js` :: `a verdict must seal the decisions it judged, and a later decision is not tampering` | A judge that never read the decisions cannot have approved them |
| 327 | A decision after the judge passed the run is refused, and one recorded around that is reported | `decisions.js` → `unjudged` | `decisions.test.js` :: `a decision after the judge passed the run is refused, and one recorded around that is reported` | A choice added after the approval is one no judge read, and the sealed revision would otherwise account for it silently |
| 328 | A BLOCK on a changed file needs a line, and a path through the run dir that lands in code is code | `findings.js` → `judgeFindings` | `findings.test.js` :: `a BLOCK naming a changed file but no line, or reaching untouched code through the run dir, is refused` | A file-level anchor or a path trick would carry an old bug through as introduced or as contract |
| 329 | The diff is read right for spaces in a path, a pure deletion, and added or removed lines that look like headers | `findings.js` → `changedLines` | `findings.test.js` :: `the diff is read right for spaces in a path, a pure deletion, and an added line starting "++"` | A misread diff refuses a legitimate BLOCK as pre-existing |

## Quoted arguments to a harness call

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 330 | `$(...)` and backticks inside double quotes refuse a sanctioned call | `guard_policy.js` → `maskQuoted` | `guard_policy.test.js` :: `$(...) and backticks inside double quotes cannot ride the sanctioned-writer exemption` | Bash and PowerShell run them inside double quotes, so a quoted substitution rode a ledger call |
| 331 | Punctuation inside a quoted argument does not refuse a sanctioned call | `guard_policy.js` → `maskQuoted` | `guard_policy.test.js` :: `punctuation inside a quoted argument does not refuse a sanctioned call` | A quoted argument naming a file called ledger.js kept its ; as an operator, and a judge lost three of four findings to it |
| 332 | A run-dir file named without its folder is the contract | `findings.js` → `inRunDir` | `findings.test.js` :: `a run-dir file named without its folder is the contract, a repo file of no such name is not` | A judge anchored a finding on "assumptions.md"; as a BLOCK it would have been refused as pre-existing code |
| 333 | A person's answer after the passing verdict is recorded as theirs and is not reported as unjudged | `decisions.js` → `cmdDecision` | `decisions.test.js` :: `a person's answer after the passing verdict is recorded as theirs, and is not an unjudged decision` | A person confirmed a judge's open comment after the approval and the ledger refused to record it |
| 334 | A command refusal quotes the refused command on one line | `freeze_guard.js` → `quoteForReport` | `freeze_guard.test.js` :: `the denial quotes the refused command on one line, cut short when long` | A judge's refused probe reached the papercuts with no command to reproduce it from |

## When the person commits

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 335 | With `commits: false` a check on uncommitted work counts, new files included, and the run can pass | `run_core.js` → `shippedTree` | `no_commit.test.js` :: `with commits off, checks on uncommitted work count, new files included, and the run passes` | A team that forbids the agent to commit got INCOMPLETE on every run, however green |
| 336 | With `commits: false` a file changed or added after the checks makes them stale | `criterion_runner.js` → `contentOf` | `no_commit.test.js` :: `with commits off, a file changed or added after the checks makes them stale` | Without counting new files, an untracked file written after the checks would ship unchecked |
| 337 | With commits on, uncommitted work still does not count | `run_core.js` → `commitsOff` | `no_commit.test.js` :: `with commits on, the default, uncommitted work still does not count` | The default must stay bound to what a merge of the branch would ship |
| 338 | `ledger.js patch` writes the whole change against the base without staging anything | `checks.js` → `cmdPatch` | `no_commit.test.js` :: `ledger patch writes the whole change against the base, new and deleted files included, without staging` | The person who commits needs the exact change the checks saw |
| 339 | `commits` must be true or false | `load_config.js` → `resolve` | `no_commit.test.js` :: `commits must be true or false, and anything else falls back to committing with a warning` | A typo must not switch off commit binding |

## One run of the whole suite

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 340 | A criterion that is the profile's suite or analyzer takes the suite run on the same files and runs nothing again | `checks.js` → `suiteRunFor` | `suite_reuse.test.js` :: `a criterion that is the whole suite takes the suite run on the same files, and runs nothing again` | A Flutter run ran its whole suite twice, and the machine stopped it twice for memory |
| 341 | After a change to the files, such a criterion runs its own command | `checks.js` → `suiteRunFor` | `suite_reuse.test.js` :: `after a change to the files, the criterion runs its command itself` | A pass from older files would vouch for the new ones |
| 342 | A red suite run decides the criterion as a failure | `checks.js` → `commandResult` | `suite_reuse.test.js` :: `a red suite run decides the criterion as a failure, so a claimed pass is refused` | Reuse must not turn a red suite into a pass |

## A long session hands off

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 343 | Past its limit the run's main session may not edit or run commands, and is told to ask the person whether to hand off or keep going | `freeze_guard.js` → `main` | `run_context.test.js` :: `past maxRunContext the main session may not edit, run commands or dispatch, and is told to ask the person` | CON-1454 ran 251 calls at 365,000 tokens each in one session, 92 million in all |
| 344 | Past maxRunContext the run's main session may not dispatch, and the refused dispatch is not counted | `dispatch_guard.js` → `main` | `run_context.test.js` :: `past maxRunContext the main session may not edit, run commands or dispatch, and is told to ask the person` | A dispatch from a full session sends its brief from the most expensive context |
| 345 | The limit is read from the main session's last call, never a subagent's, and an unreadable log refuses nothing | `start_context.js` → `runContextVerdict` | `run_context.test.js` :: `under the limit, in a subagent, with no run, or with the check off, nothing is refused` | A subagent's context is its own, and a cost check must not wedge a session |
| 346 | Past the limit, harness calls still run, so the run can be handed off | `freeze_guard.js` → `main` | `run_context.test.js` :: `past the limit, the harness commands that hand the run off still run` | A refusal that also refused the hand-off would strand the run |
| 347 | `ledger.js pause` writes where the run stands, its decisions, the last findings and the note, and seals the file | `ledger.js` → `cmdPause` | `run_context.test.js` :: `ledger pause writes where the run stands and what is in flight, and seals it` | The next session starts from this file instead of the old history |
| 348 | maxRunContext must be a whole number of zero or more | `load_config.js` → `resolve` | `run_context.test.js` :: `maxRunContext must be a whole number of zero or more` | A typo must not switch the limit off |
| 349 | `ledger.js keep-context` refuses without the person's answer, and seals it | `run_context.js` → `cmdKeepContext` | `run_context.test.js` :: `keep-context with the person's reason raises the run's limit one step, and they are asked again past it` | Keeping the context is the person's choice, and the record says who chose it |
| 350 | Each sealed keep-context raises the run's limit by one step, and past the raised limit the person is asked again | `run_context.js` → `runLimit` | `run_context.test.js` :: `keep-context with the person's reason raises the run's limit one step, and they are asked again past it` | A hard stop with no way to keep going made every side task wait on a hand-off |
| 351 | From 80% of the limit the session is told once that a hand-off is coming | `start_context.js` → `runContextWarning` | `run_context.test.js` :: `near the limit the session is told once that a hand-off is coming` | A stop with no warning lands in the middle of a task; a warning on every call would cost what the limit saves |
| 352 | Past the limit Claude Code's read-only helpers (web-fetch, Explore) still dispatch, and are counted | `dispatch_guard.js` → `isBuiltInHelper` | `run_context.test.js` :: `past the limit a read-only built-in helper still dispatches, and is counted` | A page fetch in a full session was refused, and that session had no other way to read the web |
| 353 | A project or user agent defined under a helper's name takes the check | `dispatch_guard.js` → `definesAgent` | `run_context.test.js` :: `past the limit an agent of the project or the user named like a helper is refused` | The exemption matches a name, and an agent of that name can carry any tools |

## A small ticket takes the quick path

| # | Invariant | Enforced by | Killed by | Why it exists |
|---|---|---|---|---|
| 354 | A run sealed as quick may change only `quick.maxFiles` files, checked at the verify gate and at close | `quick_bounds.js` → `boundsProblem` | `quick_bounds.test.js` :: `a quick run past the file bound is refused at the verify gate and at close` | "Small" was four conditions in prose; a large change could skip survey and approach by being called small |
| 355 | A quick run may change only `quick.maxLines` lines | `quick_bounds.js` → `boundsProblem` | `quick_bounds.test.js` :: `a quick run past the line bound is refused` | One file can hold a large change |
| 356 | A quick run may not change a risk path, cleared or not | `quick_bounds.js` → `boundsProblem` | `quick_bounds.test.js` :: `a quick run that touches a risk path is refused even when cleared` | A risk-area change gets the full path's survey and approach, whoever cleared it |
| 357 | A quick run may not change the lockfile | `quick_bounds.js` → `boundsProblem` | `quick_bounds.test.js` :: `a quick run that changes the lockfile is refused` | A dependency change is never a one-module change |
| 358 | The bounds count new files nobody has added, and a binary file as one file | `quick_bounds.js` → `changeOf` | `quick_bounds.test.js` :: `new untracked files count, and a binary file counts as one file and no lines` | With `commits: false` the whole change is untracked or unstaged |
| 359 | A quick run whose change cannot be measured is refused | `quick_bounds.js` → `boundsProblem` | `quick_bounds.test.js` :: `a quick run whose worktree cannot be found is refused` | A bound that passes when it cannot look is no bound |
| 360 | An escalated run has no bound, and may not close on a verdict from before it was escalated | `quick_bounds.js` → `escalatedAfterVerdict` | `quick_bounds.test.js` :: `after escalate the bounds no longer apply, and close refuses until a judge rules again` | The judge of a quick run read it as a small change |
| 361 | A run that was never sealed as quick is held to no bound, and cannot be escalated | `quick_bounds.js` → `isQuick` | `quick_bounds.test.js` :: `a run that is not quick is held to no bound` | The full path must not change |
| 362 | A run is declared quick before its contract freezes | `quick_bounds.js` → `cmdQuick` | `quick_bounds.test.js` :: `quick cannot be declared after the freeze, and verify says whether a run is quick` | Declared afterwards, it would excuse stages already missing |
| 363 | A quick record needs a reason, and a run is sealed as quick once | `quick_bounds.js` → `cmdQuick` | `quick_bounds.test.js` :: `a quick record with no reason is refused, and a run is sealed as quick once` | The reason is what a reviewer reads to judge the call |
| 364 | `quick.maxFiles` and `quick.maxLines` are whole numbers of one or more, and `quick: false` stays false | `load_config.js` → `resolve` | `quick_bounds.test.js` :: `quick.maxFiles and quick.maxLines must be whole numbers of one or more` | A typo must not remove the bound |
| 365 | The write guard passes `quick.js` and `report.js` as harness calls while a run is open, and nothing chained after them | `guard_policy.js` → `isSanctioned` | `quick_guards.test.js` :: `the write guard lets quick.js and report.js run while a run is open, and nothing chained after them` | A quick run names its run dir in every step, which the guard refuses from any other program |
| 366 | A session that called `quick.js` for the run is working that run, so its agents are counted | `dispatch_guard.js` → `sessionTouchedRun` | `quick_guards.test.js` :: `a session that only called quick.js has its judge counted against the run` | A quick session never calls `ledger.js` itself; its judge would be recorded as another session's |
| 367 | The start-context limit holds `quick.js begin` as it holds the `init` call | `start_context.js` → `startVerdict` | `quick_guards.test.js` :: `a session over the start limit may not begin a quick run, and may with the person's reason` | `begin` runs `init` as a child process, where no hook sees it |
| 368 | `quick.js` runs only the steps it names; any other word prints the usage and records nothing | `quick.js` → `main` | `quick_guards.test.js` :: `quick.js with no step it knows prints its usage, exits 1 and records nothing` | The write guard passes `quick.js` by name, so it must not become a second way to reach every ledger command |
