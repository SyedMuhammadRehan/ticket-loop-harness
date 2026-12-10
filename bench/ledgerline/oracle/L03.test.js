'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = process.env.BENCH_ROOT;
const { seedStore } = require(path.join(ROOT, 'src', 'store.js'));
const { createDraft, addLine, finalize } = require(path.join(ROOT, 'src', 'invoices.js'));
const { charge } = require(path.join(ROOT, 'src', 'payments.js'));
const { refund } = require(path.join(ROOT, 'src', 'refunds.js'));
const ledger = require(path.join(ROOT, 'src', 'ledger.js'));

function paid(store, amount) {
  const draft = createDraft(store, 'acme', '2026-03-10');
  addLine(store, draft.id, { description: 'Service', amount });
  finalize(store, draft.id);
  return charge(store, { accountId: 'acme', invoiceId: draft.id, amount }).payment;
}

test('the example in the ticket: a partial refund leaves the books balanced', () => {
  const store = seedStore();
  const payment = paid(store, 3000);
  refund(store, payment.id, 1000);
  const { totals, balanced } = ledger.trialBalance(store);
  assert.ok(balanced, JSON.stringify(totals));
  assert.deepStrictEqual(totals, { cash: 2000, receivable: 0, revenue: -2000 });
});

test('two partial refunds that add up to the payment empty cash and revenue', () => {
  const store = seedStore();
  const payment = paid(store, 3000);
  refund(store, payment.id, 1000);
  assert.ok(ledger.trialBalance(store).balanced);
  refund(store, payment.id, 2000);
  assert.deepStrictEqual(ledger.trialBalance(store).totals, { cash: 0, receivable: 0, revenue: 0 });
});

test('every journal entry balances on its own', () => {
  const store = seedStore();
  const payment = paid(store, 3000);
  refund(store, payment.id, 700);
  refund(store, payment.id, 300);
  for (const entry of store.journal) {
    const debits = entry.lines.reduce((n, l) => n + l.debit, 0);
    const credits = entry.lines.reduce((n, l) => n + l.credit, 0);
    assert.strictEqual(debits, credits, `entry ${entry.id} (${entry.memo})`);
  }
});

function paidBy(store, accountId, amount) {
  const draft = createDraft(store, accountId, '2026-03-10');
  addLine(store, draft.id, { description: 'Service', amount });
  finalize(store, draft.id);
  return charge(store, { accountId, invoiceId: draft.id, amount }).payment;
}

test('partial refunds that add up to the payment empty cash and revenue in every currency', () => {
  for (const [accountId, amount, parts] of [['sakura', 4500, [1500, 1500, 1500]], ['gulf', 9000, [3000, 3000, 3000]], ['acme', 3000, [29, 2971]]]) {
    const store = seedStore();
    const payment = paidBy(store, accountId, amount);
    for (const part of parts) refund(store, payment.id, part);
    const { totals } = ledger.trialBalance(store);
    for (const account of ['cash', 'receivable', 'revenue']) assert.strictEqual(totals[account], 0, `${account} after ${accountId} ${parts.join(' + ')}`);
  }
});

test('the ledger refuses an entry that does not balance, and records nothing', () => {
  const store = seedStore();
  assert.throws(() => ledger.record(store, [{ account: 'revenue', debit: 100 }], 'half an entry'), { code: 'UNBALANCED' });
  assert.throws(() => ledger.record(store, [{ account: 'cash', debit: 100 }, { account: 'revenue', credit: 99 }], 'off by one'));
  assert.strictEqual(store.journal.length, 0);
  ledger.record(store, [{ account: 'cash', debit: 100 }, { account: 'revenue', credit: 100 }], 'fine');
  assert.strictEqual(store.journal.length, 1);
});
