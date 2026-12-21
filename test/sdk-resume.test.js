import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createAdapter } from '../src/agent/index.js';
import { Sessions } from '../src/sessions/index.js';
import { Store } from '../src/store/index.js';
import { temporary, waitFor } from './helpers.js';

const alice = { id: 'alice', login: 'Alice' };
const bob = { id: 'bob', login: 'Bob' };
const failure = 'Agent execution failed. Please retry with a new task.';
const pause = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const tool = (tools, name) => tools.find(item => item.name === name).handler;

function runtime(t, options = {}) {
  const calls = []; const configs = []; const clients = [];
  const sdk = (config, id) => {
    configs.push({ config, id });
    const client = {
      async start() {}, async getAuthStatus() { return { isAuthenticated: true }; }, async stop() {},
      async createSession(config) {
        const call = { type: 'create', id, config, prompts: [] }; calls.push(call);
        return session(call, options.created?.(call) || `sdk-${calls.length}`);
      },
      async resumeSession(sdkId, config) {
        const call = { type: 'resume', id, sdkId, config, prompts: [] }; calls.push(call);
        if (options.resume) await options.resume(call);
        return session(call, options.returned?.(call) ?? sdkId);
      }
    };
    clients.push(client); return client;
  };
  const session = (call, sdkId) => {
    call.sdkId ||= sdkId;
    return { sessionId: sdkId, on(callback) { call.events = callback; }, async sendAndWait(value, timeout) {
      call.prompts.push(value.prompt);
      call.timeout = timeout;
      if (options.send) return options.send(call, value);
      return new Promise((resolve, reject) => { call.finish = resolve; call.reject = reject; });
    }, async abort() { call.aborted = true; if (call.reject) call.reject(new Error('aborted')); }, async disconnect() { call.disconnected = true; if (options.disconnect) await options.disconnect(call); } };
  };
  const identity = { admitted: async () => true, credential: async id => { const value = options.credentials?.(id); return value !== undefined ? value : { token: `token-${id}`, version: id }; } };
  const directory = options.directory || temporary(t);
  return { calls, configs, clients, sdk, identity, directory, async sessions() {
    const store = new Store(await directory);
    if (options.store) options.store(store);
    const adapter = createAdapter({ mode: 'sdk', shared: true, identity, sdk, baseDirectory: join(await directory, 'sdk') });
    const sessions = new Sessions(store, adapter, { shared: true, identity }); await sessions.init(); return sessions;
  } };
}
const state = async (sessions, id, run, value) => waitFor(async () => (await sessions.load(id)).runs.find(item => item.id === run).state === value);
const call = async (runtime, index) => waitFor(() => runtime.calls[index]);
const prompt = async (runtime, index) => waitFor(() => runtime.calls[index]?.prompts.length ? runtime.calls[index] : undefined);
const scope = (id, run, actor = alice) => ({ sessionId: id, runId: run, actor, shared: true, active: () => true, checkAdmission: true });

test('M-37 SDK runs have no elapsed completion cutoff and explicit Stop still aborts', async t => {
  const r = runtime(t); const sessions = await r.sessions();
  const id = (await sessions.create(alice)).id;
  const run = await sessions.submit(id, 'long task', 'long', alice);
  await prompt(r, 0);
  assert.equal(r.calls[0].timeout, Infinity);
  await sessions.stop(id, run.id, alice);
  assert.equal(r.calls[0].aborted, true);
  await sessions.resume(id, run.id, alice);
  await prompt(r, 1);
  assert.equal(r.calls[1].timeout, Infinity);
  r.calls[1].finish({ data: { content: 'done' } });
  await state(sessions, id, run.id, 'completed');
  await sessions.close();
});

