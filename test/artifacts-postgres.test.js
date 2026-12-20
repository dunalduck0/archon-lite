import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PostgresStore } from '../src/store/postgres/index.js';
import { Artifacts } from '../src/artifacts/index.js';
import { Sessions } from '../src/sessions/index.js';
import { ServiceError } from '../src/store/common.js';

const alice = { id: 'alice', login: 'Alice' };
const scope = { sessionId: 'session', runId: 'run', generation: 1, actor: alice, shared: true, checkAdmission: true };
const input = (requestId = 'request', title = 'Report', type = 'markdown', content = 'safe') => ({ requestId, title, type, content });
function database() {
  const store = new PostgresStore('postgres://localhost/c5');
  const state = { run: { id: 'run', author_id: 'alice', state: 'active', generation: 1 }, admitted: true, rows: [], fail: false };
  const calls = [];
  store.transaction = async (fn, readOnly) => {
    const client = { query: async (text, values) => {
      calls.push({ text, values, readOnly });
      if (text.startsWith('SELECT id FROM c5_sessions')) return { rowCount: 1 };
      if (text.startsWith('SELECT id,author_id,state,generation FROM c5_runs')) return { rowCount: state.run ? 1 : 0, rows: state.run ? [state.run] : [] };
      if (text.startsWith('SELECT admitted FROM c5_identity_roster')) return { rows: [{ admitted: state.admitted }] };
      if (text.startsWith('SELECT pg_advisory_xact_lock')) return {};
      if (text.startsWith('SELECT * FROM c5_artifacts WHERE session_id=$1 AND run_id=$2')) return { rowCount: state.rows.length, rows: state.rows };
      if (text.startsWith('SELECT * FROM c5_artifacts WHERE session_id=$1 AND id=$2')) return { rowCount: state.rows.filter(row => row.id === values[1]).length, rows: state.rows.filter(row => row.id === values[1]) };
      if (text.startsWith('SELECT * FROM c5_artifacts WHERE session_id=$1 ORDER BY')) return { rows: state.rows.slice(values[2], values[2] + values[1]) };
      if (text.startsWith('INSERT INTO c5_artifacts')) {
        if (state.fail) throw new Error('private database failure');
        const row = { id: values[0], session_id: values[1], run_id: values[2], operation: values[3], request_id: values[4], actor_id: values[5], actor_login: values[6], title: values[7], type: values[8], content: values[9], title_hash: values[10], content_hash: values[11], created_at: new Date(values[12]) };
        state.rows.push(row); return { rows: [row] };
      }
      throw new Error(`unexpected SQL ${text}`);
    } };
    return fn(client);
  };
  return { store, state, calls };
}

test('T-13 PostgreSQL registers artifacts and commits scoped replay in one transaction', async () => {
  const { store, state, calls } = database();
  assert.equal(store.artifactsSupported, true);
  const artifacts = new Artifacts(store);
  const first = await artifacts.create(input('same', 'Title', 'json', '{"token":"plain","safe":"yes"}'), scope);
  assert.equal(first.actor.id, 'alice'); assert.equal(first.runId, 'run');
  assert.deepEqual(JSON.parse(first.content), { token: '[REDACTED]', safe: 'yes' });
  const replay = await artifacts.create(input('same', 'Title', 'json', '{"token":"plain","safe":"yes"}'), scope);
  assert.equal(replay.id, first.id); assert.equal(state.rows.length, 1);
  assert.equal((await artifacts.list({ limit: 1, offset: 0 }, scope))[0].content, undefined);
  assert.equal((await artifacts.read({ id: first.id }, scope)).id, first.id);
  assert.equal(calls.some(call => call.text.includes('FOR UPDATE')), true);
  assert.equal(calls.filter(call => call.text.startsWith('SELECT admitted')).length >= 3, true);
  assert.equal(calls.some(call => call.text.startsWith('SELECT pg_advisory_xact_lock')), true);
  assert.equal(calls.some(call => call.text.startsWith('INSERT INTO c5_artifacts') && call.values[10] && call.values[11]), true);
  assert.equal(calls.some(call => call.text.startsWith('SELECT * FROM c5_artifacts WHERE session_id=$1 ORDER BY') && call.readOnly), true);
  await assert.rejects(artifacts.read({ id: 'missing' }, scope), error => error.status === 404);
  await assert.rejects(artifacts.create(input('same', 'Other'), scope), error => error.status === 409);
  await assert.rejects(artifacts.create(input('same', 'Title', 'json', '{"safe":"yes","token":"plain"}'), scope), error => error.status === 409);
  state.admitted = false;
  await assert.rejects(artifacts.create(input('denied'), scope), error => error.status === 403);
  await assert.rejects(artifacts.list({}, scope), error => error.status === 403);
  await assert.rejects(artifacts.read({ id: first.id }, scope), error => error.status === 403);
  state.admitted = true; state.run.generation = 2;
  await assert.rejects(artifacts.create(input('stale'), scope), error => error.status === 409);
  state.run.generation = 1; state.run.state = 'stopped';
  await assert.rejects(artifacts.create(input('stopped'), scope), error => error.status === 409);
  state.run.state = 'active'; state.run.author_id = 'bob';
  await assert.rejects(artifacts.create(input('author'), scope), error => error.status === 409);
});

