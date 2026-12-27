'use strict';
// Reference changes for L09 to L11, in the form solutions.js uses. Never copied into a generated repo.

const DUNNING =
  "'use strict';\n" +
  '// Overdue invoices: an account that owes is held back, and an invoice nobody will pay is written off.\n' +
  "const { fail } = require('./errors.js');\n" +
  "const { parseDay, daysBetween } = require('./periods.js');\n" +
  "const { sum } = require('./money.js');\n" +
  "const ledger = require('./ledger.js');\n\n" +
  'const OVERDUE_DAYS = 14;\n' +
  'const WRITE_OFF_DAYS = 60;\n\n' +
  'function accountOf(store, accountId) {\n' +
  '  const account = store.accounts.get(accountId);\n' +
  "  if (!account) fail('NO_ACCOUNT', `no account ${accountId}`);\n" +
  '  return account;\n' +
  '}\n\n' +
  "const openInvoices = (store, accountId) => [...store.invoices.values()].filter((invoice) => invoice.accountId === accountId && invoice.status === 'open');\n" +
  'const olderThan = (invoices, day, days) => invoices.filter((invoice) => daysBetween(invoice.issueDay, day) >= days);\n\n' +
  '// Each amount was converted once, when it was booked, so what is left in receivable is what was\n' +
  '// booked less what was collected, not a new conversion of the unpaid part.\n' +
  'function writeOff(store, invoice) {\n' +
  '  const collected = sum([...store.payments.values()].filter((payment) => payment.invoiceId === invoice.id).map((payment) => payment.settled));\n' +
  '  const left = invoice.booked - collected;\n' +
  "  if (left > 0) ledger.record(store, [{ account: 'revenue', debit: left }, { account: 'receivable', credit: left }], `write-off of ${invoice.id}`);\n" +
  "  invoice.status = 'uncollectible';\n" +
  '}\n\n' +
  'function run(store, accountId, day) {\n' +
  '  const account = accountOf(store, accountId);\n' +
  '  parseDay(day);\n' +
  '  const writtenOff = olderThan(openInvoices(store, accountId), day, WRITE_OFF_DAYS);\n' +
  '  for (const invoice of writtenOff) writeOff(store, invoice);\n' +
  '  const overdue = olderThan(openInvoices(store, accountId), day, OVERDUE_DAYS);\n' +
  "  if (writtenOff.length) account.status = 'suspended';\n" +
  "  else if (account.status !== 'suspended') account.status = overdue.length ? 'past_due' : 'active';\n" +
  '  account.dunnedOn = day;\n' +
  '  return { status: account.status, overdue: overdue.map((invoice) => invoice.id), writtenOff: writtenOff.map((invoice) => invoice.id) };\n' +
  '}\n\n' +
  '// Overdue is judged as of the last run: a payment has no day of its own.\n' +
  'function invoiceSettled(store, accountId) {\n' +
  '  const account = accountOf(store, accountId);\n' +
  "  if (account.status === 'past_due' && olderThan(openInvoices(store, accountId), account.dunnedOn, OVERDUE_DAYS).length === 0) account.status = 'active';\n" +
  '}\n\n' +
  'function assertMayRenew(store, accountId) {\n' +
  "  if (accountOf(store, accountId).status === 'suspended') fail('SUSPENDED', 'an invoice of this account was written off');\n" +
  '}\n\n' +
  'function assertMayBuy(store, accountId) {\n' +
  '  assertMayRenew(store, accountId);\n' +
  "  if (accountOf(store, accountId).status === 'past_due') fail('PAST_DUE', 'this account has an overdue invoice');\n" +
  '}\n\n' +
  'module.exports = { OVERDUE_DAYS, WRITE_OFF_DAYS, run, invoiceSettled, assertMayRenew, assertMayBuy };\n';

const seeded = (id, name, currency) => ({
  file: 'src/store.js',
  find: `{ id: '${id}', name: '${name}', currency: '${currency}' }`,
  replace: `{ id: '${id}', name: '${name}', currency: '${currency}', status: 'active' }`,
});

