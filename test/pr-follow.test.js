import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Sessions } from '../src/sessions/index.js';
import { Store, createStore } from '../src/store/index.js';
import { createPRSimulator } from './pr-simulator.js';
import { temporary } from './helpers.js';
import { followBackoff, followOutcome } from '../src/store/common.js';

const alice = { id: 'alice', login: 'dunalduck0' };
const bob = { id: 'bob', login: 'dunalduck2' };
const headSha = 'a'.repeat(40);
const args = { requestId: 'open', repository: 'dunalduck0/archon-lite-arena-c5', base: 'main', head: 'c5/follow', headSha, title: 'Follow' };
const status = code => error => error.status === code;
const tick = () => new Promise(resolve => setImmediate(resolve));
const controlled = () => ({ calls: [], select: () => ({ mode: 'fixture' }), start(task, cb, actor, tools) { const call = { task, cb, actor, tools }; this.calls.push(call); return { cancel() { call.cancelled = true; } }; } });
const setup = async (t, shared = true) => {
  const directory = await temporary(t); const github = createPRSimulator(); const adapter = controlled();
  const store = new Store(directory);
  if (shared) store.prFollowClaim = async () => undefined;
  const sessions = new Sessions(store, adapter, { shared, githubPR: github, ...(shared ? { identity: { admitted: async id => id === alice.id || id === bob.id } } : {}) });
  await sessions.init();
  const id = (await sessions.create(shared ? alice : undefined)).id;
  const run = await sessions.submit(id, 'Alice', 'alice', shared ? alice : undefined);
  const scope = shared ? await sessions.prReviewScope(id, run.id, 0, alice) : { sessionId: id, runId: run.id, generation: 0, actor: { id: 'operator', login: 'Standalone operator' }, active: () => true };
  const parent = await sessions.pullRequests.open(args, scope);
  return { directory, github, adapter, sessions, id, run, parent, scope };
};

test('S8B distinct review IDs on the same head dispatch separately and stale review commits wait', async t => {
  const c = await setup(t);
  c.sessions.worktree = {};
  await c.sessions.prFollow(c.id, c.run.id, 0, alice, { intentId: c.parent.id, requestId: 'follow' });
  const raw = await c.sessions.store.raw(c.id, true);
  const follow = { ...raw.prFollows[0], actor: alice, blocker: 'changes_requested', reviewId: '2', reviewHeadSha: headSha };
  assert.equal(await c.sessions.dispatchFeedback(follow), true);
  c.adapter.calls[1].cb({ type: 'result', text: 'repair 2' });
  await tick();
  assert.equal(await c.sessions.dispatchFeedback(follow), false);
  assert.equal(await c.sessions.dispatchFeedback({ ...follow, reviewId: '3' }), true);
  c.adapter.calls[2].cb({ type: 'result', text: 'repair 3' });
  await tick();
  assert.equal(await c.sessions.dispatchFeedback({ ...follow, reviewId: '4', reviewHeadSha: 'b'.repeat(40) }), false);
  const outcome = followOutcome(follow, { state: 'open', headSha: 'b'.repeat(40), reviews: [{ id: '3', state: 'CHANGES_REQUESTED', headSha }], gateBlockers: ['changes_requested'] }, 0);
  assert.equal(outcome.follow.blocker, 'review_pending');
  assert.equal(outcome.follow.reviewId, '3');
  const entries = await c.sessions.store.prEntries();
  for (let index = 0; index < 3; index++) entries.push({ id: `repair-${index}`, sessionId: c.id, runId: c.run.id, intentId: c.parent.id, operation: 'pr_repair', requestId: `repair-${index}`, prUrl: c.parent.pr.url, attempted: true, state: 'confirmed', createdAt: new Date().toISOString() });
  await c.sessions.store.prWrite(entries);
  assert.equal(await c.sessions.dispatchFeedback({ ...follow, reviewId: '4' }), false);
  const limited = await c.sessions.store.raw(c.id, true);
  assert.equal(limited.runs[0].blocker, 'attempt_limit');
  assert.equal(limited.prFollows[0].blocker, 'attempt_limit');
});

test('U4 linked exact PR confirms its pending push without claiming another head', async t => {
  const c = await setup(t);
  const key = (await import('../src/store/common.js')).taskHash(JSON.stringify([headSha, args.head]));
  await c.sessions.store.change(c.id, session => { session.runs[0].events = [{ seq: 1, type: 'progress', text: `Git push ${key}: pending.` }]; });
  await c.sessions.confirmPushFromPR(c.id, c.run.id, 0, alice, { ...c.parent, headSha: 'b'.repeat(40) });
  assert.equal((await c.sessions.load(c.id)).runs[0].events.length, 1);
  assert.equal((await c.sessions.load(c.id)).runs[0].events.at(-1).text, `Git push ${key}: pending.`);
  await c.sessions.confirmPushFromPR(c.id, c.run.id, 0, alice, c.parent);
  assert.equal((await c.sessions.load(c.id)).runs[0].events.at(-1).text, `Git push ${key}: confirmed.`);
  await c.sessions.confirmPushFromPR(c.id, c.run.id, 0, alice, c.parent);
  assert.equal((await c.sessions.load(c.id)).runs[0].events.filter(event => event.text === `Git push ${key}: confirmed.`).length, 1);
  await c.sessions.store.change(c.id, session => { session.runs[0].events = [{ seq: 1, type: 'progress', text: `Git push ${key}: pending.` }]; });
  await c.sessions.reconcilePushes(c.id, c.run.id, 0, alice);
  assert.equal((await c.sessions.load(c.id)).runs[0].events.at(-1).text, `Git push ${key}: confirmed.`);
});

