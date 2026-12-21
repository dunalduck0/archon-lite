import { test } from 'node:test';
import { fixtureStart } from './fixture.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Sessions } from '../src/sessions/index.js';
import { Store } from '../src/store/index.js';
import { createAdapter } from '../src/agent/index.js';
import { createAgentTools } from '../src/agent/tools/index.js';
import { temporary } from './helpers.js';

const alice = { id: 'alice', login: 'Alice' };
const bob = { id: 'bob', login: 'Bob' };
const secret = 'ghp_1234567890abcdefghijklmnopqrstuvwxyz';
const other = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';
const handlers = tools => Object.fromEntries(tools.map(tool => [tool.name, tool.handler]));
const controlled = () => {
  const calls = [];
  return { calls, select: () => ({ mode: 'fixture', reason: 'explicit fixture' }), start(task, cb, actor, tools) { calls.push({ task, cb, actor, tools }); return { cancel() {} }; } };
};
const input = (requestId = 'r', content = 'safe', type = 'markdown', title = 'Report') => ({ requestId, title, type, content });
const status = expected => error => error.status === expected && !JSON.stringify(error).includes(secret);

test('T-12 standalone artifact handlers validate, redact recursively and persist immutable replay', async t => {
  const directory = await temporary(t);
  const adapter = controlled();
  const sessions = new Sessions(new Store(directory), adapter);
  const id = (await sessions.create()).id;
  const run = await sessions.submit(id, 'ordinary task');
  assert.equal((await sessions.load(id)).artifacts, undefined);
  const tools = handlers(adapter.calls[0].tools);
  assert.deepEqual(Object.keys(tools).filter(name => name.startsWith('artifact_')), ['artifact_create', 'artifact_list', 'artifact_read']);
  const json = `{"nested":[{"password":"plain","${secret}":"${other}","safe":"Bearer abcdefgh","items":[true,3,null]}],"token":"plain","apiKey":"plain","safe":"yes"}`;
  const args = input('json', json, 'json', `Title ${secret}`);
  const [first, replay] = await Promise.all([tools.artifact_create(args), tools.artifact_create(args)]);
  assert.equal(first.id, replay.id);
  assert.equal(first.sessionId, id); assert.equal(first.runId, run.id); assert.equal(first.requestId, 'json');
  assert.deepEqual(first.actor, { id: 'operator', login: 'Standalone operator' });
  assert.equal(first.title, 'Title [REDACTED]');
  const parsed = JSON.parse(first.content);
  assert.deepEqual(parsed.nested[0].items, [true, 3, null]);
  assert.equal(parsed.nested[0].password, '[REDACTED]');
  assert.equal(parsed.nested[0]['[REDACTED]'], '[REDACTED]');
  assert.equal(parsed.nested[0].safe, 'Bearer [REDACTED]');
  assert.equal(parsed.token, '[REDACTED]'); assert.equal(parsed.apiKey, '[REDACTED]');
  assert.equal(parsed.safe, 'yes');
  assert.equal(first.contentHash, undefined); assert.equal(first.titleHash, undefined);
  const list = await tools.artifact_list({});
  assert.equal(list.length, 1); assert.equal(list[0].id, first.id); assert.equal(list[0].content, undefined);
  assert.deepEqual(await tools.artifact_read({ id: first.id }), first);
  assert.equal((await sessions.load(id)).artifacts, undefined);
  assert.equal(JSON.stringify(await sessions.store.raw(id)).includes(secret), false);
  assert.equal(JSON.stringify(await sessions.store.raw(id)).includes(other), false);
  const disk = await readFile(join(directory, 'sessions', `${id}.json`), 'utf8');
  assert.equal(disk.includes(secret), false); assert.equal(disk.includes(other), false);
  assert.equal(disk.includes('plain'), false);
  await assert.rejects(tools.artifact_create(input('json', '{"safe":"different"}', 'json', `Title ${secret}`)), status(409));
  await assert.rejects(tools.artifact_create(input('json', json, 'markdown', `Title ${secret}`)), status(409));
  await assert.rejects(tools.artifact_create(input('json', json, 'json', `Title ${other}`)), status(409));
  await assert.rejects(tools.artifact_create(input('json', JSON.stringify(JSON.parse(json), null, 2), 'json', `Title ${secret}`)), status(409));
  const markdown = await tools.artifact_create(input('md', `# ${secret}`, 'markdown'));
  assert.equal(markdown.content, '# [REDACTED]');
  await assert.rejects(tools.artifact_create(input('md', `# ${other}`, 'markdown')), status(409));
  const restored = new Sessions(new Store(directory), controlled());
  await restored.init();
  assert.equal((await restored.store.raw(id, true)).artifacts.length, 2);
  const fresh = handlers(createAgentTools({ sessions: restored, sessionId: id, runId: run.id, generation: 0, actor: { id: 'operator', login: 'Standalone operator' } }));
  assert.equal((await fresh.artifact_list({})).length, 2);
  assert.equal((await fresh.artifact_read({ id: first.id })).content, first.content);
  assert.equal((await fresh.artifact_create(args)).id, first.id);
  await assert.rejects(fresh.artifact_create(input('new')), status(409));
});

