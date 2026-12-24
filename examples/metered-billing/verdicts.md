# The two verdicts, word for word

Taken from the recorded session (2026-12-13, plugin 0.65.0, Claude Opus 5.5). Each is the command the judge ran to
seal its verdict; only the machine paths are left out. The judge can read and run code, and has no
edit tools.

The first try at sealing the first verdict was refused by the write guard, which takes no shell variable for
a path, so the judge ran the command again with the paths written out. The second is the one shown.

## 1. 11:32:38 UTC: BLOCK

- [BLOCK] src/store.js:26 — customer-reachable billing bypass. Giving the metered plan price 0 (decisions.md C10: 'keeps planOf and changePlan working unchanged') makes 'metered' a valid POST /subscriptions/:id/change target where the base answered NO_PLAN, and that route change is not listed in the brief. Reproduced: metered sub, 1,000,000 calls on 2026-03-02, change to basic on 2026-03-31 (+33), renew (basic 1000), change back to metered on 2026-04-02 (-967). Net 66 cents instead of the 152300 an honest metered renewal drafts. For a billing product, leaving this open by default is unreasonable when refusing the change is one line. Fix: in changePlan, refuse a change to or from a metered plan with a mapped DomainError code (or bill accrued usage at the change), add a test, and update the out-of-scope line and the docs/ARCHITECTURE.md:69-70 note
- [BLOCK] src/subscriptions.js:52-55 — a refused metered renewal corrupts state and loses the period's usage. renewMetered advances periodStart/periodEnd and creates the draft before usageLines runs and before addLine's assertMinor check. Reproduced through POST /usage: 8 records of Number.MAX_SAFE_INTEGER, then renew answers 400 BAD_AMOUNT, yet the sub is already in 2026-04-01..2026-05-01, partial draft in_2 (total 9800, one line) is left behind, and the next renew drafts [] (March is never billed). Related: src/metering.js:24 sums quantities as Numbers past 2^53, so with 3 x MAX_SAFE the tier calls come out as 27021597764172972 instead of ...973 and the line is silently mispriced. That contradicts the done list's out-of-scope claim of 'refused by assertMinor, not mispriced'. Fix: compute and validate every line (usageLines plus assertMinor, and a check that the summed calls are a safe integer, or sum in BigInt) before changing sub or calling createDraft. In src/usage.js:11, refuse a quantity that would push the period total past Number.MAX_SAFE_INTEGER, and record that cap in decisions.md
- [COMMENT] test/docs.test.js:22 — C12's status check is nearly vacuous: it matches '400','404','409','422' anywhere in the doc, and the base doc already contains 422. Assert each status next to its code, e.g. /409 .OUT_OF_PERIOD./, /422 .NOT_METERED./, /404 .NO_SUBSCRIPTION./, /400 .BAD_QUANTITY./
- [COMMENT] test/metering.test.js:41 — C7 names the 1,000/1,001 boundary, but in USD an off-by-one there cannot be seen (1 call = 0.2 cent, which rounds to 0; 1005 gives 1 either way). Only the KWD row of C6 catches it. Add a KWD 1,001-call renewal expecting [1] (615/1000 rounds to 1)
- [COMMENT] approach.md — the failure-mode covered-by ids are off by one against the frozen list (rounding is C8 not C7, billed-again C9 not C8, subscribe-0 C10 not C9, flat renewal C11 not C10, docs C12 not C11, analyzer C13 not C12), and there is no Revisions entry. The coverage does exist under the frozen ids
- [COMMENT] docs/ARCHITECTURE.md:12 — the Layers table's Domain row does not list the new metering and usage modules
- [COMMENT] src/metering.js:47 — divideHalfToEven is exported but has no caller outside metering.js. Drop it from module.exports or give it a direct unit test

## 2. 11:39:33 UTC: APPROVE WITH COMMENTS

- [COMMENT] decisions.md — the C10 entry's rationale 'price 0 keeps planOf and changePlan working unchanged' is now stale: changePlan refuses any metered change with METERED_PLAN_CHANGE (src/subscriptions.js:78, decision C14). Amend C10 to say price 0 keeps planOf working and that changePlan refuses metered changes (see C14), so the next maintainer is not misled
- [COMMENT] approach.md — the failure-mode ids were corrected in R1/R2, but the Slice order line 'metered plan + subscribe invoice of 0 + flat renewal unchanged (C9, C10)' still uses the old numbering; under the frozen list these are C10 and C11 (C9 is billed-again)
