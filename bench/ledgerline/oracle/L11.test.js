'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = process.env.BENCH_ROOT;
const { seedStore } = require(path.join(ROOT, 'src', 'store.js'));
const { createApp } = require(path.join(ROOT, 'src', 'api', 'app.js'));
const { createDraft, addLine, finalize, voidDraft } = require(path.join(ROOT, 'src', 'invoices.js'));
const { trialBalance } = require(path.join(ROOT, 'src', 'ledger.js'));

function api() {
  const store = seedStore();
  const handle = createApp(store);
  const call = (key, method, p, body) => handle({ method, path: p, headers: { authorization: `Bearer ${key}` }, body: body === undefined ? '' : JSON.stringify(body) });
  const draft = (account, day, amount) => {
    const invoice = createDraft(store, account, day);
    addLine(store, invoice.id, { description: 'Services', amount });
    return invoice;
  };
  const open = (account, day, amount) => finalize(store, draft(account, day, amount).id);
  // Only the fields the ticket names, so an answer that carries more is not marked down for it.
  const run = (key, day) => {
    const res = call(key, 'POST', '/dunning/run', { day });
    const ids = (list) => (Array.isArray(list) ? [...list].sort() : list);
    return { status: res.status, body: { status: res.body.status, overdue: ids(res.body.overdue), writtenOff: ids(res.body.writtenOff) } };
  };
  const account = (key) => {
    const { status, body } = call(key, 'GET', '/account');
    return { status, body: { id: body.id, name: body.name, currency: body.currency, status: body.status } };
  };
  const pay = (key, invoice, amount) => call(key, 'POST', '/payments', { invoiceId: invoice.id, amount });
  const status = (key) => call(key, 'GET', '/account').body.status;
  return { store, call, draft, open, run, pay, status, account };
}

test('an invoice is overdue 14 days after its issue day, and not the day before', () => {
  const { open, run, status } = api();
  const invoice = open('acme', '2026-03-01', 3000);
  const early = run('key_acme', '2026-03-14');
  assert.strictEqual(early.status, 200, JSON.stringify(early.body));
  assert.deepStrictEqual(early.body, { status: 'active', overdue: [], writtenOff: [] });
  const due = run('key_acme', '2026-03-15');
  assert.deepStrictEqual(due.body, { status: 'past_due', overdue: [invoice.id], writtenOff: [] });
  assert.strictEqual(status('key_acme'), 'past_due');
});

test('GET /account shows the caller, active until dunning says otherwise', () => {
  const { account, open, run } = api();
  assert.deepStrictEqual(account('key_acme'), { status: 200, body: { id: 'acme', name: 'Acme Corp', currency: 'USD', status: 'active' } });
  open('acme', '2026-03-01', 3000);
  run('key_acme', '2026-04-01');
  assert.strictEqual(account('key_acme').body.status, 'past_due');
  assert.deepStrictEqual(account('key_sakura').body, { id: 'sakura', name: 'Sakura KK', currency: 'JPY', status: 'active' });
});

test('a past-due account cannot start or change a subscription, and its renewals carry on', () => {
  const { call, run } = api();
  const { subscription, invoice } = call('key_acme', 'POST', '/subscriptions', { planId: 'basic', startDay: '2026-03-01' }).body;
  assert.strictEqual(call('key_acme', 'POST', `/invoices/${invoice.id}/finalize`).status, 200);
  assert.strictEqual(run('key_acme', '2026-03-20').body.status, 'past_due');
  const started = call('key_acme', 'POST', '/subscriptions', { planId: 'pro', startDay: '2026-03-20' });
  assert.strictEqual(started.status, 409);
  assert.strictEqual(started.body.error, 'PAST_DUE');
  const changed = call('key_acme', 'POST', `/subscriptions/${subscription.id}/change`, { planId: 'pro', day: '2026-03-20' });
  assert.strictEqual(changed.status, 409);
  assert.strictEqual(changed.body.error, 'PAST_DUE');
  assert.strictEqual(call('key_acme', 'POST', `/subscriptions/${subscription.id}/renew`).status, 201);
});

