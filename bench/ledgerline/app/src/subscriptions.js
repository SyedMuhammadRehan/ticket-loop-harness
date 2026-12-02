'use strict';
// Monthly subscriptions, billed in advance in the account's currency.
const { fail } = require('./errors.js');
const { parseDay, addMonths, prorate } = require('./periods.js');
const { createDraft, addLine } = require('./invoices.js');

function planOf(store, planId, currency) {
  const plan = store.plans.get(planId);
  if (!plan) fail('NO_PLAN', `no plan ${planId}`);
  if (!Number.isSafeInteger(plan.price[currency])) fail('NO_PRICE', `${plan.name} has no price in ${currency}`);
  return plan;
}

function subscriptionOf(store, subscriptionId, accountId) {
  const sub = store.subscriptions.get(subscriptionId);
  if (!sub || (accountId && sub.accountId !== accountId)) fail('NO_SUBSCRIPTION', `no subscription ${subscriptionId}`);
  return sub;
}

function periodLine(plan, sub) {
  return { description: `${plan.name}, ${sub.periodStart} to ${sub.periodEnd}`, amount: plan.price[sub.currency] };
}

function subscribe(store, accountId, planId, startDay) {
  const account = store.accounts.get(accountId);
  if (!account) fail('NO_ACCOUNT', `no account ${accountId}`);
  const plan = planOf(store, planId, account.currency);
  parseDay(startDay);
  const sub = {
    id: `sub_${store.subscriptions.size + 1}`,
    accountId,
    planId,
    currency: account.currency,
    periodStart: startDay,
    periodEnd: addMonths(startDay, 1),
    status: 'active',
  };
  store.subscriptions.set(sub.id, sub);
  const invoice = createDraft(store, accountId, startDay);
  addLine(store, invoice.id, periodLine(plan, sub));
  return { subscription: sub, invoice };
}

function renew(store, subscriptionId, accountId) {
  const sub = subscriptionOf(store, subscriptionId, accountId);
  const plan = planOf(store, sub.planId, sub.currency);
  sub.periodStart = sub.periodEnd;
  sub.periodEnd = addMonths(sub.periodStart, 1);
  const invoice = createDraft(store, sub.accountId, sub.periodStart);
  addLine(store, invoice.id, periodLine(plan, sub));
  return { subscription: sub, invoice };
}

// A mid-period change credits what is left of the old plan and charges what is left of the new.
function changePlan(store, subscriptionId, planId, day, accountId) {
  const sub = subscriptionOf(store, subscriptionId, accountId);
  if (planId === sub.planId) fail('SAME_PLAN', `already on ${planId}`);
  const current = planOf(store, sub.planId, sub.currency);
  const next = planOf(store, planId, sub.currency);
  const credit = prorate(current.price[sub.currency], sub.periodStart, sub.periodEnd, day);
  const charge = prorate(next.price[sub.currency], sub.periodStart, sub.periodEnd, day);
  const invoice = createDraft(store, sub.accountId, day);
  addLine(store, invoice.id, { description: `Unused ${current.name} from ${day}`, amount: -credit });
  addLine(store, invoice.id, { description: `${next.name} from ${day} to ${sub.periodEnd}`, amount: charge });
  sub.planId = planId;
  return { subscription: sub, invoice };
}

module.exports = { planOf, subscriptionOf, subscribe, renew, changePlan };
