import { expect, it } from 'vitest';
import { redactSensitive } from '../../../src/shared/index.js';

// dunalduck0/redact#2, structured-acronym-boundaries-001
const input = {
  HTTPAuthorizationHeader: 'DEMO_OPAQUE_A',
  HTTPPrivateKeyPem: 'DEMO_OPAQUE_B',
  APIAccessTokenValue: 'DEMO_OPAQUE_C',
  tokenCount: 3,
};
const expected = {
  HTTPAuthorizationHeader: '[REDACTED]',
  HTTPPrivateKeyPem: '[REDACTED]',
  APIAccessTokenValue: '[REDACTED]',
  tokenCount: 3,
};

it('Mask C-01: identifies three independent values, not their keys, counters or flags', () => {
  const result = redactSensitive(JSON.stringify(input));
  expect(result.redacted).toBe(JSON.stringify(expected));
  expect(result.redactionCount).toBe(3);
  for (const { start, end } of result.redactedSpans) {
    expect(result.redacted.slice(start, end)).toBe('[REDACTED]');
  }
  expect(redactSensitive(result.redacted).redactionCount).toBe(0);
  for (const control of [{ tokenCount: 3 }, { HTTPAuthorizationHeaderRequired: false,
    privateKeyPemFormat: 'text', apiAccessTokenValueCount: 2, secretary: 'present' }]) {
    expect(redactSensitive(JSON.stringify(control)).redacted).toBe(JSON.stringify(control));
  }
});

it('Mask C-01: buffers the complete field across every cut, including names, escapes and token prefixes', () => {
  for (const [raw, safe] of [
    [JSON.stringify(input), JSON.stringify(expected)],
    ['{"httpAuthorizationHeader":"DEMO_\\"OPAQUE_A"}', '{"httpAuthorizationHeader":"[REDACTED]"}'],
    ['Authorization: Bearer DEMO_OPAQUE_A', 'Authorization: Bearer [REDACTED]'],
    ['HTTPPrivateKeyPem=DEMO_OPAQUE_B', 'HTTPPrivateKeyPem=[REDACTED]'],
    ["password='DEMO_OPAQUE_B", "password='[REDACTED]"],
    ['token: ghp_' + 'z'.repeat(32), 'token: [REDACTED]'],
    ['{"apiAccessTokenValue":"DEMO_OPAQUE_C', '{"apiAccessTokenValue":"[REDACTED]'],
  ] as const) {
    for (let cut = 0; cut <= raw.length; cut++) {
      const chunks = Object.freeze([raw.slice(0, cut), '', raw.slice(cut)]);
      expect(redactSensitive(chunks).redacted).toBe(safe);
    }
  }
  expect(redactSensitive(['token', 'Count: 3']).redacted).toBe('tokenCount: 3');
  expect(() => redactSensitive(['é'.repeat(32768), 'x'])).toThrow();
  expect(() => redactSensitive(Array(4097).fill(''))).toThrow();
  expect(() => redactSensitive(['a-'.repeat(40), 'b-'.repeat(40)])).toThrow();
});

it('Mask A-05: projects split matches onto just their original fragments', () => {
  const parts = Object.freeze(['ordinary', 'ghp_zzzzzzzz', '', 'zzzzzzzzzzzzzzzz; done',
    ' {"HTTPAuth', 'orizationHeader":"DEMO_', 'OPAQUE_A"}', 'ok']);
  const masked = ['ordinary', '[REDACTED]', '', '[REDACTED]; done',
    ' {"HTTPAuth', 'orizationHeader":"[REDACTED]', '[REDACTED]"}', 'ok'];
  expect(redactSensitive.fields(parts)).toEqual(masked);
  expect(redactSensitive.fields(masked)).toEqual(masked);
  const token = 'ghp_' + 'z'.repeat(32);
  expect(redactSensitive.fields([token, 'oauth', 'owner', 'test', token]))
    .toEqual(['[REDACTED]', 'oauth', 'owner', 'test', '[REDACTED]']);
  expect(redactSensitive('notpassword=password=DEMO_OPAQUE_B').redacted).toBe('notpassword=password=[REDACTED]');
});

it('Mask A-05: scans a chunk run before treating any prefix as a complete credential', () => {
  const token = 'ghp_' + 'z'.repeat(32);
  const continuations = new Set([1, 2]);
  for (let cut = 1; cut < token.length; cut++) {
    const parts = Object.freeze([token.slice(0, cut), '', token.slice(cut), 'ordinary']);
    const masked = ['[REDACTED]', '', '[REDACTED]', 'ordinary'];
    expect(redactSensitive.fields(parts, continuations)).toEqual(masked);
    expect(redactSensitive.fields(masked, continuations)).toEqual(masked);
  }
  expect(redactSensitive.fields(['label', token.slice(0, 24), token.slice(24), 'ordinary'], continuations))
    .toEqual(['label', '[REDACTED]', '[REDACTED]', 'ordinary']);
  const marked = ['Authorization: Bearer [REDACTED]', 'ordinary'];
  expect(redactSensitive.fields(marked, continuations)).toEqual(marked);
  expect(redactSensitive.fields(['Authorization: Bea', 'rer DEMO_OPAQUE_A'], continuations))
    .toEqual(['Authorization: Bea', 'rer [REDACTED]']);
  expect(redactSensitive.fields(['AKIA' + 'Z'.repeat(16), 'ordinary'], continuations))
    .toEqual(['[REDACTED]', 'ordinary']);
});

it('Mask C-01: complete sibling values and existing markers do not consume the next label', () => {
  for (const [raw, masked] of [
    ['Authorization: Bearer [REDACTED]', 'Authorization: Bearer [REDACTED]'],
    ['Authorization: Bearer DEMO_OPAQUE_A', 'Authorization: Bearer [REDACTED]'],
    ['password=DEMO_OPAQUE_A', 'password=[REDACTED]'],
    ['prefix ghp_' + 'z'.repeat(32), 'prefix [REDACTED]'],
  ] as const) {
    const safe = [masked, 'ordinary'];
    expect(redactSensitive.fields([raw, 'ordinary'])).toEqual(safe);
    expect(redactSensitive.fields(safe)).toEqual(safe);
  }
  expect(redactSensitive.fields(['{"password":"DEMO_', 'OPAQUE_A"}']))
    .toEqual(['{"password":"[REDACTED]', '[REDACTED]"}']);
});

it('Mask A-05: an independent match must not hide a different split match', () => {
  const token = 'ghp_' + 'z'.repeat(32);
  expect(redactSensitive.fields([token.slice(0, 10), token.slice(10), token, 'ordinary']))
    .toEqual(['[REDACTED]', '[REDACTED]', '[REDACTED]', 'ordinary']);
  expect(redactSensitive.fields(['password=DEMO_OPAQUE_A', 'pass', 'word=DEMO_OPAQUE_B']))
    .toEqual(['password=[REDACTED]', 'pass', 'word=[REDACTED]']);
  expect(redactSensitive.fields(['Authorization: Bea', 'rer DEMO_OPAQUE_A']))
    .toEqual(['Authorization: [REDACTED]', 'rer [REDACTED]']);
  for (const prefix of ['password=', 'Authorization: Bearer ']) {
    expect(redactSensitive.fields([prefix + 'ghp_zzzzzzzz', 'zzzzzzzzzzzzzzzz']))
      .toEqual([prefix + '[REDACTED]', '[REDACTED]']);
  }
});
