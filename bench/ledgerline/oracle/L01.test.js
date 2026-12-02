'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = process.env.BENCH_ROOT;
const { seedStore } = require(path.join(ROOT, 'src', 'store.js'));
const { subscribe, renew, changePlan } = require(path.join(ROOT, 'src', 'subscriptions.js'));

const periodsOf = (store, startDay, renewals) => {
  const { subscription } = subscribe(store, 'acme', 'basic', startDay);
  const out = [[subscription.periodStart, subscription.periodEnd]];
  for (let i = 0; i < renewals; i++) {
    const { subscription: s } = renew(store, subscription.id);
    out.push([s.periodStart, s.periodEnd]);
  }
  return out;
};

test('the example in the ticket: started 31 January, renews 28 February, then 31 March', () => {
  assert.deepStrictEqual(periodsOf(seedStore(), '2026-01-31', 2), [
    ['2026-01-31', '2026-02-28'],
    ['2026-02-28', '2026-03-31'],
    ['2026-03-31', '2026-04-30'],
  ]);
});

test('a leap year ends February on the 29th', () => {
  assert.deepStrictEqual(periodsOf(seedStore(), '2028-01-31', 1), [
    ['2028-01-31', '2028-02-29'],
    ['2028-02-29', '2028-03-31'],
  ]);
});

test('an anchor on the 30th survives February and comes back', () => {
  assert.deepStrictEqual(periodsOf(seedStore(), '2026-01-30', 3).map(([, end]) => end), ['2026-02-28', '2026-03-30', '2026-04-30', '2026-05-30']);
});

test('the anchor day is kept through a year of renewals', () => {
  const periods = periodsOf(seedStore(), '2026-08-31', 12);
  assert.deepStrictEqual(periods.map(([start]) => start), [
    '2026-08-31', '2026-09-30', '2026-10-31', '2026-11-30', '2026-12-31', '2027-01-31',
    '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31', '2027-06-30', '2027-07-31', '2027-08-31',
  ]);
});

test('an upgrade halfway through February is half of each price', () => {
  const store = seedStore();
  const { subscription } = subscribe(store, 'acme', 'basic', '2026-02-01');
  const { invoice } = changePlan(store, subscription.id, 'pro', '2026-02-15');
  assert.deepStrictEqual(invoice.lines.map((l) => l.amount), [-500, 1500]);
});

test('an upgrade in a 31-day period uses 31 days', () => {
  const store = seedStore();
  const { subscription } = subscribe(store, 'acme', 'basic', '2026-03-01');
  const { invoice } = changePlan(store, subscription.id, 'pro', '2026-03-21');
  // 11 of 31 days left: 1000 * 11/31 = 354.84, 3000 * 11/31 = 1064.52
  assert.deepStrictEqual(invoice.lines.map((l) => l.amount), [-355, 1065]);
});

test('an upgrade in the short period after a 31st anchor uses that period', () => {
  const store = seedStore();
  const { subscription } = subscribe(store, 'acme', 'basic', '2026-01-31');
  const { invoice } = changePlan(store, subscription.id, 'pro', '2026-02-14');
  // 14 of 28 days left
  assert.deepStrictEqual(invoice.lines.map((l) => l.amount), [-500, 1500]);
});
