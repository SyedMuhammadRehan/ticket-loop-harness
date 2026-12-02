'use strict';
// Amounts are whole minor units of their currency: cents, yen, fils.
const { fail } = require('./errors.js');

const EXPONENT = { USD: 2, EUR: 2, PKR: 2, JPY: 0, KWD: 3 };

function exponentOf(currency) {
  if (!Object.prototype.hasOwnProperty.call(EXPONENT, currency)) fail('BAD_CURRENCY', `unknown currency ${currency}`);
  return EXPONENT[currency];
}

function assertMinor(amount) {
  if (!Number.isSafeInteger(amount)) fail('BAD_AMOUNT', 'an amount is a whole number of minor units');
  return amount;
}

function assertPositive(amount) {
  assertMinor(amount);
  if (amount <= 0) fail('BAD_AMOUNT', 'an amount must be more than zero');
  return amount;
}

function format(amount, currency) {
  const exponent = exponentOf(currency);
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(assertMinor(amount));
  const unit = 10 ** exponent;
  const major = Math.floor(abs / unit);
  const minor = exponent ? `.${String(abs % unit).padStart(exponent, '0')}` : '';
  return `${sign}${major}${minor} ${currency}`;
}

const sum = (amounts) => amounts.reduce((total, amount) => total + amount, 0);

module.exports = { EXPONENT, exponentOf, assertMinor, assertPositive, format, sum };
