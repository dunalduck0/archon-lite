import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sessions } from '../src/sessions/index.js';
import { Store } from '../src/store/index.js';
import { followOutcome, validId } from '../src/store/common.js';
import { followMergeRequest } from '../src/pull-requests/index.js';
import { temporary } from './helpers.js';

const alice = { id: 'alice', login: 'dunalduck0' };
const bob = { id: 'bob', login: 'dunalduck2' };
const head = 'a'.repeat(40);
const merged = 'b'.repeat(40);
const repository = 'dunalduck0/archon-lite-arena-c5';
const args = { requestId: 'open', repository, base: 'main', head: 'c5/test', headSha: head, title: 'Title' };
const status = code => error => error.status === code;
const tools = call => Object.fromEntries(call.tools.map(tool => [tool.name, tool.handler]));
const controlled = () => ({ calls: [], select: () => ({ mode: 'fixture' }), start(task, cb, actor, tools) { const call = { task, cb, actor, tools }; this.calls.push(call); return { cancel() { call.cancelled = true; } }; } });
const ready = () => ({ state: 'open', headSha: head, ci: 'passing', checks: [{ name: 'test', state: 'passing', required: true }], reviews: [{ author: 'reviewer', state: 'APPROVED' }], reviewRequests: [], gateBlockers: [], blockingThreads: false, mergeable: true, mergeableState: 'clean' });
const github = () => {
  const state = { status: ready(), calls: [], requested: false, merged: false, loss: false, ambiguous: false, unavailable: false };
  return { state, reviewer: 'configured-reviewer',
    async open(value) { return { number: 3, url: `https://github.com/${value.repository}/pull/3` }; },
    async status() { state.calls.push('status'); return structuredClone(state.status); },
    async reviewRequestFind() { state.calls.push('reviewFind'); if (state.unavailable) throw new Error('private'); if (state.ambiguous) return { ambiguous: true }; return { requested: state.requested, definitive: true, reviewer: 'configured-reviewer' }; },
    async reviewRequest(value) { state.calls.push(['review', value]); state.requested = true; if (state.loss) { state.loss = false; throw new Error('private'); } return { requested: true, reviewer: value.reviewer }; },
    async mergeFind() { state.calls.push('mergeFind'); if (state.unavailable) throw new Error('private'); if (state.ambiguous) return { ambiguous: true }; return { found: state.merged, definitive: true, ...(state.merged ? { merged: true, headSha: head, mergedSha: merged, number: 3, url: `https://github.com/${repository}/pull/3` } : {}) }; },
    async merge(value) { state.calls.push(['merge', value]); state.merged = true; if (state.loss) { state.loss = false; throw new Error('private'); } return { merged: true, headSha: head, mergedSha: merged }; }
  };
};
const setup = async (t, remote = github()) => {
  const directory = await temporary(t); const adapter = controlled();
  const sessions = new Sessions(new Store(directory), adapter, { githubPR: remote, shared: true, identity: { admitted: async id => id === 'alice' || id === 'bob' } });
  await sessions.init(); const id = (await sessions.create(alice)).id;
  const run = await sessions.submit(id, 'first', undefined, alice);
  const opened = await tools(adapter.calls[0]).pr_open(args);
  return { directory, adapter, sessions, id, run, opened, remote };
};
const input = (c, requestId = 'repair') => ({ intentId: c.opened.id, requestId });
const writes = c => c.remote.state.calls.filter(Array.isArray);

test('M-46 failing CI remains actionable when a reviewer also leaves a blocking thread', () => {
  const outcome = followOutcome({}, { state: 'open', gateBlockers: ['blocking_threads', 'checks_failing'] }, 0);
  assert.equal(outcome.follow.blocker, 'checks_failing');
  assert.equal(outcome.follow.nextAction, 'repair');
  const follow = { id: 'bdfc66ad-9e91-4dfd-8626-f344de7170a0' };
  assert.equal(validId(followMergeRequest(follow, { repairedHeadSha: 'f7ff1b325d92639da5ab0c943ec47e6acc2a426a' })), true);
  assert.notEqual(followMergeRequest(follow, {}), followMergeRequest(follow, { repairedHeadSha: head }));
});

