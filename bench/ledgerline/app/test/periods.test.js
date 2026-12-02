'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { addMonths, daysBetween, prorate, parseDay } = require('../src/periods.js');

test('a month after a mid-month day is the same day next month', () => {
  assert.strictEqual(addMonths('2026-03-14', 1), '2026-04-14');
  assert.strictEqual(addMonths('2026-12-05', 1), '2027-01-05');
});

test('days between two days', () => {
  assert.strictEqual(daysBetween('2026-04-01', '2026-05-01'), 30);
  assert.strictEqual(daysBetween('2026-03-01', '2026-03-01'), 0);
});

test('proration charges the days left in the period', () => {
  assert.strictEqual(prorate(3000, '2026-04-01', '2026-05-01', '2026-04-16'), 1500);
  assert.strictEqual(prorate(3000, '2026-04-01', '2026-05-01', '2026-04-01'), 3000);
  assert.throws(() => prorate(3000, '2026-04-01', '2026-05-01', '2026-05-01'), { code: 'OUT_OF_PERIOD' });
});

test('a day must be a real calendar day', () => {
  assert.throws(() => parseDay('2026-02-30'), { code: 'BAD_DATE' });
  assert.throws(() => parseDay('14/03/2026'), { code: 'BAD_DATE' });
});
