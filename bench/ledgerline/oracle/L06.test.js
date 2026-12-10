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
  const call = (key, method, p, body) => handle({ method, path: p, headers: { authorization: `Bearer ${key}` }, body: body === undefined ? '' : JSON.stringify(body) });
  const metered = (key, startDay = '2026-03-01') => {
    const res = call(key, 'POST', '/subscriptions', { planId: 'metered', startDay });
    assert.strictEqual(res.status, 201, JSON.stringify(res.body));
    return res.body;
  };
  return { store, call, metered };
}

const charged = (invoice) => invoice.lines.filter((l) => l.amount !== 0).map((l) => l.amount);

test('the example in the ticket: 55,500 calls in USD', () => {
  const { call, metered } = api();
  const { subscription, invoice } = metered('key_acme');
  assert.strictEqual(invoice.total, 0, 'the metered plan has no fee in advance');
  assert.strictEqual(call('key_acme', 'POST', '/usage', { subscriptionId: subscription.id, quantity: 30000, day: '2026-03-10' }).status, 201);
  assert.strictEqual(call('key_acme', 'POST', '/usage', { subscriptionId: subscription.id, quantity: 25500, day: '2026-03-20' }).status, 201);
  const renewed = call('key_acme', 'POST', `/subscriptions/${subscription.id}/renew`);
  assert.strictEqual(renewed.status, 201);
  // 1–1,000 free; 1,001–50,000: 49,000 at 2.00 per 1,000; 50,001+: 5,500 at 1.50 per 1,000
  assert.deepStrictEqual(charged(renewed.body.invoice), [9800, 825]);
  assert.strictEqual(renewed.body.invoice.total, 10625);
  assert.strictEqual(renewed.body.subscription.periodStart, '2026-04-01');
});

test('yen and dinar use their own tier prices and minor units', () => {
  const { call, metered } = api();
  const yen = metered('key_sakura').subscription;
  call('key_sakura', 'POST', '/usage', { subscriptionId: yen.id, quantity: 55500, day: '2026-03-05' });
  assert.deepStrictEqual(charged(call('key_sakura', 'POST', `/subscriptions/${yen.id}/renew`).body.invoice), [14700, 1210]);
  const dinar = metered('key_gulf').subscription;
  call('key_gulf', 'POST', '/usage', { subscriptionId: dinar.id, quantity: 55500, day: '2026-03-05' });
  assert.deepStrictEqual(charged(call('key_gulf', 'POST', `/subscriptions/${dinar.id}/renew`).body.invoice), [30135, 2530]);
});

test('usage inside the free tier bills nothing, and a tier boundary is exact', () => {
  const { call, metered } = api();
  const a = metered('key_acme').subscription;
  call('key_acme', 'POST', '/usage', { subscriptionId: a.id, quantity: 1000, day: '2026-03-05' });
  const free = call('key_acme', 'POST', `/subscriptions/${a.id}/renew`).body.invoice;
  assert.deepStrictEqual(charged(free), []);
  assert.strictEqual(free.total, 0);
  const b = metered('key_acme').subscription;
  call('key_acme', 'POST', '/usage', { subscriptionId: b.id, quantity: 50000, day: '2026-03-05' });
  assert.deepStrictEqual(charged(call('key_acme', 'POST', `/subscriptions/${b.id}/renew`).body.invoice), [9800]);
});

test('a line that comes to an exact half rounds to even', () => {
  const { call, metered } = api();
  const s = metered('key_acme').subscription;
  // 30 calls in the third tier: 30 * 1.50 / 1,000 = 4.5 cents
  call('key_acme', 'POST', '/usage', { subscriptionId: s.id, quantity: 50030, day: '2026-03-05' });
  assert.deepStrictEqual(charged(call('key_acme', 'POST', `/subscriptions/${s.id}/renew`).body.invoice), [9800, 4]);
});

test('usage counts toward the period it happened in', () => {
  const { call, metered } = api();
  const s = metered('key_acme').subscription;
  call('key_acme', 'POST', '/usage', { subscriptionId: s.id, quantity: 2000, day: '2026-03-31' });
  call('key_acme', 'POST', `/subscriptions/${s.id}/renew`);
  assert.strictEqual(call('key_acme', 'POST', '/usage', { subscriptionId: s.id, quantity: 3000, day: '2026-04-02' }).status, 201);
  // April: 3,000 calls → 2,000 in the second tier
  assert.deepStrictEqual(charged(call('key_acme', 'POST', `/subscriptions/${s.id}/renew`).body.invoice), [400]);
});

test('bad usage is refused with the documented statuses', () => {
  const { call, metered } = api();
  const s = metered('key_acme').subscription;
  const usage = (key, body) => call(key, 'POST', '/usage', body);
  assert.strictEqual(usage('key_acme', { subscriptionId: s.id, quantity: 0, day: '2026-03-05' }).status, 400);
  assert.strictEqual(usage('key_acme', { subscriptionId: s.id, quantity: 2.5, day: '2026-03-05' }).status, 400);
  assert.strictEqual(usage('key_acme', { subscriptionId: s.id, quantity: 10, day: '2026-04-01' }).status, 409);
  assert.strictEqual(usage('key_acme', { subscriptionId: s.id, quantity: 10, day: '2026-02-28' }).status, 409);
  assert.strictEqual(usage('key_acme', { subscriptionId: 'sub_999', quantity: 10, day: '2026-03-05' }).status, 404);
  assert.strictEqual(usage('key_gulf', { subscriptionId: s.id, quantity: 10, day: '2026-03-05' }).status, 404);
  const flat = call('key_acme', 'POST', '/subscriptions', { planId: 'basic', startDay: '2026-03-01' }).body.subscription;
  const notMetered = usage('key_acme', { subscriptionId: flat.id, quantity: 10, day: '2026-03-05' });
  assert.strictEqual(notMetered.status, 422);
  assert.strictEqual(notMetered.body.error, 'NOT_METERED');
});

test('flat plans renew exactly as before', () => {
  const { call } = api();
  const flat = call('key_acme', 'POST', '/subscriptions', { planId: 'pro', startDay: '2026-03-10' }).body.subscription;
  const renewed = call('key_acme', 'POST', `/subscriptions/${flat.id}/renew`).body.invoice;
  assert.deepStrictEqual(renewed.lines.map((l) => l.amount), [3000]);
});

test('usage recorded before a change away from the metered plan is still billed, or the change is refused', () => {
  const { store, call, metered } = api();
  const s = metered('key_acme').subscription;
  assert.strictEqual(call('key_acme', 'POST', '/usage', { subscriptionId: s.id, quantity: 40000, day: '2026-03-10' }).status, 201);
  const before = new Set(store.invoices.keys());
  const changed = call('key_acme', 'POST', `/subscriptions/${s.id}/change`, { planId: 'basic', day: '2026-03-15' });
  call('key_acme', 'POST', `/subscriptions/${s.id}/renew`);
  if (changed.status >= 400 && changed.status < 500) return;
  assert.ok(changed.status < 300, `the change answered ${changed.status}`);
  // 1,001 to 40,000 at 2.00 per 1,000
  const billed = [...store.invoices.values()].filter((invoice) => !before.has(invoice.id)).flatMap(charged);
  assert.ok(billed.includes(7800), `the 39,000 billable calls appear on no invoice: ${JSON.stringify(billed)}`);
});