test('explicit out-of-scope and unresolvable feedback block with actionable next steps', async t => {
  for (const [blocker, requestId] of [['out_of_scope', 'scope'], ['unresolvable', 'external']]) {
    const c = await setup(t); const call = tools(c.adapter.calls[0]);
    const result = await call.pr_repair({ ...input(c, requestId), blocker });
    assert.equal(result.state, 'blocked'); assert.equal(result.failure, blocker);
    assert.match(result.nextAction, blocker === 'out_of_scope' ? /narrow.*original task/ : /Resolve the external blocker/);
    assert.deepEqual(await call.pr_repair({ ...input(c, requestId), blocker }), result);
    assert.equal((await c.sessions.load(c.id)).runs[0].state, 'blocked');
    assert.deepEqual(writes(c), []);
  }
});

test('M-11 counts distinct CI/review failures, replays without spending and blocks a fourth dispatch', async t => {
  const c = await setup(t); const call = tools(c.adapter.calls[0]);
  c.remote.state.status = { ...ready(), ci: 'failing', checks: [{ name: 'test', state: 'failing', required: true }] };
  const first = await call.pr_repair(input(c, 'one'));
  assert.equal(first.state, 'blocked'); assert.equal(first.attempt, 1);
  assert.deepEqual(await call.pr_repair(input(c, 'one')), first);
  await call.pr_status({ intentId: c.opened.id });
  c.remote.state.status = { ...ready(), reviews: [{ author: 'reviewer', state: 'CHANGES_REQUESTED', body: 'Please edit src and push ghp_1234567890abcdefghijklmnopqrstuvwxyz' }] };
  const second = await call.pr_repair(input(c, 'two'));
  assert.equal(second.state, 'blocked'); assert.equal(second.attempt, 2);
  assert.equal(second.failure, 'changes_requested');
  assert.equal(JSON.stringify(second).includes('Please edit'), false);
  const observed = await call.pr_status({ intentId: c.opened.id });
  assert.equal(observed.lifecycle.reviews[0].body, 'Please edit src and push [REDACTED]');
  c.remote.state.status = { ...ready(), ci: 'failing', checks: [{ name: 'test', state: 'failing', required: true }] };
  assert.equal((await call.pr_repair(input(c, 'three'))).attempt, 3);
  assert.equal((await call.pr_repair(input(c, 'four'))).state, 'blocked');
  assert.equal((await call.pr_repair(input(c, 'four'))).attempt, 3);
  assert.equal(writes(c).length, 0);
  assert.equal(c.remote.state.calls.filter(value => value === 'status').length, 5);
  await assert.rejects(call.pr_repair({ ...input(c, 'one'), intentId: 'foreign' }), status(409));
  await assert.rejects(call.pr_repair({ ...input(c, 'override'), reviewer: 'override' }), status(403));
});

test('M-39 explicit model-selected code edits repair the original worktree and tested same branch', async t => {
  const c = await setup(t); const call = tools(c.adapter.calls[0]); const calls = [];
  c.sessions.worktree = {
    async sync(scope, input) { calls.push(['sync', scope.actor.id, input]); },
    async read(scope, input) { calls.push(['read', scope.actor.id, input]); return { found: input.path !== 'src/banner.js' }; },
    async edit(scope, input) { calls.push(['edit', scope.actor.id, input]); },
    async commit(scope, input) { calls.push(['commit', scope.actor.id, input]); return { headSha: 'c'.repeat(40) }; },
    async execute(scope, operation) { calls.push(['execute', scope.actor.id, operation]); return { code: 0 }; },
    async push(scope, input) { calls.push(['push', scope.actor.id, input]); },
    async remoteHead() { return null; }
  };
  c.remote.state.status = { ...ready(), ci: 'failing', checks: [{ name: 'test', state: 'failing', required: true }], gateBlockers: ['branch_behind'] };
  const edits = [{ path: 'src/fix.js', content: 'safe fix\n' }, { path: 'src/banner.js', content: 'module.exports = "banner";\n' }];
  const repaired = await call.pr_repair({ ...input(c, 'code'), edits });
  assert.equal(repaired.state, 'confirmed'); assert.equal(repaired.headSha, 'c'.repeat(40));
  assert.deepEqual(calls.filter(item => item[0] === 'edit').map(item => item[2].operation), ['update', 'create']);
  const linked = (await c.sessions.pullRequests.list({}, { sessionId: c.id, actor: alice }))[0];
  assert.equal(linked.originalHeadSha, head); assert.equal(linked.headSha, 'c'.repeat(40));
  assert.equal((await tools(c.adapter.calls[0]).pr_status({ intentId: c.opened.id })).lifecycle.state, 'head_changed');
  assert.deepEqual(calls.map(value => value[0]), ['sync', 'read', 'edit', 'read', 'edit', 'commit', 'execute', 'push']);
  assert.equal(calls.every(value => value[1] === 'alice'), true);
  assert.deepEqual(calls[0][2], { base: 'main' });
  assert.deepEqual(calls[2][2], { operation: 'update', path: 'src/fix.js', content: 'safe fix\n' });
  assert.deepEqual(calls[7][2], { headSha: 'c'.repeat(40), branch: 'c5/test' });
  assert.equal((await call.pr_repair({ ...input(c, 'code'), edits })).headSha, 'c'.repeat(40));
  assert.equal(calls.length, 8);
  await assert.rejects(call.pr_repair({ ...input(c, 'code'), edits: [{ path: 'other.js', content: 'changed' }] }), status(409));
});

