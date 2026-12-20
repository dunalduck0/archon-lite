import assert from 'node:assert/strict';
import test from 'node:test';
import { createConversation, createWorkspaceConversation } from '../src/conversation/index.ts';
import { setImmediate } from 'node:timers/promises';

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
test('committed hosted admission survives claim transfer and only the accepted author sends', async () => {
  const reply = Promise.withResolvers();
  const sending = Promise.withResolvers();
  const calls = [];
  let claimant = 'alice';
  let accepted;
  let settle;
  const store = {
    onLoss() {},
    async admit(actor, id, prompt, check) {
      if (actor !== claimant) return 'wrong_claimant';
      const refusal = check();
      if (refusal) return refusal;
      accepted = { id, position: 1, author: actor, prompt };
      return accepted;
    },
    async settle(turn, outcome) { settle = { turn, outcome }; },
    async close() {},
  };
  const alice = { async open() {
    assert.equal(accepted.author, 'alice');
    return {
      async send(prompt) { calls.push(prompt); sending.resolve(); return reply.promise; },
      async retire() {},
    };
  } };
  const workspace = createWorkspaceConversation(store, new Map([['alice', alice]]));
  try {
    const first = workspace.submit('alice', 'fixture-id', 'current prompt');
    await sending.promise;
    claimant = 'bob';
    assert.equal(await workspace.submit('bob', 'fixture-id', 'overlap'), 'busy');
    reply.resolve('complete reply');
    assert.equal(await first, 'accepted');
    assert.deepEqual(settle, { turn: accepted, outcome: { reply: 'complete reply' } });
    assert.equal(settle.turn.author, 'alice');
    assert.equal(await workspace.submit('bob', 'fixture-id', 'unbound'), 'model_unavailable');
    assert.deepEqual(calls, ['current prompt']);
  } finally { await workspace.close(); }
});

test('late hosted open cannot send or be replaced until retirement is confirmed', { timeout: 3_000 }, async () => {
  const started = Promise.withResolvers();
  const opened = Promise.withResolvers();
  const retiring = Promise.withResolvers();
  const retired = Promise.withResolvers();
  const outcomes = [];
  let expire;
  let opens = 0;
  const store = {
    onLoss() {},
    async admit(author, id, prompt, check) {
      return check() ?? { id, author, prompt, position: outcomes.length + 1 };
    },
    async settle(_turn, outcome) { outcomes.push(outcome); },
    async close() {},
  };
  const alice = { async open() {
    if (++opens === 1) { started.resolve(); return opened.promise; }
    return { async send(text) { return text; }, async retire() {} };
  } };
  const workspace = createWorkspaceConversation(store, new Map([['alice', alice]]), stop => {
    expire = stop;
    return () => {};
  });
  try {
    const first = workspace.submit('alice', 'id', 'must never send');
    await started.promise;
    expire();
    assert.equal(await first, 'accepted');
    assert.deepEqual(outcomes, [{ failure: 'timeout', contextLost: true }]);
    assert.equal(await workspace.submit('alice', 'id', 'too early'), 'model_unavailable');
    let lateSends = 0;
    opened.resolve({
      async send() { lateSends++; },
      async retire() { retiring.resolve(); return retired.promise; },
    });
    await retiring.promise;
    assert.equal(await workspace.submit('alice', 'id', 'still too early'), 'model_unavailable');
    retired.resolve();
    await setImmediate();
    assert.equal(await workspace.submit('alice', 'id', 'fresh input'), 'accepted');
    assert.equal(lateSends, 0);
    assert.equal(opens, 2);
    assert.deepEqual(outcomes.at(-1), { reply: 'fresh input' });
  } finally { opened.reject(new Error('fixture finished')); retired.resolve(); await workspace.close(); }
});
