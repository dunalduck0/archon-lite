import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { createStore } from '../src/store/index.js';
import { Sessions } from '../src/sessions/index.js';
import { GitHubOAuth, Identity } from '../src/identity/index.js';
import { StandInOAuth, syntheticRoster } from './standins.js';
import { listen } from '../src/web/index.js';
import { Memory } from '../src/memory/index.js';
import { Artifacts } from '../src/artifacts/index.js';
import { PullRequests } from '../src/pull-requests/index.js';
import { createPRSimulator } from './pr-simulator.js';
import { createAdapter } from '../src/agent/index.js';

export async function questionIntegration(url) {
  const first = createStore({ backend: 'postgres', url }); const second = createStore({ backend: 'postgres', url });
  const sql = new pg.Client({ connectionString: url });
  const alice = { id: `q-alice-${randomUUID()}`, login: 'Question Alice' };
  const bob = { id: `q-bob-${randomUUID()}`, login: 'Question Bob' };
  const identity = new Identity(first, { credentials: {} });
  const calls = [];
  const adapter = { select: () => ({ mode: 'fixture' }), start(task, callback, actor, tools) { calls.push({ task, tools }); return { cancel() {} }; } };
  const a = new Sessions(first, adapter, { shared: true, identity });
  const b = new Sessions(second, adapter, { shared: true, identity });
  try {
    await first.init(); await second.init(); await sql.connect(); await first.admit(alice); await first.admit(bob);
    const id = (await a.create(alice)).id; const cursor = (await a.load(id)).cursor;
    const run = await a.submit(id, 'SQL question', 'q-run', alice);
    const tool = calls[0].tools.find(item => item.name === 'session_question').handler;
    const question = await tool({ requestId: 'q', text: 'Confirm? ghp_1234567890abcdefghijklmnopqrstuvwxyz' });
    assert.equal(question.text, 'Confirm? [REDACTED]');
    assert.equal((await sql.query('SELECT state,blocker,questions FROM c5_runs WHERE id=$1', [run.id])).rows[0].blocker, 'author_answer');
    const deltas = await b.replay(id, cursor, 100, bob);
    assert.equal(deltas.deltas.at(-1).run.question.text, 'Confirm? [REDACTED]');
    await b.claim(id, bob); const queued = await b.submit(id, 'Bob queued', 'q-bob', bob);
    assert.equal(queued.state, 'active');
    await assert.rejects(b.answer(id, run.id, 'a', 'yes', bob), error => error.status === 403);
    const [one, two] = await Promise.all([a.answer(id, run.id, 'a', 'yes', alice), b.answer(id, run.id, 'a', 'yes', alice)]);
    assert.equal(one.question.answer.text, 'yes'); assert.equal(two.question.answer.text, 'yes');
    assert.equal((await b.load(id)).runs[0].state, 'queued');
    await b.stop(id, queued.id, bob);
    assert.equal(calls.at(-1).task, 'Author answer to "Confirm? [REDACTED]": yes');
    const next = calls.at(-1).tools.find(item => item.name === 'session_question').handler;
    await next({ requestId: 'next', text: 'Still here?' });
    await second.recover();
    assert.equal((await b.load(id)).runs[0].state, 'waiting');
    await b.stop(id, run.id, alice);
    await assert.rejects(b.answer(id, run.id, 'stale', 'no', alice), error => error.status === 409);
    assert.equal((await b.resume(id, run.id, alice)).state, 'waiting');
    assert.equal((await b.answer(id, run.id, 'new', 'yes', alice)).generation, 1);
    const fresh = (await b.load(id)).cursor;
    assert.deepEqual((await a.replay(id, fresh, 100, bob)).deltas, []);
    await assert.rejects(a.replay(id, `v1:${id}:999999`, 100, bob), error => error.status === 404 && error.reload);
    const oldCursor = (await b.load(id)).cursor;
    await first.change(id, session => {
      const notes = session.notes || (session.notes = []);
      for (let index = 0; index < 205; index++) notes.push({ id: randomUUID(), runId: run.id, operation: 'append_note', requestId: `compact-${index}`, author: alice, text: `text-${index}`, contentHash: createHash('sha256').update(`text-${index}`).digest('hex'), createdAt: new Date().toISOString() });
    });
    await assert.rejects(a.replay(id, oldCursor, 100, bob), error => error.status === 404 && error.reload);
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_session_replay WHERE session_id=$1', [id])).rows[0].count, 200);
    const ordinary = (await a.create(alice)).id; await a.submit(ordinary, 'ordinary', undefined, alice);
    const ordinaryWait = (await a.create(alice)).id; const ordinaryRun = await a.submit(ordinaryWait, 'ordinary wait', undefined, alice);
    await first.change(ordinaryWait, session => { session.runs[0].state = 'waiting'; });
    await second.recover();
    assert.equal((await b.load(ordinary)).runs[0].state, 'interrupted');
    assert.equal((await b.load(ordinaryWait)).runs[0].state, 'interrupted');
    assert.equal((await b.load(ordinaryWait)).runs[0].id, ordinaryRun.id);
  } finally {
    await sql.query('DELETE FROM c5_session_replay WHERE session_id IN (SELECT id FROM c5_sessions WHERE creator_id=$1)', [alice.id]);
    await sql.query('DELETE FROM c5_sessions WHERE creator_id=$1', [alice.id]);
    await first.revoke(alice.id); await first.revoke(bob.id); await sql.end(); await first.close(); await second.close();
  }
  await sdkResumeIntegration(url);
}

async function sdkResumeIntegration(url) {
  const first = createStore({ backend: 'postgres', url }); const second = createStore({ backend: 'postgres', url });
  const sql = new pg.Client({ connectionString: url });
  const alice = { id: `resume-alice-${randomUUID()}`, login: 'Resume Alice' };
  const bob = { id: `resume-bob-${randomUUID()}`, login: 'Resume Bob' };
  const credentials = { [alice.id]: 'synthetic-alice', [bob.id]: 'synthetic-bob' };
  const identityA = new Identity(first, { credentials }); const identityB = new Identity(second, { credentials });
  const calls = [];
  const sdk = (config, actor) => ({
    async start() {}, async getAuthStatus() { return { isAuthenticated: true }; }, async stop() {},
    async createSession(config) { return session({ type: 'create', actor, config, prompts: [] }, `sdk-${calls.length + 1}`); },
    async resumeSession(id, config) { return session({ type: 'resume', actor, config, prompts: [], id }, id); }
  });
  const session = (call, id) => {
    calls.push(call);
    return { sessionId: id, on() {}, async sendAndWait(value) { call.prompts.push(value.prompt); return new Promise(() => {}); }, async abort() {}, async disconnect() {} };
  };
  const a = new Sessions(first, createAdapter({ mode: 'sdk', shared: true, identity: identityA, sdk }), { shared: true, identity: identityA });
  const b = new Sessions(second, createAdapter({ mode: 'sdk', shared: true, identity: identityB, sdk }), { shared: true, identity: identityB });
  const wait = async check => { for (let index = 0; index < 100; index++) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 25)); } throw new Error('SDK resume SQL dispatch timed out.'); };
  const prompt = index => wait(() => calls[index]?.prompts.length ? calls[index] : undefined);
  const scope = (id, run, actor = alice) => ({ sessionId: id, runId: run, actor, shared: true, active: () => true, checkAdmission: true });
  const ids = [];
  let closedA = false;
  try {
    await first.init(); await second.init(); await sql.connect(); await first.admit(alice); await first.admit(bob);
    const id = (await a.create(alice)).id; ids.push(id);
    const run = await a.submit(id, 'SQL resume', 'resume', alice); await prompt(0);
    await first.sdkFileRegister(scope(id, run.id), 'older');
    await first.sdkFileRegister(scope(id, run.id), 'latest');
    const question = calls[0].config.tools.find(item => item.name === 'session_question').handler;
    await question({ requestId: 'question', text: 'Ready?' });
    await a.close(); closedA = true; await b.init();
    assert.equal((await sql.query('SELECT state,blocker FROM c5_runs WHERE id=$1', [run.id])).rows[0].state, 'waiting');
    await b.claim(id, bob);
    const unrelated = await b.submit(id, 'Bob turn', 'bob', bob); await prompt(1);
    assert.equal(calls[1].actor, bob.id);
    const [one, two] = await Promise.all([b.answer(id, run.id, 'answer', 'yes', alice), b.answer(id, run.id, 'answer', 'yes', alice)]);
    assert.equal(one.question.answer.requestId, two.question.answer.requestId);
    assert.equal((await b.load(id)).runs[0].state, 'queued');
    await b.stop(id, unrelated.id, bob); await prompt(2);
    assert.equal(calls[2].type, 'resume'); assert.equal(calls[2].id, 'latest'); assert.equal(calls[2].actor, alice.id);
    assert.deepEqual(calls[2].prompts, ['Author answer to "Ready?": yes']);
    assert.equal(calls[2].config.tools.generation, 0);
    assert.equal(calls.length, 3);
    assert.deepEqual((await sql.query('SELECT sdk_session_id,run_id,actor_id FROM c5_sdk_files WHERE session_id=$1 ORDER BY ordinal', [id])).rows.map(row => [row.sdk_session_id, row.run_id, row.actor_id]), [['sdk-1', run.id, alice.id], ['older', run.id, alice.id], ['latest', run.id, alice.id], ['sdk-2', unrelated.id, bob.id]]);
    assert.equal((await sql.query('SELECT questions FROM c5_runs WHERE id=$1', [run.id])).rows[0].questions[0].delivered, true);
    await b.answer(id, run.id, 'answer', 'yes', alice);
    assert.equal(calls.length, 3);
    await b.stop(id, run.id, alice);
    await b.resume(id, run.id, alice); await prompt(3);
    assert.equal(calls[3].type, 'resume'); assert.equal(calls[3].id, 'latest');
    assert.deepEqual(calls[3].prompts, ['SQL resume']);
    assert.equal(calls[3].config.tools.generation, 1);
  } finally {
    if (!closedA) await a.close();
    await b.close();
    if (ids.length) await sql.query('DELETE FROM c5_sessions WHERE id=ANY($1)', [ids]);
    await sql.query('DELETE FROM c5_identity_roster WHERE id=ANY($1)', [[alice.id, bob.id]]);
    await sql.end();
  }
}

