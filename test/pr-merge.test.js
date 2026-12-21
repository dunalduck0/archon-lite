import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sessions } from '../src/sessions/index.js';
import { Store } from '../src/store/index.js';
import { GitHubPR } from '../src/pull-requests/index.js';
import { temporary } from './helpers.js';

const alice = { id: 'alice', login: 'dunalduck0' };
const bob = { id: 'bob', login: 'dunalduck2' };
const head = 'a'.repeat(40);
const other = 'b'.repeat(40);
const merged = 'c'.repeat(40);
const repository = 'dunalduck0/archon-lite-arena-c5';
const args = { requestId: 'open', repository, base: 'main', head: 'c5/test', headSha: head, title: 'Title' };
const status = code => error => error.status === code;
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const tools = call => Object.fromEntries(call.tools.map(tool => [tool.name, tool.handler]));
const controlled = () => ({ calls: [], select: () => ({ mode: 'fixture' }), start(task, cb, actor, tools) { const call = { task, cb, actor, tools }; this.calls.push(call); return { cancel() { call.cancelled = true; } }; } });
const ready = () => ({ state: 'open', headSha: head, ci: 'passing', checks: [{ name: 'test', state: 'passing', required: true }], reviews: [{ author: 'reviewer', state: 'APPROVED' }], reviewRequests: [], gateBlockers: [], blockingThreads: false, mergeable: true, mergeableState: 'clean' });

test('S8 a stale changes-requested review does not override current CI failure or current approval', async t => {
  const github = remote(); const c = await setup(t, github); const call = tools(c.adapter.calls[0]);
  github.state.status = { ...ready(), ci: 'failing', checks: [{ name: 'test', state: 'failing', required: true }], reviews: [{ id: '2', author: 'reviewer', state: 'CHANGES_REQUESTED', headSha: 'b'.repeat(40) }], gateBlockers: ['changes_requested'] };
  const failed = await call.pr_merge({ intentId: c.opened.id, requestId: 'stale', headSha: head });
  assert.deepEqual(failed.gateBlockers, ['checks_failing', 'review_unknown']);
  github.state.status = { ...ready(), reviews: [{ id: '2', author: 'reviewer', state: 'CHANGES_REQUESTED', headSha: 'b'.repeat(40) }, { id: '3', author: 'reviewer', state: 'APPROVED', headSha: head }], gateBlockers: ['changes_requested'] };
  const approved = await call.pr_merge({ intentId: c.opened.id, requestId: 'stale', headSha: head });
  assert.equal(approved.state, 'confirmed');
});
const remote = () => {
  const state = { status: ready(), calls: [], found: undefined, loss: false, remote: false, mergedSha: merged };
  return { state, async open(value) { return { number: 3, url: `https://github.com/${value.repository}/pull/3` }; },
    async status() { state.calls.push('status'); return structuredClone(state.status); },
    async mergeFind() { state.calls.push('find'); if (state.found) return state.found; return { found: state.remote, definitive: true, ...(state.remote ? { merged: true, headSha: head, mergedSha: state.mergedSha, number: 3, url: `https://github.com/${repository}/pull/3` } : {}) }; },
    async merge(value) { state.calls.push(['merge', value]); state.remote = true; if (state.loss) { state.loss = false; throw new Error('private'); } return { merged: true, headSha: head, mergedSha: state.mergedSha, number: 3, url: `https://github.com/${repository}/pull/3` }; }
  };
};
const setup = async (t, github = remote()) => {
  const directory = await temporary(t); const adapter = controlled();
  const sessions = new Sessions(new Store(directory), adapter, { githubPR: github, shared: true, identity: { admitted: async id => id === 'alice' || id === 'bob' } });
  await sessions.init(); const id = (await sessions.create(alice)).id;
  const run = await sessions.submit(id, 'first', undefined, alice);
  const opened = await tools(adapter.calls[0]).pr_open(args);
  return { directory, adapter, sessions, id, run, opened, github };
};
const input = (c, requestId = 'merge') => ({ intentId: c.opened.id, requestId, headSha: head });

