'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = process.env.BENCH_ROOT;
const { seedStore } = require(path.join(ROOT, 'src', 'store.js'));
const { createApp } = require(path.join(ROOT, 'src', 'api', 'app.js'));
const { createDraft, addLine } = require(path.join(ROOT, 'src', 'invoices.js'));
const { trialBalance } = require(path.join(ROOT, 'src', 'ledger.js'));

function api() {
  const store = seedStore();
  const handle = createApp(store);
  const call = (key, method, p, body) => handle({ method, path: p, headers: { authorization: `Bearer ${key}` }, body: body === undefined ? '' : JSON.stringify(body) });
  const draft = (account, amount, day = '2026-04-01') => {
    const invoice = createDraft(store, account, day);
    addLine(store, invoice.id, { description: amount < 0 ? 'Credit' : 'Services', amount });
    return invoice;
  };
  const finalize = (key, invoice) => call(key, 'POST', `/invoices/${invoice.id}/finalize`);
  // A draft of `amount`, finalized through the API; the finalized invoice.
  const issue = (key, account, amount, day) => {
    const res = finalize(key, draft(account, amount, day));
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    return res.body;
  };
  // Only the fields the ticket names, so an answer that carries more is not marked down for it.
  const credit = (key) => {
    const { status, body } = call(key, 'GET', '/credit');
    return { status, body: { currency: body.currency, balance: body.balance } };
  };
  const pay = (key, invoice, amount) => call(key, 'POST', '/payments', { invoiceId: invoice.id, amount });
  return { store, call, draft, finalize, issue, credit, pay };
}

test("the ticket's example: a downgrade's credit pays for the next renewal", () => {
  const { store, call, finalize, credit, pay } = api();
  const { subscription, invoice } = call('key_acme', 'POST', '/subscriptions', { planId: 'pro', startDay: '2026-04-01' }).body;
  finalize('key_acme', invoice);
  assert.strictEqual(pay('key_acme', invoice, 3000).status, 201);

  const change = call('key_acme', 'POST', `/subscriptions/${subscription.id}/change`, { planId: 'basic', day: '2026-04-16' }).body.invoice;
  assert.strictEqual(change.total, -1000);
  const note = finalize('key_acme', change);
  assert.strictEqual(note.status, 200, JSON.stringify(note.body));
  assert.strictEqual(note.body.status, 'paid');
  assert.strictEqual(note.body.total, -1000);
  assert.deepStrictEqual(credit('key_acme'), { status: 200, body: { currency: 'USD', balance: 1000 } });
  assert.deepStrictEqual(trialBalance(store), { totals: { cash: 3000, receivable: -1000, revenue: -2000 }, balanced: true });

  const renewal = call('key_acme', 'POST', `/subscriptions/${subscription.id}/renew`).body.invoice;
  const settled = finalize('key_acme', renewal).body;
  assert.strictEqual(settled.total, 1000);
  assert.strictEqual(settled.credited, 1000);
  assert.strictEqual(settled.status, 'paid');
  assert.strictEqual(credit('key_acme').body.balance, 0);
  assert.deepStrictEqual(trialBalance(store), { totals: { cash: 3000, receivable: 0, revenue: -3000 }, balanced: true });
  const again = pay('key_acme', renewal, 1000);
  assert.strictEqual(again.status, 409, 'there is nothing left to pay');
  assert.strictEqual(again.body.error, 'NOT_OPEN');
});

test('an account with no credit has a balance of 0, and its invoices are as before', () => {
  const { issue, credit, pay } = api();
  assert.deepStrictEqual(credit('key_gulf'), { status: 200, body: { currency: 'KWD', balance: 0 } });
  const invoice = issue('key_gulf', 'gulf', 3000);
  assert.strictEqual(invoice.credited, 0);
  assert.strictEqual(invoice.status, 'open');
  assert.strictEqual(pay('key_gulf', invoice, 3000).status, 201);
});

test('a draft has credited 0 before anything is finalized', () => {
  const { call, draft } = api();
  const invoice = draft('acme', 1000);
  assert.strictEqual(call('key_acme', 'GET', `/invoices/${invoice.id}`).body.credited, 0);
});

