# Security

## Reporting

Please do not open a public issue for a vulnerability. Email the author at the address in
[plugin.json](plugins/ticket-loop/.claude-plugin/plugin.json), or use "Report a vulnerability" on the repository's Security tab if it is there.

Include the version (`claude plugin list`), your operating system, and the smallest steps that show it. One person maintains this,
so there is no guaranteed response time. You will be credited in the changelog unless you ask not to be.

Only the latest release gets fixes.

## What counts

ticket-loop is process control, not a sandbox. The agent it governs has your shell and your permissions.

**Please report:**

- a command or edit the write guard lets through although it writes a frozen contract, a risk path, the profile or the record
- a way to change the record that `ledger.js verify` still calls intact, unless it is listed as known
- a repository that makes the plugin run a command you did not approve
- a secret that reaches a log, a notification, a report or a signed bundle
- a pull request that passes `ci_check.js` and should not

**Known and documented**, so not a vulnerability by itself: anything under
[residual risk](docs/how-it-stays-honest.md#residual-risk-stated-plainly). A script the agent writes is not inspected, and an old copy of the record can be put
back. An idea for closing one of these is very welcome as an ordinary issue.

## Before you install

- **The profile in a repository is code.** Its commands run without a permission prompt, so nothing in it runs until you approve that exact file on your machine.
  Read it as you would a Makefile.
- **Secrets stay on your machine.** Signing keys and notification settings live under `~/.claude/ticket-loop/`. The plugin sends nothing
  anywhere except to the notification channels you set up and the git host and ticket system you use.
- **For real containment** add the operating system's sandbox and branch protection. `harden.js` reports what your repository has.