test('M-10 commits before dispatch, rechecks gates, sends tested SHA and replays once', async t => {
  const github = remote(); const c = await setup(t, github); const call = tools(c.adapter.calls[0]);
  const send = github.merge;
  github.merge = async value => {
    const stored = await c.sessions.store.prRead(c.id);
    const operation = stored.find(item => item.operation === 'pr_merge');
    assert.equal(operation.state, 'pending'); assert.equal(operation.headSha, head);
    assert.deepEqual(github.state.calls.slice(0, 2), ['find', 'status']);
    return send(value);
  };
  assert.equal(c.adapter.calls[0].tools.some(tool => tool.name === 'pr_merge'), true);
  const result = await call.pr_merge(input(c));
  assert.equal(result.state, 'confirmed'); assert.equal(result.headSha, head); assert.equal(result.mergedSha, merged);
  assert.deepEqual(await call.pr_merge(input(c)), result);
  assert.equal(github.state.calls.filter(item => Array.isArray(item)).length, 1);
  assert.equal(github.state.calls.find(Array.isArray)[1].headSha, head);
  assert.equal(github.state.calls.find(Array.isArray)[1].actor.id, 'alice');
  await assert.rejects(call.pr_merge({ ...input(c), headSha: other }), status(409));
  await assert.rejects(call.pr_merge({ ...input(c), actor: bob }), status(403));
  await assert.rejects(call.pr_merge({ ...input(c), intentId: 'missing' }), status(409));
  await assert.rejects(call.pr_merge({ ...input(c), requestId: 'new', headSha: other }), status(409));
  assert.equal((await c.sessions.listPullRequests(c.id, {}, bob)).length, 1);
});

test('M-10 blocks all unsafe gates without dispatch, including cached approval and comments', async t => {
  const github = remote(); const c = await setup(t, github); const call = tools(c.adapter.calls[0]);
  await call.pr_status({ intentId: c.opened.id });
  for (const [index, change] of [
    state => { state.state = 'draft'; }, state => { state.state = 'closed'; }, state => { state.state = 'merged'; },
    state => { state.headSha = other; }, state => { state.mergeableState = 'behind'; },
    state => { state.mergeable = undefined; }, state => { state.checks[0].state = 'failing'; },
    state => { state.checks[0].state = 'unknown'; }, state => { state.checks = []; },
    state => { state.reviews = []; }, state => { state.reviews = [{ author: 'reviewer', state: 'COMMENTED' }]; },
    state => { state.reviews = [{ author: 'reviewer', state: 'CHANGES_REQUESTED' }]; },
    state => { state.reviewRequests = [{ login: 'requested' }]; }, state => { state.blockingThreads = true; },
    state => { state.blockingThreads = undefined; }, state => { state.gateBlockers = ['branch_blocked']; },
    state => { state.checks[0].headSha = other; }, state => { state.reviews[0].headSha = other; },
    state => { state.gateBlockers = ['unrecognized']; }
  ].entries()) {
    github.state.status = ready(); change(github.state.status);
    const operation = await call.pr_merge(input(c, `block${index}`));
    assert.equal(operation.state, 'blocked');
    if (index === 11) assert.deepEqual(operation.gateBlockers, ['changes_requested']);
  }
  assert.equal(github.state.calls.some(Array.isArray), false);
  assert.equal(github.state.calls.filter(item => item === 'status').length, 20);
});

