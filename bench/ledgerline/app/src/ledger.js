'use strict';
// The general ledger, kept in the books currency. Each journal entry is a list of lines, each a
// debit or a credit to one account.
const { fail } = require('./errors.js');
const { assertMinor, sum } = require('./money.js');

const ACCOUNTS = ['cash', 'receivable', 'revenue'];

function record(store, lines, memo) {
  if (!Array.isArray(lines) || lines.length === 0) fail('BAD_ENTRY', 'an entry needs at least one line');
  const normalized = lines.map((line) => {
    if (!ACCOUNTS.includes(line.account)) fail('BAD_ACCOUNT', `unknown account ${line.account}`);
    return { account: line.account, debit: assertMinor(line.debit || 0), credit: assertMinor(line.credit || 0) };
  });
  const entry = { id: store.journal.length + 1, memo: String(memo || ''), lines: normalized };
  store.journal.push(entry);
  return entry;
}

function trialBalance(store) {
  const totals = Object.fromEntries(ACCOUNTS.map((account) => [account, 0]));
  for (const entry of store.journal) {
    for (const line of entry.lines) totals[line.account] += line.debit - line.credit;
  }
  return { totals, balanced: sum(Object.values(totals)) === 0 };
}

module.exports = { ACCOUNTS, record, trialBalance };
