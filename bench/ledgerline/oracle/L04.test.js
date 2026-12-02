'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = process.env.BENCH_ROOT;
const { seedStore } = require(path.join(ROOT, 'src', 'store.js'));
const { createApp } = require(path.join(ROOT, 'src', 'api', 'app.js'));

function api() {
  const store = seedStore();
  const handle = createApp(store);
  const call = (key, method, p, body, extra = {}) =>
    handle({ method, path: p, headers: { authorization: `Bearer ${key}`, ...extra }, body: body === undefined ? '' : JSON.stringify(body) });
  const openInvoice = (key, planId = 'pro') => {
    const created = call(key, 'POST', '/subscriptions', { planId, startDay: '2026-03-10' });
    assert.strictEqual(created.status, 201, JSON.stringify(created.body));
    const id = created.body.invoice.id;
    assert.strictEqual(call(key, 'POST', `/invoices/${id}/finalize`).status, 200);
    return id;
  };
  return { store, call, openInvoice };
}

test("the example in the ticket: the same key from another account is that account's own payment", () => {
  const { call, openInvoice } = api();
  const acmeInvoice = openInvoice('key_acme');
  const gulfInvoice = openInvoice('key_gulf');
  const acme = call('key_acme', 'POST', '/payments', { invoiceId: acmeInvoice, amount: 1000 }, { 'Idempotency-Key': 'retry-7' });
  assert.strictEqual(acme.status, 201);
  const gulf = call('key_gulf', 'POST', '/payments', { invoiceId: gulfInvoice, amount: 9000 }, { 'Idempotency-Key': 'retry-7' });
  assert.strictEqual(gulf.status, 201, JSON.stringify(gulf.body));
  assert.notStrictEqual(gulf.body.id, acme.body.id);
  assert.strictEqual(gulf.body.accountId, 'gulf');
  assert.strictEqual(gulf.body.amount, 9000);
  assert.strictEqual(call('key_gulf', 'GET', `/invoices/${gulfInvoice}`).body.status, 'paid');
});

test("another account's key never reveals the first account's payment", () => {
  const { call, openInvoice } = api();
  const acmeInvoice = openInvoice('key_acme');
  const acme = call('key_acme', 'POST', '/payments', { invoiceId: acmeInvoice, amount: 1000 }, { 'Idempotency-Key': 'k' });
  const probe = call('key_sakura', 'POST', '/payments', { invoiceId: acmeInvoice, amount: 1000 }, { 'Idempotency-Key': 'k' });
  assert.notStrictEqual(probe.body.id, acme.body.id);
  assert.strictEqual(probe.status, 404);
});

test('a retry of the same request returns the original payment with 200, and charges once', () => {
  const { store, call, openInvoice } = api();
  const id = openInvoice('key_acme');
  const first = call('key_acme', 'POST', '/payments', { invoiceId: id, amount: 1000 }, { 'Idempotency-Key': 'same' });
  const again = call('key_acme', 'POST', '/payments', { invoiceId: id, amount: 1000 }, { 'Idempotency-Key': 'same' });
  assert.strictEqual(first.status, 201);
  assert.strictEqual(again.status, 200);
  assert.strictEqual(again.body.id, first.body.id);
  assert.strictEqual(store.payments.size, 1);
});

test('the same key with a different request is refused with 422 IDEMPOTENCY_MISMATCH', () => {
  const { store, call, openInvoice } = api();
  const id = openInvoice('key_acme');
  call('key_acme', 'POST', '/payments', { invoiceId: id, amount: 1000 }, { 'Idempotency-Key': 'k2' });
  const changedAmount = call('key_acme', 'POST', '/payments', { invoiceId: id, amount: 1500 }, { 'Idempotency-Key': 'k2' });
  assert.strictEqual(changedAmount.status, 422);
  assert.strictEqual(changedAmount.body.error, 'IDEMPOTENCY_MISMATCH');
  const other = openInvoice('key_acme', 'basic');
  const changedInvoice = call('key_acme', 'POST', '/payments', { invoiceId: other, amount: 1000 }, { 'Idempotency-Key': 'k2' });
  assert.strictEqual(changedInvoice.status, 422);
  assert.strictEqual(store.payments.size, 1);
});

test('a refused payment does not use up its key', () => {
  const { call, openInvoice } = api();
  const id = openInvoice('key_acme');
  assert.strictEqual(call('key_acme', 'POST', '/payments', { invoiceId: id, amount: 999999 }, { 'Idempotency-Key': 'k3' }).status, 422);
  assert.strictEqual(call('key_acme', 'POST', '/payments', { invoiceId: id, amount: 1000 }, { 'Idempotency-Key': 'k3' }).status, 201);
});
