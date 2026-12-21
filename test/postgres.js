import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { backupState, dockerDatabase, restoreState } from '../scripts/backup.js';
import pg from 'pg';
import express from 'express';
import { createStore } from '../src/store/index.js';
import { Sessions } from '../src/sessions/index.js';
import { safety, safetyGate } from '../src/store/common.js';
import { createAdapter } from '../src/agent/index.js';
import { listen } from '../src/web/index.js';
import { createWorktree } from '../src/agent/worktree.js';
import { GitHubPR } from '../src/pull-requests/index.js';
import { Identity } from '../src/identity/index.js';
import { measuredCapacity } from '../src/sessions/capacity.js';
import { reconcileSafety } from '../src/store/common.js';
import { identityIntegration, redactionIntegration, discoveryIntegration, toolsIntegration, memoryIntegration, artifactsIntegration, pullRequestsIntegration, questionIntegration } from './identity-postgres.js';
import './helpers.js';

const url = process.env.DATABASE_URL;
const deployment = process.env.C5_DEPLOYMENT_ID;
process.on('uncaughtException', error => { console.error((error.stack || error.message).replaceAll(url || '', '[redacted]')); process.exit(1); });
assert.ok(url && deployment, 'Ubuntu database context is required.');
const services = [];
const servers = [];
const proof = (name, data) => console.log(`PROOF: ${name} ${JSON.stringify(data)}`);
const makeStore = () => createStore({ backend: 'postgres', url });
function controlled() {
  const calls = [];
  const sdk = {
    async start() {},
    async getAuthStatus() { return { isAuthenticated: true }; },
    async createSession() {
      const call = { aborted: 0, disconnected: 0 };
      calls.push(call);
      return {
        on(fn) { call.listener = fn; },
        async sendAndWait() { return new Promise(resolve => { call.finish = resolve; }); },
        async abort() { call.aborted++; },
        async disconnect() { call.disconnected++; }
      };
    },
    async stop() {}
  };
  const adapter = createAdapter({ mode: 'sdk', sdk });
  const start = adapter.start;
  const callbacks = [];
  adapter.start = (task, callback) => {
    callbacks.push({ task, callback });
    return start(task, callback);
  };
  return { adapter, calls, callbacks };
}
function service(store, fake) { const sessions = new Sessions(store, fake.adapter); services.push(sessions); return sessions; }
async function web(sessions) {
  const server = await listen({ sessions, host: '127.0.0.1', port: 0, ephemeral: true });
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
}
async function http(origin, path, method = 'GET', body) {
  const response = await fetch(`${origin}${path}`, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(8000) });
  return { status: response.status, body: await response.json() };
}
async function until(check) {
  for (let i = 0; i < 100; i++) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 30)); }
  throw new Error('Timed out waiting for controlled SDK dispatch.');
}
async function helper(action) {
  const child = spawn(process.execPath, ['scripts/ubuntu-remote.js', action, deployment], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  const [code] = await once(child, 'close');
  assert.equal(code, 0, output.replaceAll(url, '[redacted]'));
  assert.match(output, /C5_JSON:/);
}
async function activeRecovery() {
  const observer = new pg.Client({ connectionString: url }); await observer.connect();
  const sdkId = `sdk-${randomUUID()}`; const calls = [];
  const sdk = {
    async start() {}, async stop() {},
    async createSession() { const call = { type: 'create', prompts: [] }; calls.push(call); return session(call); },
    async resumeSession(id) { const call = { type: 'resume', id, prompts: [] }; calls.push(call); return session(call); }
  };
  const session = call => ({ sessionId: sdkId, async sendAndWait(value) { call.prompts.push(value.prompt); return new Promise(() => {}); }, async abort() {}, async disconnect() {} });
  const first = new Sessions(makeStore(), createAdapter({ mode: 'sdk', sdk }));
  await first.init();
  const id = (await first.create()).id;
  const run = await first.submit(id, 'registered active', 'registered');
  await until(() => calls[0]?.prompts.length);
  await first.recordVerification(id, run.id, 0, { id: 'operator' }, 'worktree_test', 'passed');
  const registered = await observer.query('SELECT sdk_session_id,actor_id FROM c5_sdk_files WHERE session_id=$1 AND run_id=$2', [id, run.id]);
  assert.deepEqual(registered.rows, [{ sdk_session_id: sdkId, actor_id: 'operator' }]);
  const verification = await observer.query('SELECT text FROM c5_events WHERE run_id=$1 AND text=$2', [run.id, 'Verification: worktree_test=passed.']);
  assert.equal(verification.rowCount, 1);
  await first.close();
  const restored = new Sessions(makeStore(), createAdapter({ mode: 'sdk', sdk }));
  await restored.init();
  await until(() => calls[1]?.prompts.length);
  assert.equal(calls[1].type, 'resume');
  assert.equal(calls[1].id, sdkId);
  assert.match(calls[1].prompts[0], /Reconcile outstanding GitHub actions/);
  assert.equal((await restored.load(id)).runs[0].state, 'active');
  await restored.close();
  await observer.end();
  return { sessionId: id, runId: run.id, sdkSessionId: sdkId, registered: registered.rows[0], verification: verification.rowCount, resumed: calls[1].type };
}
async function feedbackIntegration() {
  const observer = new pg.Client({ connectionString: url }); await observer.connect();
  const calls = [];
  const adapter = { select: () => ({ mode: 'fixture' }), start(task, cb, author) { const call = { task, cb, author }; calls.push(call); return { cancel() {} }; } };
  const options = { shared: true, identity: { admitted: async () => true }, worktree: {} };
  const first = new Sessions(makeStore(), adapter, options);
  const actor = { id: 'alice', login: 'dunalduck0' };
  const id = (await first.create(actor)).id;
  const run = await first.submit(id, 'feedback integration', 'feedback-integration', actor);
  const follow = { id: randomUUID(), sessionId: id, runId: run.id, generation: 0, actor, intentId: randomUUID(), pr: { number: 3 }, headSha: 'a'.repeat(40), blocker: 'checks_failing' };
  await first.store.change(id, session => { session.runs[0].state = 'waiting'; session.runs[0].followId = follow.id; });
  await first.releaseFollowModel(id, run.id, 0);
  assert.equal(await first.dispatchFeedback(follow), true);
  assert.equal(calls[1].author.id, 'alice');
  assert.match(calls[1].task, /checks_failing/);
  const marker = `PR feedback ${follow.id}: checks_failing ${follow.headSha}.`;
  assert.equal((await observer.query('SELECT text FROM c5_events WHERE run_id=$1 AND text=$2', [run.id, marker])).rowCount, 1);
  await calls[1].cb({ type: 'result', text: 'feedback handled' });
  assert.equal((await observer.query('SELECT state FROM c5_runs WHERE id=$1', [run.id])).rows[0].state, 'waiting');
  const second = new Sessions(makeStore(), adapter, options);
  assert.equal(await second.dispatchFeedback(follow), false);
  assert.equal(calls.length, 2);
  await first.close(); await second.close(); await observer.end();
  return { sessionId: id, runId: run.id, followId: follow.id, marker: true, dispatched: calls.length - 1, replay: false };
}
async function commentIntegration() {
  const observer = new pg.Client({ connectionString: url }); await observer.connect();
  const adapter = { select: () => ({ mode: 'fixture' }), start() { return { cancel() {} }; } };
  let remote = null;
  const githubPR = { async open(value) { return { number: 3, url: `https://github.com/${value.repository}/pull/3` }; }, async commentFind() { return remote ? { found: true, id: remote } : { found: false, definitive: true }; }, async comment() { remote = 19; throw new Error('lost response'); } };
  const sessions = new Sessions(makeStore(), adapter, { shared: true, identity: { admitted: async () => true }, githubPR });
  const actor = { id: 'alice', login: 'dunalduck0' };
  const id = (await sessions.create(actor)).id;
  const run = await sessions.submit(id, 'comment integration', 'comment-integration', actor);
  const scope = await sessions.prScope(id, run.id, 0, actor);
  const opened = await sessions.pullRequests.open({ requestId: 'open-comment', repository: 'dunalduck0/archon-lite-arena-c5', base: 'main', head: 'c5/comment', headSha: 'a'.repeat(40), title: 'Comment integration' }, scope);
  const repair = await sessions.prReviewScope(id, run.id, 0, actor);
  await assert.rejects(sessions.pullRequests.repair({ intentId: opened.id, requestId: 'comment', comment: 'No code change needed.' }, repair), /GitHub PR adapter unavailable/);
  assert.equal((await observer.query("SELECT state FROM c5_pull_requests WHERE operation='pr_comment' AND run_id=$1", [run.id])).rows[0].state, 'pending');
  await sessions.stop(id, run.id, actor);
  await sessions.pullRequests.recover();
  assert.deepEqual((await observer.query("SELECT state,data->>'commentId' AS comment FROM c5_pull_requests WHERE operation='pr_comment' AND run_id=$1", [run.id])).rows, [{ state: 'confirmed', comment: '19' }]);
  await sessions.close(); await observer.end();
  return { sessionId: id, runId: run.id, intentId: opened.id, state: 'confirmed', commentId: '19' };
}
async function safetyIntegration() {
  const first = makeStore(); const second = makeStore();
  assert.equal(await safety(first), undefined);
  const root = await mkdtemp(join(tmpdir(), 'c5-safety-')); const source = join(root, 'source'); const repository = 'fixture/safety'; const actor = { id: `safety-${randomUUID()}`, login: 'Safety actor' };
  if (!await first.admit(actor)) {
    const disposable = (await first.roster()).find(value => !/^\d+$/.test(value.id));
    assert.ok(disposable); await first.revoke(disposable.id); assert.equal(await first.admit(actor), true);
  }
  const reader = new Identity(first);
  const browser = (await reader.finish(actor)).token;
  const realWeb = await listen({ sessions: new Sessions(first, { select: () => ({ mode: 'fixture' }), start() { return { cancel() {} }; } }, { shared: true, identity: reader }), identity: reader, host: '127.0.0.1', port: 0, ephemeral: true });
  const realOrigin = `http://127.0.0.1:${realWeb.address().port}`;
  const protectedRead = async () => (await fetch(`${realOrigin}/api/identity`, { headers: { Cookie: `c5_session=${browser}` } })).status;
  await mkdir(source);
  const git = async (...args) => { const child = spawn('git', args, { stdio: 'ignore' }); const [code] = await once(child, 'close'); assert.equal(code, 0); };
  await git('init', '-b', 'main', source); await git('-C', source, 'remote', 'add', 'origin', `https://github.com/${repository}.git`);
  await writeFile(join(source, 'tracked.txt'), 'base'); await git('-C', source, 'add', '.'); await git('-C', source, '-c', 'user.name=C5', '-c', 'user.email=c5@example.test', 'commit', '-m', 'fixture');
  const other = { id: `safety-other-${randomUUID()}`, login: 'Safety other' };
  const policy = [{ id: actor.id, repository }, { id: other.id, repository }];
  const worktree = createWorktree({ root: join(root, 'trees'), sources: { [repository]: source }, policy, store: first });
  const scope = owner => ({ sessionId: 'safety-proof', runId: 'run', actor: owner, generation: 0 });
  await worktree.allocate(scope(actor));
  const image = spawn('docker', ['image', 'inspect', 'node:24-bookworm'], { stdio: 'ignore' });
  const [imageCode] = await once(image, 'close');
  if (imageCode !== 0) throw new Error('Owned Ubuntu Docker image node:24-bookworm is unavailable.');
  const container = await worktree.execute(scope(actor), 'status');
  assert.equal(container.code, 0, container.stderr);
  await assert.rejects(createWorktree({ root: join(root, 'trees'), sources: { [repository]: source }, policy, store: second }).allocate(scope(other)), error => error.status === 409);
  assert.deepEqual(await safety(second), { suspended: true, reason: 'isolation' });
  await assert.rejects(safetyGate(second), /suspended/);
  const github = new GitHubPR({ identity: { store: second }, fetcher: () => { throw new Error('must not call GitHub'); } });
  await assert.rejects(github.request('fixture', '/repos/fixture/safety', { method: 'POST' }), error => error.status === 503);
  const identity = new Identity(second, { seed: [{ id: 'new-safety-account' }] });
  await assert.rejects(identity.init(), error => error.status === 503);
  const gate = express(); gate.post('/probe-new-admission', async (_request, response) => { try { await identity.init(); response.sendStatus(200); } catch (error) { response.status(error.status || 500).json({ status: error.status }); } });
  const gateServer = await new Promise(resolve => { const server = gate.listen(0, '127.0.0.1', () => resolve(server)); });
  const transport = await fetch(`http://127.0.0.1:${gateServer.address().port}/probe-new-admission`, { method: 'POST' });
  assert.equal(transport.status, 503); assert.equal(await protectedRead(), 200);
  gateServer.closeAllConnections?.(); await new Promise(resolve => gateServer.close(resolve));
  realWeb.closeAllConnections?.(); await new Promise(resolve => realWeb.close(resolve));
  const observer = new pg.Client({ connectionString: url }); await observer.connect();
  const row = (await observer.query('SELECT reason FROM c5_safety WHERE id=1')).rows[0];
  proof('isolation', { docker: 'node:24-bookworm', status: container.code, mismatch: 409, githubWrite: 503, newAdmission: 503, http: transport.status, httpProbe: 'test wrapper calling real Identity.init', protectedRead: 200, sql: row });
  const third = makeStore(); assert.deepEqual(await safety(third), { suspended: true, reason: 'isolation' });
  proof('isolation-restart', { store: 'new PostgreSQL client', suspension: await safety(third) });
  await observer.end(); await worktree.cancel(scope(actor)); await worktree.recover(); await rm(root, { recursive: true, force: true });
  await first.close(); await second.close(); await third.close();
}
async function backupRecovery() {
  const root = await mkdtemp(join(tmpdir(), 'c5-backup-')); const data = join(root, 'data'); const destination = join(root, 'backup'); const source = join(root, 'source');
  const container = `c5-postgres-${deployment}`; const target = 'c5-postgres-backup';
  const command = async (operation, name) => {
    const child = spawn('docker', ['exec', container, operation, '-U', 'c5-postgres', name], { stdio: 'ignore' });
    const [code] = await once(child, 'close'); assert.equal(code, 0);
  };
  let created = false;
  const git = async (...args) => {
    const child = spawn('git', args, { stdio: ['ignore', 'pipe', 'pipe'] }); let output = '';
    child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
    const [code] = await once(child, 'close'); assert.equal(code, 0, output); return output;
  };
  await mkdir(source); await mkdir(join(data, 'worktrees'), { recursive: true });
  await git('init', '-b', 'main', source);
  await writeFile(join(source, 'tracked.txt'), 'initial');
  await git('-C', source, 'add', 'tracked.txt');
  await git('-C', source, '-c', 'user.name=C5', '-c', 'user.email=c5@example.test', 'commit', '-m', 'initial');
  const tree = join(data, 'worktrees', 'run');
  await git('-C', source, 'worktree', 'add', '-b', 'c5/backup', tree);
  await writeFile(join(tree, 'tracked.txt'), 'retained worktree edit');
  await writeFile(join(data, 'identity-grant.key'), 'protected-test-key', { mode: 0o600 });
  try {
    await command('createdb', target);
    created = true;
    await backupState({ data, destination, database: dockerDatabase(container) });
    const dump = await import('node:fs/promises').then(fs => fs.stat(join(destination, 'database.dump')));
    proof('pg_dump', { format: 'custom', bytes: dump.size, protectedKey: true });
    await rename(data, join(root, 'old-data'));
    await restoreState({ data, destination, database: dockerDatabase(container, target) });
    assert.equal(await readFile(join(data, 'identity-grant.key'), 'utf8'), 'protected-test-key');
    assert.equal(await readFile(join(tree, 'tracked.txt'), 'utf8'), 'retained worktree edit');
    assert.match(await git('-C', tree, 'status', '--short'), / M tracked.txt/);
    const restoredUrl = new URL(url); restoredUrl.pathname = `/${target}`;
    const observer = new pg.Client({ connectionString: restoredUrl.toString() }); await observer.connect();
    const result = await observer.query('SELECT id FROM c5_sessions WHERE id=$1', [session]);
    assert.equal(result.rows[0].id, session);
    assert.deepEqual((await observer.query('SELECT id FROM c5_restore_fence')).rows, [{ id: 1 }]);
    const restoredStore = createStore({ backend: 'postgres', url: restoredUrl.toString() });
    await assert.rejects(safetyGate(restoredStore), /restore reconciliation/);
    assert.equal(await reconcileSafety(restoredStore), undefined);
    assert.deepEqual((await observer.query('SELECT id FROM c5_restore_fence')).rows, []);
    proof('pg_restore', { exit: 0, restoredSession: result.rows[0].id, fence: '503 until explicit reconciliation', outstanding: 0, after: 'cleared', retainedWorktree: 'tracked.txt', protectedKey: true });
    await restoredStore.close(); await observer.end();
  } finally {
    if (created) await command('dropdb', target);
    await rm(root, { recursive: true, force: true });
  }
}
async function capacityIntegration() {
  const cpu = os.availableParallelism(); const memory = os.freemem(); const limit = measuredCapacity();
  assert.equal(limit, Math.max(1, Math.min(cpu, Math.floor(memory / (256 * 1024 * 1024)))));
  const calls = []; const adapter = { select: () => ({ mode: 'fixture' }), start(task, cb) { calls.push({ task, cb }); return { cancel() {} }; } };
  const first = new Sessions(makeStore(), adapter, { shared: true, identity: { admitted: async () => true }, capacity: () => 1 });
  const actor = { id: 'capacity', login: 'Capacity' };
  const a = (await first.create(actor)).id; const b = (await first.create(actor)).id;
  const one = await first.submit(a, 'capacity-one', 'capacity-one', actor); const two = await first.submit(b, 'capacity-two', 'capacity-two', actor);
  assert.equal(one.state, 'active'); assert.equal(two.state, 'queued');
  await first.stop(a, one.id, actor);
  await until(async () => (await first.load(b)).runs[0].state === 'active');
  proof('capacity', { cpu, freeBytes: memory, perRunBytes: 256 * 1024 * 1024, derived: limit, queue: two.state, released: 'active', separateSessions: true, sdk: 'fixture only' });
  await first.close();
}
const failure = 'private-value-123 https://private.example/path';
const a = controlled(); const b = controlled();
const first = makeStore(); const second = makeStore();
await first.init(); await first.init();
await second.init();
const sa = service(first, a); const sb = service(second, b);
const origin = await web(sa);
assert.deepEqual(await http(origin, '/health'), { status: 200, body: { ok: true } });
const created = await http(origin, '/api/sessions', 'POST', {});
assert.equal(created.status, 201);
const session = created.body.id;
const other = (await sb.create()).id;
assert.equal((await http(origin, '/api/sessions')).body.sessions.length, 2);
assert.equal((await http(origin, '/api/sessions/bad%20id')).status, 400);
assert.equal((await http(origin, '/api/sessions/missing')).status, 404);
assert.equal((await http(origin, `/api/sessions/${session}/tasks`, 'POST', { task: '' })).status, 400);

const both = await Promise.allSettled([sa.submit(session, 'same', 'shared'), sb.submit(session, 'same', 'shared')]);
assert.ok(both.every(item => item.status === 'fulfilled'));
const run = both[0].value;
assert.equal(run.id, both[1].value.id);
assert.equal(a.callbacks.length + b.callbacks.length, 1);
const owner = a.callbacks.length ? { sessions: sa, fake: a } : { sessions: sb, fake: b };
const competing = await Promise.allSettled([sa.submit(session, 'distinct-a', 'distinct-a'), sb.submit(session, 'distinct-b', 'distinct-b')]);
assert.deepEqual(competing.map(item => item.status === 'rejected' ? item.reason.status : item.value.state), [409, 409]);
assert.equal((await (owner.fake === a ? sb : sa).submit(session, 'discarded original response', 'shared')).id, run.id);
assert.equal(a.callbacks.length + b.callbacks.length, 1);
assert.equal((await sb.submit(other, 'another session', 'shared')).requestId, 'shared');
await sb.stop(other, (await sb.load(other)).runs[0].id);
await until(() => owner.fake.calls.length === 1);
const callback = owner.fake.callbacks[0].callback;
await until(async () => (await sa.load(session)).runs[0].events.length === 1);
await callback({ type: 'progress', text: 'ordered-1' });
await callback({ type: 'progress', text: 'ordered-2' });
const ordered = (await http(origin, `/api/sessions/${session}`)).body.runs[0];
assert.deepEqual(ordered.events, [{ seq: 1, type: 'progress', text: 'Copilot SDK is processing the task.' }, { seq: 2, type: 'progress', text: 'ordered-1' }, { seq: 3, type: 'progress', text: 'ordered-2' }]);
const sql = new pg.Client({ connectionString: url });
await sql.connect();
await assert.rejects(sql.query('INSERT INTO c5_sessions (id,created_at) VALUES ($1,now())', [session]), error => error.code === '23505');
await assert.rejects(sql.query('INSERT INTO c5_runs (id,session_id,ordinal,task,state,mode,created_at) VALUES ($1,$2,$3,$4,$5,$6,now())', [run.id, other, 1, 'bad', 'active', 'sdk']), error => error.code === '23505');
await assert.rejects(sql.query('INSERT INTO c5_runs (id,session_id,ordinal,request_id,task,state,mode,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,now())', ['duplicate-request', session, 9, 'shared', 'bad', 'active', 'sdk']), error => error.code === '23505');
await assert.rejects(sql.query('INSERT INTO c5_events (run_id,seq,type,text) VALUES ($1,$2,$3,$4)', [run.id, 1, 'progress', 'duplicate']), error => error.code === '23505');
await sql.query(`CREATE FUNCTION c5_rollback() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.task = 'rollback' THEN RAISE EXCEPTION 'private rollback detail'; END IF; RETURN NEW; END; $$;
CREATE TRIGGER c5_rollback AFTER INSERT ON c5_runs FOR EACH ROW EXECUTE FUNCTION c5_rollback()`);
const rolled = (await sa.create()).id;
await assert.rejects(sa.submit(rolled, 'rollback', 'rollback'), error => error.status === 503 && error.message === 'Storage unavailable.');
assert.deepEqual((await sa.load(rolled)).runs, []);
assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_runs WHERE session_id=$1', [rolled])).rows[0].count, 0);
assert.equal(a.callbacks.length + b.callbacks.length, 2);
await sql.query('DROP TRIGGER c5_rollback ON c5_runs; DROP FUNCTION c5_rollback()');
await assert.rejects(sa.submit(session, 'invalid', 'bad id'), error => error.status === 400);
await assert.rejects(sa.stop(session, 'missing'), error => error.status === 404);
if (owner.fake === a) assert.equal((await http(origin, `/api/sessions/${session}/runs/${run.id}/stop`, 'POST', {})).status, 200);
else await owner.sessions.stop(session, run.id);
const stopped = (await sa.load(session)).runs[0];
assert.equal(stopped.state, 'stopped');
assert.equal(stopped.reason, 'Stopped by the operator.');
await callback({ type: 'progress', text: 'late-progress' });
await callback({ type: 'result', text: 'late-result' });
owner.fake.calls[0].listener({ type: 'assistant.message_delta', data: { deltaContent: 'late-sdk' } });
assert.deepEqual((await sa.load(session)).runs[0], stopped);
assert.equal((await sql.query('SELECT count(*)::int AS count FROM c5_events WHERE run_id=$1', [run.id])).rows[0].count, 3);
assert.equal((await http(origin, `/api/sessions/${session}/runs/${run.id}/stop`, 'POST', {})).status, 409);
const failed = await sa.submit(session, 'fails', 'failed');
await until(() => a.calls.length === (owner.fake === a ? 2 : 1));
await a.callbacks.at(-1).callback({ type: 'failure', text: failure });
assert.equal((await sa.load(session)).runs.at(-1).reason, 'Agent execution failed. Please retry with a new task.');
assert.equal(JSON.stringify(await sa.load(session)).includes(failure), false);
assert.equal((await sa.submit(session, 'retry', 'failed')).id, failed.id);
const active = await sa.submit(session, 'interrupted', 'interrupt');
await until(() => a.calls.length === (owner.fake === a ? 3 : 2));
assert.equal((await sa.load(session)).runs.at(-1).state, 'active');

await sql.end();
await helper('db-stop');
for (const [path, method, body] of [
  ['/health', 'GET'], ['/api/sessions', 'GET'], [`/api/sessions/${session}`, 'GET'],
  [`/api/sessions/${session}/tasks`, 'POST', { task: 'outage', requestId: 'outage' }],
  [`/api/sessions/${session}/runs/${active.id}/stop`, 'POST', {}]
]) {
  const response = await http(origin, path, method, body);
  assert.equal(response.status, 503, path);
  assert.equal(response.body.error, 'Storage unavailable.');
}
await helper('db-restart');
assert.equal((await http(origin, '/health')).status, 200);
assert.deepEqual((await sa.load(session)).runs[0], stopped);
assert.equal((await sa.load(session)).runs.at(-1).state, 'active');
const restarted = makeStore();
await restarted.recover();
assert.equal((await restarted.raw(session)).runs.at(-1).state, 'interrupted');
assert.equal((await restarted.raw(session)).runs.at(-1).reason, 'Service restarted while this run was active; it was not retried.');
assert.deepEqual((await restarted.raw(session)).runs[0], stopped);
assert.equal((await restarted.raw(session)).runs.at(-2).state, 'failed');
assert.equal((await sa.submit(session, 'retry interruption', 'interrupt')).id, active.id);
assert.equal(a.callbacks.length + b.callbacks.length, 4);
assert.deepEqual((await first.raw(session)).runs[0], stopped);
const ca = controlled(); const cb = controlled();
const sa2 = service(makeStore(), ca); const sb2 = service(makeStore(), cb);
const distinct = (await sa2.create()).id;
const contentions = await Promise.allSettled([sa2.submit(distinct, 'distinct-a', 'a'), sb2.submit(distinct, 'distinct-b', 'b')]);
assert.deepEqual(contentions.map(item => item.status === 'fulfilled' ? 201 : item.reason.status).sort(), [201, 409]);
assert.equal(ca.callbacks.length + cb.callbacks.length, 1);
const winner = contentions[0].status === 'fulfilled' ? sa2 : sb2;
await winner.stop(distinct, (await winner.load(distinct)).runs[0].id);
await redactionIntegration(url);
await discoveryIntegration(url);
await toolsIntegration(url);
await questionIntegration(url);
await memoryIntegration(url);
await artifactsIntegration(url);
await pullRequestsIntegration(url);
await identityIntegration(url, helper);
proof('sdk-recovery', await activeRecovery());
proof('feedback', await feedbackIntegration());
proof('comment', await commentIntegration());
await backupRecovery();
await capacityIntegration();
await safetyIntegration();
console.log('STORE_PASS: independent clients / duplicate and conflict / SQL uniqueness / ordered events / rollback and no dispatch / live 503 / restore / Stop late callback / restart no replay / redacted SQL and legacy retries / discovery creator, participants and filters / identity opaque hash, stable rename, browser logout, OAuth failures, origin, racing cap and revoked polling / shared turns, FIFO, immutable authors, Resume and queued recovery / registered active SDK exact ID restart / durable feedback dispatch and replay / PR comment recovery / real PostgreSQL backup restore and retained protected key and worktree data / durable safety suspension');

for (const server of servers) { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); }
for (const sessions of services) await sessions.close();
await restarted.close();
