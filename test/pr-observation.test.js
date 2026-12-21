import { test } from 'node:test';
import { fixtureStart } from './fixture.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Sessions } from '../src/sessions/index.js';
import { Store } from '../src/store/index.js';
import { createAgentTools } from '../src/agent/tools/index.js';
import { createAdapter } from '../src/agent/index.js';
import { temporary } from './helpers.js';
import { createPRSimulator } from './pr-simulator.js';
import { GitHubPR } from '../src/pull-requests/index.js';

const operator = { id: 'operator', login: 'Standalone operator' };
const alice = { id: 'alice', login: 'Alice' };
const bob = { id: 'bob', login: 'Bob' };
const sha = 'a'.repeat(40);
const changed = 'b'.repeat(40);
const args = (requestId = 'r') => ({ requestId, repository: 'owner/repo', base: 'main', head: 'feature', headSha: sha, title: 'Title' });
const handlers = tools => Object.fromEntries(tools.map(tool => [tool.name, tool.handler]));
const controlled = () => ({ calls: [], select: () => ({ mode: 'fixture' }), start(task, cb, actor, tools) { this.calls.push({ tools }); return { cancel() {} }; } });
const setup = async (t, githubPR, shared = false) => {
  const directory = await temporary(t); const adapter = controlled();
  const sessions = new Sessions(new Store(directory), adapter, { githubPR, shared, ...(shared ? { identity: { admitted: async () => true } } : {}) });
  await sessions.init();
  const id = (await sessions.create(shared ? alice : undefined)).id;
  const run = await sessions.submit(id, 'task', undefined, shared ? alice : undefined);
  return { directory, adapter, sessions, id, run, tools: handlers(adapter.calls[0].tools) };
};
const status = code => error => error.status === code;
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

test('U4 live PR menu observes linked CI without enabling repair or follow', async t => {
  const calls = []; let ci = 'failing';
  const github = {
    async open(fields) { return { number: 3, url: `https://github.com/${fields.repository}/pull/3` }; },
    async status(fields) { calls.push(fields); return { state: 'open', headSha: sha, ci, checks: [{ name: 'test', state: ci, required: true }], reviews: [], reviewRequests: [], gateBlockers: [] }; }
  };
  const c = await setup(t, github, true);
  c.sessions.store.prFollowClaim = async () => [];
  const opened = await c.tools.pr_open({ ...args(), repository: 'dunalduck0/archon-lite-arena-c5', head: 'c5/test' });
  assert.equal((await c.sessions.listPullRequests(c.id, {}, alice))[0].ci, 'unknown');
  assert.equal(calls.length, 0);
  await c.sessions.listPullRequests(c.id, { live: true }, bob);
  await c.sessions.pullRequests.observeReaders(c.sessions.prReaders);
  assert.equal(calls.length, 1); assert.deepEqual(calls[0].actor, alice); assert.equal(calls[0].caller, 'reader');
  const listed = (await c.sessions.listPullRequests(c.id, {}, bob))[0];
  assert.equal(listed.id, opened.id); assert.equal(listed.ci, 'failing'); assert.equal(listed.prState, 'open');
  assert.equal(listed.follow, undefined);
  ci = 'passing';
  await c.sessions.pullRequests.observeReaders(c.sessions.prReaders);
  assert.equal(calls.length, 1);
  c.sessions.pullRequests.readerObservations.clear();
  await c.sessions.pullRequests.observeReaders(c.sessions.prReaders);
  assert.equal(calls.length, 2); assert.equal((await c.sessions.listPullRequests(c.id, {}, bob))[0].ci, 'passing');
});

