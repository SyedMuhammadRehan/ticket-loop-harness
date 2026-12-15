# The walkthrough — before the report

Read when `ledger.js next` names this file: the person asked for a walkthrough at the start
(`ledger.js explain`, or the profile's `explain.default` when nobody answered), a judge has passed
the change, and the report cannot be gated until the walkthrough is. `ledger.js next` names the
form owed; a quick run owes at most the short one.

1. Dispatch ONE general-purpose subagent with `prompts/explainer.md`, label
   `explain: walkthrough [<model>]` (`models.explainer`). Fill `{TICKET}`, `{RUN_DIR}`,
   `{SCRIPTS_DIR}` (`<SKILL_DIR>/scripts`), `{WORKTREE_PATH}` (`<wt>`), all absolute, `{BASE_SHA}`
   (`baseSha` in `ledger.js status`), `{STACK}` (the profile's), `{FORM}` (full or short, as
   `ledger.js next` named it), `{MAX_EXCERPT_LINES}` (`explain.maxExcerptLines`, default 60) and
   `{OUTPUT_PATH}`: `<runDir>/walkthrough.md`, or `explain.path` under `<wt>` with `<TICKET>`
   filled in. Paste no file contents; the subagent reads what it needs. Record its outcome as for
   any dispatch. A small change may be written inline instead, under the same rules.
2. `node <SKILL_DIR>/scripts/walkthrough.js check <runDir>` must exit 0. Each problem names the
   line and what to change. `walkthrough.js fill <runDir>` pastes the real lines under every
   `File: <path>:<a>-<b>` marker; never type code into an excerpt by hand.
3. `node <SKILL_DIR>/scripts/ledger.js gate <runDir> explain`. The gate runs the check again and
   seals the walkthrough's hash, every excerpted file's and the tree of the run's files. An edit to
   any of them, or a later verdict, makes the report gate and `close` refuse until it is gated again.
4. Go on to Stage 11, or `quick.js finish` on a quick run. The report links the walkthrough.
