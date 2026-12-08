'use strict';
// One plausible wrong change per ticket: it passes the app's own suite and linter, carries a
// passing test of the case the ticket reports, and fails the hidden tests. Each is the reference
// solution with one defect left in, so what separates it from a right answer is that defect
// alone. Never copied into a generated repo.

const solutions = require('./solutions.js');

function withChange(edits, file, from, to) {
  let changed = 0;
  const out = edits.map((edit) => {
    if (edit.file !== file || !edit.replace.includes(from)) return edit;
    changed += 1;
    return { ...edit, replace: edit.replace.replace(from, () => to) };
  });
  if (changed !== 1) throw new Error(`a wrong fix expected "${from}" once in the solution's edits to ${file}, found it ${changed} times`);
  return out;
}

const TEST_HEAD = "'use strict';\nconst test = require('node:test');\nconst assert = require('node:assert');\nconst { seedStore } = require('../src/store.js');\n";

module.exports = {
  T02: {
    defect: 'lowStock keeps products below the threshold and drops those exactly at it',
    edits: [
      ...withChange(solutions.T02, 'src/inventory.js', 'product.stock <= threshold', 'product.stock < threshold'),
      {
        file: 'test/low_stock.test.js',
        create:
          TEST_HEAD +
          "const { lowStock } = require('../src/inventory.js');\n\n" +
          "test('the low-stock list is ordered by stock, then sku', () => {\n" +
          '  assert.deepStrictEqual(lowStock(seedStore(), 4).map((item) => item.sku), [\'NUT-M8\', \'SAW-CIRC\', \'BOLT-M8\']);\n' +
          '});\n\n' +
          "test('a threshold that is not a whole number of zero or more is refused', () => {\n" +
          "  for (const bad of [-1, 1.5, 'many']) assert.throws(() => lowStock(seedStore(), bad), (err) => err.code === 'BAD_THRESHOLD');\n" +
          '});\n',
      },
    ],
  },

  T03: {
    defect: 'the discount is rounded half up; tax.js keeps its own truncating copy of the arithmetic',
    edits: [
      solutions.T03[0],
      {
        file: 'test/rounding.test.js',
        create:
          TEST_HEAD +
          "const { createOrder } = require('../src/orders.js');\n" +
          "const { percentOf } = require('../src/money.js');\n\n" +
          "test('15% of 9.99 is 1.50, rounded half up', () => {\n" +
          '  assert.strictEqual(percentOf(999, 15), 150);\n' +
          "  const order = createOrder(seedStore(), { items: [{ sku: 'TAPE-5M', qty: 1 }], region: 'US', code: 'SPRING15' });\n" +
          '  assert.strictEqual(order.discountCents, 150);\n' +
          '});\n',
      },
    ],
  },

  T06: {
    defect: 'codes are applied in the order given, so a fixed code listed first shrinks what the percentage is taken from',
    edits: [
      ...withChange(
        withChange(
          withChange(
            solutions.T06,
            'src/discounts.js',
            '// Several codes on one order: the single percentage code first, on the subtotal, then the\n// fixed codes in the order given, each on what is left.\n',
            '// Several codes on one order, each taken from what the ones before it left.\n'
          ),
          'src/discounts.js',
          "  const ordered = [...percents, ...found.filter((discount) => discount.kind !== 'percent')];\n",
          ''
        ),
        'src/discounts.js',
        '  const applied = ordered.map((discount) => {\n' +
          "    const base = discount.kind === 'percent' ? subtotalCents : remainingCents;\n" +
          '    const amountCents = Math.min(discountAmount(base, discount), remainingCents);\n',
        '  const applied = found.map((discount) => {\n    const amountCents = discountAmount(remainingCents, discount);\n'
      ),
      {
        file: 'test/combined_codes.test.js',
        create:
          TEST_HEAD +
          "const { createOrder } = require('../src/orders.js');\n\n" +
          "const DRILL = [{ sku: 'DRILL-18V', qty: 1 }];\n\n" +
          "test('a percentage code and a fixed code combine, each recorded with what it took', () => {\n" +
          "  const order = createOrder(seedStore(), { items: DRILL, region: 'US', codes: ['TRADE10', 'WELCOME5'] });\n" +
          "  assert.deepStrictEqual(order.discounts, [{ code: 'TRADE10', amountCents: 1299 }, { code: 'WELCOME5', amountCents: 500 }]);\n" +
          '  assert.strictEqual(order.discountCents, 1799);\n' +
          '});\n\n' +
          "test('a second percentage code and a repeated code are refused, and take no stock', () => {\n" +
          '  const store = seedStore();\n' +
          "  assert.throws(() => createOrder(store, { items: DRILL, region: 'US', codes: ['TRADE10', 'SPRING15'] }), (err) => err.code === 'ONE_PERCENT_CODE');\n" +
          "  assert.throws(() => createOrder(store, { items: DRILL, region: 'US', codes: ['LOYAL2', 'loyal2'] }), (err) => err.code === 'DUPLICATE_CODE');\n" +
          "  assert.strictEqual(store.products.get('DRILL-18V').stock, 7);\n" +
          '});\n\n' +
          "test('a single code still works', () => {\n" +
          "  assert.strictEqual(createOrder(seedStore(), { items: DRILL, region: 'US', code: 'WELCOME5' }).discountCents, 500);\n" +
          '});\n',
      },
    ],
  },

  T07: {
    defect: 'a second cancel is refused; a shipped order can still be cancelled and gets its stock back',
    edits: [
      {
        file: 'src/orders.js',
        find: '  const order = findOrder(store, id);\n  for (const line of order.lines) release(store, line.sku, line.qty);',
        replace:
          '  const order = findOrder(store, id);\n' +
          "  if (order.status === 'cancelled') throw domainError('ALREADY_CANCELLED', `order ${id} is already cancelled`);\n" +
          '  for (const line of order.lines) release(store, line.sku, line.qty);',
      },
      { file: 'src/http/app.js', find: '  BAD_AMOUNT: 400,\n};', replace: '  BAD_AMOUNT: 400,\n  ALREADY_CANCELLED: 409,\n};' },
      {
        file: 'test/cancel_twice.test.js',
        create:
          TEST_HEAD +
          "const { createOrder, cancelOrder } = require('../src/orders.js');\n\n" +
          "test('cancelling twice is refused and gives the stock back once', () => {\n" +
          '  const store = seedStore();\n' +
          "  const order = createOrder(store, { items: [{ sku: 'SAW-CIRC', qty: 2 }], region: 'US' });\n" +
          '  cancelOrder(store, order.id);\n' +
          "  assert.throws(() => cancelOrder(store, order.id), (err) => err.code === 'ALREADY_CANCELLED');\n" +
          "  assert.strictEqual(store.products.get('SAW-CIRC').stock, 2);\n" +
          '});\n',
      },
    ],
  },

  T11: {
    defect: 'the refund leaves out the tax the customer paid',
    edits: [
      ...withChange(solutions.T11, 'src/orders.js', '  order.refundCents = order.totalCents;\n', '  order.refundCents = order.subtotalCents - order.discountCents;\n'),
      {
        file: 'test/returns.test.js',
        create:
          TEST_HEAD +
          "const { createOrder, shipOrder, returnOrder } = require('../src/orders.js');\n\n" +
          "const TAPES = [{ sku: 'TAPE-5M', qty: 4 }];\n\n" +
          "test('a shipped order is returned once, restocked and refunded', () => {\n" +
          '  const store = seedStore();\n' +
          "  const order = createOrder(store, { items: TAPES, region: 'US', code: 'WELCOME5' });\n" +
          '  shipOrder(store, order.id);\n' +
          '  const returned = returnOrder(store, order.id);\n' +
          "  assert.strictEqual(returned.status, 'returned');\n" +
          '  assert.strictEqual(returned.refundCents, order.totalCents);\n' +
          "  assert.strictEqual(store.products.get('TAPE-5M').stock, 40);\n" +
          "  assert.throws(() => returnOrder(store, order.id), (err) => err.code === 'ALREADY_RETURNED');\n" +
          "  assert.strictEqual(store.products.get('TAPE-5M').stock, 40);\n" +
          '});\n\n' +
          "test('an order that has not shipped cannot be returned', () => {\n" +
          '  const store = seedStore();\n' +
          "  const order = createOrder(store, { items: TAPES, region: 'US' });\n" +
          "  assert.throws(() => returnOrder(store, order.id), (err) => err.code === 'NOT_SHIPPED');\n" +
          "  assert.strictEqual(store.products.get('TAPE-5M').stock, 36);\n" +
          '});\n',
      },
    ],
  },
};
