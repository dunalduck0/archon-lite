import test from 'node:test';
import assert from 'node:assert/strict';
import { generate } from '../src/model/index.js';
import { fake } from './fake.js';

test('deny permissions and tools, preserve complete text history', async () => {
  const history = [{ text: 'first', reply: 'detail' }];
  const result = await generate(history, 'next', fake(input => {
    assert.deepEqual(input, { history, text: 'next' });
    return 'ok';
  }));
  assert.deepEqual(result, { reply: 'ok' });
});

test('unsafe configuration, access failure and overflow fail closed', async () => {
  let calls = 0;
  const count = () => { calls++; return 'unexpected'; };
  for (const offered of [null, ['shell']]) {
    assert.match((await generate([], 'x', fake(count, offered))).error, /tools/);
  }
  const broken = options => {
    const client = fake(count)(options);
    const create = client.createSession;
    client.createSession = async config => {
      const session = await create(config);
      session.rpc.tools.initializeAndValidate = () => { throw Error('private'); };
      return session;
    };
    return client;
  };
  assert.match((await generate([], 'x', broken)).error, /tools/);
  assert.match((await generate([{ text: 'x'.repeat(20000), reply: 'y' }], 'x', fake(count))).error, /shorter/);
  assert.equal(calls, 0);
  for (const factory of [() => { throw Error('private'); }, fake(() => { throw Error('private'); })]) {
    const { error } = await generate([], 'x', factory);
    assert.match(error, /sign-in/);
    assert.doesNotMatch(error, /private/);
  }
  for (const type of ['session.truncation', 'session.compaction_start']) {
    const result = await generate([], 'x', fake((_, emit) => {
      emit({ type });
      return 'partial';
    }));
    assert.match(result.error, /shorter/);
  }
});

test('a tool execution or SDK session error invalidates any partial answer', async () => {
  for (const type of ['tool.execution_start', 'session.error']) {
    const result = await generate([], 'x', fake((_, emit) => {
      emit({ type });
      return 'partial';
    }));
    assert.ok(result.error);
    assert.equal(result.reply, undefined);
  }
});
