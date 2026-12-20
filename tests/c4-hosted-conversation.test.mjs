import assert from 'node:assert/strict';
import test from 'node:test';
import { createConversation } from '../src/conversation/index.ts';

test('unconfirmed admission blocks further turns and never opens the model', async () => {
  let saves = 0;
  let opens = 0;
  const chat = createConversation({
    async open() { opens++; throw new Error('unexpected model open'); },
  }, undefined, {
    async save() { saves++; throw new Error('synthetic storage failure'); },
  });
  try {
    const { snapshot } = await chat.submit('not confirmed');
    assert.equal(snapshot.storageBlocked, true);
    assert.equal(snapshot.error?.code, 'storage_failure');
    assert.deepEqual(snapshot.messages, []);
    assert.deepEqual((await chat.submit('must not retry')).snapshot, snapshot);
    assert.equal(saves, 1);
    assert.equal(opens, 0);
  } finally {
    await chat.close();
  }
});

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
