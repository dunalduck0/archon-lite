import assert from 'node:assert/strict';
import test from 'node:test';
import { createConversation } from '../src/conversation/index.ts';
import { ModelUnavailable, type ModelAdapter } from '../src/model/contract.ts';

test('shares pending state, rejects overlaps and preserves context on success', async () => {
  let opens = 0;
  const prompts: string[] = [];
  const reply = Promise.withResolvers<string>();
  const model: ModelAdapter = {
    async open() {
      opens++;
      return {
        async send(prompt) {
          prompts.push(prompt);
          return prompts.length === 1 ? reply.promise : 'contextual reply';
        },
        async retire() {},
      };
    },
  };
  const chat = createConversation(model);
  try {
    const first = chat.submit('first');
    const pending = { messages: [{ role: 'user', text: 'first' }], pending: true, error: null };
    assert.deepEqual(chat.snapshot(), pending);
    assert.deepEqual(await chat.submit('stale'), { busy: true, snapshot: pending });
    reply.resolve('full reply');
    assert.deepEqual((await first).snapshot.messages, [...pending.messages, { role: 'assistant', text: 'full reply' }]);
    assert.deepEqual((await chat.submit('follow-up')).snapshot.messages.at(-1), { role: 'assistant', text: 'contextual reply' });
    assert.equal(opens, 1);
    assert.deepEqual(prompts, ['first', 'follow-up']);
  } finally {
    await chat.close();
  }
});

test('timeout retires context, ignores stale completion, and never retries/replays', async () => {
  const first = Promise.withResolvers<string>();
  const enteredSend = Promise.withResolvers<void>();
  const prompts: string[] = [];
  let retired = 0;
  let open = 0;
  let expire: () => void = () => assert.fail('deadline was not armed');
  const chat = createConversation({ async open() {
    const attempt = ++open;
    return {
      async send(prompt) {
        prompts.push(prompt);
        if (attempt === 1) {
          enteredSend.resolve();
          return first.promise;
        }
        return 'fresh';
      },
      async retire() { retired++; },
    };
  } }, callback => { expire = callback; return () => {}; });
  try {
    const result = chat.submit('slow');
    await enteredSend.promise;
    expire();
    assert.deepEqual((await result).snapshot, {
      messages: [{ role: 'user', text: 'slow' }], pending: false,
      error: { code: 'timeout', contextLost: true },
    });
    assert.equal(open, 1);
    assert.equal(retired, 1);
    assert.deepEqual(prompts, ['slow']);
    const fresh = (await chat.submit('explicit')).snapshot;
    first.resolve('late');
    await first.promise;
    assert.deepEqual(prompts, ['slow', 'explicit']);
    assert.equal(open, 2);
    assert.deepEqual(chat.snapshot(), fresh);
    assert.deepEqual(fresh.messages.map(message => message.text), ['slow', 'explicit', 'fresh']);
  } finally {
    await chat.close();
  }
});

test('filters unavailable and uncertain failure and starts empty on restart', async () => {
  let opens = 0;
  let retired = 0;
  const model: ModelAdapter = { async open() {
    opens++;
    if (opens === 1) throw new ModelUnavailable('PRIVATE diagnostic');
    return {
      async send() { throw new Error('PRIVATE diagnostic'); },
      async retire() { retired++; },
    };
  } };
  const chat = createConversation(model);
  try {
    assert.deepEqual((await chat.submit('one')).snapshot.error, { code: 'model_unavailable', contextLost: false });
    const failure = (await chat.submit('two')).snapshot;
    assert.deepEqual(failure.error, { code: 'model_failure', contextLost: true });
    assert.doesNotMatch(JSON.stringify(failure), /PRIVATE/);
    assert.equal(retired, 1);
    assert.equal(opens, 2);
    assert.deepEqual(createConversation(model).snapshot(), { messages: [], pending: false, error: null });
  } finally {
    await chat.close();
  }
});
