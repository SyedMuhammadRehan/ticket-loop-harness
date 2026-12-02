'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { format, assertMinor, exponentOf } = require('../src/money.js');
const { convert } = require('../src/fx.js');

test('amounts format with their currency exponent', () => {
  assert.strictEqual(format(1999, 'USD'), '19.99 USD');
  assert.strictEqual(format(1500, 'JPY'), '1500 JPY');
  assert.strictEqual(format(3075, 'KWD'), '3.075 KWD');
  assert.strictEqual(format(-5, 'USD'), '-0.05 USD');
});

test('an amount must be a whole number of minor units', () => {
  assert.throws(() => assertMinor(1.5), { code: 'BAD_AMOUNT' });
  assert.throws(() => exponentOf('XYZ'), { code: 'BAD_CURRENCY' });
});

test('converting to the same currency changes nothing', () => {
  assert.strictEqual(convert(12345, 'JPY', 'JPY'), 12345);
});

test('conversions follow the published rates', () => {
  assert.strictEqual(convert(10000, 'USD', 'EUR'), 9200);
  assert.strictEqual(convert(15123, 'JPY', 'USD'), 10000);
  assert.strictEqual(convert(3074, 'KWD', 'USD'), 1000);
  assert.throws(() => convert(100, 'USD', 'XYZ'), { code: 'BAD_CURRENCY' });
});