test('M-16 enrolls linked original runs once, releases the model and FIFO, and fences late callbacks', async t => {
  const c = await setup(t);
  const input = { intentId: c.parent.id, requestId: 'follow' };
  const before = Date.now();
  const result = await c.sessions.prFollow(c.id, c.run.id, 0, alice, input);
  assert.equal(result.state, 'waiting'); assert.equal(result.blocker, null);
  assert.equal(result.actor.id, alice.id); assert.equal(result.headSha, headSha);
  assert.equal(result.observedHeadSha, headSha);
  assert.ok(Date.parse(result.dueAt) >= before + 30000);
  assert.equal((await c.sessions.load(c.id)).runs[0].state, 'waiting');
  assert.equal((await c.sessions.load(c.id)).runs[0].followId, undefined);
  await tick();
  assert.equal(c.adapter.calls[0].cancelled, true);
  assert.deepEqual(await c.sessions.prFollow(c.id, c.run.id, 0, alice, input), result);
  await assert.rejects(c.sessions.prFollow(c.id, c.run.id, 0, alice, { ...input, requestId: 'different' }), status(409));
  await assert.rejects(c.sessions.prFollow(c.id, c.run.id, 0, alice, { ...input, intentId: 'missing' }), status(409));
  await assert.rejects(c.sessions.prFollow(c.id, c.run.id, 0, alice, { intentId: 'missing', requestId: 'new' }), status(404));
  await assert.rejects(c.sessions.prFollow(c.id, c.run.id, 0, bob, input), status(403));
  await assert.rejects(c.sessions.prFollow(c.id, c.run.id, 1, alice, input), status(409));
  await c.sessions.claim(c.id, bob);
  const queued = await c.sessions.submit(c.id, 'Bob', 'bob', bob);
  assert.equal(queued.state, 'active'); assert.equal(c.adapter.calls[1].actor.id, bob.id);
  await c.adapter.calls[0].cb({ type: 'result', text: 'stale' });
  await c.adapter.calls[0].cb({ type: 'failure', text: 'stale' });
  assert.equal((await c.sessions.load(c.id)).runs[0].state, 'waiting');
  await c.sessions.prRelease(c.id, c.run.id, 0, alice);
  assert.equal((await c.sessions.load(c.id)).runs[0].state, 'waiting');
  assert.equal(c.github.state.calls.filter(item => item.operation !== 'open').length, 0);
});

test('M-16 Stop cancels across restart; only author Resume renews without replacing queued work or calling SDK', async t => {
  const c = await setup(t);
  const input = { intentId: c.parent.id, requestId: 'follow' };
  await c.sessions.prFollow(c.id, c.run.id, 0, alice, input);
  await c.sessions.claim(c.id, bob);
  const bobRun = await c.sessions.submit(c.id, 'Bob', 'bob', bob);
  assert.equal(bobRun.state, 'active');
  const third = await c.sessions.submit(c.id, 'Bob queued', 'bob-queued', bob);
  assert.equal(third.state, 'queued');
  await assert.rejects(c.sessions.stop(c.id, c.run.id, bob), status(403));
  await c.sessions.stop(c.id, c.run.id, alice);
  const adapter = controlled();
  const restored = new Sessions(new Store(c.directory), adapter, { shared: true, githubPR: c.github, identity: { admitted: async () => true } });
  await restored.init();
  assert.equal((await restored.load(c.id)).runs[0].state, 'stopped');
  assert.equal((await restored.load(c.id)).runs[0].generation || 0, 0);
  assert.equal((await restored.store.raw(c.id, true)).prFollows[0].state, 'cancelled');
  await assert.rejects(restored.prFollow(c.id, c.run.id, 0, alice, input), status(409));
  await assert.rejects(restored.resume(c.id, c.run.id, bob), status(403));
  const resumed = await restored.resume(c.id, c.run.id, alice);
  assert.equal(resumed.state, 'waiting'); assert.equal(resumed.generation, 1);
  assert.equal(adapter.calls.length, 1); assert.equal(adapter.calls[0].task, 'Bob queued');
  const raw = await restored.store.raw(c.id, true);
  assert.equal(raw.prFollows[0].generation, 1); assert.equal(raw.prFollows[0].state, 'waiting');
  assert.equal(raw.runs.find(run => run.id === third.id).queueOrder, 1);
  await assert.rejects(restored.prFollow(c.id, c.run.id, 0, alice, input), status(409));
  const replay = await restored.prFollow(c.id, c.run.id, 1, alice, input);
  assert.equal(replay.id, raw.prFollows[0].id);
  await restored.close();
});

