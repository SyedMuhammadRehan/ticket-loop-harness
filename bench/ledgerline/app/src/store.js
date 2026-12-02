'use strict';
// The in-memory store, seeded with the accounts and plans the service starts with.

function seedStore() {
  const sequences = new Map();
  return {
    booksCurrency: 'USD',
    accounts: new Map([
      ['acme', { id: 'acme', name: 'Acme Corp', currency: 'USD' }],
      ['sakura', { id: 'sakura', name: 'Sakura KK', currency: 'JPY' }],
      ['gulf', { id: 'gulf', name: 'Gulf Trading', currency: 'KWD' }],
    ]),
    apiKeys: new Map([
      ['key_acme', 'acme'],
      ['key_sakura', 'sakura'],
      ['key_gulf', 'gulf'],
    ]),
    plans: new Map([
      ['basic', { id: 'basic', name: 'Basic', price: { USD: 1000, JPY: 1500, KWD: 3000 } }],
      ['pro', { id: 'pro', name: 'Pro', price: { USD: 3000, JPY: 4500, KWD: 9000 } }],
    ]),
    subscriptions: new Map(),
    invoices: new Map(),
    payments: new Map(),
    refunds: new Map(),
    idempotency: new Map(),
    journal: [],
    events: [],
    webhookSecret: 'whsec_test_1',
    nextSequence(name) {
      const next = (sequences.get(name) || 0) + 1;
      sequences.set(name, next);
      return next;
    },
  };
}

module.exports = { seedStore };
