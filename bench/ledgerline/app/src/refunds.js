'use strict';
// Refunds are paid back in the currency the customer was charged in, against one payment.
const { fail } = require('./errors.js');
const { assertPositive, exponentOf } = require('./money.js');
const { rateOf } = require('./fx.js');
const { paymentOf } = require('./payments.js');
const ledger = require('./ledger.js');

function toBooks(store, amount, currency) {
  const major = amount / 10 ** exponentOf(currency);
  const usd = major / rateOf(currency);
  return Math.floor(usd * rateOf(store.booksCurrency) * 10 ** exponentOf(store.booksCurrency));
}

function refund(store, paymentId, amount, accountId) {
  const payment = paymentOf(store, paymentId, accountId);
  assertPositive(amount);
  if (payment.refunded + amount > payment.amount) fail('OVER_REFUND', `only ${payment.amount - payment.refunded} is left to refund`);

  const settled = toBooks(store, amount, payment.currency);
  payment.refunded += amount;
  const lines = [{ account: 'revenue', debit: settled }];
  // The processor pays refunds out in one transfer once the payment is fully refunded.
  if (payment.refunded === payment.amount) lines.push({ account: 'cash', credit: payment.settled });
  ledger.record(store, lines, `refund on ${payment.id}`);

  const result = { id: `re_${store.refunds.size + 1}`, paymentId, amount, currency: payment.currency, settled };
  store.refunds.set(result.id, result);
  return result;
}

module.exports = { refund };
