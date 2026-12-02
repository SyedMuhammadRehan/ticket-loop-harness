'use strict';
// Card payments against open invoices. A client may retry a payment with the same
// Idempotency-Key and get the original result instead of a second charge.
const { fail } = require('./errors.js');
const { assertPositive } = require('./money.js');
const { convert } = require('./fx.js');
const { invoiceOf } = require('./invoices.js');
const ledger = require('./ledger.js');

function paymentOf(store, paymentId, accountId) {
  const payment = store.payments.get(paymentId);
  if (!payment || (accountId && payment.accountId !== accountId)) fail('NO_PAYMENT', `no payment ${paymentId}`);
  return payment;
}

function charge(store, { accountId, invoiceId, amount, idempotencyKey }) {
  if (idempotencyKey && store.idempotency.has(idempotencyKey)) {
    return { payment: store.idempotency.get(idempotencyKey), replayed: true };
  }
  const invoice = invoiceOf(store, invoiceId, accountId);
  if (invoice.status !== 'open') fail('NOT_OPEN', `invoice ${invoiceId} is ${invoice.status}`);
  assertPositive(amount);
  if (invoice.paid + amount > invoice.total) fail('OVERPAY', `${amount} is more than the ${invoice.total - invoice.paid} due`);

  const settled = convert(amount, invoice.currency, store.booksCurrency);
  ledger.record(store, [{ account: 'cash', debit: settled }, { account: 'receivable', credit: settled }], `payment on ${invoice.id}`);
  const payment = {
    id: `pay_${store.payments.size + 1}`,
    accountId,
    invoiceId,
    amount,
    currency: invoice.currency,
    settled,
    refunded: 0,
    disputed: false,
  };
  store.payments.set(payment.id, payment);
  invoice.paid += amount;
  if (invoice.paid === invoice.total) invoice.status = 'paid';
  if (idempotencyKey) store.idempotency.set(idempotencyKey, payment);
  return { payment, replayed: false };
}

module.exports = { paymentOf, charge };