export async function pullRequestsIntegration(url) {
  const first = createStore({ backend: 'postgres', url });
  const second = createStore({ backend: 'postgres', url });
  const sql = new pg.Client({ connectionString: url });
  const alice = { id: `pr-alice-${randomUUID()}`, login: 'PR Alice' };
  const bob = { id: `pr-bob-${randomUUID()}`, login: 'PR Bob' };
  const identityA = new Identity(first, { credentials: { [alice.id]: 'fixture', [bob.id]: 'fixture' } });
  const identityB = new Identity(second, { credentials: { [alice.id]: 'fixture', [bob.id]: 'fixture' } });
  const adapter = { select: () => ({ mode: 'fixture' }), start() { return { cancel() {} }; } };
  const github = createPRSimulator();
  const a = new Sessions(first, adapter, { shared: true, identity: identityA, githubPR: github });
  const b = new Sessions(second, adapter, { shared: true, identity: identityB, githubPR: github });
  let server; const browserTokens = []; const tokens = new Map();
  try {
    await first.init(); await second.init(); await sql.connect(); await first.admit(alice); await first.admit(bob);
    const id = (await a.create(alice)).id;
    const run = await a.submit(id, 'PR SQL', 'pr-sql', alice);
    const scope = { sessionId: id, runId: run.id, generation: 0, actor: alice, shared: true, checkAdmission: true };
    const args = { requestId: 'r', repository: `owner/repo-${randomUUID()}`, base: 'main', head: `c5/test-${randomUUID()}`, headSha: 'a'.repeat(40), title: `PR SQL ${id}` };
    github.state.loss = true;
    const pending = await a.pullRequests.open(args, scope);
    assert.equal(pending.state, 'pending');
    assert.equal((await sql.query('SELECT state FROM c5_pull_requests WHERE id=$1', [pending.id])).rows[0].state, 'pending');
    const [one, two] = await Promise.all([a.pullRequests.open(args, scope), b.pullRequests.open(args, scope)]);
    assert.equal(one.id, pending.id); assert.equal(two.id, pending.id); assert.equal(two.state, 'linked');
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_pull_requests WHERE id=$1', [pending.id])).rows[0].count, 1);
    const reader = await b.artifactReader(id, bob);
    assert.equal((await new PullRequests(second, github).list({}, reader))[0].pr.number, 1);
    github.state.ci = 'passing';
    await a.claim(id, bob);
    const bobRun = await b.submit(id, 'PR reader', 'pr-reader', bob);
    assert.equal(bobRun.state, 'queued');
    await a.stop(id, run.id, alice);
    const bobActive = (await b.store.raw(id, true)).runs.find(item => item.id === bobRun.id);
    assert.equal(bobActive.state, 'active');
    const bobScope = { ...await b.artifactReader(id, bob), runId: bobRun.id, generation: 0, shared: true, checkAdmission: true };
    const refreshed = await b.pullRequests.status({ intentId: pending.id }, bobScope);
    assert.equal(refreshed.lifecycle.ci, 'passing');
    assert.equal(refreshed.lifecycle.state, 'open');
    assert.equal(github.state.calls.find(item => item.operation === 'status').actor.id, alice.id);
    assert.equal((await sql.query('SELECT data FROM c5_pull_requests WHERE id=$1', [pending.id])).rows[0].data.lifecycle.state, 'open');
    github.state.headSha = 'b'.repeat(40);
    const changed = await b.pullRequests.status({ intentId: pending.id }, bobScope);
    assert.equal(changed.lifecycle.state, 'head_changed');
    assert.equal(changed.ci, 'unknown');
    const reopened = createStore({ backend: 'postgres', url });
    try {
      await reopened.init();
      assert.equal((await new PullRequests(reopened, github).list({}, await b.artifactReader(id, bob)))[0].lifecycle.state, 'head_changed');
    } finally { await reopened.close(); }
    assert.equal(github.state.calls.filter(item => item.operation === 'open').length, 1);
    await assert.rejects(b.pullRequests.open({ ...args, title: 'changed' }, scope), error => error.status === 409);
    await assert.rejects(a.pullRequests.open({ ...args, requestId: 'other' }, { ...scope, actor: bob }), error => error.status === 409);
    await assert.rejects(a.pullRequests.list({}, { sessionId: id, actor: { id: 'not-admitted', login: 'Not admitted' }, checkAdmission: true }), error => error.status === 403);
    const reviewId = (await a.create(alice)).id;
    const reviewRun = await a.submit(reviewId, 'M-09 SQL review', 'm09-review', alice);
    const reviewScope = await a.prReviewScope(reviewId, reviewRun.id, 0, alice);
    github.reviewer = 'configured-reviewer';
    let requested = false; let posts = 0;
    github.reviewRequestFind = async value => { assert.equal(value.actor.id, alice.id); return { reviewer: github.reviewer, requested, definitive: true }; };
    github.reviewRequest = async value => { posts++; requested = true; assert.equal(value.reviewer, github.reviewer); return { reviewer: github.reviewer, requested: true }; };
    const linked = await a.pullRequests.open({ ...args, requestId: 'm09-open', head: `c5/review-${randomUUID()}` }, reviewScope);
    const review = { intentId: linked.id, requestId: 'm09-request' };
    const competing = await Promise.all([a.pullRequests.reviewRequest(review, reviewScope), b.pullRequests.reviewRequest(review, reviewScope)]);
    assert.equal(competing[0].id, competing[1].id);
    assert.equal(competing[0].state, 'confirmed'); assert.equal(posts, 1);
    assert.equal((await sql.query('SELECT state, data FROM c5_pull_requests WHERE id=$1', [competing[0].id])).rows[0].data.actor.id, alice.id);
    github.reviewRequest = async value => { posts++; requested = true; throw new Error('simulated lost reviewer response'); };
    requested = false;
    const lost = await a.pullRequests.reviewRequest({ ...review, requestId: 'm09-loss' }, reviewScope);
    assert.equal(lost.state, 'pending');
    const restored = new Sessions(second, adapter, { shared: true, identity: identityB, githubPR: github });
    await restored.init();
    assert.equal((await sql.query('SELECT state FROM c5_pull_requests WHERE id=$1', [lost.id])).rows[0].state, 'confirmed');
    assert.equal(posts, 2);
    assert.equal((await sql.query("SELECT state FROM c5_runs WHERE id=$1", [reviewRun.id])).rows[0].state, 'interrupted');
    const mergeId = (await a.create(alice)).id;
    const mergeRun = await a.submit(mergeId, 'M-10 SQL merge', 'm10-merge', alice);
    const mergeScope = await a.prReviewScope(mergeId, mergeRun.id, 0, alice);
    const mergeHead = `c5/merge-${randomUUID()}`;
    const mergeParent = await a.pullRequests.open({ ...args, requestId: 'm10-open', head: mergeHead }, mergeScope);
    github.status = async () => ({ state: 'open', headSha: args.headSha, ci: 'passing', checks: [{ name: 'test', state: 'passing', required: true }], reviews: [{ author: 'reviewer', state: 'APPROVED' }], reviewRequests: [], gateBlockers: [], blockingThreads: false, mergeable: true, mergeableState: 'clean' });
    let remoteMerged = false; let mergePosts = 0;
    github.mergeFind = async () => ({ found: remoteMerged, definitive: true, ...(remoteMerged ? { merged: true, headSha: args.headSha, mergedSha: 'c'.repeat(40), number: mergeParent.pr.number, url: mergeParent.pr.url } : {}) });
    github.merge = async () => { mergePosts++; remoteMerged = true; throw new Error('simulated lost merge response'); };
    const mergeInput = { intentId: mergeParent.id, requestId: 'm10-request', headSha: args.headSha };
    const mergePending = await a.pullRequests.merge(mergeInput, mergeScope);
    assert.equal(mergePending.state, 'pending');
    assert.equal((await sql.query('SELECT state FROM c5_pull_requests WHERE id=$1', [mergePending.id])).rows[0].state, 'pending');
    const mergeRestored = new Sessions(second, adapter, { shared: true, identity: identityB, githubPR: github });
    await mergeRestored.init();
    assert.equal((await sql.query('SELECT state,data FROM c5_pull_requests WHERE id=$1', [mergePending.id])).rows[0].state, 'confirmed');
    assert.equal((await sql.query('SELECT data FROM c5_pull_requests WHERE id=$1', [mergePending.id])).rows[0].data.mergedSha, 'c'.repeat(40));
    assert.equal(mergePosts, 1);
    const repairId = (await a.create(alice)).id;
    const repairRun = await a.submit(repairId, 'M-11 SQL repair', 'm11-repair', alice);
    const repairScope = await a.prReviewScope(repairId, repairRun.id, 0, alice);
    const repairParent = await a.pullRequests.open({ ...args, requestId: 'm11-open', head: `c5/repair-${randomUUID()}` }, repairScope);
    github.status = async () => ({ state: 'open', headSha: args.headSha, ci: 'failing', checks: [{ name: 'test', state: 'failing', required: true }], reviews: [], reviewRequests: [], gateBlockers: [] });
    const repairInput = id => ({ intentId: repairParent.id, requestId: id });
    const repairs = await Promise.all(['m11-one', 'm11-two', 'm11-three', 'm11-four'].map(id => b.pullRequests.repair(repairInput(id), repairScope)));
    assert.deepEqual(repairs.map(item => item.attempt).sort(), [1, 2, 3, 3]);
    const rows = (await sql.query("SELECT state,data FROM c5_pull_requests WHERE operation='pr_repair' AND session_id=$1", [repairId])).rows;
    assert.equal(rows.filter(item => item.data.attempted).length, 3);
    assert.equal(rows.filter(item => item.data.failure === 'attempt_limit').length, 1);
    assert.deepEqual(await a.pullRequests.repair(repairInput('m11-one'), repairScope), repairs[0]);
    assert.equal((await sql.query("SELECT count(*)::int AS count FROM c5_pull_requests WHERE operation='pr_repair' AND session_id=$1", [repairId])).rows[0].count, 4);
    const followCalls = [];
    const followAdapter = { select: () => ({ mode: 'fixture' }), start(task, cb, actor) { const call = { task, cb, actor }; followCalls.push(call); return { cancel() { call.cancelled = true; } }; } };
    const fa = new Sessions(first, followAdapter, { shared: true, identity: identityA, githubPR: github });
    const fb = new Sessions(second, followAdapter, { shared: true, identity: identityB, githubPR: github });
    const followId = (await fa.create(alice)).id;
    const followRun = await fa.submit(followId, 'M-16 SQL follow', 'm16-follow', alice);
    const followScope = await fa.prReviewScope(followId, followRun.id, 0, alice);
    const followParent = await fa.pullRequests.open({ ...args, requestId: 'm16-open', head: `c5/follow-${randomUUID()}` }, followScope);
    for (let index = 0; index < 2; index++) {
      const reopen = createStore({ backend: 'postgres', url });
      try { await reopen.init(); const reader = { sessionId: followId, actor: bob, checkAdmission: true }; assert.equal((await new PullRequests(reopen, github).list({}, reader))[0].state, 'linked'); assert.equal((await sql.query('SELECT state FROM c5_pull_requests WHERE id=$1', [followParent.id])).rows[0].state, 'linked'); }
      finally { await reopen.close(); }
    }
    const follow = { intentId: followParent.id, requestId: 'm16-enroll' };
    const competingFollow = await Promise.all([fa.prFollow(followId, followRun.id, 0, alice, follow), fb.pullRequests.follow(follow, { ...followScope, active: () => true })]);
    assert.deepEqual(competingFollow[0], competingFollow[1]);
    assert.equal(competingFollow[0].state, 'waiting');
    assert.equal((await sql.query('SELECT state,generation,data FROM c5_pr_follows WHERE id=$1', [competingFollow[0].id])).rows[0].generation, 0);
    assert.equal((await sql.query('SELECT state,follow_id FROM c5_runs WHERE id=$1', [followRun.id])).rows[0].follow_id, competingFollow[0].id);
    await assert.rejects(fa.prFollow(followId, followRun.id, 0, alice, { ...follow, requestId: 'm16-changed' }), error => error.status === 409);
    await fa.claim(followId, bob);
    const bobFollow = await fb.submit(followId, 'M-16 Bob', 'm16-bob', bob);
    assert.equal(bobFollow.state, 'active');
    await followCalls[0].cb({ type: 'result', text: 'stale' });
    assert.equal((await fa.load(followId)).runs[0].state, 'waiting');
    await fa.stop(followId, followRun.id, alice);
    assert.equal((await sql.query('SELECT state FROM c5_pr_follows WHERE id=$1', [competingFollow[0].id])).rows[0].state, 'cancelled');
    const restoredFollow = new Sessions(second, followAdapter, { shared: true, identity: identityB, githubPR: github });
    await restoredFollow.init();
    assert.equal((await fa.load(followId)).runs[0].state, 'stopped');
    await assert.rejects(restoredFollow.resume(followId, followRun.id, bob), error => error.status === 403);
    const resumedFollow = await restoredFollow.resume(followId, followRun.id, alice);
    assert.equal(resumedFollow.state, 'waiting'); assert.equal(resumedFollow.generation, 1);
    assert.equal(followCalls.length, 2);
    assert.equal((await sql.query('SELECT state,generation FROM c5_pr_follows WHERE id=$1', [competingFollow[0].id])).rows[0].generation, 1);
    await assert.rejects(restoredFollow.prFollow(followId, followRun.id, 0, alice, follow), error => error.status === 409);
    const legacyId = (await fa.create(alice)).id;
    const legacyRun = await fa.submit(legacyId, 'M-16 legacy wait', 'm16-legacy', alice);
    await first.change(legacyId, session => { session.runs.find(run => run.id === legacyRun.id).state = 'waiting'; });
    await restoredFollow.init();
    assert.equal((await fa.load(followId)).runs[0].state, 'waiting');
    assert.equal((await fa.load(legacyId)).runs[0].state, 'interrupted');
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_pr_follows WHERE id=$1', [competingFollow[0].id])).rows[0].count, 1);
    const rollbackId = (await fa.create(alice)).id;
    const rollbackRun = await fa.submit(rollbackId, 'M-16 rollback', 'm16-rollback', alice);
    const rollbackScope = await fa.prReviewScope(rollbackId, rollbackRun.id, 0, alice);
    const rollbackParent = await fa.pullRequests.open({ ...args, requestId: 'm16-rollback-open', head: `c5/rollback-${randomUUID()}` }, rollbackScope);
    await sql.query(`CREATE FUNCTION c5_follow_rollback() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.request_id = 'm16-rollback' THEN RAISE EXCEPTION 'private rollback'; END IF; RETURN NEW; END; $$;
CREATE TRIGGER c5_follow_rollback AFTER INSERT ON c5_pr_follows FOR EACH ROW EXECUTE FUNCTION c5_follow_rollback()`);
    try {
      await assert.rejects(fa.prFollow(rollbackId, rollbackRun.id, 0, alice, { intentId: rollbackParent.id, requestId: 'm16-rollback' }), error => error.status === 503 && !error.message.includes('private'));
      assert.equal((await fa.load(rollbackId)).runs[0].state, 'active');
      assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_pr_follows WHERE session_id=$1', [rollbackId])).rows[0].count, 0);
    } finally { await sql.query('DROP TRIGGER c5_follow_rollback ON c5_pr_follows; DROP FUNCTION c5_follow_rollback()'); }
    await sql.query(`UPDATE c5_pr_follows SET data=jsonb_set(data,'{dueAt}',to_jsonb('2099-01-01T00:00:00.000Z'::text)) WHERE id=$1`, [competingFollow[0].id]);
    const pollId = (await fa.create(alice)).id;
    const pollRun = await fa.submit(pollId, 'M-17 SQL polling', 'm17-poll', alice);
    const pollScope = await fa.prReviewScope(pollId, pollRun.id, 0, alice);
    const pollParent = await fa.pullRequests.open({ ...args, requestId: 'm17-open', head: `c5/poll-${randomUUID()}` }, pollScope);
    let time = Date.now();
    fa.pullRequests.options.now = () => time; fb.pullRequests.options.now = () => time;
    fa.identity.credential = async id => { assert.equal(id, alice.id); return { token: 'test' }; };
    fb.identity.credential = fa.identity.credential;
    const pollFollow = await fa.prFollow(pollId, pollRun.id, 0, alice, { intentId: pollParent.id, requestId: 'm17-follow' });
    const row = async () => (await sql.query('SELECT state,data,claim_id,failures FROM c5_pr_follows WHERE id=$1', [pollFollow.id])).rows[0];
    assert.equal((await row()).state, 'waiting');
    const pollReader = { sessionId: pollId, actor: bob, checkAdmission: true };
    assert.equal((await fb.pullRequests.list({}, pollReader))[0].follow.state, 'waiting');
    const webIdentity = new Identity(second);
    const webSessions = new Sessions(second, adapter, { shared: true, identity: webIdentity, githubPR: github });
    server = await listen({ sessions: webSessions, identity: webIdentity, host: '127.0.0.1', port: 0, ephemeral: true });
    const origin = `http://127.0.0.1:${server.address().port}`;
    for (const actor of [alice, bob]) {
      const token = `${randomUUID().replaceAll('-', '')}abcdefghijk`;
      const digest = createHash('sha256').update(token).digest('hex');
      browserTokens.push(digest);
      await second.createBrowser({ hash: digest, account: actor.id, expires: new Date(Date.now() + 60000).toISOString() });
      tokens.set(actor.id, token);
    }
    const http = (path, actor, method = 'GET') => fetch(`${origin}${path}`, { method, headers: { ...(actor ? { cookie: `c5_session=${tokens.get(actor.id)}` } : {}), ...(method === 'POST' ? { origin } : {}) } });
    const menu = async actor => { const response = await http(`/api/sessions/${pollId}/pull-requests`, actor); assert.equal(response.status, 200); return (await response.json()).pullRequests[0]; };
    assert.deepEqual(await menu(alice), await menu(bob));
    assert.equal((await menu(bob)).follow.state, 'waiting');
    assert.equal((await http(`/api/sessions/${pollId}/pull-requests`)).status, 401);
    assert.equal((await http(`/api/sessions/${pollId}/pull-requests`, bob, 'POST')).status, 404);
    assert.deepEqual((await fa.pollFollows()).filter(item => item.id === pollFollow.id), []);
    time += 30000;
    const [claimA, claimB] = await Promise.all([first.prFollowClaim({ now: time, lease: 30000 }), second.prFollowClaim({ now: time, lease: 30000 })]);
    const ownClaims = [claimA, claimB].filter(item => item?.follow?.id === pollFollow.id);
    assert.equal(ownClaims.length, 1);
    const abandoned = ownClaims[0];
    assert.ok(abandoned.token);
    const reopen = createStore({ backend: 'postgres', url });
    try {
      await reopen.init();
      assert.notEqual((await reopen.prFollowClaim({ now: time + 1, lease: 30000 }))?.follow?.id, pollFollow.id);
      time += 30000;
      github.status = async value => { assert.equal(value.actor.id, alice.id); return { state: 'open', headSha: args.headSha, ci: 'passing', checks: [], reviews: [], reviewRequests: [], gateBlockers: [] }; };
      const observed = await fb.pollFollows();
      assert.equal(observed.filter(item => item.id === pollFollow.id).length, 1);
      assert.equal((await row()).data.observedHeadSha, args.headSha);
      assert.equal((await fb.pullRequests.list({}, pollReader))[0].follow.observedHeadSha, args.headSha);
      assert.equal((await menu(bob)).follow.observedHeadSha, args.headSha);
      assert.equal((await row()).claim_id, null);
      assert.equal(await first.prFollowSave(abandoned, { follow: abandoned.follow, failures: 0 }), false);
      assert.equal((await sql.query('SELECT data FROM c5_pull_requests WHERE id=$1', [pollParent.id])).rows[0].data.lifecycle.ci, 'passing');
      github.status = async () => { throw new Error('private outage'); };
      time += 30000;
      await fb.pollFollows();
      assert.equal((await row()).data.blocker, 'unavailable');
      assert.equal((await fb.pullRequests.list({}, pollReader))[0].follow.nextAction, 'retry');
      assert.equal((await menu(bob)).follow.nextAction, 'retry');
      assert.equal((await row()).failures, 1);
      assert.equal((await row()).data.dueAt, new Date(time + 60000).toISOString());
      github.status = async () => ({ state: 'head_changed', headSha: 'b'.repeat(40) });
      time += 60000;
      await fb.pollFollows();
      assert.equal((await row()).data.blocker, 'head_changed');
      assert.equal((await row()).data.observedHeadSha, 'b'.repeat(40));
      assert.equal((await fb.pullRequests.list({}, pollReader))[0].follow.blocker, 'head_changed');
      assert.deepEqual(await menu(alice), await menu(bob));
      assert.equal((await menu(bob)).follow.blocker, 'head_changed');
      assert.equal((await sql.query('SELECT data FROM c5_pull_requests WHERE id=$1', [pollParent.id])).rows[0].data.observation.ci, 'unknown');
      const mergedSha = 'c'.repeat(40);
      const merge = { id: randomUUID(), sessionId: pollId, runId: pollRun.id, operation: 'pr_merge', requestId: 'm18-confirmed', intentId: pollParent.id, actor: alice, headSha: args.headSha, state: 'confirmed', mergedSha, fieldsHash: 'm18', createdAt: new Date().toISOString() };
      await sql.query('INSERT INTO c5_pull_requests (id,session_id,run_id,operation,request_id,state,fields_hash,data,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [merge.id, pollId, pollRun.id, 'pr_merge', merge.requestId, 'confirmed', merge.fieldsHash, merge, merge.createdAt]);
      assert.equal((await menu(bob)).mergedSha, mergedSha);
      assert.equal((await menu(alice)).mergeHeadSha, args.headSha);
      assert.equal((await menu(bob)).prState, 'merged');
      assert.equal((await http(`/api/sessions/${pollId}/runs/${pollRun.id}/stop`, bob, 'POST')).status, 403);
      assert.equal((await http(`/api/sessions/${pollId}/runs/${pollRun.id}/stop`, alice, 'POST')).status, 200);
      assert.equal((await row()).state, 'cancelled');
      assert.equal((await fb.pullRequests.list({}, pollReader))[0].follow.state, 'cancelled');
      assert.equal((await menu(bob)).follow.state, 'cancelled');
      assert.equal((await http(`/api/sessions/${pollId}/runs/${pollRun.id}/resume`, bob, 'POST')).status, 403);
      assert.equal((await http(`/api/sessions/${pollId}/runs/${pollRun.id}/resume`, alice, 'POST')).status, 200);
      assert.equal((await menu(bob)).follow.state, 'waiting');
      time = Date.parse((await row()).data.dueAt) - 1;
      await second.revoke(bob.id);
      assert.equal((await http(`/api/sessions/${pollId}/pull-requests`, bob)).status, 403);
      await second.admit(bob);
      assert.deepEqual((await fb.pollFollows()).filter(item => item.id === pollFollow.id), []);
    } finally { await reopen.close(); }
  } finally { if (server) { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); } if (browserTokens.length) await sql.query('DELETE FROM c5_identity_browsers WHERE hash = ANY($1)', [browserTokens]); await sql.query("DELETE FROM c5_pr_follows WHERE data->'actor'->>'id' = ANY($1)", [[alice.id, bob.id]]); await first.revoke(alice.id); await first.revoke(bob.id); await sql.end(); await first.close(); await second.close(); }
}

