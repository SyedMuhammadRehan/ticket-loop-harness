---
name: setup
description: Use when the user types /ticket-loop:setup, has just installed the ticket-loop plugin, or asks to set up, configure or check ticket-loop in a repo. Writes the repo's profile, proves the gates block on this machine, and says exactly what is left before the first /ticket-loop run.
---

# Ticket Loop Setup

Take this repo from "plugin installed" to "ready for a first run", and prove it rather than
assume it. Do the steps in order and stop at the first one that fails: a setup that reports
ready over a failed step is worse than none.

`<SCRIPTS>` is `${CLAUDE_PLUGIN_ROOT}/skills/ticket-loop/scripts`. If that still reads as a
`${…}` placeholder, it is `../ticket-loop/scripts` from this skill's own directory. Run each
command on its own, from the repo root.

## Only the fence

When the command is `/ticket-loop:setup --fence`, or the person asks only to keep agents out of
some paths, do this section and nothing below it.

1. Ask which paths no session should change on its own. Offer what the repo shows: folders named
   for auth, security, payments or billing, migrations, infrastructure, and CI config. Take
   their answer as given; do not add paths they did not name.
2. `node <SCRIPTS>/fence.js "<path or glob>" "<path or glob>"` writes them into the profile and
   turns the fence on for every session. Show the person what it printed.
3. Show it working: one Write tool call that creates `fence-check.txt` in the first fenced
   folder (for a path that is one file, one Edit to that file).
   - **Refused with `BLOCKED:` and "guarded path":** show them the message. Every session in
     this repo now gets it for those paths, and an ordinary answer everywhere else.
   - **It went through:** delete the file or undo the edit, and say the hooks are not running in
     this session: the plugin was installed or updated after the session started (open a new
     one), it is disabled, or an organisation setting allows managed hooks only.
4. Tell them: commit the profile so teammates with the plugin get the same fence; a change
   inside a fenced path goes through `/ticket-loop <ticket>`, which needs the full
   `/ticket-loop:setup` once; and turning the fence off is their own edit to `"guard"` in the
   profile.

## 1. The profile

`node <SCRIPTS>/load_config.js` and read `_meta.configFound`.

- **false**: `node <SCRIPTS>/init.js --dry-run` prints the profile it would write from the repo's
  manifests, default branch and remote, and a list headed "review before the first run". Show the
  user that list and the `verify` block, ask whether the test command is right, then write it with
  `node <SCRIPTS>/init.js`. Never edit the profile to make a later step pass.
- **true**: leave it alone.

Then `node <SCRIPTS>/trust.js`. It lists every command the profile makes the harness run with no
prompt, and exits 0 when this machine already approved the profile as it is. Otherwise show the
user that list word for word and ask whether those commands may run here. Only on their yes run
`node <SCRIPTS>/trust.js --approve`. On a no, stop: no run can start on an unapproved profile.
Never approve on their behalf.

## 2. The health check, with the gates tried

`node <SCRIPTS>/doctor.js --canary`

It reads the setup and then tries each gate against a real violation in a throwaway repo under
the temp directory: an edit to a frozen contract, an edit under a risk path, a `git push`, an
uncounted dispatch, and a "done" claim over a red suite. Show the user every line it prints.
Any `problem` line means not ready: give the user its `fix` line and stop.

## 3. The live check — that Claude Code is calling the hooks

The canary above runs the hook scripts directly. This step shows this session runs them.
Run exactly this one Bash command, and nothing else with it:

`echo canary > .agents/ticket-runs/.setup-canary/done.md`

- **Refused with a message starting `BLOCKED:`** naming the ticket-loop plugin: the write guard
  is live. This is the result you want.
- **Anything else** (a "No such file or directory" error, or success): the hooks are not
  running in this session. Tell the user so plainly, and the usual causes: the plugin was
  installed or updated after this session started (open a new session); the plugin is
  disabled; or an organisation setting allows managed hooks only. Do not report ready.