test('M-55 GitHub quota honors remaining/reset and retry-after per actor and reports safe call counts', async () => {
  let time = 1700000000000; let calls = 0; let mode = 'primary';
  const actor = { id: 'alice', login: 'Alice' }; const bob = { id: 'bob', login: 'Bob' };
  const headers = value => ({ get: key => value[key] || null });
  const github = new GitHubPR({ now: () => time, identity: { credential: async id => ({ token: id, scopes: ['repo'] }) }, fetcher: async () => {
    calls++;
    if (mode === 'ok') return { status: 200, ok: true, headers: headers({}), json: async () => ({ ok: true }) };
    if (mode === 'remaining') return { status: 200, ok: true, headers: headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(time / 1000 + 120) }), json: async () => ({ ok: true }) };
    if (mode === 'generic') return { status: 403, ok: false, headers: headers({}), json: async () => ({ message: 'Forbidden' }) };
    return { status: mode === 'secondary' ? 429 : 403, ok: false, headers: headers(mode === 'secondary' ? { 'retry-after': '10' } : { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(time / 1000 + 120) }), json: async () => ({ message: 'API rate limit exceeded' }) };
  } });
  await github.credential(actor); await github.credential(bob);
  await assert.rejects(github.request('alice', '/repos/owner/repo/pulls/1', { read: true, caller: 'poller' }), error => error.status === 503 && error.retryAt === time + 120000);
  await assert.rejects(github.request('alice', '/repos/owner/repo/pulls/2', { read: true, caller: 'status' }), error => error.status === 503 && !error.message.includes('sign in'));
  assert.equal(calls, 1);
  mode = 'ok'; await github.request('bob', '/repos/owner/repo/pulls/2', { caller: 'observer' });
  assert.equal(calls, 2);
  assert.deepEqual(github.stats(), [{ actor: 'alice', endpoint: '/repos/owner/repo/pulls/:number', caller: 'poller', count: 1 }, { actor: 'bob', endpoint: '/repos/owner/repo/pulls/:number', caller: 'observer', count: 1 }]);
  time += 120000; mode = 'remaining';
  await github.request('alice', '/repos/owner/repo/pulls/1', { caller: 'status' });
  await assert.rejects(github.request('alice', '/repos/owner/repo/pulls/1'), error => error.retryAt === time + 120000);
  assert.equal(calls, 3);
  time += 120000; mode = 'secondary';
  await assert.rejects(github.request('alice', '/repos/owner/repo/pulls/1'), error => error.retryAt === time + 10000);
  await assert.rejects(github.request('alice', '/repos/owner/repo/pulls/1'), status(503));
  assert.equal(calls, 4);
  time += 10000; mode = 'generic';
  await assert.rejects(github.request('alice', '/repos/owner/repo/pulls/1'), status(403));
  mode = 'ok'; await github.request('alice', '/repos/owner/repo/pulls/1');
  assert.equal(calls, 6);
  await github.request('alice', '/repos/owner/repo/git/ref/heads/c5/one', { caller: 'open' });
  await github.request('alice', '/repos/owner/repo/git/ref/heads/c5/two', { caller: 'open' });
  assert.deepEqual(github.stats().find(item => item.caller === 'open'), { actor: 'alice', endpoint: '/repos/owner/repo/git/ref/heads/:ref', caller: 'open', count: 2 });
});

test('M-08 status binds Bob as reader but resolves only linked Alice grant and persists without writes', async t => {
  const calls = [];
  const github = {
    async open(fields) { return { number: 3, url: `https://github.com/${fields.repository}/pull/3` }; },
    async observe(fields) { calls.push(['observe', fields]); return { headSha: sha, ci: 'passing' }; },
    async status(fields) { calls.push(['status', fields]); return { state: 'open', headSha: sha, ci: 'passing', checks: [{ name: 'test', state: 'passing', required: true }], reviews: [{ author: 'reviewer', state: 'APPROVED' }], reviewRequests: [{ login: 'requested' }], gateBlockers: [] }; }
  };
  const c = await setup(t, github, true);
  const opened = await c.tools.pr_open({ ...args(), repository: 'dunalduck0/archon-lite-arena-c5', head: 'c5/test' });
  assert.equal(c.adapter.calls[0].tools.some(tool => tool.name === 'pr_status'), true);
  await c.sessions.claim(c.id, bob);
  await c.sessions.submit(c.id, 'queued', undefined, bob);
  await c.sessions.stop(c.id, c.run.id, alice);
  const bobTools = handlers(c.adapter.calls[1].tools);
  const result = await bobTools.pr_status({ intentId: opened.id });
  assert.deepEqual(calls[0][1].actor, alice);
  assert.equal(result.actor.id, 'alice');
  assert.equal(result.state, 'linked');
  assert.equal(result.lifecycle.state, 'open');
  assert.equal(result.lifecycle.checks[0].required, true);
  assert.equal(result.lifecycle.reviews[0].state, 'APPROVED');
  assert.equal(result.lifecycle.reviewRequests[0].login, 'requested');
  assert.deepEqual(result.lifecycle.gateBlockers, []);
  assert.equal((await c.sessions.listPullRequests(c.id, {}, bob))[0].lifecycle.state, 'open');
  assert.equal(calls.length, 1);
  await bobTools.pr_observe({ intentId: opened.id });
  assert.deepEqual(calls[1][1].actor, alice);
  await assert.rejects(bobTools.pr_status({ intentId: 'missing' }), status(404));
  c.sessions.identity.admitted = async id => id !== 'bob';
  await assert.rejects(bobTools.pr_status({ intentId: opened.id }), status(403));
});