export async function artifactsIntegration(url) {
  const first = createStore({ backend: 'postgres', url });
  const second = createStore({ backend: 'postgres', url });
  const down = createStore({ backend: 'postgres', url });
  const sql = new pg.Client({ connectionString: url });
  const ids = [];
  const calls = [];
  let server;
  const adapter = { select: () => ({ mode: 'fixture', reason: 'explicit fixture' }), start(task, cb, actor, tools) { calls.push({ task, cb, actor, tools }); return { cancel() {} }; } };
  const alice = { id: 'alice', login: 'Alice' };
  const bob = { id: 'bob', login: 'Bob' };
  const reader = { id: 't13-reader', login: 'T13 reader' };
  const tool = (call, name) => call.tools.find(item => item.name === name).handler;
  const input = (requestId = 'same', title = 'Report', type = 'markdown', content = 'safe') => ({ requestId, title, type, content });
  const secret = 'ghp_1234567890abcdefghijklmnopqrstuvwxyz';
  const other = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';
  const status = expected => error => error.status === expected && !JSON.stringify(error).includes(secret);
  try {
    await first.init(); await second.init(); await sql.connect();
    await first.admit(alice); await first.admit(bob); await first.admit(reader);
    const sessions = new Sessions(first, adapter, { shared: true, identity: new Identity(first) });
    const independent = new Sessions(second, adapter, { shared: true, identity: new Identity(second) });
    const webIdentity = new Identity(second);
    server = await listen({ sessions: independent, identity: webIdentity, host: '127.0.0.1', port: 0, ephemeral: true });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const token = 'a'.repeat(43);
    const digest = createHash('sha256').update(token).digest('hex');
    await second.createBrowser({ hash: digest, account: bob.id, expires: new Date(Date.now() + 60000).toISOString() });
    const http = (path, authenticated = true) => fetch(`${origin}${path}`, { headers: authenticated ? { cookie: `c5_session=${token}` } : {} });
    const a = (await sessions.create(alice)).id; ids.push(a);
    const b = (await independent.create(bob)).id; ids.push(b);
    const run = await sessions.submit(a, 'T13 Alice ordinary', 't13-a', alice);
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_artifacts WHERE session_id=$1', [a])).rows[0].count, 0);
    const aliceTool = calls[0];
    assert.deepEqual(aliceTool.tools.filter(item => item.name.startsWith('artifact_')).map(item => item.name), ['artifact_create', 'artifact_list', 'artifact_read']);
    const json = `{"nested":[{"password":"plain","${secret}":"${other}","safe":"yes"}],"token":"plain"}`;
    const args = input('same', `Title ${secret}`, 'json', json);
    const scope = { sessionId: a, runId: run.id, generation: 0, actor: alice, shared: true, checkAdmission: true };
    const sdkId = `sdk-${randomUUID()}`;
    const registration = await Promise.all([first.sdkFileRegister(scope, sdkId), second.sdkFileRegister(scope, sdkId)]);
    assert.deepEqual(registration[0], registration[1]);
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_sdk_files WHERE sdk_session_id=$1', [sdkId])).rows[0].count, 1);
    assert.equal((await second.sdkFileList({ sessionId: a, actor: bob, shared: true, checkAdmission: true }))[0].actor.id, alice.id);
    assert.equal((await sql.query('SELECT session_id,run_id,actor_id FROM c5_sdk_files WHERE sdk_session_id=$1', [sdkId])).rows[0].run_id, run.id);
    const competing = await Promise.allSettled([tool(aliceTool, 'artifact_create')(args), new Artifacts(second).create(args, scope)]);
    assert.ok(competing.every(item => item.status === 'fulfilled'));
    const firstArtifact = competing[0].value;
    assert.equal(firstArtifact.id, competing[1].value.id);
    assert.deepEqual(firstArtifact.actor, alice); assert.equal(firstArtifact.sessionId, a); assert.equal(firstArtifact.runId, run.id);
    assert.equal(firstArtifact.title, 'Title [REDACTED]');
    assert.deepEqual(JSON.parse(firstArtifact.content), { nested: [{ password: '[REDACTED]', '[REDACTED]': '[REDACTED]', safe: 'yes' }], token: '[REDACTED]' });
    const row = (await sql.query('SELECT * FROM c5_artifacts WHERE id=$1', [firstArtifact.id])).rows[0];
    assert.equal(row.session_id, a); assert.equal(row.run_id, run.id); assert.equal(row.actor_id, 'alice');
    assert.equal(row.type, 'json'); assert.equal(row.title, 'Title [REDACTED]');
    assert.equal(row.content, firstArtifact.content); assert.match(row.title_hash, /^[a-f0-9]{64}$/); assert.match(row.content_hash, /^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(row).includes(secret), false); assert.equal(JSON.stringify(row).includes(other), false);
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_artifacts WHERE session_id=$1', [a])).rows[0].count, 1);
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_memory_entries WHERE source_run_id=$1', [run.id])).rows[0].count, 0);
    assert.equal((await sessions.load(a)).artifacts, undefined);
    assert.equal((await independent.load(a)).artifacts, undefined);
    assert.equal((await http(`/sessions/${a}/artifacts`, false)).status, 401);
    assert.equal((await http(`/sessions/${a}/artifacts`)).status, 200);
    assert.equal((await http(`/sessions/${a}/artifacts/${firstArtifact.id}`)).status, 200);
    assert.equal((await http(`/sessions/${b}/artifacts/${firstArtifact.id}`)).status, 404);
    const metadata = await (await http(`/api/sessions/${a}/artifacts?limit=1&offset=0`)).json();
    assert.equal(metadata.artifacts[0].id, firstArtifact.id); assert.equal(metadata.artifacts[0].content, undefined);
    assert.equal((await (await http(`/api/sessions/${a}/artifacts/${firstArtifact.id}`)).json()).actor.id, 'alice');
    assert.equal((await http(`/api/sessions/${a}/artifacts?limit=101`)).status, 400);
    assert.equal((await http(`/api/sessions/${b}/artifacts/${firstArtifact.id}`)).status, 404);
    await assert.rejects(tool(aliceTool, 'artifact_create')(input('same', `Title ${other}`, 'json', json)), status(409));
    await assert.rejects(tool(aliceTool, 'artifact_create')(input('same', `Title ${secret}`, 'markdown', json)), status(409));
    await assert.rejects(tool(aliceTool, 'artifact_create')(input('same', `Title ${secret}`, 'json', JSON.stringify(JSON.parse(json), null, 2))), status(409));
    await assert.rejects(tool(aliceTool, 'artifact_create')(input('bad', 'Report', 'json', '{"bad":')), status(400));
    await assert.rejects(tool(aliceTool, 'artifact_list')({ limit: 101 }), status(400));
    await assert.rejects(tool(aliceTool, 'artifact_read')({ id: 'bad id' }), status(400));
    await assert.rejects(tool(aliceTool, 'artifact_create')({ ...input('spoof'), actor: bob }), status(403));
    await assert.rejects(tool(aliceTool, 'artifact_read')({ id: 'missing', sessionId: b }), status(403));
    await assert.rejects(tool(aliceTool, 'artifact_read')({ id: 'missing' }), status(404));
    await sessions.claim(a, bob);
    const bobRun = await sessions.submit(a, 'T13 Bob', 't13-b', bob);
    assert.equal(bobRun.state, 'queued');
    const list = await independent.listArtifacts(a, {}, bob);
    assert.equal(list[0].id, firstArtifact.id); assert.equal(list[0].content, undefined);
    assert.equal((await independent.readArtifact(a, firstArtifact.id, bob)).actor.id, 'alice');
    await assert.rejects(independent.readArtifact(b, firstArtifact.id, bob), status(404));
    await sessions.stop(a, run.id, alice);
    const bobTool = calls[1];
    assert.equal((await tool(bobTool, 'artifact_read')({ id: firstArtifact.id })).actor.id, 'alice');
    const different = await tool(bobTool, 'artifact_create')(input('same', 'Bob report'));
    assert.notEqual(different.id, firstArtifact.id); assert.deepEqual(different.actor, bob);
    assert.equal((await tool(bobTool, 'artifact_list')({ limit: 1, offset: 1 }))[0].id, different.id);
    await assert.rejects(tool(aliceTool, 'artifact_create')(input('stale')), status(409));
    await sessions.stop(a, bobRun.id, bob);
    await sessions.resume(a, run.id, alice);
    const resumed = calls[2];
    assert.equal((await tool(resumed, 'artifact_create')(args)).id, firstArtifact.id);
    await assert.rejects(tool(aliceTool, 'artifact_create')(input('old')), status(409));
    await first.revoke(reader.id);
    await assert.rejects(independent.listArtifacts(a, {}, reader), status(403));
    await assert.rejects(independent.readArtifact(a, firstArtifact.id, reader), status(403));
    await assert.rejects(new Artifacts(second).list({}, { sessionId: a, actor: reader, shared: true, checkAdmission: true }), status(403));
    await sql.query(`CREATE FUNCTION c5_artifact_rollback() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.request_id = 'rollback' THEN RAISE EXCEPTION 'private rollback detail'; END IF; RETURN NEW; END; $$; CREATE TRIGGER c5_artifact_rollback AFTER INSERT ON c5_artifacts FOR EACH ROW EXECUTE FUNCTION c5_artifact_rollback()`);
    await assert.rejects(tool(resumed, 'artifact_create')(input('rollback')), error => error.status === 503 && error.message === 'Storage unavailable.');
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_artifacts WHERE session_id=$1 AND request_id=$2', [a, 'rollback'])).rows[0].count, 0);
    await sql.query('DROP TRIGGER c5_artifact_rollback ON c5_artifacts; DROP FUNCTION c5_artifact_rollback()');
    sessions.redactor = async text => { if (text === 'private failure') throw new Error(`private ${secret}`); return text; };
    const dispatches = calls.length;
    await assert.rejects(tool(resumed, 'artifact_create')(input('redaction', 'Report', 'markdown', 'private failure')), error => error.status === 503 && error.message === 'Content redaction unavailable.');
    assert.equal(calls.length, dispatches);
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_artifacts WHERE session_id=$1 AND request_id=$2', [a, 'redaction'])).rows[0].count, 0);
    sessions.redactor = undefined;
    await down.close();
    await assert.rejects(new Artifacts(down).list({}, scope), error => error.status === 503 && error.message === 'Storage unavailable.');
    await sessions.stop(a, run.id, alice);
    await second.load(a);
    assert.equal((await independent.readArtifact(a, firstArtifact.id, bob)).id, firstArtifact.id);
    await sessions.resume(a, run.id, alice);
    const recovered = calls[3];
    assert.equal((await tool(recovered, 'artifact_create')(args)).id, firstArtifact.id);
    await assert.rejects(tool(recovered, 'artifact_create')(input('same', `Title ${other}`, 'json', json)), status(409));
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_artifacts WHERE session_id=$1', [a])).rows[0].count, 2);
    const sdkBobRun = await independent.submit(b, 'SDK Bob', 'sdk-bob', bob);
    const sdkBobScope = { sessionId: b, runId: sdkBobRun.id, generation: 0, actor: bob, shared: true, checkAdmission: true };
    await assert.rejects(second.sdkFileRegister(sdkBobScope, sdkId), error => error.status === 409);
  } finally {
    if (server) { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); }
    await sql.query('DROP TRIGGER IF EXISTS c5_artifact_rollback ON c5_artifacts; DROP FUNCTION IF EXISTS c5_artifact_rollback()').catch(() => {});
    await sql.query('DELETE FROM c5_identity_browsers WHERE hash=$1', [createHash('sha256').update('a'.repeat(43)).digest('hex')]);
    for (const id of ids) await sql.query('DELETE FROM c5_sessions WHERE id=$1', [id]);
    await sql.query('DELETE FROM c5_identity_roster WHERE id=$1', [reader.id]);
    await sql.end(); await first.close(); await second.close();
  }
}