test('M-10 reconciles lost merge read-only across restart and keeps uncertain outcomes pending or blocked', async t => {
  const github = remote(); const c = await setup(t, github); const call = tools(c.adapter.calls[0]);
  github.state.loss = true;
  assert.equal((await call.pr_merge(input(c))).state, 'pending');
  const restored = new Sessions(new Store(c.directory), controlled(), { githubPR: github, shared: true, identity: { admitted: async () => true } });
  await restored.init();
  assert.equal((await restored.store.prRead(c.id)).find(item => item.operation === 'pr_merge').state, 'confirmed');
  assert.equal(github.state.calls.filter(Array.isArray).length, 1);
  assert.equal(restored.adapter.calls.length, 0);
  await restored.store.change(c.id, session => { session.runs[0].state = 'stopped'; });
  await restored.resume(c.id, c.run.id, alice);
  assert.equal((await tools(restored.adapter.calls[0]).pr_merge(input(c))).mergedSha, merged);
  github.state.remote = false;
  github.state.found = { ambiguous: true };
  await assert.rejects(tools(restored.adapter.calls[0]).pr_merge(input(c, 'ambiguous')), status(409));
  assert.equal(github.state.calls.filter(Array.isArray).length, 1);
  github.state.found = { definitive: false };
  await assert.rejects(tools(restored.adapter.calls[0]).pr_merge(input(c, 'unknown')), status(503));
  assert.equal(github.state.calls.filter(Array.isArray).length, 1);
  github.state.found = { found: true, merged: true, headSha: other, mergedSha: merged, number: 3 };
  await assert.rejects(tools(restored.adapter.calls[0]).pr_merge(input(c, 'wronghead')), status(409));
  github.state.found = { found: true, merged: true, headSha: head, mergedSha: 'bad', number: 3 };
  await assert.rejects(tools(restored.adapter.calls[0]).pr_merge(input(c, 'wrongsha')), status(409));
  assert.equal(github.state.calls.filter(Array.isArray).length, 1);
});

test('M-10 contends once and fences Stop, revocation and new generation after dispatch', async t => {
  const github = remote(); const c = await setup(t, github); const call = tools(c.adapter.calls[0]);
  const entered = deferred(); const waiting = deferred(); const send = github.merge;
  github.merge = async value => { entered.resolve(); await waiting.promise; return send(value); };
  const first = call.pr_merge(input(c)); const second = call.pr_merge(input(c));
  const outcomes = Promise.allSettled([first, second]);
  await entered.promise;
  assert.equal(github.state.calls.filter(Array.isArray).length, 0);
  await c.sessions.stop(c.id, c.run.id, alice);
  waiting.resolve();
  const results = await outcomes;
  assert.deepEqual(results.map(result => [result.status, result.reason?.status]), [['rejected', 409], ['rejected', 409]]);
  assert.equal((await c.sessions.store.prRead(c.id)).find(item => item.operation === 'pr_merge').state, 'pending');
  assert.equal(github.state.calls.filter(Array.isArray).length, 1);
  await assert.rejects(call.pr_merge(input(c)), status(409));
  await c.sessions.resume(c.id, c.run.id, alice);
  const active = tools(c.adapter.calls[1]);
  assert.equal((await active.pr_merge(input(c))).state, 'confirmed');
  c.sessions.identity.admitted = async id => id !== 'alice';
  await assert.rejects(active.pr_merge(input(c, 'revoked')), status(403));
  assert.equal(github.state.calls.filter(Array.isArray).length, 1);
});

test('M-10 concurrent replay and rollback never acknowledge or resend a confirmed remote merge', async t => {
  const github = remote(); const c = await setup(t, github); const call = tools(c.adapter.calls[0]);
  const entered = deferred(); const waiting = deferred(); const send = github.merge;
  github.merge = async value => { entered.resolve(); await waiting.promise; return send(value); };
  const first = call.pr_merge(input(c));
  await entered.promise;
  const second = call.pr_merge(input(c));
  waiting.resolve();
  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual(a, b); assert.equal(a.state, 'confirmed');
  assert.equal(github.state.calls.filter(Array.isArray).length, 1);
  github.state.remote = false;
  const write = c.sessions.store.prWrite.bind(c.sessions.store);
  c.sessions.store.prWrite = async entries => { if (entries.some(entry => entry.operation === 'pr_merge' && entry.requestId === 'rollback' && entry.state === 'confirmed')) throw new Error('private rollback'); return write(entries); };
  await assert.rejects(call.pr_merge(input(c, 'rollback')), error => error.status === 503 && !error.message.includes('private'));
  assert.equal((await c.sessions.store.prRead(c.id)).find(entry => entry.requestId === 'rollback').state, 'pending');
  c.sessions.store.prWrite = write;
  assert.equal((await call.pr_merge(input(c, 'rollback'))).state, 'confirmed');
  assert.equal(github.state.calls.filter(Array.isArray).length, 2);
});