test('T-12 bounds, scopes, max content and failed redaction/storage do not acknowledge or mutate', async t => {
  const directory = await temporary(t);
  const adapter = controlled();
  const sessions = new Sessions(new Store(directory), adapter);
  const id = (await sessions.create()).id;
  const foreign = (await sessions.create()).id;
  const run = await sessions.submit(id, 'ordinary');
  await sessions.submit(foreign, 'other');
  const tools = handlers(adapter.calls[0].tools);
  const otherTools = handlers(adapter.calls[1].tools);
  for (const args of [input('x', '', 'markdown'), input('x', 'x'.repeat(32001)), input('x', 'x', 'html'), input('x', '{"a":', 'json'), input('x', '1 2', 'json'), input('x', 'x', 'markdown', ''), input('x', 'x', 'markdown', 'x'.repeat(121)), input('bad id'), input('x', 3)]) await assert.rejects(tools.artifact_create(args), status(400));
  for (const args of [{ limit: 0 }, { limit: 101 }, { offset: -1 }, { offset: 1000001 }, { limit: '2' }]) await assert.rejects(tools.artifact_list(args), status(400));
  for (const args of [{ id: '' }, { id: 'bad id' }]) await assert.rejects(tools.artifact_read(args), status(400));
  for (const key of ['sessionId', 'runId', 'generation', 'actor', 'author', 'actorId', 'authorId', 'sql', 'operation']) {
    await assert.rejects(tools.artifact_create({ ...input(), [key]: 'different' }), status(403));
    await assert.rejects(tools.artifact_list({ [key]: 'different' }), status(403));
    await assert.rejects(tools.artifact_read({ id: 'missing', [key]: 'different' }), status(403));
  }
  await assert.rejects(tools.artifact_read({ id: 'missing' }), status(404));
  const max = 'x'.repeat(32000);
  const created = await tools.artifact_create(input('max', max));
  assert.equal((await tools.artifact_read({ id: created.id })).content.length, 32000);
  assert.equal((await tools.artifact_list({ limit: 1, offset: 1 })).length, 0);
  await assert.rejects(otherTools.artifact_read({ id: created.id }), status(404));
  for (let index = 0; index < 101; index++) await tools.artifact_create(input(`page-${index}`, `value ${index}`));
  assert.equal((await tools.artifact_list({})).length, 20);
  assert.equal((await tools.artifact_list({ limit: 100 })).length, 100);
  assert.equal((await tools.artifact_list({ limit: 100, offset: 100 })).length, 2);
  assert.equal((await tools.artifact_list({ limit: 1, offset: 1 }))[0].requestId, 'page-0');
  const failed = async text => { if (text === 'private failure') throw new Error(`private ${secret}`); return text; };
  sessions.redactor = failed; sessions.store.redactor = failed;
  await assert.rejects(tools.artifact_create(input('fail', 'private failure')), error => error.status === 503 && error.message === 'Content redaction unavailable.' && !error.message.includes(secret));
  assert.equal((await tools.artifact_list({ limit: 100, offset: 100 })).length, 2);
  sessions.redactor = undefined; sessions.store.redactor = undefined;
  const original = sessions.store.io.writeFile;
  sessions.store.io.writeFile = async () => { throw new Error(`private ${secret}`); };
  await assert.rejects(tools.artifact_create(input('write', 'safe')), error => error.status === 503 && error.message === 'Storage unavailable.' && !error.message.includes(secret));
  sessions.store.io.writeFile = original;
  assert.equal((await tools.artifact_list({ limit: 100, offset: 100 })).length, 2);
  await sessions.stop(id, run.id);
  await assert.rejects(tools.artifact_create(input('stale')), status(409));
  await assert.rejects(tools.artifact_list({}), status(409));
});

test('T-12 shared original run actor and independent runs, with no automatic Memory', async t => {
  const adapter = controlled();
  const sessions = new Sessions(new Store(await temporary(t)), adapter, { shared: true, identity: { admitted: async () => true } });
  const id = (await sessions.create(alice)).id;
  const run = await sessions.submit(id, 'Alice', 'r', alice);
  const tools = handlers(adapter.calls[0].tools);
  const first = await tools.artifact_create(input('same'));
  assert.deepEqual(first.actor, alice);
  await assert.rejects(tools.artifact_create({ ...input('same'), actor: bob }), status(403));
  await sessions.claim(id, bob);
  const bobRun = await sessions.submit(id, 'Bob', 'b', bob);
  assert.equal(bobRun.state, 'queued');
  await sessions.stop(id, run.id, alice);
  const bobTools = handlers(adapter.calls[1].tools);
  assert.equal((await bobTools.artifact_read({ id: first.id })).actor.id, 'alice');
  const different = await bobTools.artifact_create(input('same'));
  assert.notEqual(different.id, first.id); assert.deepEqual(different.actor, bob);
  assert.equal((await bobTools.artifact_list({})).length, 2);
  await assert.rejects(tools.artifact_read({ id: first.id }), status(409));
  await sessions.stop(id, bobRun.id, bob);
  await sessions.resume(id, run.id, alice);
  const resumed = handlers(adapter.calls[2].tools);
  assert.equal((await resumed.artifact_create(input('same'))).id, first.id);
  await assert.rejects(tools.artifact_create(input('same')), status(409));
  assert.equal(adapter.calls[0].tools.some(tool => tool.name.startsWith('memory_')), false);
  assert.equal((await sessions.load(id)).artifacts, undefined);
});