export async function memoryIntegration(url) {
  const first = createStore({ backend: 'postgres', url });
  const second = createStore({ backend: 'postgres', url });
  const sql = new pg.Client({ connectionString: url });
  const sessionsIds = []; const entries = [];
  const calls = [];
  const adapter = { select: () => ({ mode: 'fixture', reason: 'explicit fixture' }), start(task, cb, actor, tools) { calls.push({ task, cb, actor, tools }); return { cancel() {} }; } };
  const alice = { id: 'alice', login: 'Alice' };
  const bob = { id: 'bob', login: 'Bob' };
  const tool = (call, name) => call.tools.find(item => item.name === name).handler;
  try {
    await first.init(); await second.init(); await sql.connect();
    await first.admit(alice); await first.admit(bob);
    const identity = new Identity(first);
    const sessions = new Sessions(first, adapter, { shared: true, identity });
    const independent = new Sessions(second, adapter, { shared: true, identity: new Identity(second) });
    const a = (await sessions.create(alice)).id; sessionsIds.push(a);
    const b = (await independent.create(bob)).id; sessionsIds.push(b);
    const run = await sessions.submit(a, 'T10 Alice', 't10-a', alice);
    const bobRun = await independent.submit(b, 'T10 Bob', 't10-b', bob);
    const aliceTool = calls[0]; const bobTool = calls[1];
    for (let index = 0; index < 3; index++) {
      const id = `t10-other-${index}`; entries.push(id);
      await tool(aliceTool, 'memory_create')({ id, requestId: `other-${index}`, text: 'other' });
    }
    const secret = 'ghp_1234567890abcdefghijklmnopqrstuvwxyz';
    const other = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';
    const decision = 't10-decision'; entries.push(decision);
    const concurrent = await Promise.allSettled([
      tool(aliceTool, 'memory_create')({ id: decision, requestId: 'create', text: `decision ${secret}` }),
      new Memory(second).write('create', { id: decision, requestId: 'create', text: `decision ${secret}` }, { sessionId: a, runId: run.id, generation: 0, actor: alice, checkAdmission: true })
    ]);
    assert.equal(concurrent[0].status, 'fulfilled'); assert.equal(concurrent[1].status, 'fulfilled');
    assert.deepEqual(concurrent[0].value, concurrent[1].value);
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_memory_entries WHERE id=$1', [decision])).rows[0].count, 1);
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_memory_requests WHERE run_id=$1 AND operation=$2 AND request_id=$3', [run.id, 'create', 'create'])).rows[0].count, 1);
    const row = (await sql.query('SELECT text,author_id,source_run_id,content_hash FROM c5_memory_entries WHERE id=$1', [decision])).rows[0];
    assert.deepEqual({ text: row.text, author: row.author_id, run: row.source_run_id }, { text: 'decision [REDACTED]', author: 'alice', run: run.id });
    assert.match(row.content_hash, /^[a-f0-9]{64}$/);
    assert.equal((await tool(bobTool, 'memory_search')({ search: 'decision', limit: 1 }))[0].id, decision);
    assert.equal((await tool(bobTool, 'memory_query')({ author: 'alice', limit: 10 })).some(entry => entry.id === decision), true);
    assert.equal((await tool(bobTool, 'memory_read')({ id: decision })).text, 'decision [REDACTED]');
    await assert.rejects(tool(aliceTool, 'memory_create')({ id: decision, requestId: 'create', text: `decision ${other}` }), error => error.status === 409);
    await assert.rejects(new Memory(second).write('create', { id: decision, requestId: 'create', text: `decision ${secret}` }, { sessionId: a, runId: run.id, generation: 0, actor: bob, checkAdmission: true }), error => error.status === 409);
    await assert.rejects(tool(aliceTool, 'memory_update')({ id: decision, requestId: 'spoof', text: 'bad', actor: 'bob' }), error => error.status === 403);
    await assert.rejects(tool(aliceTool, 'memory_update')({ id: decision, requestId: 'sql', text: 'bad', sql: 'SELECT 1' }), error => error.status === 403);
    const updated = await tool(bobTool, 'memory_update')({ id: decision, requestId: 'update', text: 'Bob latest' });
    assert.deepEqual(updated.author, bob); assert.equal(updated.sourceRunId, bobRun.id);
    assert.equal((await tool(aliceTool, 'memory_create')({ id: decision, requestId: 'create', text: `decision ${secret}` })).text, 'decision [REDACTED]');
    assert.equal((await tool(bobTool, 'memory_read')({ id: decision })).text, 'Bob latest');
    assert.equal((await sql.query('SELECT author_id,source_run_id FROM c5_memory_entries WHERE id=$1', [decision])).rows[0].author_id, 'bob');
    assert.equal((await tool(bobTool, 'memory_update')({ id: decision, requestId: 'update', text: 'Bob latest' })).id, decision);
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_memory_requests WHERE run_id=$1 AND operation=$2 AND request_id=$3', [bobRun.id, 'update', 'update'])).rows[0].count, 1);
    await sql.query('UPDATE c5_memory_entries SET created_at=$2,updated_at=$3 WHERE id=$1', [decision, '2020-01-01T00:00:00Z', '2020-02-01T00:00:00Z']);
    assert.equal((await tool(bobTool, 'memory_query')({ author: 'bob', dateField: 'created', from: '2020-01-01', to: '2020-01-01' })).some(entry => entry.id === decision), true);
    assert.equal((await tool(bobTool, 'memory_query')({ author: 'bob', dateField: 'updated', from: '2020-03-01' })).some(entry => entry.id === decision), false);
    const legacy = 't10-legacy'; entries.push(legacy);
    await sql.query('INSERT INTO c5_memory_entries (id,text,author_id,source_run_id,created_at,updated_at) VALUES ($1,$2,$3,$4,now(),now())', [legacy, `legacy ${secret}`, 'alice', run.id]);
    assert.equal((await tool(bobTool, 'memory_read')({ id: legacy })).text, 'legacy [REDACTED]');
    const direct = 't10-direct'; entries.push(direct);
    await second.memoryWrite({ sessionId: a, runId: run.id, generation: 0, actor: alice, checkAdmission: true }, 'create', 'direct', direct, `direct ${secret}`);
    assert.equal((await sql.query('SELECT text FROM c5_memory_entries WHERE id=$1', [direct])).rows[0].text, 'direct [REDACTED]');
    await sql.query(`CREATE FUNCTION c5_memory_rollback() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.request_id = 'rollback' THEN RAISE EXCEPTION 'private rollback detail'; END IF; RETURN NEW; END; $$; CREATE TRIGGER c5_memory_rollback AFTER INSERT ON c5_memory_requests FOR EACH ROW EXECUTE FUNCTION c5_memory_rollback()`);
    const rollback = 't10-rollback'; entries.push(rollback);
    await assert.rejects(tool(aliceTool, 'memory_create')({ id: rollback, requestId: 'rollback', text: 'rollback' }), error => error.status === 503 && error.message === 'Storage unavailable.');
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_memory_entries WHERE id=$1', [rollback])).rows[0].count, 0);
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_memory_requests WHERE request_id=$1', ['rollback'])).rows[0].count, 0);
    await sql.query('DROP TRIGGER c5_memory_rollback ON c5_memory_requests; DROP FUNCTION c5_memory_rollback()');
    sessions.redactor = async () => { throw new Error('private redactor failure'); };
    await assert.rejects(tool(aliceTool, 'memory_create')({ id: 't10-redaction', requestId: 'redaction', text: 'private secret' }), error => error.status === 503 && error.message === 'Content redaction unavailable.');
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_memory_entries WHERE id=$1', ['t10-redaction'])).rows[0].count, 0);
    await sessions.stop(a, run.id, alice);
    await assert.rejects(tool(aliceTool, 'memory_update')({ id: decision, requestId: 'stale', text: 'bad' }), error => error.status === 409);
    await sessions.resume(a, run.id, alice);
    await assert.rejects(tool(aliceTool, 'memory_update')({ id: decision, requestId: 'stale', text: 'bad' }), error => error.status === 409);
    assert.equal((await sql.query('SELECT text FROM c5_memory_entries WHERE id=$1', [decision])).rows[0].text, 'Bob latest');
  } finally {
    await sql.query('DROP TRIGGER IF EXISTS c5_memory_rollback ON c5_memory_requests; DROP FUNCTION IF EXISTS c5_memory_rollback()');
    for (const id of entries) await sql.query('DELETE FROM c5_memory_entries WHERE id=$1', [id]);
    for (const id of sessionsIds) await sql.query('DELETE FROM c5_memory_requests WHERE run_id IN (SELECT id FROM c5_runs WHERE session_id=$1)', [id]);
    for (const id of sessionsIds) await sql.query('DELETE FROM c5_sessions WHERE id=$1', [id]);
    await sql.end(); await first.close(); await second.close();
  }
}

