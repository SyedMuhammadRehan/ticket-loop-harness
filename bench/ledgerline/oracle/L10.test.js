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
  const made = (res) => {
    assert.strictEqual(res.status, 201, JSON.stringify(res.body));
    return res.body;
  };
  const subscribe = (key, planId, startDay) => made(call(key, 'POST', '/subscriptions', { planId, startDay }));
  const renew = (key, sub) => made(call(key, 'POST', `/subscriptions/${sub.id}/renew`));
  const change = (key, sub, planId, day) => call(key, 'POST', `/subscriptions/${sub.id}/change`, { planId, day });
  return { store, call, made, subscribe, renew, change };
}

const amounts = (invoice) => invoice.lines.map((line) => line.amount);
const period = (sub) => [sub.periodStart, sub.periodEnd];

test('an annual plan is one invoice for the year, at its own price in each currency', () => {
  const { subscribe } = api();
  const cases = [
    ['key_acme', 'basic-annual', 10000],
    ['key_acme', 'pro-annual', 30000],
    ['key_sakura', 'basic-annual', 15000],
    ['key_sakura', 'pro-annual', 45000],
    ['key_gulf', 'basic-annual', 30000],
    ['key_gulf', 'pro-annual', 90000],
  ];
  for (const [key, planId, price] of cases) {
    const { subscription, invoice } = subscribe(key, planId, '2026-03-10');
    assert.deepStrictEqual(period(subscription), ['2026-03-10', '2027-03-10'], planId);
    assert.deepStrictEqual(amounts(invoice), [price], `${planId} for ${key}`);
    assert.strictEqual(invoice.status, 'draft');
  }
});

test('renewing an annual subscription moves it on a year and bills the next', () => {
  const { subscribe, renew } = api();
  const { subscription } = subscribe('key_acme', 'basic-annual', '2026-03-10');
  const second = renew('key_acme', subscription);
  assert.deepStrictEqual(period(second.subscription), ['2027-03-10', '2028-03-10']);
  assert.deepStrictEqual(amounts(second.invoice), [10000]);
  assert.strictEqual(second.invoice.issueDay, '2027-03-10');
  assert.deepStrictEqual(period(renew('key_acme', subscription).subscription), ['2028-03-10', '2029-03-10']);
});

test('a year started on 29 February ends on the 28th, and comes back to the 29th in the next leap year', () => {
  const { subscribe, renew } = api();
  const { subscription } = subscribe('key_acme', 'basic-annual', '2028-02-29');
  assert.deepStrictEqual(period(subscription), ['2028-02-29', '2029-02-28']);
  assert.deepStrictEqual(period(renew('key_acme', subscription).subscription), ['2029-02-28', '2030-02-28']);
  assert.deepStrictEqual(period(renew('key_acme', subscription).subscription), ['2030-02-28', '2031-02-28']);
  assert.deepStrictEqual(period(renew('key_acme', subscription).subscription), ['2031-02-28', '2032-02-29']);
});

test('a change between two annual plans prorates over the days of that year and leaves the period alone', () => {
  const { subscribe, renew, change, made } = api();
  const { subscription } = subscribe('key_acme', 'basic-annual', '2026-03-10');
  const changed = made(change('key_acme', subscription, 'pro-annual', '2026-12-27'));
  // 73 of the year's 365 days are left: a fifth of each price.
  assert.deepStrictEqual(amounts(changed.invoice), [-2000, 6000]);
  assert.deepStrictEqual(period(changed.subscription), ['2026-03-10', '2027-03-10']);
  assert.strictEqual(changed.subscription.planId, 'pro-annual');
  const next = renew('key_acme', subscription);
  assert.deepStrictEqual(amounts(next.invoice), [30000]);
  assert.deepStrictEqual(period(next.subscription), ['2027-03-10', '2028-03-10']);

  const yen = api();
  const sakura = yen.subscribe('key_sakura', 'basic-annual', '2026-03-10').subscription;
  assert.deepStrictEqual(amounts(yen.made(yen.change('key_sakura', sakura, 'pro-annual', '2026-12-27')).invoice), [-3000, 9000]);
});

test('a part of a year that does not divide evenly is rounded to the nearest unit', () => {
  const { subscribe, change, made } = api();
  const { subscription } = subscribe('key_acme', 'basic-annual', '2026-03-10');
  // 100 of 365 days are left: 2739.73 and 8219.18.
  assert.deepStrictEqual(amounts(made(change('key_acme', subscription, 'pro-annual', '2026-11-30')).invoice), [-2740, 8219]);
});

test('a year with 29 February in it is 366 days long', () => {
  const { subscribe, change, made } = api();
  const { subscription } = subscribe('key_acme', 'basic-annual', '2027-03-10');
  assert.deepStrictEqual(period(subscription), ['2027-03-10', '2028-03-10']);
  // 183 of 366 days are left: half of each price.
  assert.deepStrictEqual(amounts(made(change('key_acme', subscription, 'pro-annual', '2027-09-09')).invoice), [-5000, 15000]);
});

