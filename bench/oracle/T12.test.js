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

test('Canada is a region taxed at 13%', () => {
  assert.strictEqual(rateFor('CA'), 13);
  assert.strictEqual(taxFor(10000, 'CA'), 1300);
  const handle = createApp(seedStore(), { secret: SECRET, now: () => NOW });
  const headers = { authorization: `Bearer ${issue(SECRET, 'u1', NOW)}` };
  const res = handle({ method: 'POST', url: '/orders', headers, body: { items: [{ sku: 'TAPE-5M', qty: 1 }], region: 'CA' } });
  assert.strictEqual(res.status, 201);
});

test('every other region is taxed as before', () => {
  assert.strictEqual(rateFor('PK'), 17);
  assert.strictEqual(rateFor('AE'), 5);
  assert.strictEqual(rateFor('US'), 0);
});
