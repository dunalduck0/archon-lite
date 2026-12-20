import test from 'node:test';
import assert from 'node:assert/strict';
import { generate as run } from '../src/model/index.js';
import { fake } from './fake.js';
import * as service from '../src/sessions/index.js';

const generate = (history, text, client) => run(history, text, new Map([['101', client]]), '101');

test('independent SDK calls overlap, abort one and deliver its delayed callback last', async t => {
  const gates = [Promise.withResolvers(), Promise.withResolvers()];
  const started = [], canceled = [];
  const controller = new AbortController();
  const calls = gates.map(({ promise }, i) => run([], 'task', new Map([['101', fake(() => {
    started.push(i);
    return promise;
  }, [], () => canceled.push(i))]]), '101', { signal: i ? undefined : controller.signal }));
  await t.waitFor(() => assert.deepEqual(started, [0, 1]));
  controller.abort();
  gates[1].resolve('second');
  assert.deepEqual(await calls[1], { reply: 'second' });
  gates[0].resolve('late');
  await calls[0];
  assert.deepEqual(canceled, [0]);
});

test('only explicit fixture questions, saved answers count toward serialized limit', async () => {
  const clients = new Map([['101', fake(() => ({ question: 'Which?' }))]]);
  assert.ok((await run([], 'ask', clients, '101')).error);
  assert.deepEqual(await run([], 'task', clients, '101', { questions: true }), { question: 'Which?' });
  assert.deepEqual(await generate([], 'ask', fake(() => '{"question":"Which?"}')), { reply: '{"question":"Which?"}' });
  assert.match((await run([], 'task', clients, '101', { answers: ['x'.repeat(16384)] })).error, /shorter/);
});

test('shared startup requires explicit stand-ins and ten distinct numeric IDs', async () => {
  const env = { C2_OAUTH: 'standin', C2_SDK: 'standin', C2_IDS: '1,2,3,4,5,6,7,8,9,10' };
  for (const change of [{ C2_OAUTH: '' }, { C2_SDK: 'live' }, { C2_IDS: '1,2,3,4,5,6,7,8,9,1' },
    { C2_IDS: '1,2,3,4,5,6,7,8,9,name' }, { C2_IDS: '1' }]) {
    assert.throws(() => service.shared({ ...env, ...change }), /stand-ins/);
  }
  const ordinary = service.shared(env);
  assert.equal(ordinary.members.length, 10);
  const text = 'ask a question?';
  assert.match((await run([], text, ordinary.clients, '1', ordinary)).reply, /ask a question/);
  const fixture = service.shared({ ...env, C2_QUESTIONS: 'fixture' });
  const { question } = await run([], text, fixture.clients, '1', fixture);
  assert.ok(question);
  const result = await run([], text, fixture.clients, '1', { ...fixture, answers: [{ question, answer: 'blue' }] });
  assert.match(result.reply, /blue/);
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
  assert.match((await generate([], 'x', fake(() => 'bad\0reply'))).error, /sign-in/);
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
