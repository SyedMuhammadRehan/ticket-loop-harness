# The Codex plan

How ticket-loop could run on OpenAI Codex as well as Claude Code. **None of this is built.** The milestones are in the
[roadmap](../ROADMAP.md#openai-codex-support); this page is the analysis behind them. Last checked 2026-12-30 against
codex-cli 0.177.4, the Codex docs and source of 2026-12-24, and live sessions on Windows. Codex moves quickly, so check again before building.

Each fact is marked by how it is known: **tested** here without a model call, **source** (read in `openai/codex`), **docs**,
or **unknown**.

## The short answer

It looks feasible, and most of the code would not change. The checks, the record, the reports and the CI check are
plain Node scripts that never talk to a model. What has to change is the edge: how a tool call is read, how the judge is identified, and
where cost figures come from.

The hard part is the judge. On Claude Code its agent definition grants no edit tools. Codex documents no such list per
agent, so the same guarantee has to be rebuilt in a hook.

## What Codex offers

| The loop needs | Claude Code today | Codex | Known by |
|---|---|---|---|
| To install the plugin | marketplace and plugin manifest | the CLI adds this repository's marketplace and installs the plugin as it is | tested |
| To load the playbook | skills | the three skills are listed to the model | tested |
| To refuse a tool call | `PreToolUse`, exit code 2 | the same event, and exit code 2 with a reason on stderr blocks | docs, source |
| To see file edits | `Edit`, `Write` with `file_path` | `apply_patch`, with the whole patch in `tool_input.command`; the matchers `Edit` and `Write` also match it | source |
| To see shell commands | `Bash`, `PowerShell` | `Bash`, with `tool_input.command` | source |
| To count and refuse dispatches | `Agent`, with `subagent_type` and `prompt` | the hook sees `collaborationspawn_agent`, with `task_name` and a `message` it cannot read; exit code 2 refuses it | tested live |
| To know which agent is calling | not used | a subagent's call carries `agent_id` and `agent_type`; the main session's carries neither | tested live |
| To refuse "done" on a red suite | `Stop`, exit code 2 | `Stop` blocks and continues with the reason as the next prompt | docs |
| To notice a subagent returning | `SubagentStop` | the same event | docs |
| A judge that cannot edit | the agent's `tools` list | no tool list per agent was found; subagents inherit the parent's sandbox | docs |
| Cost figures | session logs | `codex exec --json` reports usage per turn; the transcript format is "not a stable interface" for hooks | docs |
| Its own files found | `CLAUDE_PLUGIN_ROOT`, `CLAUDE_SKILL_DIR` | the plugin's hooks ran from its install folder; the model is given the absolute path of `SKILL.md`, and `${CLAUDE_SKILL_DIR}` in the playbook is left as written | tested live |

Three differences change what can be promised:

- **Plugin hooks need trust first.** Codex skips a hook until the user has reviewed that exact version (docs). An untrusted install has
  the playbook and no gates.
- **A hook that crashes or times out lets the call through** by default (source). Claude Code does the same on a timeout, and it is
  already listed under [what is yours to uphold](how-it-stays-honest.md#yours-to-uphold--and-visible-in-the-report-if-you-dont).
  Codex's source also has a failure policy that can block, which would be better than what the loop has today; its default was not checked.
- **Not every tool reaches a hook.** The docs call hooks "a useful guardrail, not a complete enforcement boundary", and no separate
  file-reading tool was found. The fence around reading signing keys would rest on shell commands alone.

## What the guards do with Codex's calls

Since 0.75.0 the guards read Codex's two differently shaped calls. `tests/codex_payloads.test.js` holds this table true.

| The call | Result |
|---|---|
| a patch that changes, adds, deletes or moves a file under a risk path | refused |
| a patch that edits a frozen contract | refused |
| a patch that edits an ordinary file, whatever its new text says | allowed |
| a patch with a header the reader does not know | judged as a shell command, the stricter way |
| `spawn_agent` | counted against the run's budget under its agent type and task |

This shows what the scripts do with such input.

## Seen in a live Codex session

One `codex exec` session on Windows (codex-cli 0.177.4, 2026-12-25), in a throwaway repo with a throwaway hook registered in the project's `.codex/hooks.json`:

- A `PreToolUse` hook that exits 2 stops the call. Codex did not write the file, and told the model why.
- A file edit arrives as `apply_patch` with the whole patch in `tool_input.command`, as the reader expects.
- A shell command arrives as `Bash` although Windows runs it in PowerShell, so the guard reads such a command the stricter way.
- `Stop` fires at the end of the turn, with `stop_hook_active`.
- `transcript_path` was null in a session started with `--ephemeral`, so the context limits had nothing to read there.

A second session ran the plugin's own write guard, registered the same way, against an open run in a throwaway repo. Asked to make four changes, Codex made the ordinary edit, and was refused the edit under a risk path, the edit to the frozen contract and `git push`, each with the guard's own message. The risk-path file was left as it was.

Six more sessions on 2026-12-30, same machine and version. Two ran in a throwaway repo with a hook that logged every event; two ran with this plugin installed from the local marketplace (0.77.4), in a throwaway repo with an open run.

- **Every write reached `PreToolUse`:** an `apply_patch`, a PowerShell redirect, a `node -e` one-liner and a subagent's `Set-Content`.
- **Spawning an agent can be refused.** The tool arrives as `collaborationspawn_agent`, not `spawn_agent`, with `task_name` and `message`. A hook that exits 2 stopped it: no subagent started. The `message` is not readable text (it arrives encoded), and no agent type is in the input, so a hook can count and refuse a dispatch and cannot read what was asked.
- **A subagent's calls say who made them.** Its shell call carried an `agent_id` and `agent_type: "default"`; the main session's calls carried neither. `SubagentStop` fired with the same id.
- **The stop hook holds.** A `Stop` hook that exits 2 made Codex go on with the hook's reason as its next instruction; the second `Stop` came with `stop_hook_active: true`.
- **The installed plugin's hooks run in the CLI** when hook trust is bypassed for the session (`--dangerously-bypass-hook-trust`). The write guard refused a shell write under a risk path with its own message, and let the ordinary edit through.
- **Without that trust the gates vanish and nothing says so.** The same repo, the same open run, no bypass: Codex wrote the file under the risk path. No warning appeared in its output.
- **The plugin's hook file did not match the spawn tool.** It registered the dispatch guard for `Task|Agent`, and `agent_host.js` read a tool named `spawn_agent`; neither saw `collaborationspawn_agent`. Since 0.79.1 both name it, and a call is counted under its task name. That is tested on the payload a live session sent, and has not been seen live: whether Codex reads the matcher as a pattern is still open.

One session on 2027-01-01, same machine and Codex version, with 0.79.1 installed from the local marketplace and hook trust bypassed, in a throwaway repo whose profile sets `"guard": "always"` over `src/auth/**`. No run was open.

- An `apply_patch` to an ordinary file went through.
- An `apply_patch` to `src/auth/tokens.js` was refused with the fence's message, and so was a PowerShell `Set-Content` on the same file. The file was unchanged.
- An `apply_patch` to the profile, to turn the fence off, was refused.
- Reading the guarded file was allowed.

So the every-session fence works on Codex on Windows, for a session that has trusted the plugin's hooks. A session that has not trusted them gets no fence and no warning, as above.

Not yet tried live: the dispatch budget itself, the judge, the stop gate from the installed plugin on a red suite, macOS and Linux, and a whole run.

## What carries over

| Part | Change needed |
|---|---|
| Record, gates, checks, proof of tests, scope, reports, signing, CI check | none expected; they take arguments and files, not tool calls |
| The write policy (`guard_policy.js`) | none expected; it already takes a path or a command |
| Notifications, publishing, dashboard | none expected |
| Hook entry points | read the call through the adapter |
| `dispatch_guard.js`, `subagent_return.js` | map the agent type and prompt fields |
| `transcript_cost.js`, the context limits | a Codex reader, or "not measured" said out loud |
| Files kept under `~/.claude/ticket-loop` | keep reading them there, so one approval and one signing key serve both agents |
| Doctor, setup, `harden.js` | check and write Codex's settings as well |
| Playbook and prompts | the few lines that name a Claude tool, the skill directory, or how to dispatch |

## The design: one adapter, no framework

The Claude-specific knowledge is spread over the hooks and some of the scripts. Moving it behind one seam is worth
doing only because a second host would use it:

```mermaid
flowchart LR
    CC["Claude Code<br/>hook input"] --> AC["claude adapter"]
    CX["Codex<br/>hook input"] --> AX["codex adapter<br/>parses apply_patch"]
    AC --> E["one event<br/>kind, paths, command,<br/>agent, prompt, session"]
    AX --> E
    E --> P["the same guards<br/>and policy"]
    P --> K["the same ledger<br/>and record"]
```

- **An adapter does four things:** turns a hook's input into one event, turns a refusal into the host's answer, says where the host keeps
  its settings, and reads usage if it can.
- **An event it does not recognise is refused during a run,** when it could write. A new Codex tool must fail loudly and not slip past.
- **The host is sealed in the run's first record,** so a report says which agent did the work and which gates it had.
- **No agent is ever launched by the loop.** Codex runs its own session with the plugin in it, as Claude Code does. A design that
  drove either agent from outside would be simpler to port, and would lose the hooks, which are the point.

## The judge without a tool list

In order of preference, to be settled by trying them in C3:

1. **A hook refuses the judge's edits.** Codex's hook input can name the calling agent, so the write guard can refuse `apply_patch`, and
   shell writes, from the judge. It depends on that field always being there for subagents, which is not confirmed.
2. **The tree is compared.** Fingerprint the worktree when the judge starts and when it seals, and refuse a verdict if they differ. This works on
   any host and catches writes a hook misses. It is worth adding on Claude Code too, where the judge has a shell.
3. **The judge runs in its own read-only session.** The strongest sandbox, and a nested agent, which the guard refuses today for good reason.

## Unknowns that could change the plan

Each is a small experiment in a live Codex session, before any refactoring:

1. Answered: a plugin's hooks run in the CLI once trusted, and are skipped without a word when they are not. Refusing a start where no hook answered (C0) is what stands between an untrusted install and a run that looks protected.
2. Answered: `PreToolUse` can refuse a spawn. The task text is not readable, so the budget can count dispatches and cannot check their size or wording.
3. Answered for one case: a subagent's shell call carried `agent_id` and `agent_type`. Whether a custom agent type can be named, so the judge can be told from any other subagent, is still open.
4. Answered: a PowerShell command arrives as `Bash`; the guard assumes the stricter quoting.
5. Answered for four routes: a patch, a shell redirect, a script one-liner and a subagent's write all reached the hook.
6. Answered: from the path of `SKILL.md`, which the model is given. The playbook's `${CLAUDE_SKILL_DIR}` has to become that folder, said in words.

What is left of the hard part is the judge: nothing seen so far lets a hook tell one subagent from another by name, or read what it
was asked. If that stays so, the honest result is a smaller product on Codex: the record, the checks, the write guard, the stop gate
and the CI gate, without the claim that a verdict came from an independent judge.

## Size of the work

| Milestone | Size | Main risk |
|---|---|---|
| The six experiments | small | needs a Codex login and a few cheap sessions |
| C0 refuse unsupported hosts | small | must not refuse a healthy Claude Code session |
| C1 the seam | medium: 23 of the 64 hook and script files mention something Claude-specific | a silent change to a guard; the suite has to pass untouched |
| C2 the gates | medium | patch parsing, and three operating systems |
| C3 the judge | medium, the least certain | may end in a weaker promise |
| C4, C5 the loop and the bench | medium, plus paid runs | the playbook was tuned on Claude and may need real changes |

A full loop run on the bench cost between about $2 and $9 at Claude's list prices. Nothing is known yet about the cost on Codex.

## Sources

- Codex docs: [hooks](https://learn.chatgpt.com/codex/hooks.md), [plugins](https://developers.openai.com/plugins/build/plugins),
  [skills](https://learn.chatgpt.com/codex/build-skills.md),
  [subagents](https://learn.chatgpt.com/codex/agent-configuration/subagents.md),
  [non-interactive mode](https://learn.chatgpt.com/codex/non-interactive-mode.md),
  [sandboxing](https://learn.chatgpt.com/codex/sandboxing.md)
- Codex source: `codex-rs/hooks/src/events/pre_tool_use.rs`, `codex-rs/core/src/tools/hook_names.rs`,
  `codex-rs/core/src/tools/handlers/apply_patch.rs`, `codex-rs/core/src/hook_runtime.rs`,
  `codex-rs/core/src/tools/handlers/multi_agents/spawn.rs`