test('M-08 status invalidates changed head, preserves legacy linked data and fences late status', async t => {
  const entered = deferred(); const waiting = deferred();
  let head = sha; let pause = false;
  const github = { open: async fields => ({ number: 1, url: `https://github.com/${fields.repository}/pull/1` }), async status() {
    if (pause) { entered.resolve(); await waiting.promise; }
    return { state: 'open', headSha: head, ci: 'passing', checks: [{ name: 'test', state: 'passing', required: true }], reviews: [{ author: 'reviewer', state: 'APPROVED' }], gateBlockers: [], raw: 'private payload' };
  } };
  const c = await setup(t, github);
  const linked = await c.tools.pr_open(args());
  assert.equal((await c.tools.pr_status({ intentId: linked.id })).ci, 'passing');
  head = changed;
  const mismatch = await c.tools.pr_status({ intentId: linked.id });
  assert.equal(mismatch.state, 'head_changed');
  assert.equal(mismatch.lifecycle.state, 'head_changed');
  assert.equal(mismatch.ci, 'unknown');
  assert.equal(mismatch.lifecycle.headSha, sha);
  assert.equal(mismatch.lifecycle.observedHeadSha, changed);
  assert.deepEqual(mismatch.lifecycle.checks, []);
  assert.deepEqual(mismatch.lifecycle.reviews, []);
  assert.equal(JSON.stringify(mismatch).includes('private payload'), false);
  const restored = new Sessions(new Store(c.directory), controlled(), { githubPR: github });
  await restored.init();
  assert.equal((await restored.listPullRequests(c.id))[0].ci, 'unknown');
  assert.equal((await restored.listPullRequests(c.id))[0].lifecycle.state, 'head_changed');
  await restored.store.change(c.id, session => { session.runs[0].state = 'stopped'; });
  await restored.resume(c.id, c.run.id);
  const resumed = handlers(restored.adapter.calls[0].tools);
  head = sha; pause = true;
  const late = resumed.pr_status({ intentId: linked.id });
  await entered.promise;
  await restored.stop(c.id, c.run.id);
  waiting.resolve();
  await assert.rejects(late, status(409));
  assert.equal((await restored.listPullRequests(c.id))[0].ci, 'unknown');
});