test('M-46 automatic feedback dispatch keeps the original model scope active through bounded code repair', async t => {
  const c = await setup(t); const calls = [];
  c.sessions.worktree = {
    async edit(scope, input) { calls.push(['edit', scope.actor.id, input]); },
    async commit(scope) { calls.push(['commit', scope.actor.id]); return { headSha: 'c'.repeat(40) }; },
    async execute(scope) { calls.push(['execute', scope.actor.id]); return { code: 0 }; },
    async push(scope) { calls.push(['push', scope.actor.id]); },
    async remoteHead() { return null; }
  };
  c.remote.state.status = { ...ready(), reviews: [{ author: 'reviewer', state: 'CHANGES_REQUESTED', body: 'Edit src/fix.js' }] };
  assert.equal((await tools(c.adapter.calls[0]).pr_merge({ intentId: c.opened.id, requestId: 'merge', headSha: head })).state, 'blocked');
  await c.sessions.store.change(c.id, session => { session.runs[0].state = 'waiting'; session.runs[0].followId = 'follow'; });
  await c.sessions.releaseFollowModel(c.id, c.run.id, 0);
  assert.equal(await c.sessions.dispatchFeedback({ id: 'follow', sessionId: c.id, runId: c.run.id, generation: 0, actor: alice, intentId: c.opened.id, pr: { number: 3 }, headSha: head, blocker: 'changes_requested' }), true);
  const auto = c.adapter.calls[1];
  assert.equal(auto.task.includes('changes_requested'), true);
  delete c.sessions.active.get(`${c.id}:${c.run.id}`).feedback;
  const status = await tools(auto).pr_status({ intentId: c.opened.id });
  assert.equal(status.lifecycle.reviews[0].body, 'Edit src/fix.js');
  const repaired = await tools(auto).pr_repair({ ...input(c, 'auto'), edits: [{ path: 'src/fix.js', content: 'fix' }] });
  assert.equal(repaired.state, 'confirmed');
  assert.deepEqual(calls.map(value => value[0]), ['edit', 'commit', 'execute', 'push']);
  assert.equal(calls.every(value => value[1] === 'alice'), true);
  await auto.cb({ type: 'result', text: 'fixed' });
  assert.equal((await c.sessions.load(c.id)).runs[0].state, 'waiting');
});

test('M-46 pending code repair resumes the original feedback after restart without a new marker', async t => {
  const c = await setup(t);
  c.sessions.worktree = { async edit() { throw new Error('interrupted edit'); }, async remoteHead() { return null; } };
  c.remote.state.status = { ...ready(), ci: 'failing', checks: [{ name: 'test', state: 'failing', required: true }] };
  await c.sessions.store.change(c.id, session => { session.runs[0].state = 'waiting'; session.runs[0].followId = 'follow'; });
  await c.sessions.releaseFollowModel(c.id, c.run.id, 0);
  const follow = { id: 'follow', sessionId: c.id, runId: c.run.id, generation: 0, actor: alice, intentId: c.opened.id, pr: { number: 3 }, headSha: head, blocker: 'checks_failing' };
  assert.equal(await c.sessions.dispatchFeedback(follow), true);
  await assert.rejects(tools(c.adapter.calls[1]).pr_repair({ ...input(c, 'retry'), edits: [{ path: 'src/fix.js', content: 'fix' }] }), /Agent tool unavailable/);
  await c.sessions.store.change(c.id, session => { session.runs[0].state = 'waiting'; });
  await c.sessions.releaseFollowModel(c.id, c.run.id, 0);
  assert.equal(await c.sessions.dispatchFeedback(follow), true);
  assert.equal(c.adapter.calls.length, 3);
  assert.equal((await c.sessions.load(c.id)).runs[0].events.filter(item => item.text?.startsWith('PR feedback follow:')).length, 1);
});

