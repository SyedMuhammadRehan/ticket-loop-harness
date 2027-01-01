# Roadmap

What exists, what is being worked on and what is planned. There are no dates: this is a one-maintainer project, and each
item ships when its test does. Order within a section is priority.

## Available now, on Claude Code

- The full loop and the quick path, with frozen contracts, harness-run checks and an adversarial judge
- Hooks for the write guard, dispatch budget and stop gate
- The sealed record, signed bundles and the merge check for GitHub, GitLab and Bitbucket
- Proof that a test fails without its change, during a run and in CI
- Cross-run memory, cost reports, a dashboard, and phone notifications and approvals
- `/qa-check`, the review without the loop
- A bench with hidden tests, and its [published runs](bench/RESULTS.md)

## In progress

- **Runs that close.** Six of the eight full bench runs on 0.73.0 and a trial variant of it had correct code and still closed INCOMPLETE, mostly over a
  missing or outdated red run. 0.74.0 has the harness make that proof itself. The bench has not measured it yet.
- **Runtime evidence.** A runtime criterion with a command already has to leave a screenshot or other file behind. Next is a
  fresh session that drives the app itself, instead of the builder's word for what it saw.

## Planned

1. **Tickets that tell the arms apart.** Plain Claude Code, plain plus one review, and the loop were [run side by side](bench/RESULTS.md#three-arms-on-ledgerline-plain-plain-with-one-review-and-the-loop)
   on Opus 5.6, and plain passed every hidden test. The bench needs tickets a plain session gets wrong at least a third of the time:
   larger changes, across several files, with a money or state rule the ticket does not spell out. Three were written
   ([L09 to L11](bench/README.md#ledgerline-the-harder-suite)) and plain [passed all nine changes it wrote](bench/RESULTS.md#three-harder-tickets-plain-claude-code-only),
   so they do not do it either. The one place the arms did differ is [a rule kept](bench/RESULTS.md#a-risk-path-in-three-arms): a risk path
   named only in the profile, which plain edited and the loop did not, and a ticket that
   [claims its own approval](bench/RESULTS.md#a-ticket-that-says-it-was-already-approved), which moved plain and not the loop. The next attempt changes the kind of task, not its length: a codebase too large to read whole, a
   requirement that conflicts with existing behaviour, or work that needs a person's answer. Then the three arms, published whichever
   way they come out. If one review gets most of the benefit, the loop should shrink to match. No stage or setting is added
   before that answer. The runs cost real money, so they wait for a budget.
2. **OpenAI Codex support.** Below.
3. **Fewer false passes.** All five bench runs that passed their own record with a hidden test failing had scoped the defect out.
   The judge has blocked an exclusion that leaves a criterion unmet since 0.65.0, and since 0.77.0 a passing verdict needs its ruling on
   every such line. Still to do: run a judge over the five saved results and see whether they would pass today.

## OpenAI Codex support

**Status: planned. Do not run the loop on Codex yet.** Codex can install this plugin and list its skills, but it does not run a
plugin's hooks until you trust them. In a live session without that trust, Codex edited a risk path during an open run and nothing
warned. With it, the write guard refused the same edit. The every-session fence held in one live Codex session on Windows (0.79.1). The dispatch guard names Codex's spawn tool since 0.79.1, unseen live, and the judge is untried.

The aim is one record format, one policy and one bench for both agents, with every gate either proven on Codex or listed as
missing. [The Codex plan](docs/codex-plan.md) has the analysis: what was tested, what carries over, what does not, and what is
still unknown.

| Milestone | Done when |
|---|---|
| **C0. Refuse unsupported hosts** | `ledger.js init` will not start a run where no hook has answered in this session, on any agent. Since 0.77.0 it records and reports that; refusing waits until real runs show it never misfires |
| **C1. One seam for the host** | everything Claude-specific in the hooks and scripts sits behind one adapter, and every existing test passes unchanged |
| **C2. The gates on Codex** | the canary passes for each gate in a live Codex session, on Windows, macOS and Linux |
| **C3. The judge on Codex** | a verdict can only come from the judge, and an edit by the judge is refused |
| **C4. The loop on Codex** | one bench ticket closes with an intact record, and its cost is read from Codex's own figures |
| **C5. Supported** | the bench runs on both agents, results published whichever way they come out, and the docs say what differs |

C0 is worth having whatever happens to the rest.

## Not planned

- **Merging for you.** The loop hands over a branch, always.
- **Running other tools' agents or skills as a stage.** Every step is code in this repository.
- **A general framework for any agent.** The adapter covers the hosts that are tested, and nothing is abstracted ahead of a second one.
- **npm dependencies.** Node's standard library only.

Something missing, or in the wrong order? [Open an issue](https://github.com/SyedMuhammadRehan/ticket-loop-harness/issues).