test('M-35 Stop/Resume and author answer reuse latest durable ID, generation tools and author client', async t => {
  const r = runtime(t); const sessions = await r.sessions();
  const id = (await sessions.create(alice)).id; const run = await sessions.submit(id, 'original', 'original', alice);
  await prompt(r, 0);
  await sessions.store.sdkFileRegister(scope(id, run.id), 'older');
  await sessions.store.sdkFileRegister(scope(id, run.id), 'latest');
  await sessions.stop(id, run.id, alice);
  await sessions.resume(id, run.id, alice);
  await prompt(r, 1);
  assert.equal(r.calls[1].type, 'resume');
  assert.equal(r.calls[1].sdkId, 'latest');
  assert.deepEqual(r.calls[1].prompts, ['original']);
  assert.equal(r.calls[1].id, 'alice');
  assert.equal(r.calls[1].config.streaming, true);
  assert.deepEqual(r.calls[1].config.availableTools, r.calls[0].config.availableTools);
  assert.equal(r.calls[1].config.onPermissionRequest({ kind: 'custom-tool', toolName: 'custom:session_note' }).kind, 'approve-once');
  assert.equal(r.calls[1].config.onPermissionRequest({ kind: 'shell' }).kind, 'reject');
  assert.equal(r.calls[1].config.tools.generation, 1);
  assert.equal(r.calls[0].config.name, 'Archon-Lite run');
  assert.equal(r.calls[1].config.name, undefined);
  await assert.rejects(tool(r.calls[0].config.tools, 'session_note')({ requestId: 'old', text: 'old' }), e => e.status === 409);
  await tool(r.calls[1].config.tools, 'session_note')({ requestId: 'current', text: 'current' });
  const question = await tool(r.calls[1].config.tools, 'session_question')({ requestId: 'question', text: 'Which?' });
  assert.equal(question.state, 'pending');
  await sessions.claim(id, bob);
  const queued = await sessions.submit(id, 'Bob', 'bob', bob);
  assert.equal(queued.state, 'queued');
  await sessions.stop(id, run.id, alice);
  await prompt(r, 2);
  await sessions.stop(id, queued.id, bob);
  await sessions.resume(id, run.id, alice);
  const answer = await sessions.answer(id, run.id, 'answer', 'yes', alice);
  assert.equal(answer.state, 'active');
  await prompt(r, 3);
  assert.equal(r.calls[3].type, 'resume');
  assert.equal(r.calls[3].sdkId, 'latest');
  assert.deepEqual(r.calls[3].prompts, ['Author answer to "Which?": yes']);
  await sessions.answer(id, run.id, 'answer', 'yes', alice);
  assert.equal(r.calls.length, 4);
  assert.deepEqual((await sessions.store.sdkFileList(scope(id, run.id))).map(item => item.sdkSessionId), ['sdk-1', 'older', 'latest']);
  await sessions.close();
});

test('M-35 filters unrelated registrations and never borrows a revoked author client', async t => {
  let revoked = false;
  const r = runtime(t, { credentials: id => id === 'alice' && revoked ? null : { token: `token-${id}`, version: id } });
  const sessions = await r.sessions(); const id = (await sessions.create(alice)).id;
  const run = await sessions.submit(id, 'first', 'first', alice);
  await prompt(r, 0); await sessions.stop(id, run.id, alice);
  const original = sessions.store.sdkFileList;
  sessions.store.sdkFileList = async (...args) => [{ sessionId: 'unrelated', runId: 'other', sdkSessionId: 'foreign', actor: bob }, { sessionId: id, runId: 'other', sdkSessionId: 'foreign-run', actor: alice }, ...await original.apply(sessions.store, args)];
  await sessions.resume(id, run.id, alice); await prompt(r, 1);
  assert.equal(r.calls[1].sdkId, 'sdk-1');
  await sessions.stop(id, run.id, alice);
  revoked = true;
  await sessions.resume(id, run.id, alice);
  await state(sessions, id, run.id, 'failed');
  assert.equal(r.calls.length, 2);
  assert.match((await sessions.load(id)).runs[0].reason, /Copilot SDK unavailable: usable credentials were not found\. Sign in again.*Copilot access/);
  await sessions.close();
});

test('M-35 failed registration prevents send and a subsequent queued run proceeds', async t => {
  const r = runtime(t); const sessions = await r.sessions();
  const id = (await sessions.create(alice)).id; const run = await sessions.submit(id, 'first', 'first', alice);
  await prompt(r, 0); await sessions.stop(id, run.id, alice);
  const original = sessions.artifacts.registerSDK;
  await sessions.claim(id, bob); const queued = await sessions.submit(id, 'next', 'next', bob);
  await prompt(r, 1);
  sessions.artifacts.registerSDK = async () => { throw new Error('private storage failure'); };
  await sessions.resume(id, run.id, alice);
  await sessions.stop(id, queued.id, bob);
  await call(r, 2); await state(sessions, id, run.id, 'failed');
  assert.equal(r.calls[2].type, 'resume');
  assert.deepEqual(r.calls[2].prompts, []);
  sessions.artifacts.registerSDK = original;
  await sessions.claim(id, bob);
  const next = await sessions.submit(id, 'last', 'last', bob);
  await prompt(r, 3);
  assert.equal((await sessions.load(id)).runs.find(item => item.id === next.id).state, 'active');
  await sessions.close();
});

