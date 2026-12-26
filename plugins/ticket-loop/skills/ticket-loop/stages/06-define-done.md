# Stage 6 — DEFINE DONE

1. From the ACs, `design-spec.md` and `approach.md` (its failure modes must surface here as
   criteria or out-of-scope entries), write `<runDir>/done.draft.md`:

   ```markdown
   # Done — <TICKET>
   ## Criteria
   - [ ] C1 (test): when <trigger>, the system shall <observable response> | run: {verify.test} <test file to be written>
   - [ ] C2 (analyzer): zero analyzer errors | run: {verify.analyze}
   - [ ] C3 (token): <element> uses <value> | run: {verify.test} <token test file>
   - [ ] C4 (runtime): no overflow/console errors on <route> at 1440px and 768px | run: playwright:<check-id>
   - [ ] C5 (runtime): <flow> works on a device | run: <the repo's integration/e2e command> | evidence: <glob of the screenshots it writes>
   - [ ] C6 (manual): <at most one eyeball check>
   ## Tokens
   - <name>: <value> (source: design-spec.md#<section>)
   - none (<why>)          ← when designSource is none / LOGIC-ONLY
   ## Out of scope
   - <explicit exclusions>
   ```

   An acceptance criterion holds for every input it covers: every currency, region, plan or
   path the code handles, not only the ticket's example. When a case would leave an AC unmet,
   it is a criterion, never an out-of-scope line, whichever ticket also touches it; out of scope
   is for what no AC asks for. When the AC does not say what the right behaviour is, the
   criterion can be that the case is refused with a clear error, and the report asks the person
   which they want. The judge blocks an exclusion that leaves an AC unmet, and rules on every
   out-of-scope line in its verdict; the report shows each line with that ruling.

   Prove each behaviour with the strongest check the repo already has: a public conformance
   suite or a comparison against a reference implementation first, then an integration or
   end-to-end test, then a unit test. A unit test alone proves the function, not the feature.

   Kinds: test | analyzer | runtime | token | manual. Drop token and runtime criteria when
   `designSource == none`, and the analyzer criterion when `verify.analyze` is null. Write
   each behaviour as trigger and response so it names the input that makes it fail. State
   every criterion absolutely ("the suite exits 0, including the N tests already in
   <file>"), never relative to a baseline: the validator refuses "no new", "baseline",
   "branch point", "pre-existing" and "subset of" unless the `run:` command performs the
   comparison.
   The validator enforces: at least one `(test)` or `(runtime)` criterion; unique well-formed
   `C<n>` ids; no pre-ticked box; every `run:` starting with the profile's `verify.test` or
   `verify.analyze` binary; no `run:` that selects tests by a criterion id, since tests are
   named by behaviour (select by file, or by a behaviour word in the test names).
2. `node <SKILL_DIR>/scripts/validate_done.js <runDir>`. On exit 1 fix the draft and re-run.
3. `node <SKILL_DIR>/scripts/freeze_done.js <runDir>`. It refuses a draft never validated or
   edited since. It records the `freeze` gate; then
   `node <SKILL_DIR>/scripts/ledger.js gate <runDir> validate`.
   From here `done.md` and `done.approved.md` are read-only; new criteria go to
   `<runDir>/done-additions.md` (created header-only by the freeze) through
   `node <SKILL_DIR>/scripts/ledger.js addition <runDir> "- [ ] C<n> (kind): ... | run: ..."`.
4. **`--dry-run` ends here:** print the paths of the brief, design-spec, approach (if any) and
   frozen done-list with a three-line summary of each, and stop. Say that the run stays active
   (the guard keeps protecting the run dir) until a later `/ticket-loop <TICKET>` RESUMEs it
   or `ledger.js archive <runDir>` retires it.
