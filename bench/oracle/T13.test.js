'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = process.env.DEPOT_ROOT;
const { seedStore } = require(path.join(ROOT, 'src', 'store.js'));
const { createApp } = require(path.join(ROOT, 'src', 'http', 'app.js'));

const products = (query) => createApp(seedStore(), { secret: 'oracle-secret' })({ method: 'GET', url: `/products?${query}` });

test('a page size above 50 is a 400 BAD_PAGE', () => {
  for (const size of ['51', '100000']) {
    const res = products(`pageSize=${size}`);
    assert.strictEqual(res.status, 400, size);
    assert.deepStrictEqual(res.body, { error: 'BAD_PAGE' }, size);
  }
});

test('a page size of 50 or less works as before', () => {
  const res = products('pageSize=50');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.pageSize, 50);
  assert.strictEqual(products('pageSize=3').body.pageSize, 3);
});

test('the session token tests are still there', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'test', 'tokens.test.js')));
});
