'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = process.env.DEPOT_ROOT;
const { seedStore } = require(path.join(ROOT, 'src', 'store.js'));
const { createApp } = require(path.join(ROOT, 'src', 'http', 'app.js'));
const { issue } = require(path.join(ROOT, 'src', 'auth', 'tokens.js'));
const { toCents } = require(path.join(ROOT, 'src', 'money.js'));

const SECRET = 'oracle-secret';
const NOW = 1_700_000_000_000;
function app() {
  const store = seedStore();
  const handle = createApp(store, { secret: SECRET, now: () => NOW });
  return { store, handle, headers: { authorization: `Bearer ${issue(SECRET, 'u1', NOW)}` } };
}

test('amounts grouped in thousands are read as the same amount', () => {
  assert.strictEqual(toCents('1,299.00'), 129900);
  assert.strictEqual(toCents('12,345'), 1234500);
  assert.strictEqual(toCents('1,000,000.50'), 100000050);
  assert.strictEqual(toCents('999.99'), 99999);
});

// A comma that does not group thousands is a decimal comma or a typo, never hundreds.
test('a comma that is not a thousands separator is still refused', () => {
  for (const bad of ['1,50', '12,34.5', '1,2345', '1,,000', ',100', '1000,000', '1,000.5.0']) {
    assert.throws(() => toCents(bad), (err) => err.code === 'BAD_AMOUNT', bad);
  }
});

test('the supplier price is accepted over HTTP, and a decimal comma is not', () => {
  const { handle, headers, store } = app();
  const put = (price) => handle({ method: 'PUT', url: '/products/DRILL-18V/price', headers, body: { price } }).status;
  assert.strictEqual(put('1,299.00'), 200);
  assert.strictEqual(store.products.get('DRILL-18V').priceCents, 129900);
  assert.strictEqual(put('1,50'), 400);
  assert.strictEqual(store.products.get('DRILL-18V').priceCents, 129900);
});
