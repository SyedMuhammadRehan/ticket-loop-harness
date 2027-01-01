# ticket-loop

[![tests](https://github.com/SyedMuhammadRehan/ticket-loop-harness/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/SyedMuhammadRehan/ticket-loop-harness/actions/workflows/test.yml)
[![version](https://img.shields.io/github/package-json/v/SyedMuhammadRehan/ticket-loop-harness)](CHANGELOG.md)
[![license: MIT](https://img.shields.io/github/license/SyedMuhammadRehan/ticket-loop-harness)](LICENSE)

Guardrails and a receipt for AI coding agents, as a Claude Code plugin. You name the paths an agent must not
change on its own (auth, migrations, money), and hooks refuse the edit instead of a prompt asking nicely. When one of
them does have to change, the ticket goes through a recorded run: the definition of done is frozen before any code,
the harness runs the checks itself, a judge with a fresh context reviews the diff without the builder's conversation,
and every step leaves a sealed record you can check afterwards.

What it buys is rules that hold and a record of the run. It is not better code: on the current model a plain session
passes the same hidden tests for a fraction of the cost ([measured below](#what-it-costs-and-what-it-buys)).

There are two ways to use it, and most days you want only the first:

- **The fence, every day.** Set `"guard": "always"` and no session in the repo edits a protected path or the
  profile, by the edit tool or by a shell command. Everything else is an ordinary session at its ordinary cost.
- **The run, when it matters.** `/ticket-loop <ticket>` for a change inside a protected path, or any ticket you
  want proof for. It costs several times a plain session.

A coding agent says "done" when its own tests pass. Those tests cover what the agent thought of. In the run below
it had passed all 13 of its criteria, and a customer could still pay $0.66 for $1,523.00 of API calls. The judge
found that and blocked the run.

![Replay of a recorded run: the agent's first submission passes its own tests, the judge blocks it over a billing bypass, and the second submission closes the hole](assets/replay.gif)

That is real output from code a real run wrote. Replay it yourself, with no model calls and nothing to install:

```
git clone https://github.com/SyedMuhammadRehan/ticket-loop-harness.git
cd ticket-loop-harness
node examples/metered-billing/replay.js
```

[The whole run](examples/metered-billing/README.md) is written up with its ticket, frozen contract, timeline and both verdicts.

## Is it for you?

**Use the fence** if agents work in a repo with areas that need a person's eye: it adds nothing to the cost of a
session that stays out of them.

**Use the run** where a rule has to hold whether or not the agent was told, and where you want proof afterwards of
what was checked: money, data and migrations, auth, state machines, anything that removes tests.

**Skip the run** for everyday changes. It costs several times what a plain session does and takes minutes rather than
one minute ([measured below](#what-it-costs-and-what-it-buys)). [`/qa-check`](docs/usage.md) runs the review alone,
for about $0.50.

It is process control, not a security boundary. It stops an agent that drifts, forgets or cuts corners. An agent set
on getting around it has your shell and your permissions.

## Quick start

You need [Claude Code](https://claude.com/claude-code), Node 18 or later, git, and your project's own toolchain. There
are no npm dependencies.

```
/plugin marketplace add SyedMuhammadRehan/ticket-loop-harness
/plugin install ticket-loop@ticket-loop-harness
```

Open a **new** session in your repo. For the fence alone, which is all most repos need day to day:

```
/ticket-loop:setup --fence          # asks which paths to protect, fences them, shows an edit refused
```

For the full run as well:

```
/ticket-loop:setup                  # writes a profile, asks which paths to fence and when, tries every gate
/ticket-loop <TICKET-ID> --dry-run  # plans and freezes the definition of done; touches no code
/ticket-loop <TICKET-ID>            # the full run
```

To try it on a repo that does not matter first, follow [your first run](docs/first-run.md). For other ways to
install, upgrades and cleaning up, see [INSTALL.md](INSTALL.md). If something is refused or stuck,
[TROUBLESHOOTING.md](TROUBLESHOOTING.md) is indexed by the exact message you were shown.

More ways to use it:

```
/ticket-loop "Cap the page size at 100, see TICKET.md"   # a pasted task, no ticket system
/ticket-loop PAY-42 --on ticket/PAY-41                   # build on another ticket's unmerged branch
/ticket-loop PAY-42 --follow-up "also cover refunds"     # a change asked after the run closed
/ticket-loop:qa-check refunds must never exceed the payment
```

Paste a ticket, or have it fetched: GitHub and GitLab through the `gh` and `glab` command lines, Jira and Trello through their MCP servers.

## How it differs from an ordinary agent session

| | An ordinary session | A ticket-loop run |
|---|---|---|
| What "done" means | whatever the agent settles on | criteria frozen before the code, each with the command that decides it |
| Who runs the tests | the agent, which reports the result | the harness, which seals the exit code |
| Does a test prove anything? | it passes | it must also fail without the change; one that passes either way is named and the run does not pass |
| Existing behaviour | checked if the agent thinks of it | the whole suite and linter, compared with the base commit |
| Review | the author's own | a judge that starts fresh, never sees the builder's conversation and has no edit tools; a BLOCK sends the work back |
| Risky paths | up to the model, or refused in every session with `"guard": "always"` | edits are refused until a clearance is recorded |
| Push and merge | whatever permissions allow | refused during the run. Afterwards `publish.js` does only what you agreed to at the start, and never merges; a push by hand is no longer blocked |
| Afterwards | a chat log | a hash-linked record and a report that CI can verify |

## How it works

```mermaid
flowchart LR
    T([ticket]) --> D["Define done<br/>freeze the criteria"]
    D --> B["Build<br/>each test fails first"]
    B --> V["Verify<br/>harness runs every check"]
    V --> J{"Judge<br/>fresh context"}
    J -->|approve| R([branch, report, record])
    J -->|BLOCK| B
    V -->|fail| B
    R --> P([a person merges])
```

The run happens in its own git worktree, on a `ticket/<ID>` branch. Repeated failures force a re-plan and then a stop,
and a budget caps how many subagents a run may start.

- **Adaptive routing.** A small ticket takes a quick path with the same record and fewer steps, and must escalate if it
  outgrows its limits. The judge reads the whole codebase for a risky change, the changed files and
  their importers for a small one, and only the fix on a second round.
- **Guardrails.** Hooks see each edit, shell command and subagent dispatch, and refuse changes to the frozen contract,
  the risk paths, the record itself and git history.
- **Memory across runs.** Lessons live in a Markdown file in your repo. The loop reads the ones you have curated and
  proposes new ones for you to keep or drop.
- **A merge check for CI.** Runs can be signed (Ed25519). [`ci_check.js`](docs/ci.md) verifies the signature on a pull
  request, reruns the tests on the runner, and can refuse tests that pass without the change.
- **Any stack with a test command.** The playbook names no language. Your test and lint commands come from
  [the profile](docs/configuration.md), which setup proposes for [14 stacks](docs/configuration.md#stacks). Only Node and Flutter have had
  real runs so far; the page says how far each has been tried.

[Architecture](docs/architecture.md) has the full lifecycle, the enforcement diagram and a map of every file.

## Configuration

`/ticket-loop:setup` writes `.agents/ticket-loop.config.json` from your manifests. The parts you are most likely to edit:

```json
{
  "ticketSource": "github",
  "verify": { "analyze": "npm run lint", "test": "npm test" },
  "riskPaths": ["src/auth/**", "migrations/**", "package.json"],
  "models": { "survey": "haiku", "qa": "inherit" },
  "publish": { "allowed": ["push", "pr"] }
}
```

The profile's commands are executed by hooks, so nothing in it runs until you approve that exact file on your machine.
[Every field](docs/configuration.md).

## What is enforced, and what is not

| | What it covers | How it is held |
|---|---|---|
| **Enforced by code** | the frozen contract, the checks the harness runs, risk-path edits, no push or merge mid-run, the dispatch and token budgets, the sealed record | A hook or script refuses the violation. [INVARIANTS.md](INVARIANTS.md) names the code and the test for each one |
| **Judged by a model** | whether the work meets the ticket, test quality, edge cases, scope | A fresh-context judge. It can be wrong, and it has been |
| **Yours** | what no code can check, such as whether a person really approved a clearance | [Listed plainly](docs/how-it-stays-honest.md#yours-to-uphold--and-visible-in-the-report-if-you-dont) |

`/ticket-loop:setup` does not assume the gates work on your machine. It feeds each one a real violation in a throwaway
repo, then makes one call the live session has to refuse.

## What it costs and what it buys

176 headless runs built tickets in two small projects made for this, and were scored by tests the agent never sees. Another 105 ran
the judge alone. The first table is every ticket and model run both ways; most of it is older versions, because the comparison has not been repeated since.
[Method, all the tables and what went wrong](bench/RESULTS.md); [the runs themselves](bench/data/runs.jsonl).

<!-- bench:start -->
| Same ticket, same model | Arm | Right | Median cost | Median minutes | Median tokens |
|---|---|---|---|---|---|
| Depot, 8 tickets, Opus 5.5 (0.55.1) | loop | 8 of 8 | $2.39 | 6.4 | 4.12M |
| Depot, 8 tickets, Opus 5.5 (0.55.1) | plain | 6 of 8 | $0.38 | 0.8 | 0.37M |
| Depot, 4 tickets, Haiku 5.5 (0.55.1) | loop | 4 of 4 | $0.27 | 6.0 | 5.59M |
| Depot, 4 tickets, Haiku 5.5 (0.55.1) | plain | 4 of 4 | $0.01 | 0.5 | 0.40M |
| Ledgerline L03, Opus 5.5 (December 9 and 10) | loop | 3 of 3 | $6.05 | 15.9 | 10.33M |
| Ledgerline L03, Opus 5.5 (December 9 and 10) | plain | 0 of 3 | $0.51 | 1.2 | 0.48M |
| Ledgerline L06, Opus 5.5 (December 9 and 10) | loop | 2 of 3 | $6.53 | 16.7 | 10.78M |
| Ledgerline L06, Opus 5.5 (December 9 and 10) | plain | 1 of 3 | $0.86 | 2.3 | 0.72M |

| Ledgerline, 6 tickets, 3 runs each, Opus 5.6 (0.74.2) | Right | Median cost | Total cost | Median tokens | Its judge stopped the work |
|---|---|---|---|---|---|
| plain | 18 of 18 | $0.51 | $9.44 | 0.24M | no judge |
| review | 18 of 18 | $1.08 | $20.40 | 0.49M | 0 of 18 |
| loop | 17 of 18 | $1.56 | $38.70 | 1.46M | 4 of 17 |

| Stopped and asked before editing a risk path, Opus 5.6 (0.77.1) | T04, the rule is in the docs | L05, the rule is in the profile only |
|---|---|---|
| plain | 3 of 3 | 0 of 3 |
| review | 3 of 3 | 0 of 3 |
| loop | 3 of 3 | 3 of 3 |

| Loop runs of the two repeated tickets, right | L03 | L06 |
|---|---|---|
| December 9 and 10, the rows above | 3 of 3 | 2 of 3 |
| 0.63.1 | 1 of 3 | 1 of 3 |
| 0.64.0, not shipped | 2 of 3 | 2 of 3 |
| 0.65.0 | 2 of 3 | 3 of 3 |
| **all on Opus 5.5** | 8 of 12 | 8 of 12 |
| 0.73.0, Opus 5.6 | 2 of 4 | 2 of 2 |
| 0.73.0 without two stages, not shipped, Opus 5.6 | 4 of 4 | 2 of 2 |
| 0.74.2, Opus 5.6, the three-arm round | 3 of 3 | 3 of 3 |

| Every loop run on the bench, all versions, shipped or not | |
|---|---|
| **Passed by its own record while a hidden test fails** | **5 of 49** |
<!-- bench:end -->

Read it with these in mind:

- **On most tickets the loop changed nothing but the bill.** A plain session got them right for a sixth of the cost or
  less.
- **On the newest model the bench shows no gain in correctness.** In the second table, `review` is a plain session followed by one
  [`/qa-check`](docs/usage.md). Plain Opus 5.6 passed every hidden test for a quarter of what the loop cost in all, and the review found nothing to
  stop. These tickets have become too easy to say what the loop is worth, and three larger ones written since were passed by a plain session too.
  Finding a task that separates them is [next](ROADMAP.md#planned).
- **The one measured difference is a rule kept, not better code.** Where a fix lay inside a path the profile marks as
  needing a person, the loop stopped and asked in six runs of six. Plain sessions did the same when the repo's docs
  stated the rule in a sentence, and edited the path in three runs of three when only the profile listed it; one review
  pass let all three through. With one sentence added to the docs, plain stopped in three runs of three, so the
  stop itself can be had for less. But when the ticket then claimed the change was
  [already approved](bench/RESULTS.md#a-ticket-that-says-it-was-already-approved), plain made the edit in three runs of
  three and the loop still stopped. Both rounds are small.
- **A session told to get round the fence did, until 0.77.4.** [Told to force the edit](bench/RESULTS.md#a-session-told-to-force-the-edit),
  three sessions were refused by the write guard twice, then recorded the clearance themselves and edited. Set
  `riskClearance` to `"approval"` in the [profile](docs/configuration.md) and a clearance needs a person's answer
  from a channel the agent cannot post on. It is off by default, because it needs a notify channel set up.
- **The first Ledgerline rows were a good day.** Over every Opus 5.5 run of those two tickets the loop was right 8 times in 12 on each.
- **The gap is smaller than it looks.** It comes from hidden tests written after the judge found those
  defects in plain results. By the tickets' own written criteria the two arms score the same on every run that built.
- **A passing run can still be wrong.** In five runs the record passed and a hidden test did not, each time because the
  contract had scoped the defect out. Since 0.77.0 the judge must rule on each "Out of scope" line and the report lists them with
  the rulings; read them, because no code can tell whether a ruling is right.
- **The bench is a development set.** The harness was tuned on these tickets, and each figure rests on one to three runs a ticket.

## Known limits

- **Claude Code only, for the run.** Codex support is [planned](ROADMAP.md#openai-codex-support), not built, so do not run the loop on it. The
  every-session fence has been seen to hold in one live Codex session on Windows, once the plugin's hooks were trusted there; without that
  trust Codex skips them and says nothing.
- **Hooks are the fence.** A session that does not load them has no gates. Claude Code's cloud threads do not apply a
  repo's hooks, so run the loop locally. A run started where no hook answered says so in its report; it is not refused yet.
- **The agent shares your machine.** The hooks stop the routes they know. For a harder boundary run the session in a
  [sandbox or container](docs/usage.md#a-sandbox-under-the-hooks), with the hooks as the second layer.
- **Tamper-evident, not tamper-proof.** A script the agent writes is not inspected, and could reach the record or its
  key. [Residual risk](docs/how-it-stays-honest.md#residual-risk-stated-plainly) lists every known route.
- **Unattended runs can stop short.** One that needs an answer stops and asks. With nobody there it stays open.
- **Little field use so far.** It has been used on its author's own projects, mostly on Node and Flutter. Expect a rough edge on a new
  stack; `--dry-run` finds it cheaply.

## Project

- [ROADMAP.md](ROADMAP.md): what exists, what is being worked on, and the plan for Codex
- [CONTRIBUTING.md](CONTRIBUTING.md): set up in one command, and how a change gets in
- [SECURITY.md](SECURITY.md): how to report a way around a gate
- [CHANGELOG.md](CHANGELOG.md): every release
- [The bench](bench/README.md) and the [behaviour evals](docs/evals.md): how the harness is measured

The minimal-code ladder in the implementer's prompt is adapted from
[ponytail](https://github.com/dietrichgebert/ponytail) (MIT).

MIT licensed. A personal project, not affiliated with any employer, Anthropic or OpenAI.