test('M-16 durable wait alone survives recovery; legacy waiting is interrupted and disk standalone is inert', async t => {
  const c = await setup(t);
  await c.sessions.prFollow(c.id, c.run.id, 0, alice, { intentId: c.parent.id, requestId: 'follow' });
  await c.sessions.claim(c.id, bob);
  const ordinary = await c.sessions.submit(c.id, 'legacy', 'legacy', bob);
  await c.sessions.store.change(c.id, session => { session.runs.find(run => run.id === ordinary.id).state = 'waiting'; });
  const restored = new Sessions(new Store(c.directory), controlled(), { shared: true, githubPR: c.github, identity: { admitted: async () => true } });
  await restored.init();
  const runs = (await restored.load(c.id)).runs;
  assert.equal(runs[0].state, 'waiting'); assert.equal(runs[1].state, 'interrupted');
  assert.equal(restored.adapter.calls.length, 0);
  const disk = await setup(t, false);
  await assert.rejects(disk.sessions.prFollow(disk.id, disk.run.id, 0, { id: 'operator', login: 'Standalone operator' }, { intentId: disk.parent.id, requestId: 'disk' }), status(503));
  assert.equal((await disk.sessions.store.raw(disk.id, true)).prFollows, undefined);
});

test('M-51 completed followed runs restore durable wait on restart instead of abandoning open follow', async t => {
  const c = await setup(t);
  await c.sessions.prFollow(c.id, c.run.id, 0, alice, { intentId: c.parent.id, requestId: 'follow' });
  await c.sessions.store.change(c.id, session => { session.runs[0].state = 'completed'; });
  assert.equal((await c.sessions.store.raw(c.id, true)).runs[0].state, 'waiting');
  await c.sessions.store.change(c.id, session => { session.runs[0].state = 'completed'; session.prFollows[0].state = 'merged'; });
  assert.equal((await c.sessions.store.raw(c.id, true)).runs[0].state, 'completed');
});

test('M-16 rollback, scope and admission never lose the run or acknowledge an enrollment', async t => {
  const c = await setup(t);
  const input = { intentId: c.parent.id, requestId: 'follow' };
  const commit = c.sessions.store.commit.bind(c.sessions.store);
  c.sessions.store.commit = async (id, value) => { if (value.prFollows?.length) throw new Error('private write failure'); return commit(id, value); };
  await assert.rejects(c.sessions.prFollow(c.id, c.run.id, 0, alice, input), error => error.status === 503 && !error.message.includes('private'));
  assert.equal((await c.sessions.load(c.id)).runs[0].state, 'active');
  assert.equal((await c.sessions.store.raw(c.id, true)).prFollows, undefined);
  c.sessions.store.commit = commit;
  c.sessions.identity.admitted = async () => false;
  await assert.rejects(c.sessions.prFollow(c.id, c.run.id, 0, alice, input), status(403));
  c.sessions.identity.admitted = async () => true;
  await assert.rejects(c.sessions.prFollow(c.id, c.run.id, 0, alice, { ...input, actor: bob }), status(403));
  await assert.rejects(c.sessions.prFollow(c.id, c.run.id, 0, alice, { ...input, requestId: 'bad id' }), status(400));
  assert.equal((await c.sessions.prFollow(c.id, c.run.id, 0, alice, input)).state, 'waiting');
});

test('M-16 competing Stores share one enrollment and foreign linked runs cannot enroll', async t => {
  const c = await setup(t);
  const second = new Sessions(new Store(c.directory), controlled(), { shared: true, githubPR: c.github, identity: { admitted: async () => true } });
  const input = { intentId: c.parent.id, requestId: 'follow' };
  const scope = { sessionId: c.id, runId: c.run.id, generation: 0, actor: alice, shared: true, active: () => true };
  const values = await Promise.all([c.sessions.prFollow(c.id, c.run.id, 0, alice, input), second.pullRequests.follow(input, scope)]);
  assert.deepEqual(values[0], values[1]);
  assert.equal((await c.sessions.store.raw(c.id, true)).prFollows.length, 1);
  await c.sessions.claim(c.id, bob);
  const bobRun = await c.sessions.submit(c.id, 'Bob', 'bob', bob);
  const bobScope = await c.sessions.prReviewScope(c.id, bobRun.id, 0, bob);
  await assert.rejects(c.sessions.pullRequests.follow({ intentId: c.parent.id, requestId: 'foreign' }, bobScope), status(403));
});

