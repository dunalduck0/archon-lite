import test from 'node:test';
import assert from 'node:assert/strict';
import { generate as run } from '../src/model/index.js';
import { fake } from './fake.js';
import * as service from '../src/sessions/index.js';

const generate = (history, text, client) => run(history, text, new Map([['101', client]]), '101');

test('shared startup requires explicit stand-ins and ten distinct numeric IDs', () => {
  const env = { C2_OAUTH: 'standin', C2_SDK: 'standin', C2_IDS: '1,2,3,4,5,6,7,8,9,10' };
  for (const change of [{ C2_OAUTH: '' }, { C2_SDK: 'live' }, { C2_IDS: '1,2,3,4,5,6,7,8,9,1' },
    { C2_IDS: '1,2,3,4,5,6,7,8,9,name' }, { C2_IDS: '1' }]) {
    assert.throws(() => service.shared({ ...env, ...change }), /stand-ins/);
  }
  assert.equal(service.shared(env).members.length, 10);
});

test('deny permissions and tools, preserve complete text history', async () => {
  const history = [{ text: 'first', reply: 'detail' }];
  const result = await generate(history, 'next', fake(input => {
    assert.deepEqual(input, { history, text: 'next' });
    return 'ok';
  }));
  assert.deepEqual(result, { reply: 'ok' });
});

test('missing saved author cannot select another client', async () => {
  const clients = new Map([['101', fake(() => 'wrong')]]);
  assert.match((await run([], 'x', clients, '102')).error, /author/);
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