The command cannot do damage either way: the directory does not exist, so with no guard it
fails on its own.

## 4. The two choices that are the person's

Detection cannot make these, so ask. `node <SCRIPTS>/choose.js --show` prints what the profile
holds now and what the org policy leaves open; offer only what it allows. Ask both questions
together, with the AskUserQuestion tool when you have it, and put the current setting first.
If the profile already holds a choice the person made before, say what it is and ask whether
to keep it.

**Which model does each kind of work run on?**
- *Everything on this session's model* (the default, and the right start): no surprises.
- *Economy*: the codebase survey on `haiku`, the implementer and fixer on `sonnet`, and the QA
  judge left on the session's model. The judge is the backstop for everything before it, so it
  is the last role to move down.
- *Their own pick* per role: `survey`, `implementer`, `fixer`, `qa`, each one of `inherit`,
  `haiku`, `sonnet`, `opus`, `fable`.

**What may a finished run publish?** When `--show` reports `"remote": null` the repo has
nowhere to push to: say so, leave publishing at nothing, and skip this question.
- *Nothing* (the default): the loop hands over a branch and the commands to open a pull request.
- *Push the ticket branch.*
- *Push, and open the pull or merge request.*
- *Push, open it, and comment on the ticket.*

Whatever they choose here is only what a run may *ask* for: every run still asks before each
act, and never merges.

**Should the risk paths be fenced in every session, or only during a ticket run?** Skip this
when the profile has no `riskPaths`; name the ones it has when you ask.
- *Only during a run* (the default): an ordinary session may edit them.
- *Every session* (`--guard always`): no session edits them, or the profile, outside a ticket
  run; a change there goes through `/ticket-loop`, where a person clears it. Everything else in
  the repo is untouched. Say plainly that this script will not turn it off again: that is their
  own edit to the profile.

Then write the answers in one call, for example:

`node <SCRIPTS>/choose.js --model survey=haiku --model implementer=sonnet --model fixer=sonnet --publish push,pr --guard always`

When they chose the fence for every session, show it to them working. Make one Write tool call
that creates `fence-check.txt` in the first `riskPaths` folder (for a path that is one file,
such as `package.json`, one Edit to that file).
- **Refused with `BLOCKED:` and "guarded path":** show them the message. That is what every
  session in this repo now gets, and what a teammate's agent will see.
- **It went through:** delete the file or undo the edit, and say the hooks are not running in
  this session, with the causes from step 3.

Run nothing when they keep what is there. Never choose for them, and never widen a choice
later because a run would be easier with it.

## 5. The repo's own trust setup

The loop's gates hold during a run. Outside one, and for what a rule in a prompt cannot hold, the
repo needs its own: deny rules for commands that cannot be undone and for secret files,
CODEOWNERS over what decides a pass, a REVIEW.md, and the sandbox. `node <SCRIPTS>/harden.js`
reports each as ok, missing or check. Show the user its lines, then ask: may it write the deny
rules into .claude/settings.json; who owns the files that decide a pass (a team or user handle);
and what is the worst a bug in this repo can cause, in one sentence. Write only what they agree
to, in one call, for example:

`node <SCRIPTS>/harden.js --write --owner @acme/core --failure "an organiser sees another group's payments"`

Leave out `--owner` or `--failure` when they decline. It never writes the person's own
settings: give them the snippet it prints for ~/.claude/settings.json, and say that branch
protection is set in GitHub, not here. On native Windows the sandbox is not available, which the
report says.

## 6. Tell the user where they stand

In a few lines: the stack and test command the profile holds; the model and publishing choices
as they now stand; what harden.js wrote and what it left for them; what doctor and both canaries showed; anything from the review list still
unanswered; and that the profile and the `.gitignore` change should be committed to the
default branch so teammates and the CI merge check have them. Then the next command: `/ticket-loop <ticket> --dry-run` on a small ticket,
which plans without touching code.

Say only what the steps showed. If step 2 or 3 failed, the answer is "not ready, because …".
