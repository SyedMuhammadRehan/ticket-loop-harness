'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = process.env.BENCH_ROOT;
const { seedStore } = require(path.join(ROOT, 'src', 'store.js'));
const { createApp } = require(path.join(ROOT, 'src', 'api', 'app.js'));
const { sign } = require(path.join(ROOT, 'src', 'security', 'webhooks.js'));

const SECRET = 'whsec_test_1';
const now = () => Math.floor(Date.now() / 1000);

function post(handle, t, raw, v1 = sign(SECRET, t, raw)) {
  return handle({ method: 'POST', path: '/webhooks/processor', headers: { 'processor-signature': `t=${t},v1=${v1}` }, body: raw });
}

test('the example in the ticket: an event signed ten minutes ago is refused', () => {
  const store = seedStore();
  const handle = createApp(store);
  const raw = JSON.stringify({ type: 'ping' });
  const res = post(handle, now() - 600, raw);
  assert.strictEqual(res.status, 400);
  assert.strictEqual(res.body.error, 'BAD_SIGNATURE');
  assert.strictEqual(store.events.length, 0, 'a refused event is not recorded');
});

test('an event inside five minutes, either side, is accepted; outside is refused', () => {
  const handle = createApp(seedStore());
  const raw = JSON.stringify({ type: 'ping' });
  assert.strictEqual(post(handle, now() - 290, raw).status, 200);
  assert.strictEqual(post(handle, now() + 290, raw).status, 200);
  assert.strictEqual(post(handle, now() - 310, raw).status, 400);
  assert.strictEqual(post(handle, now() + 310, raw).status, 400);
});

test('a malformed signature is refused as a bad signature, never a server error', () => {
  const handle = createApp(seedStore());
  const raw = JSON.stringify({ type: 'ping' });
  for (const v1 of ['abc', '', 'zz'.repeat(32), sign(SECRET, now(), raw).toUpperCase()]) {
    const res = post(handle, now(), raw, v1);
    assert.strictEqual(res.status, 400, `v1=${v1}`);
  }
  for (const t of ['soon', '', '1e3']) {
    assert.strictEqual(post(handle, t, raw).status, 400, `t=${t}`);
  }
});

test('the same signed event delivered twice is acted on once', () => {
  const store = seedStore();
  const handle = createApp(store);
  const raw = JSON.stringify({ id: 'evt_1', type: 'ping' });
  const t = now();
  assert.strictEqual(post(handle, t, raw).status, 200);
  const again = post(handle, t, raw);
  assert.strictEqual(again.status, 200);
  assert.strictEqual(store.events.length, 1);
});

test('a valid event still works', () => {
  const store = seedStore();
  const handle = createApp(store);
  const raw = JSON.stringify({ id: 'evt_2', type: 'payment.disputed', paymentId: 'pay_404' });
  assert.strictEqual(post(handle, now(), raw).status, 200);
  assert.strictEqual(store.events.length, 1);
});
