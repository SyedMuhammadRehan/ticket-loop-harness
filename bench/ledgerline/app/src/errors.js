'use strict';
// Domain errors carry a code; the API maps each code to a status.
class DomainError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function fail(code, message) {
  throw new DomainError(code, message);
}

module.exports = { DomainError, fail };
