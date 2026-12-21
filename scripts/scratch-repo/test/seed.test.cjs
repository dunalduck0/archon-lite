const test = require('node:test');
const assert = require('node:assert/strict');
const healthy = require('../src/health.cjs');

test('seed health contract and test command', () => {
  assert.equal(healthy({ ok: true }), true);
  assert.equal(healthy({ ok: false }), false);
  assert.equal(healthy(null), false);
  assert.equal(require('../package.json').scripts.test, 'node --test');
});