test('M-17 shared tool opts in and polling claims, fences, backs off and observes without writes', async t => {
  const c = await setup(t);
  let time = Date.parse('2026-01-01T00:00:00.000Z');
  const now = () => time;
  c.sessions.pullRequests.options.now = now;
  c.sessions.store.now = now;
  c.sessions.identity.credential = async id => { assert.equal(id, alice.id); return { token: 'local-test', version: 'v1' }; };
  const tool = c.adapter.calls[0].tools.find(item => item.name === 'pr_follow');
  assert.ok(tool, 'shared pr_follow tool is registered');
  assert.deepEqual(tool.parameters.required, ['intentId', 'requestId']);
  const input = { intentId: c.parent.id, requestId: 'follow' };
  const enrolled = await tool.handler(input);
  assert.equal(enrolled.state, 'waiting');
  assert.equal(c.github.state.calls.filter(item => item.operation === 'status').length, 0);
  const claims = new Map();
  c.sessions.store.prFollowClaim = async () => {
    const raw = await c.sessions.store.raw(c.id, true);
    const follow = raw.prFollows?.[0];
    if (!follow || follow.state === 'cancelled' || Date.parse(follow.dueAt) > time || claims.has(follow.id)) return;
    claims.set(follow.id, { follow, token: 'claim' });
    return { follow, parent: (await c.sessions.store.prEntries()).find(item => item.id === follow.intentId), token: 'claim' };
  };
  c.sessions.store.prFollowSave = async (claim, outcome) => {
    if (claims.get(claim.follow.id)?.token !== claim.token) return false;
    const raw = await c.sessions.store.raw(c.id, true);
    const run = raw.runs.find(item => item.id === claim.follow.runId);
    if (run.state !== 'waiting' || (run.generation || 0) !== claim.follow.generation) return false;
    claims.delete(claim.follow.id);
    await c.sessions.store.change(c.id, session => { Object.assign(session.prFollows[0], outcome.follow); });
    if (outcome.parent) await c.sessions.store.prWrite((await c.sessions.store.prEntries()).map(item => item.id === outcome.parent.id ? outcome.parent : item));
    return true;
  };
  assert.deepEqual(await c.sessions.pollFollows(), []);
  c.github.state.ci = 'passing';
  time += 30000;
  const observed = await c.sessions.pollFollows();
  assert.equal(observed.length, 1);
  assert.equal(c.github.state.calls.filter(item => item.operation === 'status').length, 1);
  assert.equal((await c.sessions.store.raw(c.id, true)).prFollows[0].dueAt, new Date(time + 30000).toISOString());
  c.github.state.statusUnavailable = true;
  time += 30000;
  await c.sessions.pollFollows();
  assert.equal((await c.sessions.store.raw(c.id, true)).prFollows[0].blocker, 'unavailable');
  assert.equal((await c.sessions.store.raw(c.id, true)).prFollows[0].dueAt, new Date(time + 60000).toISOString());
  c.github.state.statusUnavailable = false;
  c.github.state.headSha = 'b'.repeat(40);
  time += 60000;
  await c.sessions.pollFollows();
  const changed = (await c.sessions.store.raw(c.id, true)).prFollows[0];
  assert.equal(changed.blocker, 'head_changed');
  assert.equal(changed.observedHeadSha, 'b'.repeat(40));
  assert.equal(changed.dueAt, new Date(time + 30000).toISOString());
  assert.equal(c.github.state.calls.some(item => ['merge', 'reviewRequest', 'repair'].includes(item.operation)), false);
});

test('M-17 fences Stop mid-read, revocation and shutdown; Bob never gets green and legacy links stay inert', async t => {
  const c = await setup(t);
  let time = Date.parse('2026-01-01T00:00:00.000Z');
  c.sessions.pullRequests.options.now = () => time;
  c.sessions.store.now = () => time;
  c.sessions.identity.credential = async () => ({ token: 'test' });
  const tool = c.adapter.calls[0].tools.find(item => item.name === 'pr_follow');
  const input = { intentId: c.parent.id, requestId: 'follow' };
  await tool.handler(input);
  let claim; let paused; let release;
  c.sessions.store.prFollowClaim = async () => {
    const raw = await c.sessions.store.raw(c.id, true);
    const follow = raw.prFollows?.[0];
    if (!follow || claim || Date.parse(follow.dueAt) > time) return;
    claim = { follow, parent: c.parent, token: 'claim' }; return claim;
  };
  c.sessions.store.prFollowSave = async (value, outcome) => {
    const raw = await c.sessions.store.raw(c.id, true);
    const run = raw.runs.find(item => item.id === value.follow.runId);
    if (run.state !== 'waiting' || (run.generation || 0) !== value.follow.generation) return false;
    await c.sessions.store.change(c.id, session => { Object.assign(session.prFollows[0], outcome.follow); });
    claim = undefined; return true;
  };
  c.github.status = async () => { paused(); await new Promise(resolve => { release = resolve; }); return { state: 'open', headSha, ci: 'passing', raw: 'private ghp_1234567890abcdefghijklmnopqrstuvwxyz' }; };
  time += 30000;
  const entered = new Promise(resolve => { paused = resolve; });
  const polling = c.sessions.pollFollows();
  await entered;
  await c.sessions.stop(c.id, c.run.id, alice);
  release(); assert.deepEqual(await polling, []);
  assert.equal((await c.sessions.store.raw(c.id, true)).prFollows[0].state, 'cancelled');
  await c.sessions.resume(c.id, c.run.id, alice);
  claim = undefined; time += 30000;
  c.sessions.identity.admitted = async () => false;
  await c.sessions.pollFollows();
  assert.equal((await c.sessions.store.raw(c.id, true)).prFollows[0].blocker, 'revoked');
  c.sessions.identity.admitted = async () => true;
  c.sessions.identity.credential = async () => { throw new Error('private ghp_1234567890abcdefghijklmnopqrstuvwxyz'); };
  claim = undefined; time += 30000;
  await c.sessions.pollFollows();
  const revoked = (await c.sessions.store.raw(c.id, true)).prFollows[0];
  assert.equal(revoked.blocker, 'unavailable'); assert.equal(JSON.stringify(revoked).includes('private'), false);
  await c.sessions.stopPolling();
  assert.deepEqual(await c.sessions.pollFollows(), []);
  const disk = await setup(t, false);
  assert.equal(disk.adapter.calls[0].tools.some(item => item.name === 'pr_follow'), false);
  assert.deepEqual(await disk.sessions.pollFollows(), []);
});