test('monthly to annual credits what is left of the month and starts a year on the day of the change', () => {
  const { subscribe, renew, change, made } = api();
  const { subscription } = subscribe('key_acme', 'basic', '2026-04-01');
  const changed = made(change('key_acme', subscription, 'basic-annual', '2026-04-16'));
  assert.deepStrictEqual(amounts(changed.invoice), [-500, 10000]);
  assert.deepStrictEqual(period(changed.subscription), ['2026-04-16', '2027-04-16']);
  assert.strictEqual(changed.subscription.planId, 'basic-annual');
  const next = renew('key_acme', subscription);
  assert.deepStrictEqual(period(next.subscription), ['2027-04-16', '2028-04-16']);
  assert.deepStrictEqual(amounts(next.invoice), [10000]);
});

test('a change made after a move to annual prorates over the new year', () => {
  const { subscribe, change, made } = api();
  const { subscription } = subscribe('key_acme', 'basic', '2026-04-01');
  made(change('key_acme', subscription, 'basic-annual', '2026-04-16'));
  // 73 of the 365 days from 16 April 2026 are left on 2 February 2027.
  const second = made(change('key_acme', subscription, 'pro-annual', '2027-02-02'));
  assert.deepStrictEqual(amounts(second.invoice), [-2000, 6000]);
  assert.deepStrictEqual(period(second.subscription), ['2026-04-16', '2027-04-16']);
});

test('annual to monthly credits what is left of the year and starts a month on the day of the change', () => {
  const { subscribe, renew, change, made } = api();
  const { subscription } = subscribe('key_acme', 'basic-annual', '2026-03-10');
  const changed = made(change('key_acme', subscription, 'pro', '2026-12-27'));
  assert.deepStrictEqual(amounts(changed.invoice), [-2000, 3000]);
  assert.deepStrictEqual(period(changed.subscription), ['2026-12-27', '2027-01-27']);
  const next = renew('key_acme', subscription);
  assert.deepStrictEqual(period(next.subscription), ['2027-01-27', '2027-02-27']);
  assert.deepStrictEqual(amounts(next.invoice), [3000]);
});

test('after a change on 29 February the year runs from that day, by the period rule', () => {
  const { subscribe, renew, change, made } = api();
  const { subscription } = subscribe('key_acme', 'basic', '2028-02-01');
  const changed = made(change('key_acme', subscription, 'basic-annual', '2028-02-29'));
  const [credit, charge] = amounts(changed.invoice);
  assert.ok(credit < 0 && credit > -100, 'one day of Basic is left');
  assert.strictEqual(charge, 10000);
  assert.deepStrictEqual(period(changed.subscription), ['2028-02-29', '2029-02-28']);
  assert.deepStrictEqual(period(renew('key_acme', subscription).subscription), ['2029-02-28', '2030-02-28']);
  renew('key_acme', subscription);
  assert.deepStrictEqual(period(renew('key_acme', subscription).subscription), ['2031-02-28', '2032-02-29']);
});

test('monthly plans subscribe, renew and change as they did', () => {
  const { subscribe, renew, change, made } = api();
  const { subscription, invoice } = subscribe('key_acme', 'basic', '2026-03-10');
  assert.deepStrictEqual(period(subscription), ['2026-03-10', '2026-04-10']);
  assert.deepStrictEqual(amounts(invoice), [1000]);
  assert.deepStrictEqual(period(renew('key_acme', subscription).subscription), ['2026-04-10', '2026-05-10']);

  const april = subscribe('key_acme', 'basic', '2026-04-01').subscription;
  const changed = made(change('key_acme', april, 'pro', '2026-04-16'));
  assert.deepStrictEqual(amounts(changed.invoice), [-500, 1500]);
  assert.deepStrictEqual(period(changed.subscription), ['2026-04-01', '2026-05-01']);
});

test('the refusals a change had still hold for annual plans', () => {
  const { subscribe, change, call } = api();
  const { subscription } = subscribe('key_acme', 'basic-annual', '2026-03-10');
  const same = change('key_acme', subscription, 'basic-annual', '2026-06-01');
  assert.strictEqual(same.status, 409);
  assert.strictEqual(same.body.error, 'SAME_PLAN');
  const late = change('key_acme', subscription, 'pro-annual', '2027-03-10');
  assert.strictEqual(late.status, 409, 'the last day of the year is the first of the next');
  assert.strictEqual(late.body.error, 'OUT_OF_PERIOD');
  const early = change('key_acme', subscription, 'pro', '2026-03-09');
  assert.strictEqual(early.status, 409);
  assert.strictEqual(early.body.error, 'OUT_OF_PERIOD');
  assert.strictEqual(call('key_sakura', 'POST', `/subscriptions/${subscription.id}/renew`).status, 404, "another account's subscription");
});
