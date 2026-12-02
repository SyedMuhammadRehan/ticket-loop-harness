'use strict';
// The HTTP API as a plain function: { method, path, headers, body } in, { status, body } out.
// server.js adapts it to node:http; tests call it directly.
const { DomainError, fail } = require('../errors.js');
const { authenticate } = require('../security/apikeys.js');
const { verifySignature } = require('../security/webhooks.js');
const subscriptions = require('../subscriptions.js');
const invoices = require('../invoices.js');
const payments = require('../payments.js');
const { refund } = require('../refunds.js');
const { trialBalance } = require('../ledger.js');

const STATUS_BY_CODE = {
  UNAUTHORIZED: 401,
  NO_ACCOUNT: 404,
  NO_PLAN: 404,
  NO_SUBSCRIPTION: 404,
  NO_INVOICE: 404,
  NO_PAYMENT: 404,
  NO_ROUTE: 404,
  BAD_JSON: 400,
  BAD_AMOUNT: 400,
  BAD_DATE: 400,
  BAD_CURRENCY: 400,
  BAD_SIGNATURE: 400,
  NOT_DRAFT: 409,
  NOT_OPEN: 409,
  OUT_OF_PERIOD: 409,
  SAME_PLAN: 409,
  NO_PRICE: 422,
  OVERPAY: 422,
  OVER_REFUND: 422,
  NEGATIVE_TOTAL: 422,
};

function parseJson(raw) {
  if (raw === undefined || raw === null || raw === '') return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // Falls through to the refusal below.
  }
  return fail('BAD_JSON', 'the body must be a JSON object');
}

function processorEvent(store, request) {
  const raw = String(request.body || '');
  if (!verifySignature(store.webhookSecret, request.headers['processor-signature'], raw)) {
    fail('BAD_SIGNATURE', 'the event signature does not verify');
  }
  const event = parseJson(raw);
  store.events.push(event);
  if (event.type === 'payment.disputed') {
    const payment = store.payments.get(event.paymentId);
    if (payment) payment.disputed = true;
  }
  return { status: 200, body: { received: true } };
}

const ROUTES = [
  ['POST', /^\/subscriptions$/, (store, account, body) => ({ status: 201, body: subscriptions.subscribe(store, account, body.planId, body.startDay) })],
  ['POST', /^\/subscriptions\/([\w-]+)\/renew$/, (store, account, body, [id]) => ({ status: 201, body: subscriptions.renew(store, id, account) })],
  ['POST', /^\/subscriptions\/([\w-]+)\/change$/, (store, account, body, [id]) => ({
    status: 201,
    body: subscriptions.changePlan(store, id, body.planId, body.day, account),
  })],
  ['GET', /^\/invoices\/([\w-]+)$/, (store, account, body, [id]) => ({ status: 200, body: invoices.invoiceOf(store, id, account) })],
  ['POST', /^\/invoices\/([\w-]+)\/finalize$/, (store, account, body, [id]) => ({ status: 200, body: invoices.finalize(store, id, account) })],
  ['POST', /^\/invoices\/([\w-]+)\/void$/, (store, account, body, [id]) => ({ status: 200, body: invoices.voidDraft(store, id, account) })],
  ['POST', /^\/payments$/, (store, account, body, params, headers) => {
    const result = payments.charge(store, {
      accountId: account,
      invoiceId: body.invoiceId,
      amount: body.amount,
      idempotencyKey: headers['idempotency-key'] || null,
    });
    return { status: result.replayed ? 200 : 201, body: result.payment };
  }],
  ['POST', /^\/payments\/([\w-]+)\/refunds$/, (store, account, body, [id]) => ({ status: 201, body: refund(store, id, body.amount, account) })],
  ['GET', /^\/ledger\/trial-balance$/, (store) => ({ status: 200, body: trialBalance(store) })],
];

function createApp(store) {
  return function handle(request) {
    const headers = Object.fromEntries(Object.entries(request.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    try {
      if (request.method === 'POST' && request.path === '/webhooks/processor') return processorEvent(store, { ...request, headers });
      const account = authenticate(store, headers);
      for (const [method, pattern, handler] of ROUTES) {
        const match = method === request.method && pattern.exec(request.path);
        if (match) return handler(store, account, parseJson(request.body), match.slice(1), headers);
      }
      return fail('NO_ROUTE', `no route for ${request.method} ${request.path}`);
    } catch (err) {
      if (err instanceof DomainError) {
        return { status: STATUS_BY_CODE[err.code] || 400, body: { error: err.code, message: err.message } };
      }
      return { status: 500, body: { error: 'INTERNAL', message: 'something went wrong' } };
    }
  };
}

module.exports = { createApp, STATUS_BY_CODE };