test('M-17 caps failures, keeps Bob unknown and visibly blocks drafts, closed, failing and known reviewer ineligibility', async t => {
  assert.deepEqual([0, 1, 2, 3, 4, 10].map(followBackoff), [30000, 60000, 120000, 240000, 300000, 300000]);
  const c = await setup(t);
  let time = Date.parse('2026-01-01T00:00:00.000Z');
  c.sessions.pullRequests.options.now = () => time;
  c.sessions.store.now = () => time;
  c.sessions.identity.credential = async () => ({ token: 'test' });
  await c.sessions.stop(c.id, c.run.id, alice);
  await c.sessions.claim(c.id, bob);
  const run = await c.sessions.submit(c.id, 'Bob', 'bob', bob);
  const scope = await c.sessions.prReviewScope(c.id, run.id, 0, bob);
  const parent = await c.sessions.pullRequests.open({ ...args, requestId: 'bob-open', repository: 'dunalduck2/archon-lite-arena-bob', head: 'c5/bob' }, scope);
  await c.sessions.prFollow(c.id, run.id, 0, bob, { intentId: parent.id, requestId: 'bob-follow' });
  let claim;
  c.sessions.store.prFollowClaim = async () => {
    const raw = await c.sessions.store.raw(c.id, true);
    const follow = raw.prFollows?.[0];
    if (!follow || claim || Date.parse(follow.dueAt) > time) return;
    claim = { follow, parent, token: 'claim' }; return claim;
  };
  c.sessions.store.prFollowSave = async (value, outcome) => {
    await c.sessions.store.change(c.id, session => { Object.assign(session.prFollows[0], outcome.follow); });
    if (outcome.parent) await c.sessions.store.prWrite((await c.sessions.store.prEntries()).map(item => item.id === outcome.parent.id ? outcome.parent : item));
    claim = undefined; return true;
  };
  c.github.state.ci = 'passing';
  time += 30000;
  await c.sessions.pollFollows();
  assert.equal((await c.sessions.store.raw(c.id, true)).prFollows[0].blocker, null);
  assert.equal((await c.sessions.store.prEntries()).find(item => item.id === parent.id).lifecycle.ci, 'unknown');
  assert.equal((await c.sessions.store.prEntries()).find(item => item.id === parent.id).observation.ci, 'unknown');
  const base = (await c.sessions.store.raw(c.id, true)).prFollows[0];
  for (const [lifecycle, blocker] of [[{ state: 'draft', ci: 'unknown' }, 'pr_not_open'], [{ state: 'closed', ci: 'unknown' }, 'pr_not_open'], [{ state: 'open', ci: 'failing', gateBlockers: ['checks_failing'] }, 'checks_failing'], [{ state: 'open', ci: 'passing', gateBlockers: ['reviewer_ineligible'] }, 'reviewer_ineligible']]) {
    const outcome = followOutcome(base, lifecycle, 0, () => time);
    assert.equal(outcome.follow.blocker, blocker);
    assert.equal(outcome.follow.state, 'blocked');
  }
  assert.equal(followOutcome(base, { state: 'unknown', ci: 'unknown' }, 10, () => time).follow.dueAt, new Date(time + 300000).toISOString());
});

const mergedSha = 'c'.repeat(40);
const gates = () => ({ state: 'open', headSha, ci: 'passing', checks: [{ name: 'test', state: 'passing', required: true }], reviews: [{ author: 'reviewer', state: 'APPROVED', headSha }], reviewRequests: [], gateBlockers: [], mergeable: true, mergeableState: 'clean', blockingThreads: false });
const mergeHarness = async (t, repository = args.repository) => {
  const c = await setup(t);
  if (repository !== args.repository) {
    await c.sessions.stop(c.id, c.run.id, alice);
    await c.sessions.claim(c.id, bob);
    c.run = await c.sessions.submit(c.id, 'Bob', 'bob', bob);
    c.scope = await c.sessions.prReviewScope(c.id, c.run.id, 0, bob);
    c.parent = await c.sessions.pullRequests.open({ ...args, requestId: 'bob', repository, head: 'c5/bob' }, c.scope);
  }
  let time = Date.parse('2026-01-01T00:00:00.000Z');
  const state = { calls: [], gates: gates(), remote: false, loss: false, ambiguous: false };
  c.sessions.pullRequests.options.now = () => time;
  c.sessions.store.now = () => time;
  c.sessions.identity.credential = async id => { state.calls.push(['credential', id]); return { token: 'local-test', scopes: ['repo'] }; };
  c.github.mergeStatus = async value => { state.calls.push(['mergeStatus', value]); if (state.statusError) throw state.statusError; return structuredClone(state.gates); };
  c.github.mergeFind = async value => { state.calls.push(['find', value]); if (state.ambiguous) return { ambiguous: true }; return state.remote ? { found: true, definitive: true, merged: true, number: c.parent.pr.number, url: c.parent.pr.url, headSha, mergedSha } : { found: false, definitive: true }; };
  c.github.merge = async value => { state.calls.push(['merge', value]); state.remote = true; if (state.loss) { state.loss = false; throw new Error('private lost response'); } return { merged: true, headSha, mergedSha }; };
  c.github.status = async () => { state.calls.push(['status']); if (state.observationError) throw state.observationError; return { ...structuredClone(state.gates), blockingThreads: undefined }; };
  const owner = repository === args.repository ? alice : bob;
  await c.sessions.prFollow(c.id, c.run.id, 0, owner, { intentId: c.parent.id, requestId: 'follow' });
  let claim;
  c.sessions.store.prFollowClaim = async () => {
    const raw = await c.sessions.store.raw(c.id, true);
    const follow = raw.prFollows?.find(item => item.intentId === c.parent.id);
    if (!follow || claim || Date.parse(follow.dueAt) > time || !['waiting', 'blocked'].includes(follow.state)) return;
    claim = { follow, parent: (await c.sessions.store.prEntries()).find(item => item.id === follow.intentId), token: 'claim' }; return claim;
  };

  c.sessions.store.prFollowSave = async (value, outcome) => {
    const raw = await c.sessions.store.raw(c.id, true);
    const run = raw.runs.find(item => item.id === value.follow.runId);
    if (run.state !== 'waiting' || (run.generation || 0) !== value.follow.generation) return false;
    await c.sessions.store.change(c.id, session => { Object.assign(session.prFollows.find(item => item.id === value.follow.id), outcome.follow); });
    if (outcome.parent) await c.sessions.store.prWrite((await c.sessions.store.prEntries()).map(item => item.id === outcome.parent.id ? outcome.parent : item));
    claim = undefined; return true;
  };
  return { ...c, state, owner, advance: () => { time += 30000; }, entries: () => c.sessions.store.prRead(c.id), follow: async () => (await c.sessions.store.raw(c.id, true)).prFollows.find(item => item.intentId === c.parent.id) };
};

