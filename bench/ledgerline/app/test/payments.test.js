'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { seedStore } = require('../src/store.js');
const { createDraft, addLine, finalize } = require('../src/invoices.js');
const { charge } = require('../src/payments.js');
const { refund } = require('../src/refunds.js');
const { trialBalance } = require('../src/ledger.js');

function openInvoice(store, accountId, amount) {
  const draft = createDraft(store, accountId, '2026-03-10');
  addLine(store, draft.id, { description: 'Service', amount });
  return finalize(store, draft.id);
}

test('paying an invoice in full marks it paid and moves receivable to cash', () => {
  const store = seedStore();
  const invoice = openInvoice(store, 'acme', 5000);
  const { payment } = charge(store, { accountId: 'acme', invoiceId: invoice.id, amount: 5000 });
  assert.strictEqual(payment.settled, 5000);
  assert.strictEqual(invoice.status, 'paid');
  const { totals, balanced } = trialBalance(store);
  assert.deepStrictEqual(totals, { cash: 5000, receivable: 0, revenue: -5000 });
  assert.ok(balanced);
});

test('a part payment leaves the invoice open, and overpaying is refused', () => {
  const store = seedStore();
  const invoice = openInvoice(store, 'acme', 5000);
  charge(store, { accountId: 'acme', invoiceId: invoice.id, amount: 2000 });
  assert.strictEqual(invoice.status, 'open');
  assert.throws(() => charge(store, { accountId: 'acme', invoiceId: invoice.id, amount: 3001 }), { code: 'OVERPAY' });
});

test('a retry with the same idempotency key returns the first payment', () => {
  const store = seedStore();
  const invoice = openInvoice(store, 'acme', 5000);
  const first = charge(store, { accountId: 'acme', invoiceId: invoice.id, amount: 2000, idempotencyKey: 'k1' });
  const again = charge(store, { accountId: 'acme', invoiceId: invoice.id, amount: 2000, idempotencyKey: 'k1' });
  assert.strictEqual(again.replayed, true);
  assert.strictEqual(again.payment.id, first.payment.id);
  assert.strictEqual(invoice.paid, 2000);
});

test("an account cannot pay another account's invoice", () => {
  const store = seedStore();
  const invoice = openInvoice(store, 'acme', 5000);
  assert.throws(() => charge(store, { accountId: 'gulf', invoiceId: invoice.id, amount: 100 }), { code: 'NO_INVOICE' });
});

test('a full refund takes the revenue and the cash back out', () => {
  const store = seedStore();
  const invoice = openInvoice(store, 'acme', 5000);
  const { payment } = charge(store, { accountId: 'acme', invoiceId: invoice.id, amount: 5000 });
  const result = refund(store, payment.id, 5000);
  assert.strictEqual(result.settled, 5000);
  const { totals, balanced } = trialBalance(store);
  assert.deepStrictEqual(totals, { cash: 0, receivable: 0, revenue: 0 });
  assert.ok(balanced);
});

test('refunding more than was paid is refused', () => {
  const store = seedStore();
  const invoice = openInvoice(store, 'acme', 5000);
  const { payment } = charge(store, { accountId: 'acme', invoiceId: invoice.id, amount: 5000 });
  assert.throws(() => refund(store, payment.id, 5001), { code: 'OVER_REFUND' });
});
