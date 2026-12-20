import assert from 'node:assert/strict';
import test from 'node:test';
import { listenConversation } from '../src/server/http.ts';
import { createConversation } from '../src/conversation/index.ts';

test('hosted mode rejects invalid TLS inputs instead of running a loopback HTTP fallback', async () => {
  await assert.rejects(listenConversation(createConversation(), {
    key: Buffer.from('not a key'), cert: Buffer.from('not a certificate'), secret: 'synthetic',
  }));
});
