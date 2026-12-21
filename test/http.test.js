import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { temporary, port, service, request, waitFor } from './helpers.js';
import { Sessions } from '../src/sessions/index.js';
import { Store } from '../src/store/index.js';
import { createAdapter } from '../src/agent/index.js';
import { listen, validateListener } from '../src/web/index.js';
import { ServiceError } from '../src/store/common.js';
import { createPRSimulator } from './pr-simulator.js';
import { fixtureStart } from './fixture.js';

const failure = 'private-value-123 https://private.example/path';
function controlled() {
  const calls = [];
  return { calls, select() { return { mode: 'sdk', reason: 'controlled stand-in' }; }, start(task, cb) { calls.push({ task, cb }); return { cancel: () => { calls.at(-1).cancelled = true; } }; }, close() {} };
}

test('M-30 protected answer and reconnect routes are explicit, bounded and do not resubmit', async t => {
  const alice = { id: 'alice', login: 'Alice' }; const bob = { id: 'bob', login: 'Bob' };
  let admitted = true;
  const identity = { async actor(value) { if (!value) throw new ServiceError(401, 'Sign in to continue.'); if (value !== 'alice' && value !== 'bob' || value === 'bob' && !admitted) throw new ServiceError(403, 'Not admitted.'); return value === 'alice' ? alice : bob; }, async admitted(id) { return id === 'alice' || id === 'bob' && admitted; } };
  const calls = [];
  const sessions = new Sessions(new Store(await temporary(t)), { select: () => ({ mode: 'fixture' }), start(task, cb, actor, tools) { calls.push({ task, tools }); return { cancel() {} }; } }, { shared: true, identity });
  const id = (await sessions.create(alice)).id;
  const run = await sessions.submit(id, 'question', undefined, alice);
  const srv = await listen({ sessions, identity, host: '127.0.0.1', port: 0, ephemeral: true }); t.after(() => srv.close());
  const origin = `http://127.0.0.1:${srv.address().port}`;
  const req = async (path, actor = 'alice', data) => {
    const response = await fetch(`${origin}${path}`, { method: data === undefined ? 'GET' : 'POST', headers: { ...(actor ? { cookie: `c5_session=${actor}` } : {}), ...(data === undefined ? {} : { origin, 'content-type': 'application/json' }) }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    return { status: response.status, body: await response.json() };
  };
  const base = `/api/sessions/${id}`;
  const answer = `${base}/runs/${run.id}/answer`;
  assert.equal((await req(answer, '', { requestId: 'a', text: 'yes' })).status, 401);
  assert.equal((await req(answer, 'bob', { requestId: 'a', text: 'yes' })).status, 403);
  assert.equal((await req(`${base}/runs/missing/answer`, 'alice', { requestId: 'a', text: 'yes' })).status, 404);
  assert.equal((await req(answer, 'alice', { requestId: 'a', text: '' })).status, 400);
  assert.equal((await req(answer, 'alice', { requestId: 'a', text: 'yes' })).status, 409);
  const cursor = (await req(base)).body.cursor;
  await calls[0].tools.find(tool => tool.name === 'session_question').handler({ requestId: 'q', text: 'Confirm?' });
  const replay = await req(`${base}/replay?cursor=${encodeURIComponent(cursor)}`);
  assert.equal(replay.status, 200); assert.equal(replay.body.deltas[0].run.question.text, 'Confirm?');
  assert.equal((await req(`${base}/replay?cursor=invalid`)).status, 400);
  const unknown = await req(`${base}/replay?cursor=v1%3A${id}%3A999999`);
  assert.equal(unknown.status, 404); assert.equal(unknown.body.reload, true);
  assert.equal((await req(answer, 'alice', { requestId: 'a', text: 'yes' })).status, 200);
  assert.equal((await req(answer, 'alice', { requestId: 'a', text: 'yes' })).status, 200);
  assert.equal((await req(answer, 'alice', { requestId: 'a', text: 'different' })).status, 409);
  assert.equal((await req(base, 'bob')).body.runs[0].question.answer.text, 'yes');
  admitted = false;
  assert.equal((await req(`${base}/replay?cursor=${encodeURIComponent(cursor)}`, 'bob')).status, 403);
});

test('A-01, A-02 C-02/C-03 HTTP acceptance, polling and Stop win including late callbacks', async t => {
  const dir = await temporary(t);
  const fake = controlled();
  const sessions = new Sessions(new Store(dir), fake);
  const srv = await listen({ sessions, host: '127.0.0.1', port: 0, ephemeral: true });
  t.after(() => srv.close());
  const origin = `http://127.0.0.1:${srv.address().port}`;
  const created = await request(origin, '/api/sessions', 'POST', {});
  assert.equal(created.status, 201);
  const id = created.body.id;
  assert.equal((await request(origin, `/api/sessions/${id}`)).status, 200);
  assert.equal((await request(origin, '/api/sessions')).body.sessions.length, 1);
  assert.equal((await request(origin, `/api/sessions/${id}/tasks`, 'POST', { task: ' ' })).status, 400);
  assert.equal((await request(origin, '/api/sessions/bad%20id')).status, 400);
  assert.equal((await request(origin, '/api/sessions/missing')).status, 404);
  const ack = await request(origin, `/api/sessions/${id}/tasks`, 'POST', { task: 'first' });
  assert.equal(ack.status, 201);
  const run = ack.body.id;
  fake.calls[0].cb({ type: 'progress', text: 'ordered' });
  await waitFor(async () => (await request(origin, `/api/sessions/${id}`)).body.runs[0].events.length === 1);
  assert.equal((await request(origin, `/api/sessions/${id}/runs/${run}/stop`, 'POST', {})).status, 200);
  assert.equal(fake.calls[0].cancelled, true);
  const stopped = (await request(origin, `/api/sessions/${id}`)).body.runs[0];
  fake.calls[0].cb({ type: 'progress', text: 'late' });
  fake.calls[0].cb({ type: 'result', text: 'late' });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual((await request(origin, `/api/sessions/${id}`)).body.runs[0], stopped);
  assert.equal(stopped.state, 'stopped');
  assert.equal(stopped.events[0].seq, 1);
  assert.equal((await request(origin, `/api/sessions/${id}/runs/${run}/stop`, 'POST', {})).status, 409);
  assert.equal((await request(origin, `/api/sessions/${id}/runs/missing/stop`, 'POST', {})).status, 404);
  const failed = await request(origin, `/api/sessions/${id}/tasks`, 'POST', { task: 'second' });
  fake.calls[1].cb({ type: 'failure', text: failure });
  await waitFor(async () => (await request(origin, `/api/sessions/${id}`)).body.runs[1].state === 'failed');
  const visible = (await request(origin, `/api/sessions/${id}`)).body.runs[1];
  assert.equal(visible.reason, 'Agent execution failed. Please retry with a new task.');
  assert.equal(JSON.stringify(visible).includes(failure), false);
  assert.equal((await request(origin, `/api/sessions/${id}/tasks`, 'POST', { task: 'third', requestId: 'repeat' })).status, 201);
  assert.equal((await request(origin, `/api/sessions/${id}/tasks`, 'POST', { task: 'third', requestId: 'repeat' })).body.id, (await request(origin, `/api/sessions/${id}`)).body.runs[2].id);
  const restored = new Sessions(new Store(dir), controlled());
  await restored.init();
  assert.equal((await restored.load(id)).runs[2].state, 'interrupted');
});

test('A-01 failed disk acceptance never dispatches and no partial state is visible', async t => {
  const dir = await temporary(t);
  const store = new Store(dir);
  const fake = controlled();
  const sessions = new Sessions(store, fake);
  const id = (await sessions.create()).id;
  store.io.write = async () => { throw new Error('disk broken'); };
  await assert.rejects(sessions.submit(id, 'not durable'), /Storage unavailable/);
  assert.equal(fake.calls.length, 0);
  assert.equal((await sessions.load(id)).runs.length, 0);
});

test('M-36 original author stops a blocked run, fences old callbacks and can explicitly resume', async t => {
  const alice = { id: 'alice', login: 'Alice' }; const bob = { id: 'bob', login: 'Bob' };
  const calls = [];
  const identity = { admitted: async () => true };
  const sessions = new Sessions(new Store(await temporary(t)), { select: () => ({ mode: 'fixture' }), start(task, cb, actor) { const call = { cb, actor }; calls.push(call); return { cancel() { call.cancelled = true; } }; } }, { shared: true, identity });
  const id = (await sessions.create(alice)).id;
  const run = await sessions.submit(id, 'blocked', 'blocked', alice);
  await sessions.store.change(id, session => { session.runs[0].state = 'blocked'; session.runs[0].reason = 'Safe intervention required.'; });
  await assert.rejects(sessions.stop(id, run.id, bob), e => e.status === 403);
  const stopped = await sessions.stop(id, run.id, alice);
  assert.equal(stopped.state, 'stopped');
  assert.equal(calls[0].cancelled, true);
  await calls[0].cb({ type: 'result', text: 'stale' });
  assert.equal((await sessions.load(id)).runs[0].state, 'stopped');
  assert.equal((await sessions.load(id)).runs[0].events.length, 0);
  await assert.rejects(sessions.resume(id, run.id, bob), e => e.status === 403);
  const resumed = await sessions.resume(id, run.id, alice);
  assert.equal(resumed.state, 'active');
  assert.equal(resumed.generation, 1);
  assert.equal(calls[1].actor.id, 'alice');
  await sessions.close();
});

test('A-03 C-05 C-06 C-07 mode selection, fallback, sanitized failures and exclusive imports', async () => {
  const fixture = createAdapter({ mode: 'fixture', fixture: fixtureStart, fixtureDelay: 10 });
  assert.equal(fixture.select().mode, 'fixture');
  assert.match(fixture.select().reason, /explicit/);
  const fail = createAdapter({ mode: 'sdk', sdk: { async start() { throw new Error(failure); } } });
  assert.equal(fail.select().mode, 'sdk');
  const sdk = createAdapter({ mode: 'auto', sdk: { async start() { throw new Error(failure); } }, fixtureDelay: 10 });
  await sdk.ready();
  assert.equal(sdk.select().mode, 'sdk');
  assert.equal(sdk.select().unavailable, undefined);
  assert.equal(sdk.select().reason, 'Copilot SDK unavailable: runtime startup failed.');
  const events = [];
  await new Promise(resolve => { sdk.start('hello', e => { events.push(e); if (e.type === 'failure') resolve(); }); });
  assert.equal(events.at(-1).text, 'Copilot SDK unavailable: runtime startup failed.');
  assert.throws(() => createAdapter({ mode: 'fixture' }), /test injection/);
  const bad = createAdapter({ mode: 'sdk', sdk: { async start() { return { async createSession() { throw new Error(failure); }, async stop() {} }; } } });
  const result = await new Promise(resolve => bad.start('hello', resolve));
  assert.deepEqual(result, { type: 'failure', text: 'Agent execution failed. Please retry with a new task.' });
  let config;
  const guarded = createAdapter({ mode: 'sdk', sdk: { async start() {}, async createSession(value) { config = value; throw new Error('controlled stop'); } } });
  await new Promise(resolve => guarded.start('hello', resolve));
  assert.deepEqual(config.availableTools, []);
  assert.deepEqual(config.excludedTools, ['builtin:*', 'mcp:*', 'custom:*']);
  assert.equal(config.streaming, true);
  const sources = [];
  for (const path of ['src/agent/index.js', 'src/sessions/index.js', 'src/web/index.js']) sources.push([path, await readFile(path, 'utf8')]);
  for (const [path, source] of sources) assert.equal(source.includes('@github/copilot-sdk') || source.includes('fixture/index.js'), path === 'src/agent/index.js');
  const deps = JSON.parse(await readFile('package.json', 'utf8'));
  assert.equal(deps.dependencies['@github/copilot-sdk'], '1.0.34');
  assert.equal(deps.dependencies.express, '5.1.0');
  assert.equal(deps.devDependencies.playwright, '1.58.2');
  assert.equal(Object.keys(deps.dependencies).some(name => /archon|azure/i.test(name)), false);
});

test('A-04 exact LAN and loopback listener validation', () => {
  assert.deepEqual(validateListener('192.168.1.55', 4501), { host: '192.168.1.55', port: 4501 });
  for (const host of ['127.0.0.1', '::1', 'localhost']) for (const port of [4500, 4501, 4599]) assert.deepEqual(validateListener(host, port), { host, port });
  for (const host of ['0.0.0.0', '::', '192.168.1.2', '192.168.1.550']) assert.throws(() => validateListener(host, 4500), /loopback/);
  for (const port of [0, 4499, 4500, 4502, 4600, '0', 'bad']) assert.throws(() => validateListener('192.168.1.55', port), /4501/);
  for (const port of [0, '0', 4499, 4600, 'bad']) assert.throws(() => validateListener('127.0.0.1', port), /4500–4599/);
});

test('A-01 real HTTP process restart and failed fixture do not replay', async t => {
  const dir = await temporary(t);
  const p = await port();
  let app = service({ port: p, data: dir, delay: '3000' });
  t.after(() => app.stop());
  await app.ready();
  const session = (await request(app.origin, '/api/sessions', 'POST', {})).body;
  await request(app.origin, `/api/sessions/${session.id}/tasks`, 'POST', { task: 'restart me' });
  await waitFor(async () => (await request(app.origin, `/api/sessions/${session.id}`)).body.runs[0].events.length > 0);
  await app.stop();
  app = service({ port: p, data: dir });
  await app.ready();
  const restored = (await request(app.origin, `/api/sessions/${session.id}`)).body;
  assert.equal(restored.runs.length, 1);
  assert.equal(restored.runs[0].state, 'interrupted');
  assert.equal(restored.runs[0].reason, 'Service restarted while this run was active; it was not retried.');
  await app.stop();
  app = service({ port: p, data: dir, fixture: 'fail' });
  await app.ready();
  await request(app.origin, `/api/sessions/${session.id}/tasks`, 'POST', { task: 'fail' });
  await waitFor(async () => (await request(app.origin, `/api/sessions/${session.id}`)).body.runs[1].state === 'failed');
  assert.equal((await request(app.origin, `/api/sessions/${session.id}`)).body.runs[1].state, 'failed');
  assert.equal((await readdir(join(dir, 'sessions'))).length, 1);
});

test('M-12 protected PR list bounds, stored lifecycle and revocation without remote refresh or writes', async t => {
  const alice = { id: 'alice', login: 'Alice' }; const bob = { id: 'bob', login: 'Bob' };
  const calls = []; const remote = []; let admitted = true;
  const identity = {
    async actor(value) { if (!value) throw new ServiceError(401, 'Sign in to continue.'); if (value === 'outsider' || value === 'bob' && !admitted) throw new ServiceError(403, 'Not admitted.'); return value === 'alice' ? alice : bob; },
    async admitted(id) { return id === 'alice' || id === 'bob' && admitted; },
    async logout() {}
  };
  const github = {
    async open(value) { remote.push('open'); return { number: 1, url: `https://github.com/${value.repository}/pull/1` }; },
    async status() { remote.push('status'); return { state: 'open', headSha: 'a'.repeat(40), ci: 'passing', checks: [{ name: '<img src=x> ghp_1234567890abcdefghijklmnopqrstuvwxyz', state: 'passing', required: true }], reviews: [{ author: '<script>review</script>', state: 'APPROVED' }], reviewRequests: [{ login: 'requested' }, { name: '<b>team</b>', type: 'team' }], gateBlockers: ['review_requested', 'private blocker'] }; }
  };
  const adapter = { select: () => ({ mode: 'fixture' }), start(task, cb, actor, tools) { calls.push(tools); return { cancel() {} }; } };
  const sessions = new Sessions(new Store(await temporary(t)), adapter, { shared: true, identity, githubPR: github, policy: [{ id: 'alice', repository: 'owner/repo' }, { id: 'bob', repository: 'owner/repo' }] });
  const id = (await sessions.create(alice)).id;
  const foreign = (await sessions.create(bob)).id;
  await sessions.submit(id, 'task', undefined, alice);
  const tool = name => calls[0].find(item => item.name === name).handler;
  const args = { requestId: 'http-pr', repository: 'owner/repo', base: 'main', head: 'c5/http', headSha: 'a'.repeat(40), title: '<img src=x> HTTP PR', body: 'private body' };
  const linked = await tool('pr_open')(args);
  await tool('pr_status')({ intentId: linked.id });
  const srv = await listen({ sessions, identity, host: '127.0.0.1', port: 0, ephemeral: true });
  t.after(() => srv.close());
  const origin = `http://127.0.0.1:${srv.address().port}`;
  const get = async (path, actor = 'bob') => {
    const response = await fetch(`${origin}${path}`, { headers: actor ? { cookie: `c5_session=${actor}` } : {} });
    return { status: response.status, body: await response.json() };
  };
  const path = `/api/sessions/${id}/pull-requests`;
  const before = remote.length;
  const result = await get(path);
  assert.equal(result.status, 200);
  assert.equal(result.body.pullRequests.length, 1);
  const item = result.body.pullRequests[0];
  assert.equal(item.state, 'linked'); assert.equal(item.actor.id, 'alice'); assert.equal(item.headSha, args.headSha);
  assert.equal(item.body, undefined); assert.equal(item.lifecycle.state, 'open');
  assert.deepEqual(item.lifecycle.checks, [{ name: '<img src=x> [REDACTED]', state: 'passing', required: true }]);
  assert.deepEqual(item.lifecycle.reviews, [{ author: '<script>review</script>', state: 'APPROVED' }]);
  assert.deepEqual(item.lifecycle.reviewRequests, [{ login: 'requested' }, { name: '<b>team</b>', type: 'team' }]);
  assert.deepEqual(item.lifecycle.gateBlockers, ['review_requested']);
  assert.deepEqual(item.pr, { number: 1, url: 'https://github.com/owner/repo/pull/1' });
  assert.equal(JSON.stringify(item).includes('private'), false);
  assert.deepEqual((await get(`${path}?limit=1&offset=0`, 'alice')).body.pullRequests, [item]);
  assert.deepEqual((await get(`${path}?limit=1&offset=1`)).body.pullRequests, []);
  assert.deepEqual((await get(`${path}?limit=100`)).body.pullRequests, [item]);
  assert.deepEqual((await get(`/api/sessions/${foreign}/pull-requests`)).body.pullRequests, []);
  for (const query of ['limit=0', 'limit=101', 'offset=-1', 'limit=1.5', 'limit=', 'limit=1&limit=2', 'refresh=true']) {
    const invalid = await get(`${path}?${query}`);
    assert.equal(invalid.status, 400); assert.equal(invalid.body.error, 'Invalid pull request limit or offset.');
  }
  assert.equal((await get('/api/sessions/bad%20id/pull-requests')).status, 400);
  assert.equal((await get('/api/sessions/missing/pull-requests')).status, 404);
  assert.equal((await get(path, '')).status, 401);
  assert.equal((await get(path, 'outsider')).status, 403);
  const write = await fetch(`${origin}${path}`, { method: 'POST', headers: { cookie: 'c5_session=bob', origin } });
  assert.equal(write.status, 404);
  assert.equal(remote.length, before);
  admitted = false;
  assert.equal((await get(path)).status, 403);
  admitted = true;
  sessions.pullRequests.store.prReaderAccess = async () => { throw new ServiceError(503, 'Pull requests unavailable.'); };
  const unavailable = await get(path);
  assert.equal(unavailable.status, 503); assert.equal(unavailable.body.error, 'Pull requests unavailable.');
  assert.equal(remote.length, before);
});

test('M-18 stored follow and confirmed merge project to both protected readers without GitHub refresh', async t => {
  const alice = { id: 'alice', login: 'Alice' }; const bob = { id: 'bob', login: 'Bob' };
  const github = createPRSimulator();
  const calls = [];
  const adapter = { select: () => ({ mode: 'fixture' }), start(task, cb, actor, tools) { calls.push({ cb, tools }); return { cancel() {} }; } };
  const identity = { async actor(value) { if (!value) throw new ServiceError(401, 'Sign in to continue.'); if (value !== 'alice' && value !== 'bob') throw new ServiceError(403, 'Not admitted.'); return value === 'alice' ? alice : bob; }, async admitted(id) { return id === 'alice' || id === 'bob'; } };
  const store = new Store(await temporary(t));
  store.prFollowClaim = async () => undefined;
  const sessions = new Sessions(store, adapter, { shared: true, identity, githubPR: github });
  const id = (await sessions.create(alice)).id;
  const run = await sessions.submit(id, 'follow', 'follow-run', alice);
  const tool = name => calls[0].tools.find(item => item.name === name).handler;
  const args = { requestId: 'open', repository: 'dunalduck0/archon-lite-arena-c5', base: 'main', head: 'c5/follow', headSha: 'a'.repeat(40), title: 'Follow' };
  const parent = await tool('pr_open')(args);
  const srv = await listen({ sessions, identity, host: '127.0.0.1', port: 0, ephemeral: true });
  t.after(() => srv.close());
  const origin = `http://127.0.0.1:${srv.address().port}`;
  const get = async (path, actor = 'bob') => { const response = await fetch(`${origin}${path}`, { headers: actor ? { cookie: `c5_session=${actor}` } : {} }); return { status: response.status, body: await response.json() }; };
  const post = async (path, actor) => { const response = await fetch(`${origin}${path}`, { method: 'POST', headers: { cookie: `c5_session=${actor}`, origin } }); return { status: response.status, body: await response.json() }; };
  const path = `/api/sessions/${id}/pull-requests`;
  assert.equal((await get(path)).body.pullRequests[0].follow, undefined);
  assert.equal((await get(path)).body.pullRequests[0].mergedSha, undefined);
  await tool('pr_follow')({ intentId: parent.id, requestId: 'follow' });
  const raw = await sessions.store.raw(id, true);
  assert.equal(raw.runs[0].followId.length, 36);
  assert.equal((await get(`/api/sessions/${id}`)).body.runs[0].following, true);
  await sessions.store.change(id, session => { Object.assign(session.prFollows[0], { state: 'blocked', blocker: 'reviewer_ineligible', nextAction: 'review', observedHeadSha: 'b'.repeat(40) }); });
  const before = github.state.calls.length;
  const aliceList = await get(path, 'alice'); const bobList = await get(path);
  assert.equal(aliceList.status, 200); assert.equal(bobList.status, 200); assert.deepEqual(aliceList.body, bobList.body);
  const entry = bobList.body.pullRequests[0];
  assert.equal(entry.follow.state, 'blocked'); assert.equal(entry.follow.blocker, 'reviewer_ineligible'); assert.equal(entry.follow.nextAction, 'review');
  assert.equal(entry.follow.headSha, args.headSha); assert.equal(entry.follow.observedHeadSha, 'b'.repeat(40));
  assert.equal(entry.follow.requestId, undefined); assert.equal(entry.follow.actor, undefined);
  assert.equal(github.state.calls.length, before);
  const entries = await sessions.store.prEntries();
  entries.push({ id: 'bad-merge', sessionId: id, runId: run.id, operation: 'pr_merge', requestId: 'bad', intentId: parent.id, actor: alice, headSha: args.headSha, state: 'pending', mergedSha: 'd'.repeat(40), fieldsHash: 'hash', createdAt: new Date().toISOString() });
  entries.push({ id: 'foreign-merge', sessionId: id, runId: 'other', operation: 'pr_merge', requestId: 'foreign', intentId: parent.id, actor: bob, headSha: args.headSha, state: 'confirmed', mergedSha: 'e'.repeat(40), fieldsHash: 'hash', createdAt: new Date().toISOString() });
  await sessions.store.prWrite(entries);
  assert.equal((await get(path)).body.pullRequests[0].mergedSha, undefined);
  const mergedSha = 'c'.repeat(40);
  entries.push({ id: 'confirmed-merge', sessionId: id, runId: run.id, operation: 'pr_merge', requestId: 'confirmed', intentId: parent.id, actor: alice, headSha: args.headSha, state: 'confirmed', mergedSha, fieldsHash: 'hash', createdAt: new Date().toISOString(), confirmedAt: new Date().toISOString() });
  await sessions.store.prWrite(entries);
  const merged = (await get(path)).body.pullRequests[0];
  assert.equal(merged.mergedSha, mergedSha); assert.equal(merged.mergeHeadSha, args.headSha); assert.equal(merged.prState, 'merged');
  assert.equal(merged.lifecycle, undefined);
  assert.equal(github.state.calls.length, before);
  assert.equal((await post(`/api/sessions/${id}/runs/${run.id}/stop`, 'bob')).status, 403);
  assert.equal((await post(`/api/sessions/${id}/runs/${run.id}/stop`, 'alice')).status, 200);
  assert.equal((await get(`/api/sessions/${id}`)).body.runs[0].following, true);
  assert.equal((await get(path)).body.pullRequests[0].follow.state, 'cancelled');
  assert.equal((await post(`/api/sessions/${id}/runs/${run.id}/resume`, 'bob')).status, 403);
  assert.equal((await post(`/api/sessions/${id}/runs/${run.id}/resume`, 'alice')).status, 200);
  assert.equal((await get(path)).body.pullRequests[0].follow.state, 'waiting');
  assert.equal((await post(path, 'alice')).status, 404);
  assert.equal(github.state.calls.length, before);
});
