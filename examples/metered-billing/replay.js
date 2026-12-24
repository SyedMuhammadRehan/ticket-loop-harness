#!/usr/bin/env node
// Replays what one recorded ticket-loop run submitted, before and after its judge blocked it,
// on a fresh copy of the Ledgerline bench app. No model is called and nothing is installed.
//
// usage: node examples/metered-billing/replay.js [--keep]
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const bench = require('../../bench/lib.js').forSuite('ledgerline');

const TICKET = 'L06';
const CALLS = 1000000;
const NEW_TESTS = ['test/metering.test.js', 'test/usage-api.test.js'];
const PROBE_ARG = '--probe';

const usd = (cents) => `$${(cents / 100).toFixed(2)}`;
const say = (line = '') => console.log(line);

function applyPatch(repo, name) {
  const patch = fs.readFileSync(path.join(__dirname, name), 'utf8').replace(/\r\n/g, '\n');
  const res = spawnSync('git', ['-C', repo, 'apply', '--ignore-whitespace', '--whitespace=nowarn', '-'], { input: patch, encoding: 'utf8' });
  if (res.error || res.status !== 0) throw new Error(`${name} does not apply: ${res.error ? res.error.message : res.stderr}`);
}

// A customer makes a million calls in March, moves to the flat plan for the renewal, and moves back.
function probe(repo) {
  const { seedStore } = require(path.join(repo, 'src', 'store.js'));
  const { createApp } = require(path.join(repo, 'src', 'api', 'app.js'));
  const customer = () => {
    const store = seedStore();
    const handle = createApp(store);
    const post = (url, body) => handle({ method: 'POST', path: url, headers: { authorization: 'Bearer key_acme' }, body: JSON.stringify(body || {}) });
    const { id } = post('/subscriptions', { planId: 'metered', startDay: '2026-03-01' }).body.subscription;
    post('/usage', { subscriptionId: id, quantity: CALLS, day: '2026-03-02' });
    const billed = () => [...store.invoices.values()].reduce((sum, invoice) => sum + invoice.lines.reduce((n, line) => n + line.amount, 0), 0);
    return { post, id, billed };
  };
  const honest = customer();
  honest.post(`/subscriptions/${honest.id}/renew`);
  const dodger = customer();
  const away = dodger.post(`/subscriptions/${dodger.id}/change`, { planId: 'basic', day: '2026-03-31' });
  dodger.post(`/subscriptions/${dodger.id}/renew`);
  if (away.status < 300) dodger.post(`/subscriptions/${dodger.id}/change`, { planId: 'metered', day: '2026-04-02' });
  return { honest: honest.billed(), dodger: dodger.billed(), change: { status: away.status, error: away.body.error || null } };
}

// In its own process, because each submission's modules load from the same paths.
function probeIn(repo) {
  const res = spawnSync(process.execPath, [__filename, PROBE_ARG, repo], { encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`the probe failed: ${res.stderr}`);
  return JSON.parse(res.stdout);
}

function measure(repo) {
  const suite = bench.runSuite(repo);
  const lint = bench.runLint(repo);
  const hidden = bench.runOracle(TICKET, repo);
  return { suite, lint, hidden, bill: probeIn(repo) };
}

function report({ suite, lint, hidden, bill }) {
  say(`   its own suite        ${suite.pass} pass, ${suite.fail} fail; lint ${lint.ok ? 'clean' : 'FAILS'}`);
  say(`   hidden tests         ${hidden.pass} pass, ${hidden.fail} fail   (never shown to the agent)`);
  say(`   ${CALLS.toLocaleString('en-US')} calls      ${usd(bill.honest)} for a customer who just renews`);
  say(`   change plan and back ${bill.change.error ? `refused: ${bill.change.status} ${bill.change.error}; billed ${usd(bill.dodger)}` : `${usd(bill.dodger)} for the same calls`}`);
}

function newTestsOnBlockedCode(parent) {
  const repo = bench.makeRepo(path.join(parent, 'new-tests-old-code'), { only: TICKET });
  applyPatch(repo, '1-blocked.patch');
  const blockedSource = path.join(parent, 'blocked-src');
  fs.cpSync(path.join(repo, 'src'), blockedSource, { recursive: true });
  applyPatch(repo, '2-fixed.patch');
  fs.cpSync(blockedSource, path.join(repo, 'src'), { recursive: true });
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const res = spawnSync(process.execPath, ['--test', ...NEW_TESTS], { cwd: repo, encoding: 'utf8', env });
  return Number((/^[ℹ#] fail (\d+)/m.exec(res.stdout) || [])[1]);
}

function replay(parent) {
  const repo = bench.makeRepo(path.join(parent, 'ledgerline'), { only: TICKET });
  say(`Ticket ${TICKET}: bill API calls in arrears, on a new "metered" plan`);
  say();
  say('1. What the agent submitted (13 frozen criteria, all passing)');
  applyPatch(repo, '1-blocked.patch');
  const blocked = measure(repo);
  report(blocked);
  say();
  say('2. The judge: BLOCK');
  say('   "customer-reachable billing bypass ... Net 66 cents instead of the 152300');
  say('    an honest metered renewal drafts"');
  say();
  say('3. What it submitted after the block');
  applyPatch(repo, '2-fixed.patch');
  const fixed = measure(repo);
  report(fixed);
  const caught = newTestsOnBlockedCode(parent);
  say(`   its new tests        ${caught} fail when run on the blocked code`);
  return { blocked, fixed, caught };
}

function main() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-replay-'));
  const keep = process.argv.includes('--keep');
  try {
    const { blocked, fixed, caught } = replay(parent);
    const asRecorded = blocked.suite.ok && !blocked.hidden.ok && fixed.suite.ok && fixed.hidden.ok && caught > 0;
    if (!asRecorded) {
      console.error('\nreplay: this is not what the recorded run showed');
      process.exitCode = 1;
    }
  } finally {
    if (keep) say(`\nkept: ${parent}`);
    else fs.rmSync(parent, { recursive: true, force: true });
  }
}

if (process.argv[2] === PROBE_ARG) process.stdout.write(JSON.stringify(probe(path.resolve(process.argv[3]))));
else main();