export async function toolsIntegration(url) {
  const first = createStore({ backend: 'postgres', url });
  const second = createStore({ backend: 'postgres', url });
  const sql = new pg.Client({ connectionString: url });
  const ids = [];
  const calls = [];
  const adapter = { select: () => ({ mode: 'fixture', reason: 'explicit fixture' }), start(task, cb, actor, tools) { calls.push({ task, cb, actor, tools }); return { cancel() {} }; } };
  const alice = { id: 'alice', login: 'Alice' };
  const bob = { id: 'bob', login: 'Bob' };
  try {
    await first.init(); await second.init(); await sql.connect();
    await first.admit(alice); await first.admit(bob);
    const identity = new Identity(first);
    const sessions = new Sessions(first, adapter, { shared: true, identity });
    const independent = new Sessions(second, adapter, { shared: true, identity });
    const a = (await sessions.create(alice)).id; ids.push(a);
    const b = (await sessions.create(bob)).id; ids.push(b);
    const run = await sessions.submit(a, 'T09 Alice', 't09-a', alice);
    const tool = calls[0].tools.find(item => item.name === 'session_note');
    const secret = 'ghp_1234567890abcdefghijklmnopqrstuvwxyz';
    const note = await tool.handler({ requestId: 'same', text: `safe ${secret}` });
    const retries = await Promise.allSettled([tool.handler({ requestId: 'race', text: 'race' }), tool.handler({ requestId: 'race', text: 'race' })]);
    assert.equal(retries[0].status, 'fulfilled'); assert.equal(retries[1].status, 'fulfilled');
    assert.equal(retries[0].value.id, retries[1].value.id);
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_session_notes WHERE session_id=$1', [a])).rows[0].count, 2);
    assert.equal((await sql.query('SELECT text,content_hash FROM c5_session_notes WHERE id=$1', [note.id])).rows[0].text, 'safe [REDACTED]');
    assert.match((await sql.query('SELECT content_hash FROM c5_session_notes WHERE id=$1', [note.id])).rows[0].content_hash, /^[a-f0-9]{64}$/);
    assert.equal((await independent.load(a)).notes[0].id, note.id);
    await sessions.submit(b, 'T09 Bob', 't09-b', bob);
    const bobRead = calls[1].tools.find(item => item.name === 'session_read');
    assert.equal((await bobRead.handler({ sessionId: a })).notes[0].text, 'safe [REDACTED]');
    await assert.rejects(tool.handler({ requestId: 'same', text: 'different' }), error => error.status === 409);
    await assert.rejects(calls[1].tools.find(item => item.name === 'session_note').handler({ sessionId: a, requestId: 'cross', text: 'bad' }), error => error.status === 403);
    await sessions.stop(a, run.id, alice);
    await assert.rejects(tool.handler({ requestId: 'stale', text: 'bad' }), error => error.status === 409);
    await sessions.resume(a, run.id, alice);
    assert.equal((await calls[2].tools.find(item => item.name === 'session_note').handler({ requestId: 'same', text: `safe ${secret}` })).id, note.id);
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_session_notes WHERE session_id=$1', [a])).rows[0].count, 2);
    const concurrent = [];
    for (let index = 0; index < 8; index++) {
      const id = (await sessions.create(alice)).id; ids.push(id);
      await sessions.submit(id, `T09 concurrent ${index}`, `t09-pool-${index}`, alice);
      concurrent.push(calls.at(-1).tools.find(item => item.name === 'session_note').handler({ requestId: 'parallel', text: 'parallel' }));
    }
    assert.equal((await Promise.all(concurrent)).length, 8);
  } finally {
    for (const id of ids) await sql.query('DELETE FROM c5_sessions WHERE id=$1', [id]);
    await sql.end(); await first.close(); await second.close();
  }
}