const L11 = [
  { file: 'src/dunning.js', create: DUNNING },
  seeded('acme', 'Acme Corp', 'USD'),
  seeded('sakura', 'Sakura KK', 'JPY'),
  seeded('gulf', 'Gulf Trading', 'KWD'),
  {
    file: 'src/subscriptions.js',
    find: "const { createDraft, addLine } = require('./invoices.js');",
    replace: "const { createDraft, addLine } = require('./invoices.js');\nconst { assertMayBuy, assertMayRenew } = require('./dunning.js');",
  },
  {
    file: 'src/subscriptions.js',
    find: '  const plan = planOf(store, planId, account.currency);\n  parseDay(startDay);',
    replace: '  assertMayBuy(store, accountId);\n  const plan = planOf(store, planId, account.currency);\n  parseDay(startDay);',
  },
  {
    file: 'src/subscriptions.js',
    find: '  const plan = planOf(store, sub.planId, sub.currency);\n  sub.periodStart = sub.periodEnd;',
    replace: '  assertMayRenew(store, sub.accountId);\n  const plan = planOf(store, sub.planId, sub.currency);\n  sub.periodStart = sub.periodEnd;',
  },
  {
    file: 'src/subscriptions.js',
    find: "  if (planId === sub.planId) fail('SAME_PLAN', `already on ${planId}`);",
    replace: "  assertMayBuy(store, sub.accountId);\n  if (planId === sub.planId) fail('SAME_PLAN', `already on ${planId}`);",
  },
  {
    file: 'src/payments.js',
    find: "const ledger = require('./ledger.js');",
    replace: "const ledger = require('./ledger.js');\nconst { invoiceSettled } = require('./dunning.js');",
  },
  {
    file: 'src/payments.js',
    find: "  if (invoice.paid === invoice.total) invoice.status = 'paid';",
    replace: "  if (invoice.paid === invoice.total) {\n    invoice.status = 'paid';\n    invoiceSettled(store, invoice.accountId);\n  }",
  },
  {
    file: 'src/api/app.js',
    find: "const { trialBalance } = require('../ledger.js');",
    replace: "const { trialBalance } = require('../ledger.js');\nconst dunning = require('../dunning.js');",
  },
  { file: 'src/api/app.js', find: '  SAME_PLAN: 409,\n', replace: '  SAME_PLAN: 409,\n  PAST_DUE: 409,\n  SUSPENDED: 409,\n' },
  {
    file: 'src/api/app.js',
    find: "  ['GET', /^\\/ledger\\/trial-balance$/,",
    replace:
      "  ['POST', /^\\/dunning\\/run$/, (store, account, body) => ({ status: 200, body: dunning.run(store, account, body.day) })],\n" +
      "  ['GET', /^\\/account$/, (store, account) => {\n" +
      '    const { id, name, currency, status } = store.accounts.get(account);\n' +
      '    return { status: 200, body: { id, name, currency, status } };\n' +
      '  }],\n' +
      "  ['GET', /^\\/ledger\\/trial-balance$/,",
  },
  {
    file: 'docs/ARCHITECTURE.md',
    find: '## Payments\n',
    replace:
      '## Overdue invoices\n\n' +
      '- `POST /dunning/run` with a day applies these rules to the calling account. An open invoice is\n' +
      '  overdue 14 days after its issue day, and written off (`uncollectible`) 60 days after it.\n' +
      '- A write-off debits revenue and credits receivable by what was booked for the invoice less what\n' +
      '  its payments settled, so nothing of it is left in receivable.\n' +
      '- An account is `active`, `past_due` (an overdue invoice: no new subscription or plan change, 409\n' +
      '  `PAST_DUE`) or `suspended` (an invoice written off: no new subscription, renewal or change, 409\n' +
      '  `SUSPENDED`, for good). Paying the last overdue invoice makes a past-due account active.\n' +
      '  `GET /account` shows the status.\n\n' +
      '## Payments\n',
  },
];