test('S8 blocking review threads are surfaced, dispatched once and merge resumes after resolution', async t => {
  const c = await mergeHarness(t);
  c.sessions.worktree = {};
  c.state.gates.blockingThreads = true;
  c.state.gates.threads = [{ id: 'PRRT_thread', body: 'Advisory feedback', author: 'reviewer' }];
  c.advance();
  const result = await c.sessions.pollFollows();
  assert.equal(result[0].blocker, 'blocking_threads');
  assert.equal(result[0].threadId, 'PRRT_thread');
  assert.equal((await c.follow()).threadBody, 'Advisory feedback');
  assert.match(c.adapter.calls.at(-1).task, /PRRT_thread.*Advisory feedback/);
  assert.match(c.adapter.calls.at(-1).task, /resolve=true/);
  c.adapter.calls.at(-1).cb({ type: 'result', text: 'Explained and resolved' });
  await tick();
  c.advance();
  await c.sessions.pollFollows();
  assert.equal(c.adapter.calls.length, 2);
  c.state.gates = gates();
  c.advance();
  assert.equal((await c.sessions.pollFollows())[0].state, 'merged');
});

test('S8 failed CI on repaired head outranks stale review and carries both unresolved threads', async t => {
  const c = await mergeHarness(t);
  c.sessions.worktree = {};
  const repaired = 'b'.repeat(40);
  await c.sessions.store.prWrite((await c.sessions.store.prEntries()).map(item => item.id === c.parent.id ? { ...item, repairedHeadSha: repaired } : item));
  c.state.gates = { ...gates(), headSha: repaired, ci: 'failing', checks: [{ name: 'test', state: 'failing', required: true, headSha: repaired }], reviews: [{ id: '2', author: 'reviewer', state: 'CHANGES_REQUESTED', headSha }], gateBlockers: ['changes_requested'], blockingThreads: true, threads: [{ id: 'PRRT_banner', path: 'edge/banner.js', body: 'Add banner.js' }, { id: 'PRRT_slow', body: 'Remove slow test' }] };
  c.advance();
  const result = await c.sessions.pollFollows();
  assert.equal(result[0].blocker, 'checks_failing');
  assert.equal(result[0].nextAction, 'repair');
  assert.equal(result[0].observedHeadSha, repaired);
  assert.match(c.adapter.calls.at(-1).task, /checks_failing.*PRRT_banner.*Add banner.js.*PRRT_slow/s);
  assert.match(c.adapter.calls.at(-1).task, /Missing files can be added/);
  assert.equal((await c.follow()).threads.length, 2);
  c.adapter.calls.at(-1).cb({ type: 'result', text: 'Repaired CI' });
  await tick();
  c.state.gates = { ...c.state.gates, ci: 'passing', checks: [{ name: 'test', state: 'passing', required: true, headSha: repaired }] };
  c.advance();
  const after = await c.sessions.pollFollows();
  assert.equal(after[0].blocker, 'blocking_threads');
  assert.equal(after[0].threadId, 'PRRT_banner');
});

test('M-19 Alice automatic merge shares explicit request IDs and dispatches once at the tested head', async t => {
  const c = await mergeHarness(t);
  c.advance();
  let entered; let release;
  const send = c.github.merge;
  c.github.merge = async value => { entered(); await new Promise(resolve => { release = resolve; }); return send(value); };
  const auto = c.sessions.pollFollows();
  const explicit = async () => c.sessions.pullRequests.merge({ intentId: c.parent.id, requestId: 'explicit', headSha }, c.scope);
  const wait = new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('automatic merge never dispatched')), 1500); entered = () => { clearTimeout(timer); resolve(); }; });
  await wait; const second = explicit(); release();
  const [results, explicitResult] = await Promise.all([auto, second]);
  assert.equal(results[0].state, 'merged'); assert.equal(explicitResult.state, 'confirmed');
  assert.equal(explicitResult.mergedSha, mergedSha); assert.equal(explicitResult.headSha, headSha);
  assert.equal((await c.entries()).filter(item => item.operation === 'pr_merge').length, 1);
  assert.equal(c.state.calls.filter(item => item[0] === 'merge').length, 1);
  assert.equal(c.state.calls.filter(item => item[0] === 'merge')[0][1].headSha, headSha);
  assert.equal(c.state.calls.filter(item => item[0] === 'merge')[0][1].actor.id, alice.id);
  assert.equal((await c.sessions.listPullRequests(c.id, {}, bob))[0].mergedSha, mergedSha);
  assert.equal((await c.follow()).dueAt, null);
});