test('M-08 real GitHub status checks exact SHA, gates, pagination and safe errors', async () => {
  const repository = 'dunalduck0/archon-lite-arena-c5';
  const account = { id: 'alice', login: 'dunalduck0' };
  const value = { repository, base: 'main', head: 'c5/test', headSha: sha, number: 3, actor: account };
  let remote = sha; let state = 'open'; let mergeable = 'clean'; let requested = true; let mode = '';
  const calls = [];
  const github = new GitHubPR({ identity: { credential: async id => ({ token: `token-${id}`, scopes: ['repo'] }) }, fetcher: async (url, options) => {
    calls.push([url, options]);
    const response = (data, status = 200, headers = {}) => ({ ok: status === 200, status, headers: { get: key => headers[key] }, json: async () => data });
    if (mode === 'redirect') return response({}, 302, { location: 'https://private.test' });
    if (mode === 'api' && url.includes('/reviews')) return response({ message: 'private token' }, 503);
    if (url.endsWith('/pulls/3')) return response({ state, draft: mode === 'draft', merged: mode === 'merged', head: { sha: remote }, mergeable: mergeable === 'clean', mergeable_state: mergeable });
    if (url.includes('/check-runs')) return response({ check_runs: mode === 'none' ? [] : [{ name: 'test', head_sha: sha, status: 'completed', conclusion: mode === 'failed' ? 'failure' : 'success' }, { name: 'optional', head_sha: sha, status: 'completed', conclusion: 'failure' }] });
    if (url.includes('/reviews')) return response(mode === 'none' ? [] : [{ user: { login: 'reviewer' }, state: 'APPROVED' }, { user: { login: 'reviewer' }, state: 'COMMENTED' }, { user: { login: 'other' }, state: mode === 'changes' ? 'CHANGES_REQUESTED' : 'COMMENTED', body: mode === 'changes' ? 'Please edit the failing test.' : undefined }], 200, mode === 'pagination' ? { link: '<https://api.github.com/next>; rel="next"' } : {});
    if (url.includes('/requested_reviewers')) return response({ users: requested ? [{ login: 'requested', token: 'private' }] : [], teams: [] });
    throw new Error(url);
  } });
  const first = await github.status(value);
  assert.equal(first.state, 'open'); assert.equal(first.ci, 'failing');
  assert.deepEqual(first.gateBlockers, ['review_requested']);
  assert.equal(first.checks[0].required, true); assert.equal(first.checks[1].required, false);
  assert.equal(first.reviews[0].state, 'APPROVED');
  assert.deepEqual(first.reviewRequests, [{ login: 'requested' }]);
  assert.ok(calls.every(([, options]) => options.method === 'GET' && options.redirect === 'manual' && options.headers.Authorization === 'Bearer token-alice'));
  requested = false; mode = 'changes';
  const feedback = await github.status(value);
  assert.deepEqual(feedback.gateBlockers, ['changes_requested']);
  assert.equal(feedback.reviews[1].body, 'Please edit the failing test.');
  mode = 'none';
  assert.deepEqual((await github.status(value)).gateBlockers, ['checks_unknown', 'review_unknown']);
  mode = 'failed';
  assert.equal((await github.status(value)).gateBlockers.includes('checks_failing'), true);
  mode = ''; mergeable = 'behind';
  assert.deepEqual((await github.status(value)).gateBlockers, ['branch_behind']);
  mergeable = 'unknown';
  assert.deepEqual((await github.status(value)).gateBlockers, ['branch_unknown']);
  mode = 'draft';
  assert.equal((await github.status(value)).gateBlockers.includes('pr_not_open'), true);
  mode = 'merged';
  assert.equal((await github.status(value)).state, 'merged');
  remote = changed; calls.length = 0;
  assert.deepEqual(await github.status(value), { state: 'head_changed', headSha: changed });
  assert.equal(calls.length, 1);
  remote = sha; mode = 'pagination';
  await assert.rejects(github.status(value), status(503));
  mode = 'api';
  await assert.rejects(github.status(value), error => error.status === 503 && !error.message.includes('private'));
  mode = 'redirect';
  await assert.rejects(github.status(value), status(503));
  await assert.rejects(github.status({ ...value, head: 'main' }), status(403));
});

test('M-47 real GitHub PR comment lookup and write use the exact head and original author', async () => {
  const repository = 'dunalduck0/archon-lite-arena-c5'; const actor = { id: 'alice', login: 'dunalduck0' };
  const value = { repository, base: 'main', head: 'c5/test', headSha: sha, number: 3, actor, comment: 'No code change.' };
  let remote = null; let changed = false; const calls = [];
  const github = new GitHubPR({ identity: { credential: async () => ({ token: 'token', scopes: ['repo'] }) }, fetcher: async (url, options) => {
    calls.push([url, options.method, options.body]);
    const data = url.endsWith('/pulls/3') ? { state: 'open', head: { sha: changed ? 'b'.repeat(40) : sha } } : options.method === 'POST' ? (remote = { id: 19, body: JSON.parse(options.body).body, user: { login: 'dunalduck0' } }) : remote ? [remote] : [{ id: 18, body: value.comment, user: { login: 'other' } }];
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => data };
  } });
  assert.deepEqual(await github.commentFind(value), { found: false, definitive: true });
  assert.deepEqual(await github.comment(value), { id: 19 });
  assert.deepEqual(await github.commentFind(value), { found: true, id: 19 });
  assert.equal(calls.filter(([, method]) => method === 'POST').length, 1);
  changed = true;
  await assert.rejects(github.comment(value), error => error.status === 409);
  assert.equal(calls.filter(([, method]) => method === 'POST').length, 1);
});

