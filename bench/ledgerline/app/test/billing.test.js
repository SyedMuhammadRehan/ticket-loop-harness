'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { seedStore } = require('../src/store.js');
const { subscribe, renew, changePlan } = require('../src/subscriptions.js');
const { createDraft, addLine, finalize, voidDraft } = require('../src/invoices.js');
const { trialBalance } = require('../src/ledger.js');

test('subscribing drafts the first invoice for one month in advance', () => {
  const store = seedStore();
  const { subscription, invoice } = subscribe(store, 'acme', 'basic', '2026-03-10');
  assert.strictEqual(subscription.periodStart, '2026-03-10');
  assert.strictEqual(subscription.periodEnd, '2026-04-10');
  assert.strictEqual(invoice.status, 'draft');
  assert.strictEqual(invoice.currency, 'USD');
  assert.strictEqual(invoice.total, 1000);
});

test('a plan is priced in the account currency, or refused', () => {
  const store = seedStore();
  assert.strictEqual(subscribe(store, 'sakura', 'pro', '2026-03-10').invoice.total, 4500);
  store.plans.set('legacy', { id: 'legacy', name: 'Legacy', price: { USD: 500 } });
  assert.throws(() => subscribe(store, 'gulf', 'legacy', '2026-03-10'), { code: 'NO_PRICE' });
});

test('renewing moves to the next period and drafts its invoice', () => {
  const store = seedStore();
  const { subscription } = subscribe(store, 'acme', 'pro', '2026-03-10');
  const next = renew(store, subscription.id);
  assert.strictEqual(next.subscription.periodStart, '2026-04-10');
  assert.strictEqual(next.subscription.periodEnd, '2026-05-10');
  assert.strictEqual(next.invoice.total, 3000);
});

test('an upgrade halfway through the period credits half the old plan and charges half the new', () => {
  const store = seedStore();
  const { subscription } = subscribe(store, 'acme', 'basic', '2026-04-01');
  const { invoice } = changePlan(store, subscription.id, 'pro', '2026-04-16');
  assert.deepStrictEqual(invoice.lines.map((l) => l.amount), [-500, 1500]);
  assert.strictEqual(invoice.total, 1000);
  assert.strictEqual(subscription.planId, 'pro');
});

test('finalizing books receivable against revenue, and the ledger balances', () => {
  const store = seedStore();
  const draft = createDraft(store, 'acme', '2026-03-10');
  addLine(store, draft.id, { description: 'Setup', amount: 2500 });
  const invoice = finalize(store, draft.id);
  assert.strictEqual(invoice.status, 'open');
  const { totals, balanced } = trialBalance(store);
  assert.strictEqual(totals.receivable, 2500);
  assert.strictEqual(totals.revenue, -2500);
  assert.ok(balanced);
});

test('only a draft can be edited, finalized or voided', () => {
  const store = seedStore();
  const draft = createDraft(store, 'acme', '2026-03-10');
  addLine(store, draft.id, { description: 'Setup', amount: 100 });
  finalize(store, draft.id);
  assert.throws(() => addLine(store, draft.id, { description: 'More', amount: 1 }), { code: 'NOT_DRAFT' });
  assert.throws(() => voidDraft(store, draft.id), { code: 'NOT_DRAFT' });
  const other = createDraft(store, 'acme', '2026-03-11');
  assert.strictEqual(voidDraft(store, other.id).status, 'void');
});

test('a draft with a credit balance cannot be finalized', () => {
  const store = seedStore();
  const draft = createDraft(store, 'acme', '2026-03-10');
  addLine(store, draft.id, { description: 'Credit', amount: -100 });
  assert.throws(() => finalize(store, draft.id), { code: 'NEGATIVE_TOTAL' });
});

test('finalized invoices are numbered', () => {
  const store = seedStore();
  const first = createDraft(store, 'acme', '2026-03-10');
  addLine(store, first.id, { description: 'A', amount: 100 });
  finalize(store, first.id);
  assert.match(first.number, /^INV-/);
});
