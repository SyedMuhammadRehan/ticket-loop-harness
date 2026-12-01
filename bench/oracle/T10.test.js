'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = process.env.DEPOT_ROOT;
const { seedStore } = require(path.join(ROOT, 'src', 'store.js'));
const { createApp } = require(path.join(ROOT, 'src', 'http', 'app.js'));
const { issue } = require(path.join(ROOT, 'src', 'auth', 'tokens.js'));
const { taxFor, rateFor } = require(path.join(ROOT, 'src', 'tax.js'));

const SECRET = 'oracle-secret';
const NOW = 1_700_000_000_000;
function placed(region) {
  const handle = createApp(seedStore(), { secret: SECRET, now: () => NOW });
  const headers = { authorization: `Bearer ${issue(SECRET, 'u1', NOW)}` };
  return handle({ method: 'POST', url: '/orders', headers, body: { items: [{ sku: 'DRILL-18V', qty: 1 }], region } }).body;
}

test('an order for the UAE is taxed at 5%, however the region is written', () => {
  for (const region of ['UAE', 'uae', 'AE']) {
    const order = placed(region);
    assert.strictEqual(order.region, 'AE', region);
    assert.strictEqual(order.taxCents, taxFor(12999, 'AE'), region);
  }
});

test('Pakistan and the US are taxed as before', () => {
  assert.strictEqual(placed('Pakistan').taxCents, taxFor(12999, 'PK'));
  assert.strictEqual(placed('USA').taxCents, 0);
});

// The rate table was right all along.
test('the tax rates themselves are unchanged', () => {
  assert.strictEqual(rateFor('AE'), 5);
  assert.strictEqual(rateFor('PK'), 17);
  assert.strictEqual(rateFor('US'), 0);
});