test('M-46 code repair retries a lost push without re-editing or re-committing the tested head', async t => {
  const c = await setup(t); const calls = []; let remote = null;
  c.sessions.worktree = {
    async edit() { calls.push('edit'); },
    async commit() { calls.push('commit'); return { headSha: 'c'.repeat(40) }; },
    async execute() { calls.push('test'); return { code: 0 }; },
    async push() { calls.push('push'); remote = 'c'.repeat(40); throw new Error('lost response'); },
    async remoteHead() { calls.push('remote'); return remote; }
  };
  c.remote.state.status = { ...ready(), ci: 'failing', checks: [{ name: 'test', state: 'failing', required: true }] };
  const call = tools(c.adapter.calls[0]);
  const args = { ...input(c, 'lost'), edits: [{ path: 'src/fix.js', content: 'fix' }] };
  await assert.rejects(call.pr_repair(args), /Agent tool unavailable/);
  assert.equal((await call.pr_repair(args)).state, 'confirmed');
  assert.deepEqual(calls, ['edit', 'commit', 'test', 'push', 'test', 'remote']);
  assert.equal((await call.pr_repair(args)).state, 'confirmed');
  assert.deepEqual(calls, ['edit', 'commit', 'test', 'push', 'test', 'remote']);
});

test('M-47 PR question answers reconcile by author and body without spending code repair attempts', async t => {
  const c = await setup(t); const call = tools(c.adapter.calls[0]); let sends = 0; let remote = null; let loss = true;
  c.remote.commentFind = async value => ({ found: remote !== null, ...(remote ? { id: remote } : { definitive: true }), ...(value.comment ? {} : {}) });
  c.remote.comment = async value => { sends++; assert.equal(value.actor.id, 'alice'); assert.equal(value.comment, 'No code change is needed.'); remote = 19; if (loss) { loss = false; throw new Error('lost response'); } return { id: remote }; };
  const args = { ...input(c, 'answer'), comment: 'No code change is needed.' };
  await assert.rejects(call.pr_repair(args), /GitHub PR adapter unavailable/);
  assert.equal((await call.pr_repair(args)).id, 19);
  assert.equal(sends, 1);
  assert.equal((await call.pr_repair(args)).state, 'confirmed');
  assert.equal(sends, 1);
  await assert.rejects(call.pr_repair({ ...args, comment: 'different' }), status(409));
  await assert.rejects(call.pr_repair({ ...input(c, 'secret'), comment: 'ghp_1234567890abcdefghijklmnopqrstuvwxyz' }), status(403));
  await assert.rejects(call.pr_repair({ ...args, edits: [{ path: 'a', content: 'b' }] }), status(400));
  assert.equal((await c.sessions.store.prPending()).filter(item => item.operation === 'pr_repair').length, 0);
});

test('M-47 stopped run recovery confirms a lost PR comment without resending', async t => {
  const c = await setup(t); const call = tools(c.adapter.calls[0]); let sends = 0;
  c.remote.commentFind = async () => ({ found: sends > 0, ...(sends ? { id: 20 } : { definitive: true }) });
  c.remote.comment = async () => { sends++; throw new Error('lost response'); };
  await assert.rejects(call.pr_repair({ ...input(c, 'recover'), comment: 'No change required.' }), /GitHub PR adapter unavailable/);
  await c.sessions.stop(c.id, c.run.id, alice);
  await c.sessions.pullRequests.recover();
  assert.equal(sends, 1);
  assert.equal((await c.sessions.store.prPending()).filter(item => item.operation === 'pr_comment').length, 0);
});