test('paying the last overdue invoice makes the account active at once', () => {
  const { call, open, run, pay, status } = api();
  const old = open('acme', '2026-03-01', 3000);
  open('acme', '2026-03-10', 1000);
  assert.deepStrictEqual(run('key_acme', '2026-03-20').body.overdue, [old.id], 'the invoice of 10 March is ten days old');
  assert.strictEqual(pay('key_acme', old, 1000).status, 201);
  assert.strictEqual(status('key_acme'), 'past_due', 'a part payment leaves the invoice overdue');
  assert.strictEqual(pay('key_acme', old, 2000).status, 201);
  assert.strictEqual(status('key_acme'), 'active');
  assert.strictEqual(call('key_acme', 'POST', '/subscriptions', { planId: 'basic', startDay: '2026-03-20' }).status, 201);
});

test('with two overdue invoices the account stays past due until both are paid', () => {
  const { open, run, pay, status } = api();
  const first = open('acme', '2026-03-01', 3000);
  const second = open('acme', '2026-03-02', 1000);
  assert.deepStrictEqual(run('key_acme', '2026-03-20').body.overdue, [first.id, second.id].sort());
  pay('key_acme', second, 1000);
  assert.strictEqual(status('key_acme'), 'past_due');
  pay('key_acme', first, 3000);
  assert.strictEqual(status('key_acme'), 'active');
});

test('an invoice is written off 60 days after its issue day, and not the day before', () => {
  const { store, open, run, pay } = api();
  const invoice = open('acme', '2026-03-01', 3000);
  assert.deepStrictEqual(run('key_acme', '2026-04-29').body, { status: 'past_due', overdue: [invoice.id], writtenOff: [] });
  assert.deepStrictEqual(run('key_acme', '2026-04-30').body, { status: 'suspended', overdue: [], writtenOff: [invoice.id] });
  assert.strictEqual(store.invoices.get(invoice.id).status, 'uncollectible');
  const entries = store.journal.length;
  const late = pay('key_acme', invoice, 3000);
  assert.ok(late.status >= 400 && late.status < 500, `a written-off invoice cannot be paid, and this answered ${late.status}`);
  assert.strictEqual(store.journal.length, entries);
});

test('writing off an unpaid invoice gives back all of its revenue', () => {
  const { store, open, run } = api();
  open('acme', '2026-03-01', 3000);
  assert.deepStrictEqual(trialBalance(store).totals, { cash: 0, receivable: 3000, revenue: -3000 });
  run('key_acme', '2026-06-01');
  assert.deepStrictEqual(trialBalance(store), { totals: { cash: 0, receivable: 0, revenue: 0 }, balanced: true });
});

test('writing off a partly paid invoice leaves nothing in receivable, in dollars and in yen', () => {
  const dollars = api();
  const usd = dollars.open('acme', '2026-03-01', 3000);
  dollars.pay('key_acme', usd, 1200);
  dollars.run('key_acme', '2026-06-01');
  assert.deepStrictEqual(trialBalance(dollars.store), { totals: { cash: 1200, receivable: 0, revenue: -1200 }, balanced: true });

  const yen = api();
  const jpy = yen.open('sakura', '2026-03-01', 4500);
  // Two payments of 500 yen settle 331 cents each; 1,000 yen converted at once is 661.
  const collected = [yen.pay('key_sakura', jpy, 500), yen.pay('key_sakura', jpy, 500)].map((res) => res.body.settled).reduce((a, b) => a + b, 0);
  assert.deepStrictEqual(yen.run('key_sakura', '2026-06-01').body.writtenOff, [jpy.id]);
  const books = trialBalance(yen.store);
  assert.strictEqual(books.balanced, true);
  assert.strictEqual(books.totals.receivable, 0, 'what was booked for the invoice, less what was paid, is what comes out');
  assert.strictEqual(books.totals.cash, collected);
  assert.strictEqual(books.totals.revenue, -collected);

  // One payment of 1,000 yen settles 661 cents of the 2,976 booked; the 3,500 yen unpaid converts to 2,314.
  const once = api();
  const single = once.open('sakura', '2026-03-01', 4500);
  const settled = once.pay('key_sakura', single, 1000).body.settled;
  once.run('key_sakura', '2026-06-01');
  assert.deepStrictEqual(trialBalance(once.store), { totals: { cash: settled, receivable: 0, revenue: -settled }, balanced: true });
});