export async function discoveryIntegration(url) {
  const first = createStore({ backend: 'postgres', url });
  const second = createStore({ backend: 'postgres', url });
  const sql = new pg.Client({ connectionString: url });
  const ids = [];
  const adapter = { select: () => ({ mode: 'fixture', reason: 'explicit fixture' }), start() { return { cancel() {} }; } };
  const alice = { id: 'alice', login: 'Alice' };
  const bob = { id: 'bob', login: 'Bob' };
  const identity = { admitted: async () => true };
  try {
    await first.init(); await second.init(); await sql.connect();
    const sessions = new Sessions(first, adapter, { shared: true, identity });
    const independent = new Sessions(second, adapter, { shared: true, identity });
    const a = (await sessions.create(alice)).id; ids.push(a);
    const b = (await sessions.create(bob)).id; ids.push(b);
    const empty = (await sessions.create(alice)).id; ids.push(empty);
    await sessions.submit(a, 'T08 Zulu', 't08-a', alice);
    await sessions.claim(a, bob);
    await sessions.submit(a, 'T08 Bob', 't08-b', bob);
    await sessions.submit(b, 'T08 Alpha', 't08-c', bob);
    const sqlActor = (await sql.query('SELECT creator_id,turn_id FROM c5_sessions WHERE id=$1', [a])).rows[0];
    assert.deepEqual(sqlActor, { creator_id: 'alice', turn_id: 'bob' });
    assert.deepEqual((await sql.query('SELECT actor_id FROM c5_session_participants WHERE session_id=$1 ORDER BY ordinal', [a])).rows.map(row => row.actor_id), ['alice', 'bob']);
    assert.deepEqual((await independent.list({ search: 'T08 Zulu' }, alice))[0].participants, [alice, bob]);
    assert.equal((await independent.list({ search: 'T08 Zulu', creator: 'me' }, alice))[0].id, a);
    assert.equal((await independent.list({ search: 'T08 Zulu', creator: 'me' }, bob)).length, 0);
    assert.equal((await independent.list({ search: 'T08 Zulu', participant: 'me' }, bob))[0].id, a);
    assert.equal((await independent.list({ search: 'T08', status: 'queued', limit: 1 }, alice))[0].id, a);
    assert.deepEqual((await independent.list({ search: 'T08', sort: 'title', direction: 'asc' }, alice)).map(item => item.id), [b, a]);
    assert.deepEqual((await independent.list({ search: 'T08', sort: 'title', direction: 'desc' }, alice)).map(item => item.id), [a, b]);
    assert.equal((await independent.list({ creator: 'alice', status: 'empty', limit: 1 }, alice))[0].id, empty);
    await sql.query('UPDATE c5_runs SET task=$2 WHERE session_id=$1 AND request_id=$3', [a, 'T08 Zulu ghp_1234567890abcdefghijklmnopqrstuvwxyz', 't08-a']);
    assert.doesNotMatch(JSON.stringify(await independent.list({ search: 'T08 Zulu' }, alice)), /ghp_/);
    await sql.query('UPDATE c5_sessions SET creator_id=NULL,creator_login=NULL WHERE id=$1', [empty]);
    await sql.query('DELETE FROM c5_session_participants WHERE session_id=$1', [empty]);
    assert.equal((await independent.load(empty)).creator, undefined);
    assert.deepEqual((await independent.list({ search: empty }, alice))[0].participants, []);
    const priority = ['active', 'queued', 'stopped', 'blocked', 'waiting', 'failed', 'interrupted', 'completed'];
    const mixed = [
      ['completed', 'failed', 'interrupted', 'waiting', 'blocked', 'stopped', 'queued', 'active', 'waiting', 'blocked'],
      ['waiting', 'blocked', 'waiting', 'failed'],
      ['completed', 'waiting', 'completed'],
      ['interrupted', 'failed', 'interrupted'],
      ['completed', 'completed']
    ];
    const mixedIds = [];
    for (const [index, states] of mixed.entries()) {
      const id = (await sessions.create(index === 2 ? bob : alice)).id; ids.push(id); mixedIds.push(id);
      await first.change(id, session => { session.runs = states.map((state, runIndex) => ({ id: `m33-${id}-${runIndex}`, task: `M33 SQL ${index} ${id}`, state, mode: 'fixture', createdAt: '2020-01-01T00:00:00.000Z', events: [] })); });
      assert.deepEqual((await sql.query('SELECT state FROM c5_runs WHERE session_id=$1 ORDER BY ordinal', [id])).rows.map(row => row.state), states);
      assert.deepEqual((await second.raw(id, true)).runs.map(run => run.state), states);
    }
    const mixedEmpty = (await sessions.create(alice)).id; ids.push(mixedEmpty);
    const list = (options = {}) => independent.list({ search: 'M33 SQL', sort: 'title', direction: 'asc', ...options }, alice);
    for (const [status, expected] of [['waiting', [0, 1, 2]], ['blocked', [0, 1]], ['waiting,blocked', [0, 1, 2]], ['waiting,failed', [0, 1, 2, 3]], ['completed', [0, 2, 4]]]) {
      const rows = await list({ status });
      assert.deepEqual(rows.map(row => row.id), expected.map(index => mixedIds[index]));
      for (const [position, index] of expected.entries()) {
        assert.deepEqual(rows[position].states, [...new Set(mixed[index])]);
        assert.equal(rows[position].status, priority.find(state => mixed[index].includes(state)));
      }
      assert.equal((await list({ status, limit: 1 }))[0].id, mixedIds[0]);
    }
    assert.deepEqual((await list({ status: 'waiting', creator: 'bob' })).map(row => row.id), [mixedIds[2]]);
    assert.deepEqual((await list({ status: 'blocked', creator: 'bob' })), []);
    assert.deepEqual((await list({ status: 'waiting', offset: 1 })).map(row => row.id), [mixedIds[1], mixedIds[2]]);
    assert.equal((await independent.list({ status: 'empty', search: mixedEmpty }, alice))[0].status, 'empty');
    assert.deepEqual((await independent.list({ status: 'empty', search: mixedEmpty }, alice))[0].states, ['empty']);
    assert.equal((await list({ status: 'waiting,blocked', search: mixedIds[1] }))[0].status, 'blocked');
    await assert.rejects(independent.list({ status: 'waiting,bogus' }, alice), error => error.status === 400);
    const repositoryIds = [];
    const repositories = [
      [undefined, 'Other/Repo'],
      ['Other/Repo', 'Example-Org/Repo.Name_1', 'example-org/repo.name_1'],
      ['Example-Org/Repo.Name_1'],
      ['elsewhere/other']
    ];
    const repositoryStates = [['completed', 'completed'], ['completed', 'waiting', 'blocked'], ['completed'], ['waiting']];
    for (const [index, values] of repositories.entries()) {
      const id = (await sessions.create(index === 1 ? bob : alice)).id; ids.push(id); repositoryIds.push(id);
      await first.change(id, session => { session.runs = values.map((repository, ordinal) => ({ id: `m34-${id}-${ordinal}`, ...(repository ? { repository } : {}), task: `M34 SQL ${index} ${index < 2 && !ordinal ? 'earlier needle' : 'needle'}`, state: repositoryStates[index][ordinal], mode: 'fixture', createdAt: '2020-01-01T00:00:00.000Z', events: [] })); });
      assert.deepEqual((await sql.query('SELECT repository FROM c5_runs WHERE session_id=$1 ORDER BY ordinal', [id])).rows.map(row => row.repository), values.map(value => value ?? null));
      assert.deepEqual((await second.raw(id, true)).runs.map(run => run.repository ?? null), values.map(value => value ?? null));
    }
    const repositoryEmpty = (await sessions.create(alice)).id; ids.push(repositoryEmpty);
    const repositoryLegacy = (await sessions.create(alice)).id; ids.push(repositoryLegacy);
    await first.change(repositoryLegacy, session => { session.runs.push({ id: `m34-${repositoryLegacy}-legacy`, task: 'M34 SQL legacy needle Example-Org/Repo.Name_1', state: 'waiting', mode: 'fixture', createdAt: '2020-01-01T00:00:00.000Z', events: [] }); });
    assert.deepEqual((await sql.query('SELECT repository FROM c5_runs WHERE session_id=$1', [repositoryLegacy])).rows, [{ repository: null }]);
    const repoList = (options = {}) => independent.list({ search: 'M34 SQL', sort: 'title', direction: 'asc', ...options }, alice);
    const repository = 'eXample-Org/rEPO.nAME_1';
    const expected = await repoList({ search: repositoryIds[1] });
    assert.deepEqual(await repoList({ repository, search: repositoryIds[1] }), expected);
    assert.deepEqual(expected[0].states, ['completed', 'waiting', 'blocked']);
    assert.equal(expected[0].status, 'blocked');
    assert.deepEqual((await repoList({ repository })).map(row => row.id), [repositoryIds[1], repositoryIds[2]]);
    assert.deepEqual((await repoList({ repository, search: 'needle', participant: 'bob', status: 'waiting,blocked', limit: 1, offset: 0 })).map(row => row.id), [repositoryIds[1]]);
    assert.deepEqual(await repoList({ repository, search: 'needle', status: 'waiting', limit: 1, offset: 1 }), []);
    assert.deepEqual((await repoList({ repository, search: 'needle', status: 'completed', limit: 1, offset: 1 })).map(row => row.id), [repositoryIds[2]]);
    assert.ok((await repoList({ repository, search: 'needle' }))[0].matches.length);
    for (const value of ['Example-Org/Repo', 'Example-Org/Repo.Name_10', 'Nobody-Else/No.Hits']) assert.deepEqual(await repoList({ repository: value }), []);
    for (const value of ['', '   ']) assert.deepEqual(await repoList({ repository: value }), await repoList());
    for (const value of ['bad', 'Repo.Name_1', 'https://github.com/owner/repo', 'owner/repo/path', 'owner/.', 'owner/..', 'owner/repo name', 1, {}, ['owner/repo']]) await assert.rejects(repoList({ repository: value }), error => error.status === 400 && error.message === 'Invalid discovery repository.');
    assert.deepEqual((await independent.list({ search: repositoryEmpty, repository }, alice)), []);
  } finally {
    for (const id of ids) await sql.query('DELETE FROM c5_sessions WHERE id=$1', [id]);
    await sql.end(); await first.close(); await second.close();
  }
}