test('M-51 real GitHub review-thread reply and resolution bind exact PR and original author', async () => {
  const repository = 'dunalduck0/archon-lite-arena-c5'; const actor = { id: 'alice', login: 'dunalduck0' };
  const value = { repository, base: 'main', head: 'c5/test', headSha: sha, number: 3, url: `https://github.com/${repository}/pull/3`, actor, comment: 'Fixed.', threadId: 'PRRT_thread' };
  let reply; let resolved = false;
  const github = new GitHubPR({ identity: { credential: async () => ({ token: 'token', scopes: ['repo'] }) }, fetcher: async (url, options) => {
    const response = data => ({ ok: true, status: 200, json: async () => data });
    if (url.endsWith('/pulls/3')) return response({ state: 'open', head: { sha } });
    const body = JSON.parse(options.body);
    if (body.query.includes('addPullRequestReviewThreadReply')) { reply = { databaseId: 31, body: body.variables.body, author: { login: actor.login } }; return response({ data: { addPullRequestReviewThreadReply: { comment: reply } } }); }
    if (body.query.includes('resolveReviewThread')) { resolved = true; return response({ data: { resolveReviewThread: { thread: { id: value.threadId, isResolved: true, pullRequest: { number: 3, url: value.url } } } } }); }
    return response({ data: { node: { id: value.threadId, isResolved: resolved, pullRequest: { number: 3, url: value.url }, comments: { pageInfo: { hasNextPage: false }, nodes: reply ? [reply] : [] } } } });
  } });
  assert.deepEqual(await github.commentFind(value), { found: false, resolved: false, definitive: true });
  assert.deepEqual(await github.comment(value), { id: 31 });
  assert.deepEqual(await github.commentFind(value), { found: true, id: 31, resolved: false, definitive: true });
  assert.deepEqual(await github.threadResolve(value), { resolved: true });
  assert.equal((await github.commentFind(value)).resolved, true);
});

test('T-17 registered observation explicitly checks linked SHA and persists safe CI separately', async t => {
  const simulator = createPRSimulator();
  const c = await setup(t, simulator);
  assert.equal(c.adapter.calls[0].tools.some(tool => tool.name === 'pr_observe'), true);
  const opened = await c.tools.pr_open(args());
  assert.equal(simulator.state.calls.length, 1);
  const initial = await c.sessions.listPullRequests(c.id);
  assert.equal(initial.length, 1); assert.equal(initial[0].ci, 'unknown');
  assert.equal(simulator.state.calls.length, 1);
  for (const ci of ['pending', 'passing', 'failing', 'unknown']) {
    simulator.state.ci = ci;
    const observed = await c.tools.pr_observe({ intentId: opened.id });
    assert.equal(observed.ci, ci); assert.equal(observed.observation.ci, ci);
    assert.equal(observed.observation.headSha, sha);
    assert.equal(observed.state, 'linked'); assert.deepEqual(observed.pr, opened.pr);
    assert.equal(observed.headSha, sha);
  }
  assert.deepEqual(simulator.state.calls.filter(call => call.operation === 'observe').map(call => [call.repository, call.number, call.headSha]), Array(4).fill(['owner/repo', 1, sha]));
  const disk = await readFile(c.sessions.store.prPath(), 'utf8');
  assert.equal(JSON.parse(disk)[0].pr.number, 1);
  assert.equal(JSON.parse(disk)[0].observation.ci, 'unknown');
  assert.equal(disk.includes('raw'), false);
  assert.equal((await c.sessions.load(c.id)).pullRequests, undefined);
  assert.equal((await c.sessions.listPullRequests(c.id))[0].observation.ci, 'unknown');
  assert.equal(simulator.state.calls.filter(call => call.operation === 'open').length, 1);
});