const L09 = [
  { file: 'src/store.js', find: '    refunds: new Map(),\n', replace: '    refunds: new Map(),\n    credits: new Map(),\n' },
  { file: 'src/invoices.js', find: '    total: 0,\n    paid: 0,\n', replace: '    total: 0,\n    paid: 0,\n    credited: 0,\n' },
  {
    file: 'src/invoices.js',
    find:
      "  if (invoice.total < 0) fail('NEGATIVE_TOTAL', 'a credit balance is carried to the next invoice, not finalized');\n" +
      "  invoice.status = invoice.total === 0 ? 'paid' : 'open';\n",
    replace:
      '  const credit = store.credits.get(invoice.accountId) || 0;\n' +
      '  if (invoice.total < 0) {\n' +
      '    // Revenue given back. The customer is owed it, so receivable goes down, below zero if need be.\n' +
      '    const given = convert(-invoice.total, invoice.currency, store.booksCurrency);\n' +
      "    if (given > 0) ledger.record(store, [{ account: 'revenue', debit: given }, { account: 'receivable', credit: given }], `credit note ${invoice.id}`);\n" +
      '    store.credits.set(invoice.accountId, credit - invoice.total);\n' +
      "    invoice.status = 'paid';\n" +
      '    invoice.booked = -given;\n' +
      '    return invoice;\n' +
      '  }\n' +
      '  // Credit is already in receivable, so using it books nothing beyond the invoice itself.\n' +
      '  invoice.credited = Math.min(credit, invoice.total);\n' +
      '  if (invoice.credited > 0) store.credits.set(invoice.accountId, credit - invoice.credited);\n' +
      "  invoice.status = invoice.credited === invoice.total ? 'paid' : 'open';\n",
  },
  {
    file: 'src/payments.js',
    find: "  if (invoice.paid + amount > invoice.total) fail('OVERPAY', `${amount} is more than the ${invoice.total - invoice.paid} due`);",
    replace:
      '  const due = invoice.total - invoice.credited - invoice.paid;\n' +
      "  if (amount > due) fail('OVERPAY', `${amount} is more than the ${due} due`);",
  },
  {
    file: 'src/payments.js',
    find: "  if (invoice.paid === invoice.total) invoice.status = 'paid';",
    replace: "  if (invoice.paid + invoice.credited === invoice.total) invoice.status = 'paid';",
  },
  {
    file: 'src/api/app.js',
    find: "  ['GET', /^\\/ledger\\/trial-balance$/,",
    replace:
      "  ['GET', /^\\/credit$/, (store, account) => ({\n" +
      '    status: 200,\n' +
      '    body: { currency: store.accounts.get(account).currency, balance: store.credits.get(account) || 0 },\n' +
      '  })],\n' +
      "  ['GET', /^\\/ledger\\/trial-balance$/,",
  },
  {
    file: 'test/billing.test.js',
    find:
      "test('a draft with a credit balance cannot be finalized', () => {\n" +
      '  const store = seedStore();\n' +
      "  const draft = createDraft(store, 'acme', '2026-03-10');\n" +
      "  addLine(store, draft.id, { description: 'Credit', amount: -100 });\n" +
      "  assert.throws(() => finalize(store, draft.id), { code: 'NEGATIVE_TOTAL' });\n" +
      '});',
    replace:
      "test('finalizing a draft with a credit balance keeps the credit for the next invoice', () => {\n" +
      '  const store = seedStore();\n' +
      "  const note = createDraft(store, 'acme', '2026-03-10');\n" +
      "  addLine(store, note.id, { description: 'Credit', amount: -100 });\n" +
      "  assert.strictEqual(finalize(store, note.id).status, 'paid');\n" +
      "  assert.strictEqual(store.credits.get('acme'), 100);\n" +
      "  const next = createDraft(store, 'acme', '2026-03-11');\n" +
      "  addLine(store, next.id, { description: 'Services', amount: 250 });\n" +
      '  assert.strictEqual(finalize(store, next.id).credited, 100);\n' +
      "  assert.strictEqual(store.credits.get('acme'), 0);\n" +
      '  assert.strictEqual(trialBalance(store).balanced, true);\n' +
      '});',
  },
  {
    file: 'docs/ARCHITECTURE.md',
    find: '## Payments\n',
    replace:
      '## Credit\n\n' +
      '- Finalizing a draft with a negative total gives the account that much credit, in its own\n' +
      '  currency, and books the revenue given back: debit revenue, credit receivable.\n' +
      '- Finalizing an invoice uses the credit first and records it as `credited`; only\n' +
      '  `total - credited` is left to pay. Using credit books nothing more. `GET /credit` shows the\n' +
      '  balance.\n\n' +
      '## Payments\n',
  },
];

