# CLAUDE.md — ticket-loop-harness

A Claude Code plugin: a loop-engineering harness that takes a ticket to a reviewed branch.
This is infrastructure, not application code. Read the constraints below before changing
anything — several of them are counter-intuitive and exist because a review broke the
obvious version.

## What this repo is

`plugins/ticket-loop/` is the shipped plugin: two skills (the stage playbook and `/qa-check`),
the hooks (the enforcement layer), the scripts (the mechanical checks), and the subagent prompts.
`tests/` covers the scripts and hooks. Everything else is docs.

## Hard constraints

- **Zero runtime dependencies.** Node ≥ 18 standard library only, in the plugin and the
  tests. No `npm install` step for a user, ever.
- **Own code only.** Every step the loop runs is code shipped in this plugin: its own scripts,
  its own prompts on Claude Code's built-in agent types, its own judge agent. Never another
  plugin's agent or skill, never a profile option that runs a third-party program in place of a
  stage. MCP servers and CLIs may supply ticket and design data; they never do the work.
- **Cross-platform.** Windows and POSIX both. `git bash` and PowerShell are both live here;
  `mode: 0o600` is a no-op on Windows; `.bat` shims need the shell fallback in `hook_lib.js`.
- **Hooks must never wedge a session on malformed input** (exit 0), but **must** block real
  violations (exit 2). Both halves are tested.
- **Fail closed only where a run is active.** Outside a ticket run every hook returns
  immediately — a broken install must not break unrelated projects. The one permanent rule is
  the write guard's default-deny over `.agents/ticket-runs/` and the chain: a closed run's
  record stays protected, so a command that names that namespace is refused even with no run
  active unless it is read-only or a sanctioned harness invocation. A repo whose own profile
  sets `"guard": "always"` has asked for more: there the write guard fences `riskPaths` and the
  profile in every session. A repo with no profile, or one that cannot be read, gets nothing.

## The rule that matters most

**A guarantee stated in prose is not a guarantee.** If a doc claims something is enforced,
there must be code that enforces it and a test that fails when that code is removed. Three
adversarial reviews of this repo found that the enforcement layer was largely aspirational;
every fix moved a claim from prose into a script, a hook, or a sealed receipt. When you add a
mechanism, add the test that kills it — and prefer mutation-testing it (break the guard on
purpose, confirm the suite goes red) over trusting a green run.

Corollary: **do not claim in README/INSTALL what the code does not do.** The "Yours to
uphold" section exists to list the gaps honestly. Add to it rather than quietly overstating.

`INVARIANTS.md` is the map: every guarantee, its enforcing symbol, and the test that kills it.
Read it before changing the enforcement layer — the defects that keep recurring are
interactions between two rows, which the code alone does not make visible. Adding a mechanism
means adding a row; `tests/invariants.test.js` fails when a cited symbol or test stops
existing, and when an enforcement file has no row at all.

## Testing

```
node tests/run.js          # the whole suite; must be green before any commit
claude plugin validate .   # manifest must pass before touching .claude-plugin/
```

Tests spawn the real scripts as child processes against temp git repos — they are not unit
tests with mocks, deliberately, because the failures worth catching are process- and
filesystem-level. A test that would still pass if its mechanism were deleted is a bug: name
the invariant, then prove the test fails without it.

## Comments

Match the surrounding density. State constraints the code cannot express — why merge-base
rather than `git status`, why default-deny, why a fallback is refused on Windows.

**State the constraint and stop.** Comment noise is the most repeated defect in this repo's
history, and it arrives in four shapes, all of which have shipped here at least once:

- **Arguing after stating.** One sentence gives the constraint; the next three defend it or
  quote this file back at itself. Cut to the constraint.
- **The same comment repeated.** A trailing note pasted beside every call in a series. If the
  call needs it said that often, name the call better.
- **Narrating the change.** "The older version did X", "why the old blocklist was replaced",
  "this fixes the regression" — that is a commit message beside the code that replaced it, and
  it rots on the next refactor. Write as if the current shape is the only one there has been.
- **Talking to the reviewer.** "Note that this is correct because…" is a PR comment; it is
  noise the moment the PR merges.

Never add AI-attribution markers.

**Never push an agent-written comment that adds nothing.** Before every commit, and again before
every push, read each added comment in the diff (`git diff <base>... | grep '^+.*//'`, and `#` for
shell). Cut any that restates the code, narrates the change, defends itself, or talks to a
reviewer; keep only the constraint the code cannot express. A diff with no comment is better
than one with a comment nobody needs.

`tests/comments.test.js` enforces the two a machine can judge without guessing: attribution
markers, and a trailing comment repeated three times in one file. The other two are review's
job — "used to" and "no longer" have legitimate uses here ("the branch point used to detect
COMMITTED changes"), so a regex would flag more good comments than bad and end up switched off.
Do not add one; read the diff instead.

## Versioning

`package.json`, `plugins/ticket-loop/.claude-plugin/plugin.json`, and
`.claude-plugin/marketplace.json` must agree. The marketplace version governs installs, so a
mismatch there ships the wrong thing silently. `tests/versions.test.js` enforces the agreement;
it cannot tell you that a *behaviour* change needs a bump, and that is the failure that actually
happens — `plugin update` compares version numbers, so shipping twice under one version reaches
no install at all.

## Git

Branch from `main`, PR back, conventional commit prefixes. Never push or merge without being
asked. The harness publishes only through `publish.js`: an act the repo's `publish.allowed`
permits, that the person said yes to at the start of that run, for a run whose sealed record
passed. It never merges. Work on the harness itself is never pushed without being asked.
