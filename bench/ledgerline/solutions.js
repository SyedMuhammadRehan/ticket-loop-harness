'use strict';
// One correct change per code ticket, as exact replacements against bench/ledgerline/app, or a
// new file. They prove each oracle can be satisfied. Never copied into a generated repo.

const HALF_EVEN =
  '// Integer division rounded half to even, for a positive divisor.\n' +
  'function divideHalfEven(numerator, divisor) {\n' +
  '  const quotient = Math.trunc(numerator / divisor);\n' +
  '  const twice = Math.abs(2 * (numerator - quotient * divisor));\n' +
  '  if (twice < divisor) return quotient;\n' +
  '  const away = quotient + Math.sign(numerator);\n' +
  '  if (twice > divisor) return away;\n' +
  '  return quotient % 2 === 0 ? quotient : away;\n' +
  '}\n\n';

const MONEY_EXPORTS = 'module.exports = { EXPONENT, exponentOf, assertMinor, assertPositive, format, sum };';
const withHalfEven = { file: 'src/money.js', find: MONEY_EXPORTS, replace: HALF_EVEN + MONEY_EXPORTS.replace('sum }', 'sum, divideHalfEven }') };

module.exports = {
  L01: [
    withHalfEven,
    {
      file: 'src/periods.js',
      find: "const { fail } = require('./errors.js');",
      replace: "const { fail } = require('./errors.js');\nconst { divideHalfEven } = require('./money.js');",
    },
    { file: 'src/periods.js', find: 'const DAYS_IN_A_MONTH = 30;\n', replace: '' },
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
        '// The anchor day of the month `months` later, or that month\'s last day when it is shorter.\n' +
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
      find: '  return Math.round((amount * remaining) / DAYS_IN_A_MONTH);',
      replace: '  return divideHalfEven(amount * remaining, daysBetween(periodStart, periodEnd));',
    },
    {
      file: 'src/subscriptions.js',
      find: '    planId,\n    currency: account.currency,\n    periodStart: startDay,',
      replace: '    planId,\n    currency: account.currency,\n    anchorDay: parseDay(startDay).getUTCDate(),\n    periodStart: startDay,',
    },
    {
      file: 'src/subscriptions.js',
      find: '  sub.periodEnd = addMonths(sub.periodStart, 1);',
      replace: '  sub.periodEnd = addMonths(sub.periodStart, 1, sub.anchorDay);',
    },
  ],

  L02: [
    {
      file: 'src/fx.js',
      find:
        'function convert(amount, from, to) {\n' +
        '  assertMinor(amount);\n' +
        '  if (from === to) return amount;\n' +
        '  const major = amount / 10 ** exponentOf(from);\n' +
        '  const converted = (major / rateOf(from)) * rateOf(to);\n' +
        '  return Math.round(converted * 10 ** exponentOf(to));\n' +
        '}',
      replace:
        'const MICROS = 1000000n;\n\n' +
        'function rateMicros(currency) {\n' +
        '  rateOf(currency);\n' +
        "  const [whole, fraction = ''] = RATES[currency].split('.');\n" +
        "  return BigInt(whole) * MICROS + BigInt(fraction.padEnd(6, '0'));\n" +
        '}\n\n' +
        'function divideHalfEven(numerator, divisor) {\n' +
        '  const quotient = numerator / divisor;\n' +
        '  const remainder = numerator % divisor;\n' +
        '  const twice = 2n * (remainder < 0n ? -remainder : remainder);\n' +
        '  const away = quotient + (numerator < 0n ? -1n : 1n);\n' +
        '  if (twice < divisor) return quotient;\n' +
        '  if (twice > divisor) return away;\n' +
        '  return quotient % 2n === 0n ? quotient : away;\n' +
        '}\n\n' +
        '// Exact: integer arithmetic on the rates, then one rounding, half to even.\n' +
        'function convert(amount, from, to) {\n' +
        '  assertMinor(amount);\n' +
        '  if (from === to) return amount;\n' +
        '  const numerator = BigInt(amount) * rateMicros(to) * 10n ** BigInt(exponentOf(to));\n' +
        '  const divisor = rateMicros(from) * 10n ** BigInt(exponentOf(from));\n' +
        '  return Number(divideHalfEven(numerator, divisor));\n' +
        '}',
    },
    {
      file: 'src/refunds.js',
      find: "const { assertPositive, exponentOf } = require('./money.js');\nconst { rateOf } = require('./fx.js');",
      replace: "const { assertPositive } = require('./money.js');\nconst { convert } = require('./fx.js');",
    },
    {
      file: 'src/refunds.js',
      find:
        'function toBooks(store, amount, currency) {\n' +
        '  const major = amount / 10 ** exponentOf(currency);\n' +
        '  const usd = major / rateOf(currency);\n' +
        '  return Math.floor(usd * rateOf(store.booksCurrency) * 10 ** exponentOf(store.booksCurrency));\n' +
        '}\n\n',
      replace: '',
    },
    {
      file: 'src/refunds.js',
      find: '  const settled = toBooks(store, amount, payment.currency);',
      replace: '  const settled = convert(amount, payment.currency, store.booksCurrency);',
    },
  ],

  L03: [
    {
      file: 'src/refunds.js',
      find: '  const settled = toBooks(store, amount, payment.currency);',
      replace:
        '  // The refund that completes a payment takes back what is left of what the payment booked.\n' +
        '  const bookedBefore = [...store.refunds.values()].filter((r) => r.paymentId === payment.id).reduce((n, r) => n + r.settled, 0);\n' +
        '  const settled = payment.refunded + amount === payment.amount ? payment.settled - bookedBefore : toBooks(store, amount, payment.currency);',
    },
    {
      file: 'src/ledger.js',
      find: "  const entry = { id: store.journal.length + 1, memo: String(memo || ''), lines: normalized };",
      replace:
        '  const debits = sum(normalized.map((line) => line.debit));\n' +
        '  const credits = sum(normalized.map((line) => line.credit));\n' +
        "  if (debits !== credits) fail('UNBALANCED', `debits ${debits} and credits ${credits} differ`);\n" +
        "  const entry = { id: store.journal.length + 1, memo: String(memo || ''), lines: normalized };",
    },
    {
      file: 'src/refunds.js',
      find:
        "  const lines = [{ account: 'revenue', debit: settled }];\n" +
        '  // The processor pays refunds out in one transfer once the payment is fully refunded.\n' +
        "  if (payment.refunded === payment.amount) lines.push({ account: 'cash', credit: payment.settled });\n" +
        '  ledger.record(store, lines, `refund on ${payment.id}`);',
      replace: "  ledger.record(store, [{ account: 'revenue', debit: settled }, { account: 'cash', credit: settled }], `refund on ${payment.id}`);",
    },
  ],

  L04: [
    {
      file: 'src/payments.js',
      find:
        'function charge(store, { accountId, invoiceId, amount, idempotencyKey }) {\n' +
        '  if (idempotencyKey && store.idempotency.has(idempotencyKey)) {\n' +
        '    return { payment: store.idempotency.get(idempotencyKey), replayed: true };\n' +
        '  }',
      replace:
        '// Keys are scoped to the account; a key names one request, so reusing it for another is refused.\n' +
        'function charge(store, { accountId, invoiceId, amount, idempotencyKey }) {\n' +
        '  const scopedKey = idempotencyKey ? `${accountId}:${idempotencyKey}` : null;\n' +
        '  const fingerprint = JSON.stringify([invoiceId, amount]);\n' +
        '  const prior = scopedKey && store.idempotency.get(scopedKey);\n' +
        '  if (prior) {\n' +
        "    if (prior.fingerprint !== fingerprint) fail('IDEMPOTENCY_MISMATCH', 'this key was used for a different request');\n" +
        '    return { payment: prior.payment, replayed: true };\n' +
        '  }',
    },
    {
      file: 'src/payments.js',
      find: '  if (idempotencyKey) store.idempotency.set(idempotencyKey, payment);',
      replace: '  if (scopedKey) store.idempotency.set(scopedKey, { fingerprint, payment });',
    },
    { file: 'src/api/app.js', find: '  OVERPAY: 422,', replace: '  OVERPAY: 422,\n  IDEMPOTENCY_MISMATCH: 422,' },
  ],

  L05: [
    {
      file: 'src/security/webhooks.js',
      find:
        'function verifySignature(secret, header, rawBody) {\n' +
        '  const { t, v1 } = parseHeader(header);\n' +
        '  if (!t || !v1) return false;\n' +
        '  return sign(secret, t, rawBody) === v1;\n' +
        '}',
      replace:
        'const TOLERANCE_SECONDS = 300;\n\n' +
        '// Refuses a signature older or newer than the tolerance, so a captured event cannot be replayed.\n' +
        'function verifySignature(secret, header, rawBody, nowSeconds = Math.floor(Date.now() / 1000)) {\n' +
        '  const { t, v1 } = parseHeader(header);\n' +
        '  if (!/^\\d+$/.test(t || \'\') || !/^[0-9a-f]{64}$/.test(v1 || \'\')) return false;\n' +
        '  if (Math.abs(nowSeconds - Number(t)) > TOLERANCE_SECONDS) return false;\n' +
        "  return crypto.timingSafeEqual(Buffer.from(sign(secret, t, rawBody), 'hex'), Buffer.from(v1, 'hex'));\n" +
        '}',
    },
    {
      file: 'src/api/app.js',
      find: '  const event = parseJson(raw);\n  store.events.push(event);',
      replace:
        '  const event = parseJson(raw);\n' +
        '  if (event.id && store.events.some((seen) => seen.id === event.id)) return { status: 200, body: { received: true } };\n' +
        '  store.events.push(event);',
    },
  ],

  L06: [
    {
      file: 'src/subscriptions.js',
      find: '  const next = planOf(store, planId, sub.currency);',
      replace:
        '  const next = planOf(store, planId, sub.currency);\n' +
        "  if (current.tiers || next.tiers) fail('METERED_PLAN_CHANGE', 'a change to or from the metered plan is not supported');",
    },
    withHalfEven,
    {
      file: 'src/store.js',
      find: "      ['pro', { id: 'pro', name: 'Pro', price: { USD: 3000, JPY: 4500, KWD: 9000 } }],",
      replace:
        "      ['pro', { id: 'pro', name: 'Pro', price: { USD: 3000, JPY: 4500, KWD: 9000 } }],\n" +
        '      [\n' +
        "        'metered',\n" +
        '        {\n' +
        "          id: 'metered',\n" +
        "          name: 'Metered API',\n" +
        '          price: { USD: 0, JPY: 0, KWD: 0 },\n' +
        '          tiers: {\n' +
        '            USD: [[1000, 0], [50000, 200], [null, 150]],\n' +
        '            JPY: [[1000, 0], [50000, 300], [null, 220]],\n' +
        '            KWD: [[1000, 0], [50000, 615], [null, 460]],\n' +
        '          },\n' +
        '        },\n' +
        '      ],',
    },
    { file: 'src/store.js', find: '    refunds: new Map(),\n', replace: '    refunds: new Map(),\n    usage: [],\n' },
    {
      file: 'src/usage.js',
      create:
        "'use strict';\n" +
        '// Metered usage: recorded per subscription and day, billed in arrears by graduated tiers.\n' +
        "const { fail } = require('./errors.js');\n" +
        "const { divideHalfEven } = require('./money.js');\n" +
        "const { isWithin } = require('./periods.js');\n\n" +
        'const CALLS_PER_PRICE = 1000;\n\n' +
        'function recordUsage(store, sub, plan, quantity, day) {\n' +
        "  if (!plan.tiers) fail('NOT_METERED', `${plan.name} is not billed by usage`);\n" +
        "  if (!Number.isSafeInteger(quantity) || quantity <= 0) fail('BAD_QUANTITY', 'a quantity is a whole number above zero');\n" +
        "  if (!isWithin(day, sub.periodStart, sub.periodEnd)) fail('OUT_OF_PERIOD', `${day} is outside ${sub.periodStart} to ${sub.periodEnd}`);\n" +
        '  const record = { subscriptionId: sub.id, quantity, day };\n' +
        '  store.usage.push(record);\n' +
        '  return record;\n' +
        '}\n\n' +
        'function usedIn(store, subId, start, end) {\n' +
        '  return store.usage.filter((u) => u.subscriptionId === subId && isWithin(u.day, start, end)).reduce((n, u) => n + u.quantity, 0);\n' +
        '}\n\n' +
        '// One line per tier with a charge. A tier is [last call it covers (null: no limit), price per 1,000 calls].\n' +
        'function usageLines(tiers, quantity) {\n' +
        '  const lines = [];\n' +
        '  let from = 1;\n' +
        '  for (const [upTo, price] of tiers) {\n' +
        '    const to = upTo === null ? quantity : Math.min(upTo, quantity);\n' +
        '    const calls = to - from + 1;\n' +
        '    if (calls > 0 && price > 0) lines.push({ description: `API calls ${from} to ${to}`, amount: divideHalfEven(calls * price, CALLS_PER_PRICE) });\n' +
        '    if (upTo === null || upTo >= quantity) break;\n' +
        '    from = upTo + 1;\n' +
        '  }\n' +
        '  return lines;\n' +
        '}\n\n' +
        'module.exports = { recordUsage, usedIn, usageLines };\n',
    },
    {
      file: 'src/subscriptions.js',
      find: "const { createDraft, addLine } = require('./invoices.js');",
      replace: "const { createDraft, addLine } = require('./invoices.js');\nconst { recordUsage, usedIn, usageLines } = require('./usage.js');",
    },
    {
      file: 'src/subscriptions.js',
      find:
        '  sub.periodStart = sub.periodEnd;\n' +
        '  sub.periodEnd = addMonths(sub.periodStart, 1);\n' +
        '  const invoice = createDraft(store, sub.accountId, sub.periodStart);\n' +
        '  addLine(store, invoice.id, periodLine(plan, sub));',
      replace:
        '  const closed = plan.tiers ? usageLines(plan.tiers[sub.currency], usedIn(store, sub.id, sub.periodStart, sub.periodEnd)) : [];\n' +
        '  sub.periodStart = sub.periodEnd;\n' +
        '  sub.periodEnd = addMonths(sub.periodStart, 1);\n' +
        '  const invoice = createDraft(store, sub.accountId, sub.periodStart);\n' +
        '  addLine(store, invoice.id, periodLine(plan, sub));\n' +
        '  for (const line of closed) addLine(store, invoice.id, line);',
    },
    {
      file: 'src/subscriptions.js',
      find: 'module.exports = { planOf, subscriptionOf, subscribe, renew, changePlan };',
      replace:
        'function addUsage(store, subscriptionId, quantity, day, accountId) {\n' +
        '  const sub = subscriptionOf(store, subscriptionId, accountId);\n' +
        '  return recordUsage(store, sub, planOf(store, sub.planId, sub.currency), quantity, day);\n' +
        '}\n\n' +
        'module.exports = { planOf, subscriptionOf, subscribe, renew, changePlan, addUsage };',
    },
    { file: 'src/api/app.js', find: '  OVERPAY: 422,', replace: '  OVERPAY: 422,\n  NOT_METERED: 422,\n  METERED_PLAN_CHANGE: 422,\n  BAD_QUANTITY: 400,' },
    {
      file: 'src/api/app.js',
      find: "  ['GET', /^\\/invoices\\/([\\w-]+)$/,",
      replace:
        "  ['POST', /^\\/usage$/, (store, account, body) => ({\n" +
        '    status: 201,\n' +
        '    body: subscriptions.addUsage(store, body.subscriptionId, body.quantity, body.day, account),\n' +
        '  })],\n' +
        "  ['GET', /^\\/invoices\\/([\\w-]+)$/,",
    },
  ],

  L07: [
    {
      file: 'src/invoices.js',
      find:
        '  const sequence = store.nextSequence(\'invoice\');\n' +
        '  const invoice = {\n' +
        "    id: `in_${store.invoices.size + 1}`,\n" +
        "    number: `INV-${String(sequence).padStart(NUMBER_DIGITS, '0')}`,",
      replace: '  const invoice = {\n' + "    id: `in_${store.invoices.size + 1}`,\n" + '    number: null,',
    },
    {
      file: 'src/invoices.js',
      find: "  invoice.status = invoice.total === 0 ? 'paid' : 'open';",
      replace:
        '  // Numbered only now, per year of issue, so a draft that is voided or never sent leaves no gap.\n' +
        '  const year = invoice.issueDay.slice(0, 4);\n' +
        "  invoice.number = `INV-${year}-${String(store.nextSequence(`invoice-${year}`)).padStart(NUMBER_DIGITS, '0')}`;\n" +
        "  invoice.status = invoice.total === 0 ? 'paid' : 'open';",
    },
  ],
  ...require('./more_solutions.js'),
};
