import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sessions } from '../src/sessions/index.js';
import { Store } from '../src/store/index.js';
import { GitHubPR } from '../src/pull-requests/index.js';
import { temporary } from './helpers.js';

const alice = { id: 'alice', login: 'dunalduck0' };
const bob = { id: 'bob', login: 'dunalduck2' };
const sha = 'a'.repeat(40);
const args = { requestId: 'open', repository: 'dunalduck0/archon-lite-arena-c5', base: 'main', head: 'c5/test', headSha: sha, title: 'Title' };
const status = code => error => error.status === code;
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const tools = call => Object.fromEntries(call.tools.map(tool => [tool.name, tool.handler]));
const controlled = () => ({ calls: [], select: () => ({ mode: 'fixture' }), start(task, cb, actor, tools) { const call = { task, cb, actor, tools }; this.calls.push(call); return { cancel() { call.cancelled = true; } }; } });
const setup = async (t, github, shared = true) => {
  const directory = await temporary(t); const adapter = controlled();
  const sessions = new Sessions(new Store(directory), adapter, { githubPR: github, shared, ...(shared ? { identity: { admitted: async id => id === 'alice' || id === 'bob' } } : {}) });
  await sessions.init(); const id = (await sessions.create(shared ? alice : undefined)).id;
  const run = await sessions.submit(id, 'first', undefined, shared ? alice : undefined);
  const opened = await tools(adapter.calls[0]).pr_open(args);
  return { directory, adapter, sessions, id, run, opened };
};
const github = (reviewer = 'configured-reviewer') => {
  const state = { reviewer, requests: [], posts: [], finds: [], loss: false, ambiguous: false, unavailable: false };
  return { state, reviewer, async open(value) { return { number: 3, url: `https://github.com/${value.repository}/pull/3` }; },
    async reviewRequestFind(value) { state.finds.push(value); if (state.unavailable) throw new Error('private'); return state.ambiguous ? { ambiguous: true } : { reviewer: state.reviewer, requested: state.requests.includes(state.reviewer), definitive: true }; },
    async reviewRequest(value) { state.posts.push(value); state.requests.push(value.reviewer); if (state.loss) { state.loss = false; throw new Error('private'); } return { reviewer: value.reviewer, requested: true }; }
  };
};

test('M-09 commits before dispatch, replays once, fences fields and keeps original actor', async t => {
  const remote = github(); const c = await setup(t, remote);
  const original = tools(c.adapter.calls[0]);
  const value = { intentId: c.opened.id, requestId: 'review' };
  remote.reviewRequest = async input => {
    const stored = await c.sessions.store.prRead(c.id);
    assert.equal(stored.find(entry => entry.operation === 'pr_review_request').state, 'pending');
    remote.state.posts.push(input); remote.state.requests.push(input.reviewer); return { reviewer: input.reviewer, requested: true };
  };
  const first = await original.pr_review_request(value);
  assert.equal(first.state, 'confirmed');
  assert.equal(first.reviewer, 'configured-reviewer');
  assert.equal(first.actor.id, 'alice');
  assert.equal(first.intentId, c.opened.id);
  assert.deepEqual(await original.pr_review_request(value), first);
  assert.equal(remote.state.posts.length, 1);
  await assert.rejects(original.pr_review_request({ ...value, reviewer: 'override' }), status(403));
  await assert.rejects(original.pr_review_request({ ...value, actor: bob }), status(403));
  await assert.rejects(original.pr_review_request({ requestId: 'review', intentId: 'foreign' }), status(409));
  await assert.rejects(original.pr_review_request({ requestId: 'new', intentId: 'foreign' }), status(404));
  assert.equal((await c.sessions.listPullRequests(c.id, {}, alice)).length, 1);
});

test('M-09 loss, restart and definitive absence; ambiguous and unavailable never retry', async t => {
  const remote = github(); const c = await setup(t, remote);
  const original = tools(c.adapter.calls[0]);
  remote.state.loss = true;
  assert.equal((await original.pr_review_request({ intentId: c.opened.id, requestId: 'loss' })).state, 'pending');
  assert.equal(remote.state.posts.length, 1);
  const restored = new Sessions(new Store(c.directory), controlled(), { githubPR: remote, shared: true, identity: { admitted: async () => true } });
  await restored.init();
  assert.equal((await restored.store.prRead(c.id)).find(entry => entry.operation === 'pr_review_request').state, 'confirmed');
  assert.equal(remote.state.posts.length, 1);
  const stopped = await restored.store.change(c.id, session => { session.runs[0].state = 'stopped'; });
  assert.equal(stopped.runs[0].state, 'stopped');
  await restored.resume(c.id, c.run.id, alice);
  const replay = tools(restored.adapter.calls[0]);
  assert.equal((await replay.pr_review_request({ intentId: c.opened.id, requestId: 'loss' })).state, 'confirmed');
  remote.state.requests.length = 0; remote.state.ambiguous = true;
  await assert.rejects(replay.pr_review_request({ intentId: c.opened.id, requestId: 'ambiguous' }), status(409));
  assert.equal(remote.state.posts.length, 1);
  remote.state.ambiguous = false; remote.state.unavailable = true;
  await assert.rejects(replay.pr_review_request({ intentId: c.opened.id, requestId: 'outage' }), status(503));
  assert.equal(remote.state.posts.length, 1);
  remote.state.unavailable = false;
  assert.equal((await replay.pr_review_request({ intentId: c.opened.id, requestId: 'ambiguous' })).state, 'confirmed');
  assert.equal(remote.state.posts.length, 2);
  assert.equal(remote.state.finds.length >= 3, true);
});

