'use strict';
// Each account calls the API with its own key: "Authorization: Bearer <key>".
const { fail } = require('../errors.js');

function authenticate(store, headers) {
  const header = String((headers && headers.authorization) || '');
  const match = /^Bearer (\S+)$/.exec(header);
  const accountId = match && store.apiKeys.get(match[1]);
  if (!accountId) fail('UNAUTHORIZED', 'a valid API key is required');
  return accountId;
}

module.exports = { authenticate };
