import assert from 'node:assert/strict';
import test from 'node:test';
import { createConversation } from '../src/conversation/index.ts';

test('commits pending before opening the model, and never exposes a failed settlement', async () => {
  const commits = [];
  let retired = 0;
  const chat = createConversation({
    async open() {
      assert.deepEqual(commits.map(state => state.pending), [true]);
      return {
        async send() { return 'must not be exposed'; },
        async retire() { retired++; },
      };
    },
  }, undefined, {
    async save(state) {
      commits.push(state);
      if (!state.pending) throw new Error('synthetic storage failure');
    },
  });
  try {
    const result = await chat.submit('first');
    assert.deepEqual(commits.map(state => state.pending), [true, false]);
    assert.equal(result.snapshot.error.code, 'storage_failure');
    assert.deepEqual(chat.snapshot().messages.map(message => message.text), ['first']);
    assert.equal(retired, 1);
    assert.deepEqual(await chat.submit('blocked'), result);
  } finally {
    await chat.close();
  }
});