test('T-17 changed head invalidates green, mismatches never green and restart preserves observation', async t => {
  const simulator = createPRSimulator();
  const c = await setup(t, simulator);
  const opened = await c.tools.pr_open(args());
  simulator.state.ci = 'passing';
  assert.equal((await c.tools.pr_observe({ intentId: opened.id })).ci, 'passing');
  simulator.state.headSha = changed;
  const mismatch = await c.tools.pr_observe({ intentId: opened.id });
  assert.equal(mismatch.ci, 'unknown'); assert.equal(mismatch.state, 'head_changed');
  assert.equal(mismatch.observation.state, 'head_changed'); assert.equal(mismatch.observedHeadSha, changed);
  assert.deepEqual(mismatch.pr, opened.pr); assert.equal(mismatch.headSha, sha);
  const restored = new Sessions(new Store(c.directory), controlled(), { githubPR: simulator });
  await restored.init();
  assert.equal((await restored.listPullRequests(c.id))[0].ci, 'unknown');
  assert.equal((await restored.listPullRequests(c.id))[0].observation.state, 'head_changed');
  assert.equal(simulator.state.calls.filter(call => call.operation === 'observe').length, 2);
  await restored.store.change(c.id, session => { session.runs[0].state = 'stopped'; });
  await restored.resume(c.id, c.run.id);
  const resumed = handlers(restored.adapter.calls[0].tools);
  assert.equal((await resumed.pr_observe({ intentId: opened.id })).ci, 'unknown');
  simulator.state.headSha = sha;
  simulator.state.ci = 'passing';
  assert.equal((await resumed.pr_observe({ intentId: opened.id })).ci, 'passing');
  simulator.state.observation = { headSha: changed, ci: 'passing', raw: 'private payload' };
  assert.equal((await resumed.pr_observe({ intentId: opened.id })).ci, 'unknown');
  simulator.state.observation = { ci: 'passing', raw: 'private payload' };
  assert.equal((await resumed.pr_observe({ intentId: opened.id })).ci, 'unknown');
});

test('T-17 current-session active reader, foreign/missing 404, pending, no implicit calls and safe errors', async t => {
  const simulator = createPRSimulator();
  simulator.state.loss = true;
  const c = await setup(t, simulator, true);
  const pending = await c.tools.pr_open(args());
  assert.equal((await c.tools.pr_observe({ intentId: pending.id })).state, 'pending');
  assert.equal(simulator.state.calls.filter(call => call.operation === 'observe').length, 0);
  simulator.state.loss = false;
  const linked = await c.tools.pr_open(args());
  await assert.rejects(c.tools.pr_observe({ intentId: 'missing' }), status(404));
  for (const key of ['actor', 'author', 'sessionId', 'runId', 'generation', 'operation', 'sql']) await assert.rejects(c.tools.pr_observe({ intentId: linked.id, [key]: 'foreign' }), status(403));
  await assert.rejects(c.tools.pr_observe({ intentId: 'bad id' }), status(400));
  const foreign = (await c.sessions.create(bob)).id;
  const foreignRun = await c.sessions.submit(foreign, 'foreign', undefined, bob);
  const foreignTools = handlers(c.adapter.calls[1].tools);
  await assert.rejects(foreignTools.pr_observe({ intentId: linked.id }), status(404));
  assert.equal(foreignRun.author.id, 'bob');
  await c.sessions.claim(c.id, bob);
  await c.sessions.submit(c.id, 'queued', undefined, bob);
  await c.sessions.stop(c.id, c.run.id, alice);
  const bobTools = handlers(c.adapter.calls[2].tools);
  assert.equal((await bobTools.pr_observe({ intentId: linked.id })).actor.id, 'alice');
  assert.equal((await bobTools.pr_observe({ intentId: linked.id })).ci, 'unknown');
  assert.equal((await c.sessions.listPullRequests(c.id, {}, bob)).length, 1);
  c.sessions.identity.admitted = async id => id !== 'bob';
  await assert.rejects(bobTools.pr_observe({ intentId: linked.id }), status(403));
  await assert.rejects(c.sessions.listPullRequests(c.id, {}, bob), status(403));
  assert.equal(simulator.state.calls.filter(call => call.operation === 'open').length, 1);
});

