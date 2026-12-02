'use strict';
// Invoices: drafted, finalized (which books the revenue), then paid or voided.
const { fail } = require('./errors.js');
const { assertMinor, sum } = require('./money.js');
const { parseDay } = require('./periods.js');
const { convert } = require('./fx.js');
const ledger = require('./ledger.js');

const NUMBER_DIGITS = 6;

function invoiceOf(store, invoiceId, accountId) {
  const invoice = store.invoices.get(invoiceId);
  if (!invoice || (accountId && invoice.accountId !== accountId)) fail('NO_INVOICE', `no invoice ${invoiceId}`);
  return invoice;
}

function createDraft(store, accountId, issueDay) {
  const account = store.accounts.get(accountId);
  if (!account) fail('NO_ACCOUNT', `no account ${accountId}`);
  parseDay(issueDay);
  const sequence = store.nextSequence('invoice');
  const invoice = {
    id: `in_${store.invoices.size + 1}`,
    number: `INV-${String(sequence).padStart(NUMBER_DIGITS, '0')}`,
    accountId,
    currency: account.currency,
    issueDay,
    status: 'draft',
    lines: [],
    total: 0,
    paid: 0,
  };
  store.invoices.set(invoice.id, invoice);
  return invoice;
}

function addLine(store, invoiceId, { description, amount }) {
  const invoice = invoiceOf(store, invoiceId);
  if (invoice.status !== 'draft') fail('NOT_DRAFT', `invoice ${invoiceId} is ${invoice.status}`);
  invoice.lines.push({ description: String(description), amount: assertMinor(amount) });
  invoice.total = sum(invoice.lines.map((line) => line.amount));
  return invoice;
}

function finalize(store, invoiceId, accountId) {
  const invoice = invoiceOf(store, invoiceId, accountId);
  if (invoice.status !== 'draft') fail('NOT_DRAFT', `invoice ${invoiceId} is ${invoice.status}`);
  if (invoice.total < 0) fail('NEGATIVE_TOTAL', 'a credit balance is carried to the next invoice, not finalized');
  invoice.status = invoice.total === 0 ? 'paid' : 'open';
  const booked = convert(invoice.total, invoice.currency, store.booksCurrency);
  if (booked > 0) {
    ledger.record(store, [{ account: 'receivable', debit: booked }, { account: 'revenue', credit: booked }], `invoice ${invoice.id}`);
  }
  invoice.booked = booked;
  return invoice;
}

function voidDraft(store, invoiceId, accountId) {
  const invoice = invoiceOf(store, invoiceId, accountId);
  if (invoice.status !== 'draft') fail('NOT_DRAFT', `only a draft can be voided; ${invoiceId} is ${invoice.status}`);
  invoice.status = 'void';
  return invoice;
}

module.exports = { invoiceOf, createDraft, addLine, finalize, voidDraft };
