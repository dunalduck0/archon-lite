import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { createStore } from '../src/store/index.js';
import { Sessions } from '../src/sessions/index.js';
import { GitHubOAuth, Identity, syntheticRoster } from '../src/identity/index.js';
import { listen } from '../src/web/index.js';
import { Memory } from '../src/memory/index.js';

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
    const oauth = new GitHubOAuth({ standIn: true });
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
    const beforeCount = calls.length;
    await sessions.stop(concurrent, leading.id, { id: 'alice' });
    assert.equal(calls.length, beforeCount + 1);
    assert.equal(calls.at(-1).task, 'one');
    await calls.at(-1).cb({ type: 'result', text: 'one done' });
    assert.equal(calls.at(-1).task, 'two');
    await calls.at(-1).cb({ type: 'result', text: 'two done' });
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