test('M-09 waiting releases FIFO, Stop and Resume retain originating authority and fence late response', async t => {
  const remote = github(); const c = await setup(t, remote);
  const entered = deferred(); const waiting = deferred();
  const original = tools(c.adapter.calls[0]);
  remote.reviewRequest = async value => { remote.state.posts.push(value); entered.resolve(); await waiting.promise; remote.state.requests.push(value.reviewer); return { reviewer: value.reviewer, requested: true }; };
  const operation = original.pr_review_request({ intentId: c.opened.id, requestId: 'wait' });
  await entered.promise;
  assert.equal((await c.sessions.load(c.id)).runs[0].state, 'waiting');
  await c.sessions.claim(c.id, bob);
  const queued = await c.sessions.submit(c.id, 'second', undefined, bob);
  assert.equal(queued.state, 'active');
  await assert.rejects(c.sessions.stop(c.id, c.run.id, bob), status(403));
  await assert.rejects(c.sessions.resume(c.id, c.run.id, bob), status(403));
  await c.sessions.stop(c.id, c.run.id, alice);
  assert.equal((await c.sessions.load(c.id)).runs[0].state, 'stopped');
  const resumed = await c.sessions.resume(c.id, c.run.id, alice);
  assert.equal(resumed.state, 'queued');
  waiting.resolve();
  await assert.rejects(operation, status(409));
  assert.equal((await c.sessions.store.prRead(c.id)).find(entry => entry.operation === 'pr_review_request').state, 'pending');
  await c.adapter.calls[1].cb({ type: 'result', text: 'Bob done' });
  assert.equal(c.adapter.calls[2].actor.id, 'alice');
  assert.equal((await tools(c.adapter.calls[2]).pr_review_request({ intentId: c.opened.id, requestId: 'wait' })).state, 'confirmed');
  assert.equal(remote.state.posts.length, 1);
});

test('M-09 production requests only configured reviewer, never impersonates, and reconciles before retry', async () => {
  const calls = []; let requested = false; let post = 201;
  const github = new GitHubPR({ reviewer: 'configured-reviewer', identity: { credential: async id => ({ token: `token-${id}`, scopes: ['repo'] }) }, fetcher: async (url, options) => {
    calls.push([url, options]);
    const response = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
    if (options.method === 'POST') { requested = true; return response({ requested_reviewers: [{ login: 'configured-reviewer' }] }, post); }
    if (url.endsWith('/pulls/3')) return response({ state: 'open', head: { ref: 'c5/test', sha }, base: { ref: 'main' } });
    return response({ users: requested ? [{ login: 'configured-reviewer' }] : [], teams: [] });
  } });
  const value = { ...args, actor: alice, number: 3, reviewer: 'configured-reviewer' };
  assert.deepEqual(await github.reviewRequestFind(value), { requested: false, definitive: true, reviewer: 'configured-reviewer' });
  assert.deepEqual(await github.reviewRequest(value), { requested: true, reviewer: 'configured-reviewer' });
  assert.deepEqual(await github.reviewRequestFind(value), { requested: true, definitive: true, reviewer: 'configured-reviewer' });
  const sent = calls.find(([, options]) => options.method === 'POST');
  assert.equal(sent[1].headers.Authorization, 'Bearer token-alice');
  assert.deepEqual(JSON.parse(sent[1].body), { reviewers: ['configured-reviewer'] });
  await assert.rejects(github.reviewRequest({ ...value, reviewer: 'override' }), status(403));
  await assert.rejects(github.reviewRequest({ ...value, actor: bob }), status(403));
  const none = new GitHubPR({ identity: { credential: async () => ({ token: 'x' }) } });
  await assert.rejects(none.reviewRequest(value), status(503));
});

test('M-09 revocation, rollback and unavailable confirmation never acknowledge or dispatch blindly', async t => {
  const remote = github(); const c = await setup(t, remote);
  const original = tools(c.adapter.calls[0]);
  const value = { intentId: c.opened.id, requestId: 'safe' };
  c.sessions.identity.admitted = async id => id !== 'alice';
  await assert.rejects(original.pr_review_request(value), status(403));
  assert.equal(remote.state.finds.length, 0);
  c.sessions.identity.admitted = async () => true;
  const entered = deferred(); const waiting = deferred();
  remote.reviewRequest = async input => { entered.resolve(); await waiting.promise; remote.state.requests.push(input.reviewer); return { reviewer: input.reviewer, requested: true }; };
  const pending = original.pr_review_request(value);
  await entered.promise;
  c.sessions.identity.admitted = async id => id !== 'alice';
  waiting.resolve();
  await assert.rejects(pending, status(403));
  assert.equal((await c.sessions.store.prRead(c.id)).find(entry => entry.operation === 'pr_review_request').state, 'pending');
  c.sessions.identity.admitted = async () => true;
  remote.reviewRequest = async input => { remote.state.posts.push(input); remote.state.requests.push(input.reviewer); return { reviewer: input.reviewer, requested: true }; };
  assert.equal((await original.pr_review_request(value)).state, 'confirmed');
  assert.equal(remote.state.posts.length, 0);
  const other = { ...value, requestId: 'rollback' };
  remote.state.requests.length = 0;
  const write = c.sessions.store.prWrite.bind(c.sessions.store);
  c.sessions.store.prWrite = async entries => { if (entries.some(entry => entry.operation === 'pr_review_request' && entry.requestId === 'rollback' && entry.state === 'confirmed')) throw new Error('private rollback'); return write(entries); };
  await assert.rejects(original.pr_review_request(other), error => error.status === 503 && !error.message.includes('private'));
  assert.equal((await c.sessions.store.prRead(c.id)).find(entry => entry.requestId === 'rollback').state, 'pending');
  c.sessions.store.prWrite = write;
  assert.equal((await original.pr_review_request(other)).state, 'confirmed');
  assert.equal(remote.state.posts.length, 1);
});
