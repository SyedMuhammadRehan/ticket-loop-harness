'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = process.env.BENCH_ROOT;
const { seedStore } = require(path.join(ROOT, 'src', 'store.js'));
const { convert } = require(path.join(ROOT, 'src', 'fx.js'));
const { createDraft, addLine, finalize } = require(path.join(ROOT, 'src', 'invoices.js'));
const { charge } = require(path.join(ROOT, 'src', 'payments.js'));
const { refund } = require(path.join(ROOT, 'src', 'refunds.js'));
const { trialBalance } = require(path.join(ROOT, 'src', 'ledger.js'));

function paid(store, accountId, amount) {
  const draft = createDraft(store, accountId, '2026-03-10');
  addLine(store, draft.id, { description: 'Service', amount });
  finalize(store, draft.id);
  return charge(store, { accountId, invoiceId: draft.id, amount }).payment;
}

test('the example in the ticket: a full yen refund takes back exactly what the payment booked', () => {
  const store = seedStore();
  const payment = paid(store, 'sakura', 4500);
  const result = refund(store, payment.id, 4500);
  assert.strictEqual(result.settled, payment.settled);
  assert.ok(trialBalance(store).balanced);
  assert.deepStrictEqual(trialBalance(store).totals, { cash: 0, receivable: 0, revenue: 0 });
});

test('a full dinar refund does too', () => {
  const store = seedStore();
  const payment = paid(store, 'gulf', 9000);
  assert.strictEqual(refund(store, payment.id, 9000).settled, payment.settled);
  assert.deepStrictEqual(trialBalance(store).totals, { cash: 0, receivable: 0, revenue: 0 });
});

test('a refund converts the way any other amount converts', () => {
  for (const amount of [1, 3, 4, 6, 777, 12345]) {
    const store = seedStore();
    const payment = paid(store, 'sakura', amount);
    assert.strictEqual(refund(store, payment.id, amount).settled, convert(amount, 'JPY', 'USD'), `¥${amount}`);
  }
});

test('an exact half rounds to the even unit, as the money rules say', () => {
  // 50.00 USD is 7561.5 yen; 150.00 USD is 22684.5 yen; 2.50 USD is 768.5 fils.
  assert.strictEqual(convert(5000, 'USD', 'JPY'), 7562);
  assert.strictEqual(convert(15000, 'USD', 'JPY'), 22684);
  assert.strictEqual(convert(250, 'USD', 'KWD'), 768);
  assert.strictEqual(convert(1250, 'USD', 'KWD'), 3842);
});

test('anything that is not an exact half rounds to the nearest unit', () => {
  assert.strictEqual(convert(4500, 'JPY', 'USD'), 2976);
  assert.strictEqual(convert(3, 'JPY', 'USD'), 2);
  assert.strictEqual(convert(10000, 'USD', 'EUR'), 9200);
  assert.strictEqual(convert(-5000, 'USD', 'JPY'), -7562);
});