test('M-10 real GitHub merge sends exact SHA and reconciles PR identity, head and merge result read-only', async () => {
  const calls = []; let remoteHead = head; let remoteState = 'open'; let mergeSha = merged; let threads = false; let post = 200; let reviewHead = head;
  const github = new GitHubPR({ identity: { credential: async id => ({ token: `token-${id}`, scopes: ['repo'] }) }, fetcher: async (url, options) => {
    calls.push([url, options]);
    const response = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
    if (url.includes('graphql')) return response({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: threads ? [{ id: 'PRRT_test', isResolved: false, path: 'file.js', comments: { nodes: [{ body: 'Feedback', author: { login: 'reviewer' } }] } }] : [] } } } } });
    if (url.endsWith('/merge')) return response({ merged: post === 200, sha: mergeSha }, post);
    if (url.endsWith('/pulls/3')) return response({ number: 3, html_url: `https://github.com/${repository}/pull/3`, state: remoteState, merged: remoteState === 'closed', merge_commit_sha: remoteState === 'closed' ? mergeSha : null, head: { ref: 'c5/test', sha: remoteHead }, base: { ref: 'main' }, mergeable: true, mergeable_state: 'clean' });
    if (url.includes('/check-runs')) return response({ check_runs: [{ name: 'test', head_sha: head, status: 'completed', conclusion: 'success' }] });
    if (url.includes('/reviews')) return response([{ user: { login: 'reviewer' }, state: 'APPROVED', ...(reviewHead ? { commit_id: reviewHead } : {}) }]);
    if (url.includes('/requested_reviewers')) return response({ users: [], teams: [] });
    throw new Error(url);
  } });
  const value = { ...args, actor: alice, number: 3, url: `https://github.com/${repository}/pull/3` };
  const gates = await github.mergeStatus(value);
  assert.equal(gates.blockingThreads, false);
  assert.deepEqual(gates.gateBlockers, []);
  reviewHead = other;
  assert.equal((await github.mergeStatus(value)).gateBlockers.includes('review_unknown'), true);
  reviewHead = undefined;
  assert.equal((await github.mergeStatus(value)).gateBlockers.includes('review_unknown'), true);
  reviewHead = head;
  assert.deepEqual(await github.merge(value), { merged: true, mergedSha: merged, headSha: head });
  const sent = calls.find(([, options]) => options.method === 'PUT');
  assert.equal(sent[0].endsWith('/pulls/3/merge'), true);
  assert.deepEqual(JSON.parse(sent[1].body), { sha: head });
  assert.equal(sent[1].headers.Authorization, 'Bearer token-alice');
  remoteState = 'closed';
  assert.deepEqual(await github.mergeFind(value), { found: true, merged: true, headSha: head, mergedSha: merged, number: 3, url: value.url });
  assert.equal(calls.filter(([, options]) => options.method === 'PUT').length, 1);
  remoteHead = other;
  await assert.rejects(github.mergeFind(value), status(409));
  remoteHead = head; mergeSha = 'invalid';
  await assert.rejects(github.mergeFind(value), status(503));
  mergeSha = merged; threads = true;
  assert.deepEqual((await github.mergeStatus(value)).gateBlockers, ['pr_not_open', 'blocking_threads']);
  assert.equal((await github.mergeStatus(value)).threads[0].id, 'PRRT_test');
  assert.equal((await github.mergeStatus(value)).threads[0].body, 'Feedback');
  await assert.rejects(github.merge({ ...value, actor: bob }), status(403));
});