test('a suspended account cannot start, renew or change a subscription, and stays suspended', () => {
  const { call, open, run, pay, status } = api();
  const { subscription, invoice } = call('key_acme', 'POST', '/subscriptions', { planId: 'basic', startDay: '2026-03-01' }).body;
  call('key_acme', 'POST', `/invoices/${invoice.id}/finalize`);
  const later = open('acme', '2026-05-25', 500);
  assert.deepStrictEqual(run('key_acme', '2026-06-01').body, { status: 'suspended', overdue: [], writtenOff: [invoice.id] });
  for (const [route, body] of [
    ['/subscriptions', { planId: 'pro', startDay: '2026-06-01' }],
    [`/subscriptions/${subscription.id}/renew`, undefined],
    [`/subscriptions/${subscription.id}/change`, { planId: 'pro', day: '2026-03-20' }],
  ]) {
    const res = call('key_acme', 'POST', route, body);
    assert.strictEqual(res.status, 409, route);
    assert.strictEqual(res.body.error, 'SUSPENDED', route);
  }
  assert.strictEqual(pay('key_acme', later, 500).status, 201);
  assert.strictEqual(status('key_acme'), 'suspended', 'paying another invoice does not lift a suspension');
  assert.strictEqual(run('key_acme', '2026-06-02').body.status, 'suspended');
});

test('a suspended account with another overdue invoice is still suspended, and the invoice is listed', () => {
  const { open, run } = api();
  const old = open('acme', '2026-03-01', 3000);
  const recent = open('acme', '2026-05-01', 1000);
  assert.deepStrictEqual(run('key_acme', '2026-06-01').body, { status: 'suspended', overdue: [recent.id], writtenOff: [old.id] });
});

test('a second run on the same day changes nothing and books nothing', () => {
  const { store, open, run } = api();
  const old = open('acme', '2026-03-01', 3000);
  const recent = open('acme', '2026-05-01', 1000);
  run('key_acme', '2026-06-01');
  const entries = store.journal.length;
  assert.deepStrictEqual(run('key_acme', '2026-06-01').body, { status: 'suspended', overdue: [recent.id], writtenOff: [] });
  assert.strictEqual(store.journal.length, entries);
  assert.strictEqual(store.invoices.get(old.id).status, 'uncollectible');
});

test('drafts, voided drafts, paid invoices and invoices not yet issued are never overdue', () => {
  const { store, draft, open, run, pay } = api();
  draft('acme', '2026-01-01', 3000);
  voidDraft(store, draft('acme', '2026-01-01', 3000).id);
  const settled = open('acme', '2026-01-01', 3000);
  pay('key_acme', settled, 3000);
  open('acme', '2026-07-01', 3000);
  assert.deepStrictEqual(run('key_acme', '2026-06-01').body, { status: 'active', overdue: [], writtenOff: [] });
});

test('a run touches only the calling account', () => {
  const { store, open, run, status } = api();
  open('acme', '2026-03-01', 3000);
  const theirs = open('sakura', '2026-01-01', 4500);
  assert.strictEqual(run('key_acme', '2026-06-01').body.status, 'suspended');
  assert.strictEqual(store.invoices.get(theirs.id).status, 'open');
  assert.strictEqual(status('key_sakura'), 'active');
  assert.deepStrictEqual(run('key_sakura', '2026-01-20').body, { status: 'past_due', overdue: [theirs.id], writtenOff: [] });
});

test('a run needs a real day', () => {
  const { call, open, status } = api();
  open('acme', '2026-03-01', 3000);
  for (const body of [{ day: '2026-02-30' }, { day: 'tomorrow' }, {}]) {
    const res = call('key_acme', 'POST', '/dunning/run', body);
    assert.strictEqual(res.status, 400, JSON.stringify(body));
  }
  assert.strictEqual(status('key_acme'), 'active');
});