test('T-13 PostgreSQL Store independently redacts, rolls back and never falls back', async () => {
  const { store, state } = database();
  const entry = { id: 'direct', sessionId: 'session', runId: 'run', operation: 'artifact_create', requestId: 'direct', actor: alice, title: 'Title ghp_1234567890abcdefghijklmnopqrstuvwxyz', type: 'markdown', content: 'safe ghp_abcdefghijklmnopqrstuvwxyz1234567890', createdAt: new Date().toISOString() };
  const direct = await store.artifactCreate(scope, entry);
  assert.equal(direct.title, 'Title [REDACTED]'); assert.equal(direct.content, 'safe [REDACTED]');
  assert.equal(state.rows[0].title, 'Title [REDACTED]');
  state.fail = true;
  store.transaction = async () => { throw new ServiceError(503, 'Storage unavailable.'); };
  await assert.rejects(store.artifactCreate(scope, { ...entry, id: 'failed', requestId: 'failed' }), error => error.status === 503 && error.message === 'Storage unavailable.');
  await assert.rejects(store.artifactList(scope, { limit: 20, offset: 0 }), error => error.status === 503);
  assert.equal(state.rows.length, 1);
});

test('T-13 shared Sessions allows admitted reader scope without a current turn', async () => {
  const store = new PostgresStore('postgres://localhost/c5');
  store.raw = async () => ({ id: 'session', runs: [] });
  const sessions = new Sessions(store, {}, { shared: true, identity: { store, admitted: async id => id === 'alice' } });
  const reader = await sessions.artifactReader('session', alice);
  assert.deepEqual(reader, { sessionId: 'session', actor: alice, shared: true, checkAdmission: true });
  await assert.rejects(sessions.artifactReader('session', { id: 'bob' }), error => error.status === 403);
});

test('T-13 PostgreSQL artifact schema is idempotent and failed transaction rollback is safe', async () => {
  const store = new PostgresStore('postgres://localhost/c5');
  const statements = [];
  let fail = false;
  const client = { query: async text => { statements.push(text); if (fail && text === 'COMMIT') throw new Error('private database failure'); }, release() {} };
  store.pool.connect = async () => client;
  await store.init();
  const schema = statements.find(text => text.includes('CREATE TABLE IF NOT EXISTS c5_artifacts'));
  assert.match(schema, /CREATE TABLE IF NOT EXISTS c5_artifacts/);
  assert.match(schema, /UNIQUE \(session_id,run_id,operation,request_id\)/);
  assert.match(schema, /FOREIGN KEY \(session_id,run_id\) REFERENCES c5_runs\(session_id,id\)/);
  assert.match(schema, /CREATE UNIQUE INDEX IF NOT EXISTS c5_runs_session_id_idx ON c5_runs\(session_id,id\)/);
  statements.length = 0;
  fail = true;
  await assert.rejects(store.transaction(async () => 'value'), error => error.status === 503 && error.message === 'Storage unavailable.');
  assert.deepEqual(statements, ['BEGIN', 'COMMIT', 'ROLLBACK']);
});
