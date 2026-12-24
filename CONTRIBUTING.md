# Contributing

Bug reports, a rough edge on your stack and small fixes are all useful. You do not need to understand the whole harness to
help.

## Set up

Node 18 or later and git. There is nothing to install.

```
git clone https://github.com/SyedMuhammadRehan/ticket-loop-harness.git
cd ticket-loop-harness
node --test tests/docs.test.js      # under a second: is everything in place?
node tests/run.js                   # the whole suite
```

The suite starts real processes and git repos, so it is slow: about 4 minutes on the Linux CI runners and 15 on Windows. While you
work, run the one file that covers your change, `node --test tests/<name>.test.js`.

To try your copy in Claude Code, start it with the plugin loaded from your checkout:

```
claude --plugin-dir <path to your clone>/plugins/ticket-loop
```

## Where things are

[docs/architecture.md](docs/architecture.md) has the diagrams and says what every file is for. The three places most changes touch:

- `plugins/ticket-loop/hooks/`: what refuses a tool call
- `plugins/ticket-loop/skills/ticket-loop/scripts/`: what runs the checks and writes the record
- `plugins/ticket-loop/skills/ticket-loop/stages/`: what the model is told to do

## The rules that matter here

1. **A guarantee needs code and a test that fails without it.** If a doc says something is enforced, add a row to
   [INVARIANTS.md](INVARIANTS.md) naming both. Break the code on purpose and see the test go red before you trust it.
2. **No dependencies.** Node's standard library only, in the plugin and the tests.
3. **Windows, macOS and Linux.** CI runs all three. On macOS the temp folder is behind a symlink, so compare resolved paths.
4. **A hook never wedges a session.** Malformed input exits 0; a real violation exits 2. Test both.
5. **Outside a run, stay out of the way.** A hook returns at once when no ticket run is open.
6. **Own code only.** No stage may call another plugin's agent or skill.
7. **Comments give a reason the code cannot.** No narration, no history, no notes to the reviewer.

[CLAUDE.md](CLAUDE.md) says the same at more length, for people and agents alike.

If you use the plugin while you work on it, its write guard will refuse shell commands that name the run directory, even in the
text of a heredoc. Use your editor for such text.

## Send a change

1. For anything larger than a fix, open an issue first so we can agree on the shape.
2. Branch from `main`. Use `feat:`, `fix:`, `docs:`, `test:` or `refactor:` in the commit subject.
3. If behaviour changed, bump the version in all three manifests and add a line to [CHANGELOG.md](CHANGELOG.md): Claude Code compares
   version numbers, so a change shipped under the same one reaches nobody. [Releasing](docs/releasing.md) has the details. Docs and test changes need neither.
4. Open the pull request and fill in the template. AI-assisted changes are welcome; you answer for them, so read
   your diff first.

New here? Look for [good first issues](https://github.com/SyedMuhammadRehan/ticket-loop-harness/labels/good%20first%20issue).

## Report a problem

Use the [issue forms](https://github.com/SyedMuhammadRehan/ticket-loop-harness/issues/new/choose). The most useful thing you can send is the exact
message you were shown. A way around a gate is a security report: see [SECURITY.md](SECURITY.md).

By taking part you agree to the [code of conduct](CODE_OF_CONDUCT.md). Contributions are under the [MIT license](LICENSE).