test('M-35 registry failure, empty creation and conflicting actor never substitute IDs', async t => {
  const r = runtime(t); const sessions = await r.sessions();
  const id = (await sessions.create(alice)).id; const run = await sessions.submit(id, 'first', 'first', alice);
  await prompt(r, 0); await sessions.stop(id, run.id, alice);
  const original = sessions.store.sdkFileList;
  sessions.store.sdkFileList = async () => { throw new Error('private database failure'); };
  await sessions.resume(id, run.id, alice);
  await state(sessions, id, run.id, 'failed');
  assert.equal((await sessions.load(id)).runs[0].reason, failure);
  assert.equal(r.calls.length, 1);
  sessions.store.sdkFileList = original;
  const empty = await sessions.submit(id, 'empty', 'empty', alice);
  await prompt(r, 1);
  assert.equal(r.calls[1].type, 'create');
  assert.equal(r.calls[1].prompts[0], 'empty');
  await sessions.stop(id, empty.id, alice);
  sessions.store.sdkFileList = async () => [{ sessionId: id, runId: empty.id, sdkSessionId: 'foreign', actor: bob }];
  await sessions.resume(id, empty.id, alice);
  await state(sessions, id, empty.id, 'failed');
  assert.equal(r.calls.length, 2);
  assert.equal((await sessions.load(id)).runs[1].reason, failure);
  await sessions.close();
});

test('M-46 automatic PR feedback never creates a replacement when the original SDK ID is absent', async t => {
  const r = runtime(t); const sessions = await r.sessions(); sessions.worktree = {};
  const id = (await sessions.create(alice)).id; const run = await sessions.submit(id, 'first', 'first', alice);
  await prompt(r, 0);
  await sessions.store.change(id, session => { session.runs[0].state = 'waiting'; session.runs[0].followId = 'follow'; });
  await sessions.releaseFollowModel(id, run.id, 0);
  sessions.store.sdkFileList = async () => [];
  await sessions.dispatchFeedback({ id: 'follow', sessionId: id, runId: run.id, generation: 0, actor: alice, intentId: 'intent', pr: { number: 3 }, headSha: 'a'.repeat(40), blocker: 'checks_failing' });
  await state(sessions, id, run.id, 'failed');
  assert.equal(r.calls.length, 1);
  assert.equal((await sessions.load(id)).runs[0].reason, 'Copilot SDK unavailable: original durable session was not found.');
  await sessions.close();
});

test('M-35 known ID rejection, mismatched and absent returns fail safely and release FIFO', async t => {
  for (const mode of ['reject', 'absent', 'mismatch']) {
    const r = runtime(t, { resume: async call => { if (mode === 'reject') throw new Error('private credential'); }, returned: () => mode === 'absent' ? '' : mode === 'mismatch' ? 'replacement' : undefined });
    const sessions = await r.sessions();
    const id = (await sessions.create(alice)).id; const run = await sessions.submit(id, 'first', 'first', alice);
    await prompt(r, 0); await sessions.stop(id, run.id, alice);
    await sessions.claim(id, bob);
    const queued = await sessions.submit(id, 'next', 'next', bob);
    await prompt(r, 1);
    await sessions.resume(id, run.id, alice);
    assert.equal((await sessions.load(id)).runs[0].state, 'queued');
    await sessions.stop(id, queued.id, bob);
    await call(r, 2); await state(sessions, id, run.id, 'failed');
    assert.equal(r.calls[2].type, 'resume');
    assert.equal(r.calls[2].sdkId, 'sdk-1');
    assert.deepEqual(r.calls[2].prompts, []);
    assert.equal(r.calls.length, 3);
    assert.equal((await sessions.load(id)).runs[0].reason, failure);
    assert.deepEqual((await sessions.store.sdkFileList(scope(id, run.id))).map(item => item.sdkSessionId), ['sdk-1']);
    await sessions.close();
  }
});