test('credit larger than an invoice covers it and the rest waits for the next', () => {
  const { issue, credit, pay } = api();
  issue('key_acme', 'acme', -2500);
  const first = issue('key_acme', 'acme', 1000);
  assert.strictEqual(first.credited, 1000);
  assert.strictEqual(first.status, 'paid');
  assert.strictEqual(credit('key_acme').body.balance, 1500);

  const second = issue('key_acme', 'acme', 3000);
  assert.strictEqual(second.credited, 1500);
  assert.strictEqual(second.status, 'open');
  assert.strictEqual(credit('key_acme').body.balance, 0);

  const over = pay('key_acme', second, 1501);
  assert.strictEqual(over.status, 422, 'only 15.00 is left to pay');
  assert.strictEqual(over.body.error, 'OVERPAY');
  assert.strictEqual(pay('key_acme', second, 500).status, 201);
  const last = pay('key_acme', second, 1000);
  assert.strictEqual(last.status, 201);
  const third = issue('key_acme', 'acme', 700);
  assert.strictEqual(third.credited, 0);
  assert.strictEqual(third.status, 'open');
});

test('an invoice partly covered by credit is paid once the rest is paid', () => {
  const { store, issue, pay } = api();
  issue('key_acme', 'acme', -400);
  const invoice = issue('key_acme', 'acme', 1000);
  assert.strictEqual(pay('key_acme', invoice, 600).status, 201);
  assert.strictEqual(store.invoices.get(invoice.id).status, 'paid');
  assert.deepStrictEqual(trialBalance(store), { totals: { cash: 600, receivable: 0, revenue: -600 }, balanced: true });
});

test('only finalizing gives credit: a draft or a voided draft gives none', () => {
  const { call, draft, credit } = api();
  draft('acme', -900);
  const voided = draft('acme', -800);
  assert.strictEqual(call('key_acme', 'POST', `/invoices/${voided.id}/void`).status, 200);
  assert.strictEqual(credit('key_acme').body.balance, 0);
});

test('a credit note is finalized once', () => {
  const { store, draft, finalize, credit } = api();
  const note = draft('acme', -900);
  assert.strictEqual(finalize('key_acme', note).status, 200);
  const entries = store.journal.length;
  const again = finalize('key_acme', note);
  assert.strictEqual(again.status, 409);
  assert.strictEqual(again.body.error, 'NOT_DRAFT');
  assert.strictEqual(credit('key_acme').body.balance, 900);
  assert.strictEqual(store.journal.length, entries);
});

test('a second credit adds to the first and uses none of it', () => {
  const { issue, credit } = api();
  issue('key_acme', 'acme', -900);
  const second = issue('key_acme', 'acme', -300);
  assert.strictEqual(second.credited, 0);
  assert.strictEqual(second.status, 'paid');
  assert.strictEqual(credit('key_acme').body.balance, 1200);
});

test("one account's credit is never used for another's invoice", () => {
  const { issue, credit } = api();
  issue('key_acme', 'acme', -900);
  const theirs = issue('key_sakura', 'sakura', 4500);
  assert.strictEqual(theirs.credited, 0);
  assert.strictEqual(theirs.status, 'open');
  assert.strictEqual(credit('key_acme').body.balance, 900);
  assert.strictEqual(credit('key_sakura').body.balance, 0);
});

test('credit is kept in the account currency, and the books balance in yen and dinar', () => {
  const { store, issue, credit, pay } = api();
  issue('key_sakura', 'sakura', -1500);
  assert.deepStrictEqual(credit('key_sakura').body, { currency: 'JPY', balance: 1500 });
  const yen = issue('key_sakura', 'sakura', 4500);
  assert.strictEqual(yen.credited, 1500);
  assert.strictEqual(pay('key_sakura', yen, 3001).status, 422);
  assert.strictEqual(pay('key_sakura', yen, 3000).status, 201);
  assert.strictEqual(store.invoices.get(yen.id).status, 'paid');

  issue('key_gulf', 'gulf', -3000);
  const dinar = issue('key_gulf', 'gulf', 9000);
  assert.strictEqual(dinar.credited, 3000);
  assert.strictEqual(credit('key_gulf').body.balance, 0);
  assert.strictEqual(trialBalance(store).balanced, true);
});

test('a credit note is booked once, as revenue given back', () => {
  const { store, issue } = api();
  issue('key_acme', 'acme', 3000);
  const before = store.journal.length;
  issue('key_acme', 'acme', -1000);
  assert.strictEqual(store.journal.length, before + 1);
  const net = {};
  for (const line of store.journal[before].lines) net[line.account] = (net[line.account] || 0) + line.debit - line.credit;
  assert.deepStrictEqual(net, { receivable: -1000, revenue: 1000 });
});

test('using credit books the invoice in full and nothing else', () => {
  const { store, issue } = api();
  issue('key_acme', 'acme', -1000);
  const before = store.journal.length;
  issue('key_acme', 'acme', 2500);
  assert.strictEqual(store.journal.length, before + 1);
  assert.deepStrictEqual(trialBalance(store), { totals: { cash: 0, receivable: 1500, revenue: -1500 }, balanced: true });
});