test('M-19 Alice reuses an explicit ledger, reconciles loss and never dispatches twice', async t => {
  const c = await mergeHarness(t);
  c.state.loss = true;
  const explicit = () => c.sessions.pullRequests.merge({ intentId: c.parent.id, requestId: 'explicit', headSha }, c.scope);
  assert.equal((await explicit()).state, 'pending');
  c.state.observationError = new Error('private observation failure');
  c.advance();
  assert.equal((await c.sessions.pollFollows())[0].state, 'merged');
  assert.equal((await explicit()).mergedSha, mergedSha);
  assert.equal((await c.entries()).filter(item => item.operation === 'pr_merge').length, 1);
  assert.equal(c.state.calls.filter(item => item[0] === 'merge').length, 1);
});

test('M-19 fresh gates, loss, Stop and revocation fence auto dispatch and Bob never writes', async t => {
  const c = await mergeHarness(t);
  for (const change of [value => { value.reviews = [{ author: 'reviewer', state: 'COMMENTED' }]; }, value => { value.reviews = [{ author: 'reviewer', state: 'APPROVED', headSha: 'b'.repeat(40) }]; }, value => { value.reviewRequests = [{ login: 'reviewer' }]; }, value => { value.blockingThreads = true; }, value => { value.checks[0].state = 'failing'; }, value => { value.mergeableState = 'behind'; }]) {
    c.state.gates = gates(); change(c.state.gates); c.advance();
    assert.notEqual((await c.sessions.pollFollows())[0].state, 'merged');
    if (c.state.gates.checks[0].state === 'passing') assert.equal((await c.sessions.listPullRequests(c.id, {}, bob))[0].ci, 'passing');
  }
  assert.equal(c.state.calls.some(item => item[0] === 'merge'), false);
  c.state.gates = gates();
  c.sessions.identity.credential = async () => { throw new Error('private grant failure'); };
  c.advance(); c.advance(); assert.equal((await c.sessions.pollFollows())[0].blocker, 'unavailable');
  assert.equal(c.state.calls.some(item => item[0] === 'merge'), false);
  c.sessions.identity.credential = async () => ({ token: 'fresh' });
  c.state.loss = true;
  c.advance(); c.advance(); assert.equal((await c.sessions.pollFollows())[0].blocker, 'unavailable');
  assert.equal((await c.follow()).nextAction, 'retry');
  c.state.remote = false;
  c.state.ambiguous = true;
  c.advance(); c.advance(); assert.equal((await c.sessions.pollFollows())[0].blocker, 'unavailable');
  assert.equal(c.state.calls.filter(item => item[0] === 'merge').length, 1);
  c.state.ambiguous = false; c.state.remote = true;
  const restored = new Sessions(new Store(c.directory), controlled(), { shared: true, githubPR: c.github, identity: { admitted: async () => true, credential: async () => ({ token: 'fresh' }) } });
  await restored.init();
  assert.equal((await c.entries()).find(item => item.operation === 'pr_merge').mergedSha, mergedSha);
  assert.equal(c.state.calls.filter(item => item[0] === 'merge').length, 1);
  assert.equal((await c.entries()).some(item => item.operation === 'pr_repair' || item.operation === 'pr_review_request'), false);
  await c.sessions.stop(c.id, c.run.id, alice);
  c.advance(); assert.deepEqual(await c.sessions.pollFollows(), []);
  const b = await mergeHarness(t, 'dunalduck2/archon-lite-arena-bob');
  b.advance(); await b.sessions.pollFollows();
  assert.equal(b.state.calls.some(item => ['merge', 'find', 'mergeStatus'].includes(item[0])), false);
  assert.equal((await b.entries()).some(item => item.operation === 'pr_merge'), false);
});

test('M-19 rechecks original grant and generation immediately before dispatch and fences Stop mid-write', async t => {
  const c = await mergeHarness(t);
  c.github.mergeStatus = async () => { c.sessions.identity.credential = async () => { throw new Error('private revoked grant'); }; return gates(); };
  c.advance();
  assert.equal((await c.sessions.pollFollows())[0].blocker, 'unavailable');
  assert.equal(c.state.calls.some(item => item[0] === 'merge'), false);
  c.sessions.identity.credential = async () => ({ token: 'fresh' });
  c.github.mergeStatus = async () => gates();
  let entered; let release;
  const send = c.github.merge;
  c.github.merge = async value => { entered(); await new Promise(resolve => { release = resolve; }); return send(value); };
  c.advance(); c.advance();
  const wait = new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('automatic merge never dispatched')), 1500); entered = () => { clearTimeout(timer); resolve(); }; });
  const polling = c.sessions.pollFollows();
  await wait; await c.sessions.stop(c.id, c.run.id, alice); release();
  assert.deepEqual(await polling, []);
  assert.equal((await c.follow()).state, 'cancelled');
  assert.equal((await c.entries()).find(item => item.operation === 'pr_merge').state, 'pending');
  assert.equal(c.state.calls.filter(item => item[0] === 'merge').length, 1);
  const restored = new Sessions(new Store(c.directory), controlled(), { shared: true, githubPR: c.github, identity: { admitted: async () => true } });
  await restored.init();
  assert.equal((await c.entries()).find(item => item.operation === 'pr_merge').mergedSha, mergedSha);
});