test('T-17 observation fencing, bounded reads, missing adapter and safe failures', async t => {
  const entered = deferred(); const waiting = deferred();
  const githubPR = { open: async fields => ({ number: 1, url: `https://github.com/${fields.repository}/pull/1` }), async observe() { entered.resolve(); await waiting.promise; return { headSha: sha, ci: 'passing' }; } };
  const c = await setup(t, githubPR);
  const linked = await c.tools.pr_open(args());
  const observation = c.tools.pr_observe({ intentId: linked.id });
  await entered.promise;
  await c.sessions.stop(c.id, c.run.id);
  waiting.resolve();
  await assert.rejects(observation, status(409));
  assert.equal((await c.sessions.listPullRequests(c.id))[0].ci, 'unknown');
  await c.sessions.resume(c.id, c.run.id);
  const resumed = handlers(c.adapter.calls[1].tools);
  assert.equal((await resumed.pr_observe({ intentId: linked.id })).ci, 'passing');
  await assert.rejects(c.tools.pr_observe({ intentId: linked.id }), status(409));
  for (const options of [{ limit: 0 }, { limit: 101 }, { offset: -1 }, { offset: 1000001 }, { limit: '2' }]) await assert.rejects(c.sessions.listPullRequests(c.id, options), status(400));
  assert.equal((await c.sessions.listPullRequests(c.id, { limit: 1, offset: 1 })).length, 0);
  const empty = await setup(t);
  const created = (await empty.sessions.store.prEntries()).length;
  assert.equal(created, 0);
  await assert.rejects(empty.tools.pr_observe({ intentId: 'missing' }), status(404));
  const unavailable = await setup(t, { open: async fields => ({ number: 1, url: `https://github.com/${fields.repository}/pull/1` }) });
  const unlinked = await unavailable.tools.pr_open(args());
  await assert.rejects(unavailable.tools.pr_observe({ intentId: unlinked.id }), status(503));
  const failing = await setup(t, { open: async fields => ({ number: 1, url: `https://github.com/${fields.repository}/pull/1` }), async observe() { throw new Error('private ghp_1234567890abcdefghijklmnopqrstuvwxyz'); } });
  const failed = await failing.tools.pr_open(args());
  await assert.rejects(failing.tools.pr_observe({ intentId: failed.id }), error => error.status === 503 && !error.message.includes('ghp_'));
  assert.equal((await failing.sessions.listPullRequests(failing.id))[0].ci, 'unknown');
});

test('T-17 bounded metadata and immutable association, and Fixture observes explicitly', async t => {
  const simulator = createPRSimulator();
  const c = await setup(t, simulator);
  for (let index = 0; index < 101; index++) await c.tools.pr_open({ ...args(`r${index}`), head: `feature-${index}`, body: 'private body' });
  const first = await c.sessions.listPullRequests(c.id);
  assert.equal(first.length, 20); assert.equal(first[0].body, undefined);
  assert.equal((await c.sessions.listPullRequests(c.id, { limit: 100 })).length, 100);
  assert.equal((await c.sessions.listPullRequests(c.id, { limit: 100, offset: 100 })).length, 1);
  assert.equal(simulator.state.calls.filter(call => call.operation === 'observe').length, 0);
  const entries = await c.sessions.store.prEntries();
  entries[0].pr.number = 999;
  await assert.rejects(c.sessions.store.prWrite(entries), status(409));
  const events = []; let completion;
  const fixture = new Sessions(new Store(await temporary(t)), createAdapter({ mode: 'fixture', fixture: (task, emit, delay, failure, tools) => fixtureStart(task, event => {
    events.push(event);
    const pending = emit(event);
    if (['result', 'failure'].includes(event.type)) completion.resolve(pending);
    return pending;
  }, delay, failure, tools), fixtureDelay: 60 }), { githubPR: createPRSimulator() });
  const terminal = async () => {
    completion = deferred();
    let timer;
    try { await Promise.race([completion.promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Fixture completion timed out')), 10000); })]); }
    catch (error) { assert.fail(`${error.message}: ${JSON.stringify(events)}`); }
    finally { clearTimeout(timer); }
  };
  const id = (await fixture.create()).id;
  const firstCompletion = terminal();
  await fixture.submit(id, `fixture:tools [{"name":"pr_open","args":${JSON.stringify(args())}}]`);
  await firstCompletion;
  assert.equal((await fixture.load(id)).runs[0].state, 'completed');
  const intent = (await fixture.listPullRequests(id))[0].id;
  const task = `fixture:tools [{"name":"pr_observe","args":{"intentId":"${intent}"}}]`;
  const secondCompletion = terminal();
  await fixture.submit(id, task);
  await secondCompletion;
  assert.equal((await fixture.load(id)).runs[1].state, 'completed');
  assert.equal((await fixture.load(id)).runs[1].events.at(-1).text.includes('unknown'), true);
});
