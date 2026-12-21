import { test } from 'node:test';
import { fixtureStart } from './fixture.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Sessions } from '../src/sessions/index.js';
import { Store } from '../src/store/index.js';
import { createAdapter } from '../src/agent/index.js';
import { ServiceError } from '../src/store/index.js';
import { PostgresStore } from '../src/store/postgres/index.js';
import { Memory } from '../src/memory/index.js';
import { temporary } from './helpers.js';

const alice = { id: 'alice', login: 'Alice' };
const bob = { id: 'bob', login: 'Bob' };
const handlers = tools => Object.fromEntries(tools.map(tool => [tool.name, tool.handler]));
function fakeStore(directory) {
  const store = new Store(directory);
  store.memorySupported = true;
  store.entries = new Map(); store.requests = new Map();
  store.memoryList = async () => [...store.entries.values()];
  store.memoryRead = async id => store.entries.get(id);
  store.memoryWrite = async (scope, operation, requestId, id, text, hash) => {
    const key = `${scope.runId}:${operation}:${requestId}`;
    if (store.requests.has(key)) {
      const previous = store.requests.get(key);
      if (previous.hash !== hash || previous.actor !== scope.actor.id || id !== undefined && previous.id !== id) throw new ServiceError(409, 'conflict');
      return previous.result;
    }
    id ||= randomUUID();
    if (operation === 'create' && store.entries.has(id)) throw new ServiceError(409, 'conflict');
    if (operation === 'update' && !store.entries.has(id)) throw new ServiceError(404, 'missing');
    const now = new Date().toISOString();
    const entry = { id, text, author: scope.actor, sourceRunId: scope.runId, createdAt: store.entries.get(id)?.createdAt || now, updatedAt: now };
    store.entries.set(id, entry); store.requests.set(key, { hash, actor: scope.actor.id, id, result: structuredClone(entry) });
    return entry;
  };
  return store;
}
function controlled() {
  const calls = [];
  return { calls, select: () => ({ mode: 'fixture', reason: 'explicit fixture' }), start(task, cb, actor, tools) { calls.push({ task, cb, actor, tools }); return { cancel() {} }; } };
}

