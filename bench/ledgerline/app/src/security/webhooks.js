'use strict';
// Events from the card processor are signed with the shared secret. The header is
// "t=<unix seconds>,v1=<hex HMAC-SHA256 of `${t}.${rawBody}`>".
const crypto = require('crypto');

function parseHeader(header) {
  const fields = {};
  for (const part of String(header || '').split(',')) {
    const at = part.indexOf('=');
    if (at > 0) fields[part.slice(0, at).trim()] = part.slice(at + 1).trim();
  }
  return fields;
}

function sign(secret, timestamp, rawBody) {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
}

function verifySignature(secret, header, rawBody) {
  const { t, v1 } = parseHeader(header);
  if (!t || !v1) return false;
  return sign(secret, t, rawBody) === v1;
}

module.exports = { parseHeader, sign, verifySignature };
