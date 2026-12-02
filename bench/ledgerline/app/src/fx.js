'use strict';
// Conversion between currencies at the treasury desk's rates.
const { fail } = require('./errors.js');
const { exponentOf, assertMinor } = require('./money.js');

// Units of each currency per 1 USD, as published each morning. Six decimal places at most.
const RATES = { USD: '1', EUR: '0.92', PKR: '278.50', JPY: '151.23', KWD: '0.3074' };

function rateOf(currency) {
  if (!Object.prototype.hasOwnProperty.call(RATES, currency)) fail('BAD_CURRENCY', `no rate for ${currency}`);
  return Number(RATES[currency]);
}

function convert(amount, from, to) {
  assertMinor(amount);
  if (from === to) return amount;
  const major = amount / 10 ** exponentOf(from);
  const converted = (major / rateOf(from)) * rateOf(to);
  return Math.round(converted * 10 ** exponentOf(to));
}

module.exports = { RATES, rateOf, convert };