test('M-35 cancellation fences lookup, resume and disconnect before immediate reuse', async t => {
  const lookup = pause(); const opening = pause(); const retirement = pause();
  const r = runtime(t, { resume: async () => opening.promise, disconnect: async call => { if (call.type === 'resume') await retirement.promise; }, store(store) { const original = store.sdkFileList; let count = 0; store.sdkFileList = async (...args) => { if (++count === 2) await lookup.promise; return original.apply(store, args); }; } });
  const sessions = await r.sessions(); const id = (await sessions.create(alice)).id;
  const run = await sessions.submit(id, 'first', 'first', alice);
  await prompt(r, 0); await sessions.stop(id, run.id, alice);
  await sessions.resume(id, run.id, alice);
  await sessions.stop(id, run.id, alice);
  lookup.resolve();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(r.calls.length, 1);
  await sessions.resume(id, run.id, alice);
  await call(r, 1);
  await sessions.stop(id, run.id, alice);
  opening.resolve();
  await waitFor(() => r.calls[1].aborted);
  await sessions.resume(id, run.id, alice);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(r.calls.length, 2);
  retirement.resolve();
  await call(r, 2);
  assert.equal(r.calls[2].type, 'resume');
  assert.deepEqual(r.calls[1].prompts, []);
  await prompt(r, 2);
  assert.deepEqual(r.calls[2].prompts, ['first']);
  await sessions.close();
});

test('M-35/M-40 ordinary active crash resumes a registered SDK and durable answer dispatches once after restart', async t => {
  const directory = await temporary(t); const r = runtime(t, { directory }); const first = await r.sessions();
  const id = (await first.create(alice)).id; const run = await first.submit(id, 'first', 'first', alice);
  await prompt(r, 0);
  await tool(r.calls[0].config.tools, 'session_question')({ requestId: 'q', text: 'Ready?' });
  await first.close();
  const restored = await r.sessions();
  assert.equal((await restored.load(id)).runs[0].state, 'waiting');
  assert.equal(r.calls.length, 1);
  const [a, b] = await Promise.all([restored.answer(id, run.id, 'a', 'yes', alice), restored.answer(id, run.id, 'a', 'yes', alice)]);
  assert.equal(a.question.answer.requestId, b.question.answer.requestId);
  await prompt(r, 1);
  assert.equal(r.calls[1].type, 'resume');
  assert.equal(r.calls[1].sdkId, 'sdk-1');
  assert.deepEqual(r.calls[1].prompts, ['Author answer to "Ready?": yes']);
  assert.equal(r.calls.length, 2);
  r.calls[1].finish({ data: { content: 'answered' } });
  await state(restored, id, run.id, 'completed');
  await restored.close();
  const ordinary = await r.sessions(); const other = (await ordinary.create(alice)).id;
  await ordinary.submit(other, 'ordinary', undefined, alice); await prompt(r, 2);
  await ordinary.close();
  const recovered = await r.sessions();
  await prompt(r, 3);
  assert.equal((await recovered.load(other)).runs[0].state, 'active');
  assert.equal(r.calls[3].type, 'resume');
  assert.equal(r.calls[3].sdkId, 'sdk-3');
  assert.match(r.calls[3].prompts[0], /Reconcile outstanding GitHub actions/);
  assert.equal(r.calls.length, 4);
  await recovered.close();
});

test('M-35 standalone operator resumes its own registry and keeps the same tools', async t => {
  const directory = await temporary(t); const calls = [];
  const sdk = { async start() {}, async createSession(config) {
    const call = { type: 'create', config, prompts: [] }; calls.push(call);
    return { sessionId: 'standalone-sdk', async sendAndWait(value) { call.prompts.push(value.prompt); return new Promise(() => {}); }, async abort() {} };
  }, async resumeSession(id, config) {
    const call = { type: 'resume', id, config, prompts: [] }; calls.push(call);
    return { sessionId: id, async sendAndWait(value) { call.prompts.push(value.prompt); return new Promise(() => {}); }, async abort() {} };
  } };
  const sessions = new Sessions(new Store(directory), createAdapter({ mode: 'sdk', sdk }));
  const id = (await sessions.create()).id; const run = await sessions.submit(id, 'standalone');
  await prompt({ calls }, 0); await sessions.stop(id, run.id); await sessions.resume(id, run.id);
  await prompt({ calls }, 1);
  assert.equal(calls[1].id, 'standalone-sdk');
  assert.deepEqual(calls[1].prompts, ['standalone']);
  assert.equal(calls[1].config.tools.generation, 1);
  assert.deepEqual((await sessions.store.sdkFileList({ sessionId: id, runId: run.id, actor: { id: 'operator' } })).map(item => item.actor.id), ['operator']);
  await sessions.close();
});