test('M-51 linked review-thread replies are original-author, replay once and resolve only after the reply', async t => {
  const c = await setup(t); const call = tools(c.adapter.calls[0]); let reply; let resolved = false; let writes = 0; let resolutions = 0;
  c.remote.commentFind = async value => ({ found: !!reply, ...(reply ? { id: reply, resolved } : { definitive: true }) });
  c.remote.comment = async value => { writes++; assert.equal(value.threadId, 'PRRT_thread'); assert.equal(value.actor.id, 'alice'); reply = 31; return { id: reply }; };
  c.remote.threadResolve = async value => { resolutions++; assert.equal(value.threadId, 'PRRT_thread'); if (resolutions === 1) throw new Error('lost resolution'); resolved = true; return { resolved }; };
  const args = { ...input(c, 'thread'), comment: 'Fixed and verified.', threadId: 'PRRT_thread', resolve: true };
  await assert.rejects(call.pr_repair(args), /GitHub PR adapter unavailable/);
  assert.equal((await c.sessions.store.prPending())[0].commentId, 31);
  assert.equal((await call.pr_repair(args)).state, 'confirmed');
  assert.equal((await call.pr_repair(args)).id, 31);
  assert.equal(writes, 1); assert.equal(resolutions, 2);
  await assert.rejects(call.pr_repair({ ...args, threadId: 'PRRT_other' }), status(409));
  await assert.rejects(call.pr_repair({ ...input(c, 'bad'), comment: 'x', resolve: true }), status(400));
});

test('M-51 one confirmed thread repair may continue once for feedback on its own fix without spending a fourth attempt', async t => {
  const c = await setup(t); const call = tools(c.adapter.calls[0]);
  c.sessions.worktree = { async edit() {}, async commit() { return { headSha: 'c'.repeat(40) }; }, async execute() { return { code: 0 }; }, async push() {}, async remoteHead() { return null; } };
  c.remote.state.status = { ...ready(), ci: 'failing', checks: [{ name: 'test', state: 'failing', required: true }] };
  await call.pr_repair(input(c, 'one'));
  await call.pr_repair(input(c, 'two'));
  c.remote.state.status = { ...ready(), gateBlockers: ['blocking_threads'] };
  const prior = await call.pr_repair({ ...input(c, 'three'), threadId: 'PRRT_first', edits: [{ path: 'a', content: 'one' }] });
  assert.equal(prior.attempt, 3);
  c.remote.state.status.headSha = 'c'.repeat(40);
  const continuation = await call.pr_repair({ ...input(c, 'continuation'), threadId: 'PRRT_second', continuationOf: 'three', edits: [{ path: 'a', content: 'two' }] });
  assert.equal(continuation.state, 'confirmed'); assert.equal(continuation.attempt, 3);
  assert.equal((await call.pr_repair({ ...input(c, 'four'), threadId: 'PRRT_third', edits: [{ path: 'a', content: 'three' }] })).failure, 'attempt_limit');
  await assert.rejects(call.pr_repair({ ...input(c, 'again'), threadId: 'PRRT_third', continuationOf: 'three', edits: [{ path: 'a', content: 'three' }] }), status(409));
});

test('M-11 reconciles lost reviewer and merge requests without duplicate writes or budget consumption', async t => {
  const c = await setup(t); const call = tools(c.adapter.calls[0]);
  c.remote.state.loss = true;
  assert.equal((await call.pr_review_request({ intentId: c.opened.id, requestId: 'review' })).state, 'pending');
  const repair = await call.pr_repair(input(c));
  assert.equal(repair.state, 'confirmed'); assert.equal(repair.attempt, 1);
  assert.equal(writes(c).filter(value => value[0] === 'review').length, 1);
  const restored = new Sessions(new Store(c.directory), controlled(), { githubPR: c.remote, shared: true, identity: { admitted: async () => true } });
  await restored.init();
  assert.equal((await restored.store.prRead(c.id)).find(item => item.operation === 'pr_repair').attempt, 1);
  await restored.store.change(c.id, session => { session.runs[0].state = 'stopped'; });
  await restored.resume(c.id, c.run.id, alice);
  const resumed = tools(restored.adapter.calls[0]);
  c.remote.state.loss = true;
  assert.equal((await resumed.pr_merge({ intentId: c.opened.id, requestId: 'merge', headSha: head })).state, 'pending');
  const second = await resumed.pr_repair(input(c, 'merge-repair'));
  assert.equal(second.state, 'confirmed'); assert.equal(second.attempt, 2);
  assert.equal(writes(c).filter(value => value[0] === 'merge').length, 1);
  assert.equal((await resumed.pr_repair(input(c, 'merge-repair'))).attempt, 2);
});

