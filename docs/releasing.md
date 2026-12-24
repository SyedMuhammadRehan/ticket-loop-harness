# Releasing

Versions follow [semantic versioning](https://semver.org) with the 0.x rule: until 1.0, a minor version may change behaviour, and a patch only
fixes. Going to 1.0 would promise a stable profile format and record format, and nobody is ready to promise that yet.

## When to bump

`claude plugin update` compares version numbers. Shipping a change under the same number reaches nobody, and says "already at the latest version".

- Anything under `plugins/` changed what the plugin does: bump. A fix is a patch, new behaviour is a minor.
- Only docs, tests, the bench or CI changed: no bump.

The marketplace serves the default branch, so **merging to `main` is what ships**. A tag and a GitHub release mark a version for people; they do
not deliver it.

## Steps

1. Set the same version in `package.json`, `plugins/ticket-loop/.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json`, and add
   a dated section at the top of `CHANGELOG.md`. `tests/versions.test.js` fails when the four disagree.
2. Run `node tests/run.js` and `claude plugin validate .`
3. Merge to `main` and wait for CI to be green on all three systems.
4. Tag that commit and push the tag:

   ```
   git tag -a v0.74.1 -m "v0.74.1"
   git push origin v0.74.1
   ```

5. The `release` workflow checks the tag against the version, runs the tests and drafts a release with the changelog section as its notes.
   Edit the draft, add upgrade steps if any are needed, and publish it.

Never move a published tag. If a release is bad, ship the next patch.