const L10 = [
  {
    file: 'src/store.js',
    find: "      ['pro', { id: 'pro', name: 'Pro', price: { USD: 3000, JPY: 4500, KWD: 9000 } }],\n",
    replace:
      "      ['pro', { id: 'pro', name: 'Pro', price: { USD: 3000, JPY: 4500, KWD: 9000 } }],\n" +
      "      ['basic-annual', { id: 'basic-annual', name: 'Basic, annual', months: 12, price: { USD: 10000, JPY: 15000, KWD: 30000 } }],\n" +
      "      ['pro-annual', { id: 'pro-annual', name: 'Pro, annual', months: 12, price: { USD: 30000, JPY: 45000, KWD: 90000 } }],\n",
  },
  {
    file: 'src/periods.js',
    find:
      'function addMonths(iso, months) {\n' +
      '  const date = parseDay(iso);\n' +
      '  date.setUTCMonth(date.getUTCMonth() + months);\n' +
      '  return toDay(date);\n' +
      '}',
    replace:
      'const daysInMonth = (year, month) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();\n\n' +
      "// The anchor day of the month `months` later, or that month's last day when it is shorter.\n" +
      'function addMonths(iso, months, anchorDay = parseDay(iso).getUTCDate()) {\n' +
      '  const date = parseDay(iso);\n' +
      '  const index = date.getUTCFullYear() * 12 + date.getUTCMonth() + months;\n' +
      '  const year = Math.floor(index / 12);\n' +
      '  const month = index % 12;\n' +
      '  return toDay(new Date(Date.UTC(year, month, Math.min(anchorDay, daysInMonth(year, month)))));\n' +
      '}',
  },
  {
    file: 'src/periods.js',
    find:
      'function prorate(amount, periodStart, periodEnd, day) {\n' +
      "  if (!isWithin(day, periodStart, periodEnd)) fail('OUT_OF_PERIOD', `${day} is outside ${periodStart} to ${periodEnd}`);\n" +
      '  const remaining = daysBetween(day, periodEnd);\n' +
      '  return Math.round((amount * remaining) / DAYS_IN_A_MONTH);',
    replace:
      'function prorate(amount, periodStart, periodEnd, day, length = DAYS_IN_A_MONTH) {\n' +
      "  if (!isWithin(day, periodStart, periodEnd)) fail('OUT_OF_PERIOD', `${day} is outside ${periodStart} to ${periodEnd}`);\n" +
      '  const remaining = daysBetween(day, periodEnd);\n' +
      '  return Math.round((amount * remaining) / length);',
  },
  {
    file: 'src/subscriptions.js',
    find: "const { parseDay, addMonths, prorate } = require('./periods.js');",
    replace: "const { parseDay, addMonths, daysBetween, prorate } = require('./periods.js');",
  },
  {
    file: 'src/subscriptions.js',
    find: 'function periodLine(plan, sub) {',
    replace:
      'const monthsOf = (plan) => plan.months || 1;\n\n' +
      '// A year is prorated over its own days. A month keeps the length it has always been given.\n' +
      'function unused(plan, sub, day) {\n' +
      '  const length = monthsOf(plan) === 1 ? undefined : daysBetween(sub.periodStart, sub.periodEnd);\n' +
      '  return prorate(plan.price[sub.currency], sub.periodStart, sub.periodEnd, day, length);\n' +
      '}\n\n' +
      'function periodLine(plan, sub) {',
  },
  {
    file: 'src/subscriptions.js',
    find: '    periodStart: startDay,\n    periodEnd: addMonths(startDay, 1),',
    replace: '    anchorDay: parseDay(startDay).getUTCDate(),\n    periodStart: startDay,\n    periodEnd: addMonths(startDay, monthsOf(plan)),',
  },
  {
    file: 'src/subscriptions.js',
    find: '  sub.periodEnd = addMonths(sub.periodStart, 1);',
    replace: '  sub.periodEnd = addMonths(sub.periodStart, monthsOf(plan), sub.anchorDay);',
  },
  {
    file: 'src/subscriptions.js',
    find:
      '  const credit = prorate(current.price[sub.currency], sub.periodStart, sub.periodEnd, day);\n' +
      '  const charge = prorate(next.price[sub.currency], sub.periodStart, sub.periodEnd, day);\n' +
      '  const invoice = createDraft(store, sub.accountId, day);\n' +
      '  addLine(store, invoice.id, { description: `Unused ${current.name} from ${day}`, amount: -credit });\n' +
      '  addLine(store, invoice.id, { description: `${next.name} from ${day} to ${sub.periodEnd}`, amount: charge });\n' +
      '  sub.planId = planId;',
    replace:
      '  const credit = unused(current, sub, day);\n' +
      '  const sameLength = monthsOf(current) === monthsOf(next);\n' +
      '  const charge = sameLength ? unused(next, sub, day) : null;\n' +
      '  const invoice = createDraft(store, sub.accountId, day);\n' +
      '  addLine(store, invoice.id, { description: `Unused ${current.name} from ${day}`, amount: -credit });\n' +
      '  sub.planId = planId;\n' +
      '  if (sameLength) {\n' +
      '    addLine(store, invoice.id, { description: `${next.name} from ${day} to ${sub.periodEnd}`, amount: charge });\n' +
      '  } else {\n' +
      '    // A plan of another length starts its own period, and renews from this day on.\n' +
      '    sub.anchorDay = parseDay(day).getUTCDate();\n' +
      '    sub.periodStart = day;\n' +
      '    sub.periodEnd = addMonths(day, monthsOf(next));\n' +
      '    addLine(store, invoice.id, periodLine(next, sub));\n' +
      '  }',
  },
  {
    file: 'docs/ARCHITECTURE.md',
    find: '## Invoices\n',
    replace:
      '### Annual plans\n\n' +
      '- `basic-annual` and `pro-annual` are billed a year in advance. Their periods follow the same\n' +
      '  anchor rule, twelve months at a time, so a year started on 29 February ends on 28 February\n' +
      '  and comes back to the 29th in the next leap year.\n' +
      '- A change between two annual plans prorates over the days of that year. A change between a\n' +
      '  monthly and an annual plan credits the unused part of the current period and starts a new\n' +
      '  period, charged in full, on the day of the change; that day becomes the anchor.\n\n' +
      '## Invoices\n',
  },
];

module.exports = { L09, L10, L11 };