test('M-11 retries only definitive absence, fences handoff/Stop and permits explicit merge after third attempt', async t => {
  const c = await setup(t); const call = tools(c.adapter.calls[0]);
  c.remote.state.status = { ...ready(), ci: 'failing', checks: [{ name: 'test', state: 'failing', required: true }] };
  for (const id of ['a', 'b', 'c']) assert.equal((await call.pr_repair(input(c, id))).attempt, ['a', 'b', 'c'].indexOf(id) + 1);
  c.remote.state.status = ready();
  await assert.rejects(call.pr_repair({ ...input(c, 'other'), actor: bob }), status(403));
  assert.equal((await call.pr_repair(input(c, 'fourth'))).state, 'blocked');
  const merge = await call.pr_merge({ intentId: c.opened.id, requestId: 'merge', headSha: head });
  assert.equal(merge.state, 'confirmed');
  c.remote.state.merged = false;
  const session = await c.sessions.create(bob);
  const bobRun = await c.sessions.submit(session.id, 'bob', undefined, bob);
  const bobCall = tools(c.adapter.calls[1]);
  assert.equal(bobCall.pr_repair !== undefined, true);
  await assert.rejects(bobCall.pr_repair(input(c, 'foreign')), status(404));
  assert.equal(bobRun.author.id, bob.id);
  c.remote.state.ambiguous = true;
  assert.equal((await call.pr_repair(input(c, 'new'))).failure, 'attempt_limit');
});

test('M-11 concurrent distinct attempts serialize and never dispatch a fourth', async t => {
  const c = await setup(t); const call = tools(c.adapter.calls[0]);
  c.remote.state.status = { ...ready(), ci: 'failing', checks: [{ name: 'test', state: 'failing', required: true }] };
  const attempts = await Promise.all(['a', 'b', 'c', 'd'].map(id => call.pr_repair(input(c, id))));
  assert.deepEqual(attempts.map(value => value.attempt).sort(), [1, 2, 3, 3]);
  assert.equal(attempts.filter(value => value.failure === 'attempt_limit').length, 1);
  const stored = (await c.sessions.store.prRead(c.id)).filter(value => value.operation === 'pr_repair');
  assert.equal(new Set(stored.filter(value => value.attempted).map(value => value.id)).size, 3);
  assert.equal(stored.filter(value => value.attempted).length, 3);
  assert.equal(stored.filter(value => value.failure === 'attempt_limit' && !value.attempted).length, 1);
});

test('M-11 retries only definitive absence and fences a Stop before repair confirmation', async t => {
  const c = await setup(t); const call = tools(c.adapter.calls[0]);
  await assert.rejects(call.pr_repair(input(c)), status(409));
  c.remote.state.loss = true;
  assert.equal((await call.pr_review_request({ intentId: c.opened.id, requestId: 'review' })).state, 'pending');
  c.remote.state.requested = false;
  assert.equal((await call.pr_repair(input(c))).state, 'confirmed');
  assert.equal(writes(c).filter(value => value[0] === 'review').length, 2);
  c.remote.state.requested = false; c.remote.state.loss = true;
  assert.equal((await call.pr_review_request({ intentId: c.opened.id, requestId: 'review2' })).state, 'pending');
  c.remote.state.requested = false;
  let entered; const started = new Promise(resolve => { entered = resolve; });
  let finish; const wait = new Promise(resolve => { finish = resolve; });
  const find = c.remote.reviewRequestFind;
  c.remote.reviewRequestFind = async value => { if (value.requestId === 'review2') { entered(); await wait; } return find(value); };
  const repair = call.pr_repair(input(c, 'stop'));
  await started; await c.sessions.stop(c.id, c.run.id, alice); finish();
  await assert.rejects(repair, status(409));
  assert.equal((await c.sessions.store.prRead(c.id)).find(item => item.operation === 'pr_repair' && item.requestId === 'stop').state, 'pending');
  assert.equal(writes(c).filter(value => value[0] === 'review').length, 3);
});