test('T-12 Fixture and SDK register the same artifact tools and fail safely', async t => {
  const directory = await temporary(t);
  let config;
  let sdkFailure;
  const sdk = { async start() {}, async createSession(value) { config = value; return { async sendAndWait() {
    const tools = handlers(config.tools);
    try {
      const artifact = await tools.artifact_create(input('sdk', 'SDK content'));
      return { data: { content: (await tools.artifact_read({ id: artifact.id })).content } };
    } catch (error) { sdkFailure = error; throw error; }
  } }; } };
  const sessions = new Sessions(new Store(directory), createAdapter({ mode: 'sdk', sdk }));
  const id = (await sessions.create()).id;
  await sessions.submit(id, 'sdk');
  for (let i = 0; i < 100 && (await sessions.load(id)).runs[0].state !== 'completed'; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal((await sessions.load(id)).runs[0].state, 'completed', sdkFailure?.stack);
  assert.deepEqual(config.availableTools.filter(name => name.startsWith('custom:artifact_')), ['custom:artifact_create', 'custom:artifact_list', 'custom:artifact_read']);
  const fixture = new Sessions(new Store(await temporary(t)), createAdapter({ mode: 'fixture', fixture: fixtureStart, fixtureDelay: 60 }));
  const fid = (await fixture.create()).id;
  await fixture.submit(fid, 'fixture:tools [{"name":"artifact_create","args":{"requestId":"f","title":"Fixture","type":"markdown","content":"safe"}},{"name":"artifact_list","args":{}},{"name":"artifact_read","args":{"id":"missing"}}]');
  for (let i = 0; i < 100 && (await fixture.load(fid)).runs[0].state !== 'failed'; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal((await fixture.load(fid)).runs[0].state, 'failed');
  assert.equal((await fixture.load(fid)).runs[0].reason, 'Agent execution failed. Please retry with a new task.');
  assert.equal((await fixture.store.raw(fid, true)).artifacts.length, 1);
});

test('T-12 compound JSON credential keys redact', async t => {
  const store = new Store(await temporary(t));
  const adapter = controlled();
  const sessions = new Sessions(store, adapter);
  const id = (await sessions.create()).id;
  await sessions.submit(id, 'ordinary');
  const tools = handlers(adapter.calls[0].tools);
  const compound = await tools.artifact_create(input('compound', '{"x-api-key":"plain-key-value","db_password":"plain-password","webhook_secret":"plain-secret","my-token":"plain-value","camelCaseToken":"plain-camel"}', 'json'));
  assert.deepEqual(JSON.parse(compound.content), { 'x-api-key': '[REDACTED]', db_password: '[REDACTED]', webhook_secret: '[REDACTED]', 'my-token': '[REDACTED]', camelCaseToken: '[REDACTED]' });
});

test('T-12 maximum JSON permits redaction expansion', async t => {
  const store = new Store(await temporary(t));
  const adapter = controlled();
  const sessions = new Sessions(store, adapter);
  const id = (await sessions.create()).id;
  await sessions.submit(id, 'ordinary');
  const tools = handlers(adapter.calls[0].tools);
  const fixed = '{"token":"a","data":""}';
  const max = fixed.replace('""', `"${'x'.repeat(32000 - fixed.length)}"`);
  assert.equal(max.length, 32000);
  const artifact = await tools.artifact_create(input('max-json', max, 'json'));
  assert.equal(JSON.parse(artifact.content).token, '[REDACTED]');
  assert.equal(JSON.parse((await tools.artifact_read({ id: artifact.id })).content).data.length, 32000 - fixed.length);
});

test('T-12 direct Store redaction also protects return values', async t => {
  const store = new Store(await temporary(t));
  const adapter = controlled();
  const sessions = new Sessions(store, adapter);
  const id = (await sessions.create()).id;
  const run = await sessions.submit(id, 'ordinary');
  const raw = { id: 'direct', sessionId: id, runId: run.id, operation: 'artifact_create', requestId: 'direct', actor: { id: 'operator' }, title: `Title ${secret}`, type: 'markdown', content: `Content ${other}`, createdAt: new Date().toISOString() };
  const result = await store.artifactCreate({ sessionId: id, runId: run.id, actor: { id: 'operator' }, generation: 0 }, raw);
  assert.equal(result.title, 'Title [REDACTED]'); assert.equal(result.content, 'Content [REDACTED]');
  assert.equal((await store.artifactRead({ sessionId: id }, 'direct')).content, 'Content [REDACTED]');
});