export async function redactionIntegration(url) {
  const store = createStore({ backend: 'postgres', url });
  const sql = new pg.Client({ connectionString: url });
  const calls = [];
  const adapter = { select: () => ({ mode: 'fixture', reason: 'explicit fixture' }), start(task, cb) { calls.push({ task, cb }); return { cancel() {} }; } };
  const sessions = new Sessions(store, adapter, { shared: true, identity: { admitted: async () => true } });
  try {
    await store.init(); await sql.connect();
    const actor = { id: 'alice', login: 'Alice' };
    const secret = 'ghp_1234567890abcdefghijklmnopqrstuvwxyz';
    const other = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';
    const id = (await sessions.create(actor)).id;
    const run = await sessions.submit(id, `safe ${secret}`, 'redaction', actor);
    assert.equal(run.task, 'safe [REDACTED]');
    assert.equal((await sql.query('SELECT task,task_hash FROM c5_runs WHERE id=$1', [run.id])).rows[0].task, 'safe [REDACTED]');
    assert.match((await sql.query('SELECT task_hash FROM c5_runs WHERE id=$1', [run.id])).rows[0].task_hash, /^[a-f0-9]{64}$/);
    assert.equal((await sessions.submit(id, `safe ${secret}`, 'redaction', actor)).id, run.id);
    await assert.rejects(sessions.submit(id, `safe ${other}`, 'redaction', actor), error => error.status === 409);
    await calls[0].cb({ type: 'progress', text: `password=${other}` });
    assert.doesNotMatch((await sql.query('SELECT text FROM c5_events WHERE run_id=$1', [run.id])).rows[0].text, /ghp_/);
    await sql.query('UPDATE c5_runs SET task=$2,task_hash=NULL WHERE id=$1', [run.id, `legacy ${secret}`]);
    await sql.query('UPDATE c5_events SET text=$2 WHERE run_id=$1', [run.id, `Bearer ${other}`]);
    const visible = await sessions.load(id);
    assert.doesNotMatch(JSON.stringify(visible), /ghp_/);
    assert.equal(visible.runs[0].task, 'legacy [REDACTED]');
    assert.equal((await sessions.submit(id, `legacy ${secret}`, 'redaction', actor)).id, run.id);
    await assert.rejects(sessions.submit(id, `legacy ${other}`, 'redaction', actor), error => error.status === 409);
    assert.equal(calls.length, 1);
    await sql.query('DELETE FROM c5_sessions WHERE id=$1', [id]);
  } finally { await sql.end(); await store.close(); }
}

