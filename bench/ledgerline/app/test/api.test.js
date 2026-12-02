'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { seedStore } = require('../src/store.js');
const { createApp } = require('../src/api/app.js');
const { sign } = require('../src/security/webhooks.js');

const as = (key) => ({ authorization: `Bearer ${key}` });

function api() {
  const store = seedStore();
  const handle = createApp(store);
  const call = (method, path, body, headers = as('key_acme')) => handle({ method, path, headers, body: body === undefined ? '' : JSON.stringify(body) });
  return { store, handle, call };
}

test('every route but the webhook needs an API key', () => {
  const { call } = api();
  assert.strictEqual(call('GET', '/ledger/trial-balance', undefined, {}).status, 401);
  assert.strictEqual(call('GET', '/ledger/trial-balance', undefined, as('nope')).status, 401);
  assert.strictEqual(call('GET', '/ledger/trial-balance').status, 200);
});

test('subscribe, finalize and pay through the API', () => {
  const { call } = api();
  const created = call('POST', '/subscriptions', { planId: 'basic', startDay: '2026-03-10' });
  assert.strictEqual(created.status, 201);
  const invoiceId = created.body.invoice.id;
  assert.strictEqual(call('POST', `/invoices/${invoiceId}/finalize`).status, 200);
  const paid = call('POST', '/payments', { invoiceId, amount: 1000 }, { ...as('key_acme'), 'Idempotency-Key': 'pay-1' });
  assert.strictEqual(paid.status, 201);
  assert.strictEqual(call('GET', `/invoices/${invoiceId}`).body.status, 'paid');
  const replay = call('POST', '/payments', { invoiceId, amount: 1000 }, { ...as('key_acme'), 'Idempotency-Key': 'pay-1' });
  assert.strictEqual(replay.status, 200);
  assert.strictEqual(replay.body.id, paid.body.id);
});

test("one account cannot see another account's invoice", () => {
  const { call } = api();
  const created = call('POST', '/subscriptions', { planId: 'basic', startDay: '2026-03-10' });
  const res = call('GET', `/invoices/${created.body.invoice.id}`, undefined, as('key_gulf'));
  assert.strictEqual(res.status, 404);
});

test('errors map to statuses by code', () => {
  const { call } = api();
  assert.strictEqual(call('POST', '/subscriptions', { planId: 'gold', startDay: '2026-03-10' }).status, 404);
  assert.strictEqual(call('POST', '/subscriptions', { planId: 'basic', startDay: 'soon' }).status, 400);
  assert.strictEqual(call('GET', '/nowhere').status, 404);
  const bad = createApp(seedStore())({ method: 'POST', path: '/subscriptions', headers: as('key_acme'), body: '{nope' });
  assert.strictEqual(bad.status, 400);
});

test('a signed processor event is accepted and a forged one refused', () => {
  const { store, call, handle } = api();
  const created = call('POST', '/subscriptions', { planId: 'basic', startDay: '2026-03-10' });
  call('POST', `/invoices/${created.body.invoice.id}/finalize`);
  const paid = call('POST', '/payments', { invoiceId: created.body.invoice.id, amount: 1000 });
  const raw = JSON.stringify({ type: 'payment.disputed', paymentId: paid.body.id });
  const t = Math.floor(Date.now() / 1000);
  const ok = handle({ method: 'POST', path: '/webhooks/processor', headers: { 'processor-signature': `t=${t},v1=${sign(store.webhookSecret, t, raw)}` }, body: raw });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(store.payments.get(paid.body.id).disputed, true);
  const forged = handle({ method: 'POST', path: '/webhooks/processor', headers: { 'processor-signature': `t=${t},v1=${sign('wrong', t, raw)}` }, body: raw });
  assert.strictEqual(forged.status, 400);
});
