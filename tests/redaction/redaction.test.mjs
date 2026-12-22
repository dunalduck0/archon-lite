import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RedactionLimitError } from 'redact';
import { redactJSON, redactText, redactedLogger } from '../../dist/redaction/index.js';

test('shared text API masks upstream cases once and preserves harmless metadata', () => {
  const input = 'PGPASSWORD=postgres-secret; session_token=session-secret; tokenCount=2';
  assert.equal(redactText(input), 'PGPASSWORD=[REDACTED]; session_token=[REDACTED]; tokenCount=2');
  const cases = [
    ['password="alpha \\" beta"', 'password="[REDACTED]"'],
    ["client_secret='alpha \\' beta'", "client_secret='[REDACTED]'"],
    ['password="unterminated secret', 'password="[REDACTED]'],
    ['password=trail\\\\', 'password=[REDACTED]'],
    ['password="line\\nnext"', 'password="[REDACTED]"'],
    ['tokenCount=2 harmless', 'tokenCount=2 harmless'],
    ['code=404', 'code=404']
  ];
  for (const [value, expected] of cases) assert.equal(redactText(value), expected, value);
  assert.equal(redactText('literal literal', { exactSecrets: ['literal'] }), '[REDACTED] [REDACTED]');
  assert.equal(redactText('safe', { maxInputLength: 4 }), 'safe');
  assert.throws(() => redactText('safe!', { maxInputLength: 4 }), RedactionLimitError);
  assert.throws(() => redactText('safe', { exactSecrets: [''] }), TypeError);
  assert.throws(() => redactText('safe', { exactSecrets: ['abc'] }), TypeError);
});

test('shared decoded JSON masks values and exact secret keys without mutating input', () => {
  const input = {
    password: { nested: 'whole field' },
    messages: ['token=message-secret', 'harmless', { session_token: 'compound-secret', tokenCount: 2 }],
    'prefix-known-secret': 'known-secret',
    encoded: '{"password":"encoded-secret"}'
  };
  const result = redactJSON(input, { exactSecrets: ['known-secret'] });
  assert.deepEqual(result, {
    password: '[REDACTED]',
    messages: ['token=[REDACTED]', 'harmless', { session_token: '[REDACTED]', tokenCount: 2 }],
    'prefix-[REDACTED]': '[REDACTED]',
    encoded: '{"password":"[REDACTED]"}'
  });
  assert.equal(input.messages[0], 'token=message-secret');
  assert.equal(input.password.nested, 'whole field');
  assert.equal(input['prefix-known-secret'], 'known-secret');
  assert.deepEqual(redactJSON(['safe', null, true, 3]), ['safe', null, true, 3]);
  assert.deepEqual(redactJSON({ tokenCount: 2, code: 404 }), { tokenCount: 2, code: 404 });
  assert.throws(() => redactJSON({ 'abc-first': 1, 'abc-second': 2 }, { exactSecrets: ['abc-first', 'abc-second'] }), TypeError);
  assert.throws(() => redactJSON({ a: 'safe' }, { exactSecrets: ['x'] }), TypeError);
});

test('shared limits count UTF-16 text and JSON strings/keys, and reject invalid decoded values', () => {
  assert.equal(redactText('x'.repeat(16_384)).length, 16_384);
  assert.throws(() => redactText('x'.repeat(16_385)), RedactionLimitError);
  assert.throws(() => redactText('😀😀', { maxInputLength: 3 }), RedactionLimitError);
  assert.deepEqual(redactJSON({ a: '😀' }, { maxInputLength: 3 }), { a: '😀' });
  assert.throws(() => redactJSON({ a: '😀' }, { maxInputLength: 2 }), RedactionLimitError);
  assert.deepEqual(redactJSON({ a: { b: 1 } }, { maxDepth: 2 }), { a: { b: 1 } });
  assert.throws(() => redactJSON({ a: { b: 1 } }, { maxDepth: 1 }), RedactionLimitError);
  assert.deepEqual(redactJSON({ a: [] }, { maxDepth: 1 }), { a: [] });
  assert.throws(() => redactJSON({ a: ['x'] }, { maxDepth: 1 }), RedactionLimitError);
  assert.throws(() => redactJSON({ key: 'x'.repeat(16_384) }), RedactionLimitError);
  assert.throws(() => redactJSON({ a: 1, b: 'x'.repeat(16_383) }), RedactionLimitError);
  const cycle = {}; cycle.self = cycle;
  for (const invalid of [undefined, NaN, Infinity, new Date(), { a: undefined }, [undefined], Array(1), cycle]) {
    assert.throws(() => redactJSON(invalid), TypeError);
  }
});

test('shared decoded JSON rejects custom array iterators and bounds traversal before the library', () => {
  const array = [];
  Object.setPrototypeOf(array, { [Symbol.iterator]: function* () { yield undefined; } });
  assert.throws(() => redactJSON(array), TypeError);
  const deep = {};
  let node = deep;
  for (let index = 0; index < 200; index++) node = node.next = {};
  assert.throws(() => redactJSON(deep, { maxDepth: 1 }), RedactionLimitError);
  const shared = {};
  let graph = shared;
  for (let index = 0; index < 30; index++) graph = { a: graph, b: graph };
  assert.throws(() => redactJSON(graph), RedactionLimitError);
  assert.throws(() => redactJSON(Array(16_384).fill(1)), RedactionLimitError);
  assert.throws(() => redactJSON({ a: 'x'.repeat(16_384), b: 'x' }), RedactionLimitError);
  assert.throws(() => redactJSON({ [Symbol('hidden')]: 'secret' }), TypeError);
  const hidden = {};
  Object.defineProperty(hidden, 'hidden', { value: 'secret' });
  assert.throws(() => redactJSON(hidden), TypeError);
  const sparse = [1];
  delete sparse[0];
  sparse.extra = 1;
  assert.throws(() => redactJSON(sparse), TypeError);
});

test('shared log withholds failed content and never echoes a secret from errors', () => {
  const lines = [];
  const log = redactedLogger(line => lines.push(line));
  log('PGPASSWORD=postgres-secret; tokenCount=2');
  log('x'.repeat(16_385));
  log('secret-value', ['x']);
  assert.equal(lines[0], 'PGPASSWORD=[REDACTED]; tokenCount=2');
  assert.match(lines[1], /withheld/);
  assert.match(lines[2], /withheld/);
  assert.ok(!lines.join('\n').includes('postgres-secret'));
  assert.ok(!lines.join('\n').includes('secret-value'));
});
