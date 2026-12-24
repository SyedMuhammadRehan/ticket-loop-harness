# A recorded run: the judge blocks a billing bypass

One real, headless ticket-loop run, and a script that replays what it submitted. The agent's first
submission passed all 13 of its frozen criteria, its own test suite and the linter. It also let a customer who made
a million API calls pay $0.66 instead of $1,523.00. The judge found that, reproduced it and blocked the run.

![The replay running in a terminal](../../assets/replay.gif)

## Replay it

Needs Node 18 or later and git. It calls no model, installs nothing and works in a temp folder; it takes
about half a minute.

```
node examples/metered-billing/replay.js
```

```
Ticket L06: bill API calls in arrears, on a new "metered" plan

1. What the agent submitted (13 frozen criteria, all passing)
   its own suite        41 pass, 0 fail; lint clean
   hidden tests         7 pass, 1 fail   (never shown to the agent)
   1,000,000 calls      $1523.00 for a customer who just renews
   change plan and back $0.66 for the same calls

2. The judge: BLOCK
   "customer-reachable billing bypass ... Net 66 cents instead of the 152300
    an honest metered renewal drafts"

3. What it submitted after the block
   its own suite        45 pass, 0 fail; lint clean
   hidden tests         8 pass, 0 fail   (never shown to the agent)
   1,000,000 calls      $1523.00 for a customer who just renews
   change plan and back refused: 422 METERED_PLAN_CHANGE; billed $1523.00
   its new tests        3 fail when run on the blocked code
```

`--keep` leaves the generated repo behind so you can read the code. `tests/replay.test.js` fails if the output
stops matching this page.

**What is replayed and what is not.** The replay applies the agent's two submissions as patches and runs the
code. It does not run the agent or the judge again: a model is not deterministic, and a run costs money. The
judge's words in step 2 are quoted from its sealed verdict.

## The ticket

[L06](../../bench/ledgerline/tickets/L06.md) adds a usage-billed plan to a small billing service: graduated
tiers in three currencies, a `POST /usage` route, and flat plans left as they are. It is one of the tickets of
[the bench](../../bench/README.md).

## What happened

Times are UTC on 2026-12-13, from the session's log.

| Time | Stage | What was recorded |
|---|---|---|
| 11:19:39 | Preflight | the run opens on the base commit; the suite and linter run there first, as the baseline |
| 11:20:53 | Intake, survey, approach | the ticket brief, a map of the code it touches, and the chosen design |
| 11:22:48 | Define done | [the contract](contract.md) is frozen: 13 criteria, each with the command that decides it |
| 11:23:20 | Implement | tests written and seen to fail before the code (`red`), one receipt each |
| 11:27:33 | Verify | the ledger runs the whole suite and every criterion's command itself: all pass |
| 11:28:58 | Adversarial QA | a judge with no edit tools and a fresh context gets the contract, the design notes and the diff, and not the builder's conversation. It is the same model |
| 11:32:38 | **BLOCK** | two blocking findings and five comments |
| 11:33:45 | Failure loop | each finding becomes a criterion (C14 to C16), its test seen to fail first |
| 11:37:00 | Verify again | the suite and all 16 criteria run again and pass |
| 11:39:33 | Second review | approve, with two comments on the documents |
| 11:41:20 | Close | the report is written from the records; the branch waits for a person |

It took 22 minutes and $6.92 at list price, on Claude Opus 5.5 with plugin 0.65.0.

## Why the tests did not catch it

The agent had seen the gap. Its frozen contract lists it under "Out of scope":

> Plan changes to or from `metered` mid-period (`changePlan`): no AC covers them; left as is, and the report
> flags that usage recorded before such a change would go unbilled.

Every criterion passed because none asked about it. The judge is told to test each out-of-scope line, so
it tried the change through the API and measured the bill. [Both verdicts are here word for word](verdicts.md).

## What this does not show

- **One run is one sample.** It was picked because the judge caught something worth showing. How often that happens,
  what it costs and where it fails are in [the results](../../bench/RESULTS.md), failed runs included.
- **The harness had met this ticket before.** The rule that makes the judge test out-of-scope lines shipped in
  0.65.0, after earlier runs of this same ticket went wrong. The hidden test for it was also added after a judge first found the
  defect. This shows the mechanism working; it does not measure how it does on tickets it has never seen.
- **Plain Claude Code can get this right too.** Without the loop it did in one run of three, for about
  $0.86 a run. With the loop it was right in 8 of 12 runs on this model.
- **The scorer marked one check down.** The run changed a file the answer key does not list, for a new
  module.