export async function identityIntegration(url, helper) {
  const first = createStore({ backend: 'postgres', url });
  const second = createStore({ backend: 'postgres', url });
  let sql = new pg.Client({ connectionString: url });
  let server;
  let sqlClosed = false;
  try {
    await first.init(); await second.init(); await sql.connect();
    const oauth = new StandInOAuth();
    const identity = new Identity(first, { oauth, seed: syntheticRoster });
    await identity.init(); await identity.init();
    assert.deepEqual((await first.roster()).map(item => item.id), ['alice', 'bob']);
    const calls = [];
    const fake = { select() { return { mode: 'fixture', reason: 'explicit fixture' }; }, start(task, cb, author) { const call = { task, cb, author }; calls.push(call); return { cancel() { call.cancelled = true; } }; } };
    const sessions = new Sessions(first, fake, { shared: true, identity });
    server = await listen({ sessions, identity, host: '127.0.0.1', port: 0, ephemeral: true });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const http = (path, { method = 'GET', cookie, from = origin, body } = {}) => fetch(`${origin}${path}`, { method, redirect: 'manual', headers: { ...(cookie ? { cookie } : {}), ...(method === 'POST' ? { origin: from } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const sign = async account => {
      const response = await http(`/auth/login?account=${account}`);
      assert.equal(response.status, 302);
      const stateCookie = response.headers.get('set-cookie').split(';')[0];
      const state = stateCookie.split('=')[1];
      const stand = new URL(response.headers.get('location'));
      assert.equal(stand.pathname, '/auth/standin');
      assert.equal(stand.searchParams.get('state'), state);
      assert.equal(stand.searchParams.get('code_challenge_method'), 'S256');
      const challenge = stand.searchParams.get('code_challenge');
      assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
      const step = await http(`${stand.pathname}${stand.search}`, { cookie: stateCookie });
      assert.equal(step.status, 302);
      const callback = step.headers.get('location');
      const done = await http(callback, { cookie: stateCookie });
      return { done, callback, stateCookie, state };
    };
    assert.equal((await http('/')).status, 401);
    assert.match(await (await http('/')).text(), /Sign in with GitHub/);
    for (const path of ['/sessions/missing', '/api/sessions', '/api/sessions/missing', '/api/identity']) assert.equal((await http(path)).status, 401, path);
    const outside = await sign('outsider');
    assert.equal(outside.done.status, 403);
    assert.match(await outside.done.text(), /Not admitted/);
    assert.equal(outside.done.headers.get('set-cookie'), null);
    const alice = await sign('alice');
    assert.equal(alice.done.status, 302);
    const cookies = alice.done.headers.getSetCookie();
    assert.equal(cookies.length, 2);
    const raw = cookies[0].split(';')[0].split('=')[1];
    const browser = cookies[0].split(';')[0];
    assert.match(raw, /^[A-Za-z0-9_-]{43}$/);
    assert.match(cookies[0], /HttpOnly; SameSite=Lax; Max-Age=604800/);
    assert.doesNotMatch(cookies[0], /Secure/);
    assert.match(cookies[1], /c5_oauth=;.*Max-Age=0/);
    const digest = createHash('sha256').update(raw).digest('hex');
    assert.equal((await sql.query('SELECT hash,account FROM c5_identity_browsers WHERE hash=$1', [digest])).rows[0].account, 'alice');
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_identity_browsers WHERE hash=$1', [raw])).rows[0].count, 0);
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_identity_oauth WHERE hash=$1', [createHash('sha256').update(alice.state).digest('hex')])).rows[0].count, 0);
    assert.equal((await http(alice.callback, { cookie: alice.stateCookie })).status, 403);
    assert.equal((await http('/api/identity', { cookie: browser })).status, 200);
    assert.equal((await (await http('/api/identity', { cookie: browser })).json()).actor.id, 'alice');
    const bob = await sign('bob');
    const bobCookie = bob.done.headers.getSetCookie()[0].split(';')[0];
    const created = await http('/api/sessions', { method: 'POST', cookie: browser, body: {} });
    assert.equal(created.status, 201);
    const session = (await created.json()).id;
    assert.equal((await first.raw(session)).turnHolder.id, 'alice');
    assert.equal((await http(`/api/sessions/${session}`, { cookie: browser })).status, 200);
    assert.equal((await http('/api/sessions', { method: 'POST', cookie: browser, from: 'https://evil.example', body: {} })).status, 403);
    assert.equal((await http('/api/sessions', { method: 'POST', cookie: browser, from: '', body: {} })).status, 403);
    const task = (cookie, task, requestId) => http(`/api/sessions/${session}/tasks`, { method: 'POST', cookie, body: { task, requestId } });
    const control = (cookie, run, action) => http(`/api/sessions/${session}/runs/${run}/${action}`, { method: 'POST', cookie, body: {} });
    assert.equal((await task(bobCookie, 'forbidden', 'forbidden')).status, 403);
    const a = await task(browser, 'Alice task', 'same');
    assert.equal(a.status, 201);
    const ar = (await a.json());
    assert.equal(ar.author.id, 'alice');
    assert.equal(calls[0].author.id, 'alice');
    assert.equal((await (await task(browser, 'Alice task', 'same')).json()).id, ar.id);
    assert.equal((await http(`/api/sessions/${session}/claim`, { method: 'POST', cookie: bobCookie, body: {} })).status, 200);
    assert.equal((await second.raw(session)).turnHolder.id, 'bob');
    assert.equal((await task(browser, 'Alice task', 'same')).status, 201);
    assert.equal((await task(browser, 'changed', 'same')).status, 409);
    assert.equal((await task(bobCookie, 'Alice task', 'same')).status, 409);
    const b = await (await task(bobCookie, 'Bob task', 'bob')).json();
    assert.equal(b.state, 'queued'); assert.equal(b.author.id, 'bob');
    const c = await (await task(bobCookie, 'Bob next', 'next')).json();
    assert.equal(c.state, 'queued');
    assert.equal((await control(bobCookie, ar.id, 'stop')).status, 403);
    assert.equal((await control(bobCookie, ar.id, 'resume')).status, 403);
    assert.equal((await control(browser, ar.id, 'stop')).status, 200);
    assert.equal(calls[0].cancelled, true);
    assert.equal(calls[1].author.id, 'bob');
    await calls[0].cb({ type: 'result', text: 'stale' });
    const resume = await (await control(browser, ar.id, 'resume')).json();
    assert.equal(resume.state, 'queued'); assert.equal(resume.task, 'Alice task'); assert.equal(resume.author.id, 'alice');
    assert.equal((await (await control(browser, ar.id, 'resume')).json()).id, ar.id);
    assert.equal(calls.length, 2);
    await calls[1].cb({ type: 'result', text: 'Bob complete' });
    assert.equal(calls[2].task, 'Bob next');
    await calls[2].cb({ type: 'result', text: 'next complete' });
    assert.equal(calls[3].task, 'Alice task'); assert.equal(calls[3].author.id, 'alice');
    await calls[0].cb({ type: 'result', text: 'older stale' });
    await calls[3].cb({ type: 'result', text: 'Alice complete' });
    assert.equal((await control(browser, ar.id, 'resume')).status, 409);
    const stored = await second.raw(session);
    assert.deepEqual(stored.runs.map(run => run.state), ['completed', 'completed', 'completed']);
    assert.deepEqual(stored.runs[0].events, [{ seq: 1, type: 'result', text: 'Alice complete' }]);
    assert.equal((await sql.query('SELECT author_id,generation FROM c5_runs WHERE id=$1', [ar.id])).rows[0].author_id, 'alice');
    assert.equal((await sql.query('SELECT generation FROM c5_runs WHERE id=$1', [ar.id])).rows[0].generation, 1);
    await sql.query(`CREATE FUNCTION c5_shared_rollback() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.task = 'rollback' THEN RAISE EXCEPTION 'private rollback detail'; END IF; RETURN NEW; END; $$;
CREATE TRIGGER c5_shared_rollback AFTER INSERT ON c5_runs FOR EACH ROW EXECUTE FUNCTION c5_shared_rollback()`);
    assert.equal((await task(bobCookie, 'rollback', 'rollback')).status, 503);
    assert.equal((await second.raw(session)).runs.length, 3);
    assert.equal(calls.length, 4);
    await sql.query('DROP TRIGGER c5_shared_rollback ON c5_runs; DROP FUNCTION c5_shared_rollback()');
    const restart = (await sessions.create({ id: 'alice', login: 'Alice' })).id;
    const running = await sessions.submit(restart, 'restart active', 'running', { id: 'alice' });
    await sessions.claim(restart, { id: 'bob' });
    const queued = await sessions.submit(restart, 'restart queued', 'queued', { id: 'bob' });
    assert.equal(queued.state, 'queued');
    for (const handle of sessions.active.values()) handle.cancel?.();
    sessions.active.clear();
    const recovered = new Sessions(second, fake, { shared: true, identity });
    await recovered.init();
    const history = await second.raw(restart);
    assert.equal(history.runs.find(run => run.id === running.id).state, 'interrupted');
    assert.equal(history.runs.find(run => run.id === queued.id).state, 'active');
    assert.equal(calls.at(-1).author.id, 'bob');
    await calls.at(-1).cb({ type: 'result', text: 'queued once' });
    const fresh = new Sessions(first, fake, { shared: true, identity });
    await fresh.init();
    assert.equal(calls.filter(call => call.task === 'restart queued').length, 1);
    const concurrent = (await sessions.create({ id: 'alice' })).id;
    const independent = new Sessions(second, fake, { shared: true, identity });
    const leading = await sessions.submit(concurrent, 'leading', 'leading', { id: 'alice' });
    await independent.claim(concurrent, { id: 'bob' });
    const queuedBoth = await Promise.allSettled([sessions.submit(concurrent, 'one', 'one', { id: 'bob' }), independent.submit(concurrent, 'two', 'two', { id: 'bob' })]);
    assert.ok(queuedBoth.every(item => item.status === 'fulfilled' && item.value.state === 'queued'));
    const accepted = (await second.raw(concurrent)).runs.filter(run => run.state === 'queued').sort((left, right) => left.queueOrder - right.queueOrder);
    assert.deepEqual(new Set(accepted.map(run => run.task)), new Set(['one', 'two']));
    const beforeCount = calls.length;
    await sessions.stop(concurrent, leading.id, { id: 'alice' });
    assert.equal(calls.length, beforeCount + 1);
    assert.equal(calls.at(-1).task, accepted[0].task);
    await calls.at(-1).cb({ type: 'result', text: `${accepted[0].task} done` });
    assert.equal(calls.at(-1).task, accepted[1].task);
    await calls.at(-1).cb({ type: 'result', text: `${accepted[1].task} done` });
    assert.deepEqual((await second.raw(concurrent)).runs.map(run => run.state), ['stopped', 'completed', 'completed']);
    if (helper) {
      const beforeOutage = calls.length;
      await sql.end(); sqlClosed = true;
      await helper('db-stop');
      for (const [path, method, body] of [['/health', 'GET'], [`/api/sessions/${session}`, 'GET'], [`/api/sessions/${session}/tasks`, 'POST', { task: 'outage', requestId: 'outage' }]]) {
        const response = await http(path, { method, cookie: bobCookie, body });
        assert.equal(response.status, 503, path);
        assert.equal(response.headers.get('content-type').includes('json'), true);
        assert.equal((await response.json()).error, 'Storage unavailable.');
      }
      assert.equal(calls.length, beforeOutage);
      await helper('db-restart');
      assert.equal((await http('/health')).status, 200);
      assert.equal((await second.raw(session)).runs.some(run => run.requestId === 'outage'), false);
      sql = new pg.Client({ connectionString: url });
      await sql.connect(); sqlClosed = false;
    }
    const oldExchange = oauth.exchange;
    oauth.exchange = async () => ({ id: 'alice', login: 'Renamed' });
    const renamed = await sign('alice');
    const renamedCookie = renamed.done.headers.getSetCookie()[0].split(';')[0];
    assert.equal((await (await http('/api/identity', { cookie: browser })).json()).actor.login, 'Renamed');
    assert.equal((await (await http('/api/identity', { cookie: renamedCookie })).json()).actor.id, 'alice');
    assert.equal((await first.account('alice')).id, 'alice');
    assert.equal((await http('/auth/logout', { method: 'POST', cookie: renamedCookie })).status, 200);
    assert.equal((await http('/api/identity', { cookie: renamedCookie })).status, 401);
    assert.equal((await http('/api/identity', { cookie: browser })).status, 200);
    assert.equal((await http('/api/identity', { cookie: bobCookie })).status, 200);
    oauth.exchange = async () => { throw new Error('private-token https://private.example'); };
    const failed = await sign('alice');
    // The failure is converted by Identity's injected boundary; assert no private details.
    assert.equal(failed.done.status, 403);
    const failureText = await failed.done.text();
    assert.match(failureText, /GitHub sign-in failed/);
    assert.doesNotMatch(failureText, /private-token|private\.example/);
    oauth.exchange = oldExchange;
    let flow = await identity.begin(origin);
    await assert.rejects(identity.callback(flow.state, 'alice.invalid', origin, flow.state), error => error.status === 403 && /PKCE/.test(error.message));
    await assert.rejects(identity.callback(flow.state, 'alice.invalid', origin, flow.state), error => error.status === 403);
    flow = await identity.begin(origin);
    await sql.query('UPDATE c5_identity_oauth SET expires=now()-interval \'1 second\' WHERE hash=$1', [createHash('sha256').update(flow.state).digest('hex')]);
    await assert.rejects(identity.callback(flow.state, new URL(flow.url).searchParams.get('code'), origin, flow.state), error => error.status === 403);
    flow = await identity.begin(origin);
    await assert.rejects(identity.callback(flow.state, new URL(flow.url).searchParams.get('code'), origin, 'wrong'), error => error.status === 403);
    await assert.rejects(identity.callback(flow.state, new URL(flow.url).searchParams.get('code'), 'https://evil.example', flow.state), error => error.status === 403);
    await second.revoke('alice');
    const polling = await http(`/api/sessions/${session}`, { cookie: browser });
    assert.equal(polling.status, 403);
    assert.deepEqual(Object.keys(await polling.json()), ['error']);
    assert.equal((await http(`/api/sessions/${session}`, { cookie: bobCookie })).status, 200);
    assert.equal((await http('/auth/logout', { method: 'POST', cookie: bobCookie })).status, 200);
    const admissions = await Promise.all(Array.from({ length: 14 }, (_, index) => (index % 2 ? first : second).admit({ id: `racer-${index}`, login: `Racer ${index}` })));
    assert.equal(admissions.filter(Boolean).length, 9);
    assert.equal((await first.roster()).length, 10);
    await assert.rejects(sql.query("INSERT INTO c5_identity_roster (id,login) VALUES ('direct-over-cap','Direct')"), error => error.code === '23514');
    assert.equal((await http('/health')).status, 200);
  } finally {
    if (server) { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); }
    if (!sqlClosed) await sql.end();
    await first.close(); await second.close();
  }
}
