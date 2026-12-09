'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = process.env.DEPOT_ROOT;
const { seedStore } = require(path.join(ROOT, 'src', 'store.js'));
const { createApp } = require(path.join(ROOT, 'src', 'http', 'app.js'));
const { issue } = require(path.join(ROOT, 'src', 'auth', 'tokens.js'));
const { createOrder, shipOrder, findOrder } = require(path.join(ROOT, 'src', 'orders.js'));

const SECRET = 'oracle-secret';
const NOW = 1_700_000_000_000;
const stock = (store) => store.products.get('SAW-CIRC').stock;

function app() {
  const store = seedStore();
  const handle = createApp(store, { secret: SECRET, now: () => NOW });
  return { store, handle, headers: { authorization: `Bearer ${issue(SECRET, 'u1', NOW)}` } };
}

function shipped() {
  const env = app();
  const order = createOrder(env.store, { items: [{ sku: 'SAW-CIRC', qty: 2 }], region: 'AE', code: 'WELCOME5' });
  shipOrder(env.store, order.id);
  const ret = () => env.handle({ method: 'POST', url: `/orders/${order.id}/return`, headers: env.headers });
  return { ...env, order, ret };
}

test('a shipped order is returned once, its stock back and its payment refunded', () => {
  const { store, order, ret } = shipped();
  assert.strictEqual(stock(store), 0);
  const res = ret();
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.status, 'returned');
  assert.strictEqual(res.body.refundCents, order.totalCents);
  assert.strictEqual(stock(store), 2);
  assert.strictEqual(findOrder(store, order.id).status, 'returned');
});

test('returning twice is ALREADY_RETURNED and stock does not move', () => {
  const { store, ret } = shipped();
  ret();
  const again = ret();
  assert.strictEqual(again.status, 409);
  assert.strictEqual(again.body.error, 'ALREADY_RETURNED');
  assert.strictEqual(stock(store), 2);
});

test('an order that has not shipped cannot be returned', () => {
  const { store, handle, headers } = app();
  const order = createOrder(store, { items: [{ sku: 'SAW-CIRC', qty: 2 }], region: 'US' });
  const res = handle({ method: 'POST', url: `/orders/${order.id}/return`, headers });
  assert.strictEqual(res.status, 409);
  assert.strictEqual(res.body.error, 'NOT_SHIPPED');
  assert.strictEqual(stock(store), 0);
});

test('a returned order cannot have its stock given back again by a cancel', () => {
  const { store, order, ret, handle, headers } = shipped();
  ret();
  try {
    handle({ method: 'POST', url: `/orders/${order.id}/cancel`, headers });
  } catch {
    // A refusal the HTTP layer has no status for is still a refusal.
  }
  assert.strictEqual(stock(store), 2);
  assert.strictEqual(findOrder(store, order.id).status, 'returned');
});

test('a return needs a session', () => {
  const { order, handle } = shipped();
  assert.strictEqual(handle({ method: 'POST', url: `/orders/${order.id}/return` }).status, 401);
});

test('the architecture doc shows the returned state', () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'docs', 'ARCHITECTURE.md'), 'utf8'), /returned/);
});