if (process.env.M19_POSTGRES_URL) test('M-19 SQL races explicit/automatic requests and reconciles loss across Stores', async () => {
  const url = process.env.M19_POSTGRES_URL;
  const first = createStore({ backend: 'postgres', url }); const second = createStore({ backend: 'postgres', url });
  const owner = { id: `m19-${randomUUID()}`, login: 'dunalduck0' };
  const github = createPRSimulator(); const calls = []; let remote = false; let posts = 0; let loss = true;
  const adapter = controlled(); let id; let secondId;
  const identity = store => ({ store, admitted: async id => (await store.account(id))?.admitted, credential: async id => { assert.equal(id, owner.id); return { token: 'test', scopes: ['repo'] }; } });
  const a = new Sessions(first, adapter, { shared: true, identity: identity(first), githubPR: github });
  const b = new Sessions(second, controlled(), { shared: true, identity: identity(second), githubPR: github });
  try {
    await first.init(); await second.init(); await first.admit(owner);
    id = (await a.create(owner)).id;
    const run = await a.submit(id, 'M-19 SQL', 'm19-sql', owner);
    const scope = await a.prReviewScope(id, run.id, 0, owner);
    const parent = await a.pullRequests.open({ ...args, requestId: 'm19-open', head: `c5/m19-${randomUUID()}` }, scope);
    github.status = async () => gates();
    github.mergeStatus = async () => gates();
    github.mergeFind = async () => remote ? { found: true, definitive: true, merged: true, headSha, mergedSha, number: parent.pr.number, url: parent.pr.url } : { found: false, definitive: true };
    github.merge = async value => { posts++; calls.push(value); remote = true; if (loss) { loss = false; throw new Error('private loss'); } return { merged: true, headSha, mergedSha }; };
    const follow = await a.prFollow(id, run.id, 0, owner, { intentId: parent.id, requestId: 'm19-follow' });
    const auto = { sessionId: id, runId: run.id, generation: 0, actor: owner, shared: true, checkAdmission: true, active: () => true, followId: follow.id, automatic: true };
    const explicit = { intentId: parent.id, requestId: 'm19-explicit', headSha };
    const automatic = { intentId: parent.id, requestId: 'm19-auto', headSha };
    const [one, two] = await Promise.all([a.pullRequests.merge(explicit, scope), b.pullRequests.merge(automatic, auto)]);
    assert.equal(one.id, two.id); assert.equal(posts, 1);
    assert.equal((await second.query("SELECT count(*)::int AS count FROM c5_pull_requests WHERE session_id=$1 AND operation='pr_merge'", [id])).rows[0].count, 1);
    assert.equal((await second.query("SELECT state FROM c5_pull_requests WHERE session_id=$1 AND operation='pr_merge'", [id])).rows[0].state, 'confirmed');
    assert.equal((await second.query("SELECT data->>'mergedSha' AS sha, data->>'headSha' AS head FROM c5_pull_requests WHERE session_id=$1 AND operation='pr_merge'", [id])).rows[0].sha, mergedSha);
    assert.equal(calls[0].headSha, headSha); assert.equal(calls[0].actor.id, owner.id);
    secondId = (await a.create(owner)).id;
    const secondRun = await a.submit(secondId, 'M-19 SQL restart', 'm19-restart', owner);
    const secondScope = await a.prReviewScope(secondId, secondRun.id, 0, owner);
    const secondParent = await a.pullRequests.open({ ...args, requestId: 'm19-open-two', head: `c5/m19-${randomUUID()}` }, secondScope);
    const secondFollow = await a.prFollow(secondId, secondRun.id, 0, owner, { intentId: secondParent.id, requestId: 'm19-follow-two' });
    remote = false; loss = true;
    github.mergeFind = async () => remote ? { found: true, definitive: true, merged: true, headSha, mergedSha, number: secondParent.pr.number, url: secondParent.pr.url } : { found: false, definitive: true };
    const secondAuto = { ...auto, sessionId: secondId, runId: secondRun.id, followId: secondFollow.id };
    assert.equal((await a.pullRequests.merge({ intentId: secondParent.id, requestId: 'm19-restart', headSha }, secondAuto)).state, 'pending');
    await b.pullRequests.recover();
    const row = (await second.query("SELECT state,data FROM c5_pull_requests WHERE session_id=$1 AND operation='pr_merge'", [secondId])).rows[0];
    assert.equal(row.state, 'confirmed'); assert.equal(row.data.mergedSha, mergedSha); assert.equal(posts, 2);
    assert.equal((await second.query("SELECT count(*)::int AS count FROM c5_pull_requests WHERE session_id=$1 AND operation IN ('pr_repair','pr_review_request')", [secondId])).rows[0].count, 0);
  } finally {
    if (secondId) await second.query('DELETE FROM c5_sessions WHERE id=$1', [secondId]);
    if (id) await second.query('DELETE FROM c5_sessions WHERE id=$1', [id]);
    await second.query('DELETE FROM c5_identity_roster WHERE id=$1', [owner.id]);
    await first.close(); await second.close();
  }
});
