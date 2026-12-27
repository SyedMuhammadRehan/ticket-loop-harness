# Stage 9 — ADVERSARIAL QA

1. `node <SKILL_DIR>/scripts/ledger.js brief <runDir> --worktree <wt>` seals the review scope
   (FOCUSED, FULL, or DELTA after a verdict when the fix stayed inside the files that judge read)
   and why, writes the judge's brief from `prompts/qa_agent.md` and the run's records (the diff, or
   the commands to read it past `dispatchPolicy.promptBudgetChars`; the check results; the reading
   scope; files changed outside every declared slice) to `<runDir>/judge/<hash>.md`, and prints
   `subagent_type`, `description` and `prompt`.
2. Dispatch one judge with exactly those three: **`subagent_type: ticket-loop-qa`** (no Write or
   Edit; a verdict binds to no other type). Do not paste, retype or edit the brief: the prompt names
   it, and the dispatch hook seals its text and refuses one changed since it was written.
3. The judge seals its own verdict, with its ruling on each out-of-scope line of the contract. `ledger.js status` must show it; without a sealed verdict
   the QA pass did not happen. Then `node <SKILL_DIR>/scripts/ledger.js gate <runDir> qa`, and
   `node <SKILL_DIR>/scripts/ledger.js require <runDir> qa` must pass.
4. The sealed findings are `findings` in `ledger.js status`, each with its `origin`. BLOCK →
   Stage 10 as QA_BLOCK with the BLOCK findings verbatim; pre-existing ones go to the report, not
   the implementer. APPROVE WITH COMMENTS → findings into the report, Stage 11. APPROVE → Stage 11.
   A comment that asks the person to confirm something: ask, then record the answer with
   `ledger.js decision <runDir> "C<n>: <what they chose> | why: <their reason>" --by-person "<who>"`.