test('A-03 A-07 A-10 T-10 Memory is shared PostgreSQL-only and SDK/Fixture register identical handlers', async t => {
  const standalone = new Sessions(fakeStore(await temporary(t)), controlled());
  const sid = (await standalone.create()).id;
  await standalone.submit(sid, 'standalone');
  assert.equal(standalone.adapter.calls[0].tools.some(tool => tool.name.startsWith('memory_')), false);
  const disk = new Sessions(new Store(await temporary(t)), controlled(), { shared: true, identity: { admitted: async () => true } });
  const did = (await disk.create(alice)).id;
  await disk.submit(did, 'disk', 'd', alice);
  assert.equal(disk.adapter.calls[0].tools.some(tool => tool.name.startsWith('memory_')), false);
  let config;
  const sdk = { async start() {}, async createSession(value) { config = value; return { async sendAndWait() { return { data: { content: 'done' } }; } }; } };
  const store = fakeStore(await temporary(t));
  const sessions = new Sessions(store, createAdapter({ mode: 'sdk', sdk }), { shared: true, identity: { admitted: async () => true } });
  const id = (await sessions.create(alice)).id;
  await sessions.submit(id, 'sdk', 's', alice);
  for (let i = 0; i < 100 && !config; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(config.tools.map(tool => tool.name), ['session_search', 'session_query', 'session_read', 'session_question', 'session_note', 'artifact_create', 'artifact_list', 'artifact_read', 'sdk_file', 'pr_open', 'pr_observe', 'pr_status', 'pr_review_request', 'pr_repair', 'pr_merge', 'memory_search', 'memory_query', 'memory_read', 'memory_create', 'memory_update']);
  assert.equal(config.availableTools.includes('custom:memory_create'), true);
  assert.deepEqual(config.excludedTools, ['builtin:*', 'mcp:*']);
  const fixture = new Sessions(fakeStore(await temporary(t)), createAdapter({ mode: 'fixture', fixture: fixtureStart, fixtureDelay: 60 }), { shared: true, identity: { admitted: async () => true } });
  const fid = (await fixture.create(alice)).id;
  await fixture.submit(fid, 'fixture:tools [{"name":"memory_create","args":{"id":"fixture","requestId":"f","text":"fixture memory"}},{"name":"memory_read","args":{"id":"fixture"}}]', 'f', alice);
  for (let i = 0; i < 100 && (await fixture.load(fid)).runs[0].state !== 'completed'; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal((await fixture.store.memoryRead('fixture')).text, 'fixture memory');
  assert.match((await fixture.load(fid)).runs[0].events.at(-1).text, /fixture memory/);
});

test('A-08 A-09 A-10 T-10 Memory filters before limits, runtime attribution and retries', async t => {
  const store = fakeStore(await temporary(t));
  const adapter = controlled();
  let admitted = true;
  const sessions = new Sessions(store, adapter, { shared: true, identity: { admitted: async id => id === 'alice' || (id === 'bob' && admitted) } });
  const id = (await sessions.create(alice)).id;
  const run = await sessions.submit(id, 'Alice', 'r', alice);
  const tools = handlers(adapter.calls[0].tools);
  for (let index = 0; index < 3; index++) await tools.memory_create({ id: `other-${index}`, requestId: `r${index}`, text: 'other' });
  const created = await tools.memory_create({ id: 'decision', requestId: 'create', text: 'safe ghp_1234567890abcdefghijklmnopqrstuvwxyz' });
  assert.equal(created.text, 'safe [REDACTED]');
  assert.deepEqual(created.author, alice); assert.equal(created.sourceRunId, run.id);
  assert.equal((await tools.memory_search({ search: 'safe', limit: 1 }))[0].id, 'decision');
  assert.equal((await tools.memory_query({ author: 'me', limit: 4 })).some(entry => entry.id === 'decision'), true);
  assert.equal((await tools.memory_read({ id: 'decision' })).id, 'decision');
  assert.equal((await tools.memory_create({ id: 'decision', requestId: 'create', text: 'safe ghp_1234567890abcdefghijklmnopqrstuvwxyz' })).id, created.id);
  await assert.rejects(tools.memory_create({ id: 'decision', requestId: 'create', text: 'safe ghp_abcdefghijklmnopqrstuvwxyz1234567890' }), error => error.status === 409);
  await assert.rejects(tools.memory_update({ id: 'decision', requestId: 'bad', text: 'bad', actor: 'bob' }), error => error.status === 403);
  await assert.rejects(tools.memory_update({ id: 'decision', requestId: 'bad', text: 'bad', sql: 'SELECT 1' }), error => error.status === 403);
  await sessions.claim(id, bob);
  const bobRun = await sessions.submit(id, 'Bob', 'b', bob);
  await sessions.stop(id, run.id, alice);
  const bobTools = handlers(adapter.calls[1].tools);
  const updated = await bobTools.memory_update({ id: 'decision', requestId: 'update', text: 'Bob update' });
  assert.deepEqual(updated.author, bob); assert.equal(updated.sourceRunId, bobRun.id);
  assert.equal((await bobTools.memory_read({ id: 'decision' })).text, 'Bob update');
  assert.equal((await bobTools.memory_query({ author: 'alice' })).length, 0);
  admitted = false;
  await assert.rejects(bobTools.memory_read({ id: 'decision' }), error => error.status === 403);
  await assert.rejects(bobTools.memory_update({ id: 'decision', requestId: 'revoked', text: 'bad' }), error => error.status === 403);
});

test('A-02 A-07 A-10 T-10 Memory redaction, stale generations and PostgreSQL-only direct boundary', async t => {
  const store = fakeStore(await temporary(t));
  const adapter = controlled();
  const sessions = new Sessions(store, adapter, { shared: true, identity: { admitted: async () => true } });
  const id = (await sessions.create(alice)).id;
  const run = await sessions.submit(id, 'Alice', 'r', alice);
  const tools = handlers(adapter.calls[0].tools);
  const auto = await tools.memory_create({ requestId: 'auto', text: 'auto' });
  assert.equal((await tools.memory_create({ requestId: 'auto', text: 'auto' })).id, auto.id);
  await assert.rejects(tools.memory_search({ query: 'SELECT * FROM c5_memory_entries' }), error => error.status === 403);
  await assert.rejects(tools.memory_read({ id: 'missing' }), error => error.status === 404);
  sessions.redactor = async () => { throw new Error('private failure'); };
  await assert.rejects(tools.memory_update({ id: auto.id, requestId: 'redact', text: 'private failure' }), error => error.status === 503 && error.message === 'Content redaction unavailable.');
  assert.equal((await store.memoryRead(auto.id)).text, 'auto');
  sessions.redactor = undefined;
  await sessions.stop(id, run.id, alice);
  await assert.rejects(tools.memory_update({ id: auto.id, requestId: 'stale', text: 'bad' }), error => error.status === 409);
  await sessions.resume(id, run.id, alice);
  await assert.rejects(tools.memory_update({ id: auto.id, requestId: 'stale', text: 'bad' }), error => error.status === 409);
  const disk = new Store(await temporary(t));
  await assert.rejects(disk.memoryRead('missing'), error => error.status === 503);
  const direct = fakeStore(await temporary(t));
  direct.redactor = async () => { throw new Error('private redactor failure'); };
  direct.entries.set('legacy', { id: 'legacy', text: 'private', author: alice, sourceRunId: run.id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  await assert.rejects(new Memory(direct).read('legacy'), error => error.status === 503);
});

test('S5 Memory author-only query matches a GitHub login independently of numeric actor ID', async t => {
  const store = fakeStore(await temporary(t));
  const adapter = controlled();
  const actor = { id: '51274745', login: 'dunalduck0' };
  const sessions = new Sessions(store, adapter, { shared: true, identity: { admitted: async () => true } });
  const id = (await sessions.create(actor)).id;
  await sessions.submit(id, 'Alice', 'r', actor);
  const tools = handlers(adapter.calls[0].tools);
  const created = await tools.memory_create({ requestId: 'r', text: 'decision: blue' });
  for (const author of ['dunalduck0', 'DUNALDUCK0', '51274745', 'me']) {
    assert.deepEqual((await tools.memory_query({ author })).map(entry => entry.id), [created.id]);
  }
  assert.deepEqual(await tools.memory_query({ author: 'different' }), []);
});

test('S7 agent Memory searches and direct reads cannot expose another author’s entry', async t => {
  const store = fakeStore(await temporary(t));
  const adapter = controlled();
  const sessions = new Sessions(store, adapter, { shared: true, identity: { admitted: async () => true } });
  const aliceSession = (await sessions.create(alice)).id;
  await sessions.submit(aliceSession, 'Alice', 'a', alice);
  const aliceTools = handlers(adapter.calls[0].tools);
  const entry = await aliceTools.memory_create({ id: 'private', requestId: 'alice', text: 'private Alice decision' });
  const bobSession = (await sessions.create(bob)).id;
  await sessions.submit(bobSession, 'Bob', 'b', bob);
  const bobTools = handlers(adapter.calls[1].tools);
  assert.deepEqual(await bobTools.memory_search({ search: 'private Alice' }), []);
  assert.deepEqual(await bobTools.memory_query({ author: 'Alice' }), []);
  await assert.rejects(bobTools.memory_read({ id: entry.id }), error => error.status === 404);
  assert.equal((await aliceTools.memory_read({ id: entry.id })).text, 'private Alice decision');
});

test('A-10 T-10 PostgreSQL Memory write independently fails closed at the Store boundary', async () => {
  const store = new PostgresStore('postgres://localhost/c5');
  store.redactor = async () => { throw new Error('private redactor failure'); };
  store.transaction = async () => ({});
  await assert.rejects(store.memoryWrite({ sessionId: 'session', runId: 'run', generation: 0, actor: alice }, 'create', 'request', 'entry', 'private raw', undefined), error => error.status === 503 && error.message === 'Content redaction unavailable.');
  await store.close();
});
