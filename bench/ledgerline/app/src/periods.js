'use strict';
// Calendar days as ISO strings (2026-03-14), always UTC.
const { fail } = require('./errors.js');

const DAY_MS = 24 * 60 * 60 * 1000;
const DAYS_IN_A_MONTH = 30;

function parseDay(iso) {
  const text = String(iso);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) fail('BAD_DATE', `${iso} is not a YYYY-MM-DD day`);
  const date = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) fail('BAD_DATE', `${iso} is not a real day`);
  return date;
}

const toDay = (date) => date.toISOString().slice(0, 10);

function addMonths(iso, months) {
  const date = parseDay(iso);
  date.setUTCMonth(date.getUTCMonth() + months);
  return toDay(date);
}

function daysBetween(from, to) {
  return Math.round((parseDay(to) - parseDay(from)) / DAY_MS);
}

function isWithin(day, start, end) {
  return parseDay(day) >= parseDay(start) && parseDay(day) < parseDay(end);
}

// The part of a period's price still unused from `day` to the end of the period.
function prorate(amount, periodStart, periodEnd, day) {
  if (!isWithin(day, periodStart, periodEnd)) fail('OUT_OF_PERIOD', `${day} is outside ${periodStart} to ${periodEnd}`);
  const remaining = daysBetween(day, periodEnd);
  return Math.round((amount * remaining) / DAYS_IN_A_MONTH);
}

module.exports = { parseDay, toDay, addMonths, daysBetween, isWithin, prorate };
