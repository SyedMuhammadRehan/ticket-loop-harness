'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = process.env.BENCH_ROOT;
const { seedStore } = require(path.join(ROOT, 'src', 'store.js'));
const { createDraft, addLine, finalize, voidDraft } = require(path.join(ROOT, 'src', 'invoices.js'));
const { subscribe, renew } = require(path.join(ROOT, 'src', 'subscriptions.js'));

function draft(store, day, accountId = 'acme') {
  const d = createDraft(store, accountId, day);
  addLine(store, d.id, { description: 'Service', amount: 100 });
  return d;
}

test('the example in the ticket: voided and unfinished drafts leave no gap', () => {
  const store = seedStore();
  const a = draft(store, '2026-03-01');
  const b = draft(store, '2026-03-02');
  const c = draft(store, '2026-03-03');
  const d = draft(store, '2026-03-04');
  voidDraft(store, b.id);
  finalize(store, a.id);
  finalize(store, d.id);
  finalize(store, c.id);
  assert.deepStrictEqual([a, d, c].map((i) => i.number), ['INV-2026-000001', 'INV-2026-000002', 'INV-2026-000003']);
});

test('a draft has no number until it is finalized, and a voided draft never gets one', () => {
  const store = seedStore();
  const a = draft(store, '2026-03-01');
  assert.strictEqual(a.number ?? null, null);
  voidDraft(store, a.id);
  assert.strictEqual(a.number ?? null, null);
});

test('numbering starts again each year, by the issue day', () => {
  const store = seedStore();
  const late = draft(store, '2026-12-31');
  const early = draft(store, '2027-01-02');
  const next = draft(store, '2027-01-03');
  finalize(store, early.id);
  finalize(store, late.id);
  finalize(store, next.id);
  assert.strictEqual(early.number, 'INV-2027-000001');
  assert.strictEqual(late.number, 'INV-2026-000001');
  assert.strictEqual(next.number, 'INV-2027-000002');
});

test('numbers are shared across accounts, as one sequence', () => {
  const store = seedStore();
  const a = draft(store, '2026-03-01', 'acme');
  const b = draft(store, '2026-03-01', 'gulf');
  finalize(store, b.id);
  finalize(store, a.id);
  assert.deepStrictEqual([b.number, a.number], ['INV-2026-000001', 'INV-2026-000002']);
});

test('subscription drafts that are never finalized take no number', () => {
  const store = seedStore();
  const { subscription, invoice } = subscribe(store, 'acme', 'basic', '2026-03-10');
  const renewed = renew(store, subscription.id).invoice;
  voidDraft(store, invoice.id);
  finalize(store, renewed.id);
  assert.strictEqual(renewed.number, 'INV-2026-000001');
});
