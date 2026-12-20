import { createRequire } from 'node:module';
import { ServiceError, validId } from '../common.js';

const interrupted = 'Service restarted while this run was active; it was not retried.';
const unavailable = () => new ServiceError(503, 'Storage unavailable.');
const missing = () => new ServiceError(404, 'Session or run not found.');
const invalid = () => new ServiceError(400, 'Invalid session or run ID.');
const conflict = () => new ServiceError(409, 'Session, run or request already exists.');
const schema = `
CREATE TABLE IF NOT EXISTS c5_sessions (id text PRIMARY KEY, created_at timestamptz NOT NULL, turn_id text, turn_login text);
CREATE TABLE IF NOT EXISTS c5_runs (
  id text PRIMARY KEY, session_id text NOT NULL REFERENCES c5_sessions(id) ON DELETE CASCADE,
  ordinal integer NOT NULL, request_id text, task text NOT NULL, state text NOT NULL,
  mode text NOT NULL, reason text, created_at timestamptz NOT NULL, author_id text, author_login text, queue_order bigint, generation integer NOT NULL DEFAULT 0,
  UNIQUE (session_id, ordinal), UNIQUE (session_id, request_id)
);
ALTER TABLE c5_sessions ADD COLUMN IF NOT EXISTS turn_id text;
ALTER TABLE c5_sessions ADD COLUMN IF NOT EXISTS turn_login text;
ALTER TABLE c5_runs ADD COLUMN IF NOT EXISTS author_id text;
ALTER TABLE c5_runs ADD COLUMN IF NOT EXISTS author_login text;
ALTER TABLE c5_runs ADD COLUMN IF NOT EXISTS queue_order bigint;
ALTER TABLE c5_runs ADD COLUMN IF NOT EXISTS generation integer NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS c5_events (
  run_id text NOT NULL REFERENCES c5_runs(id) ON DELETE CASCADE, seq integer NOT NULL CHECK (seq > 0),
  type text NOT NULL, text text NOT NULL, PRIMARY KEY (run_id, seq)
);
CREATE TABLE IF NOT EXISTS c5_identity_roster (
  id text PRIMARY KEY, login text NOT NULL, admitted boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS c5_identity_browsers (
  hash text PRIMARY KEY, account text NOT NULL REFERENCES c5_identity_roster(id), expires timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS c5_identity_oauth (
  hash text PRIMARY KEY, verifier text NOT NULL, origin text NOT NULL, expires timestamptz NOT NULL
);
CREATE OR REPLACE FUNCTION c5_identity_cap() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.admitted THEN
    PERFORM pg_advisory_xact_lock(1700321051);
    IF (SELECT count(*) FROM c5_identity_roster WHERE admitted AND id <> NEW.id) >= 10 THEN
      RAISE EXCEPTION 'Identity roster maximum is 10.' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS c5_identity_cap_trigger ON c5_identity_roster;
CREATE TRIGGER c5_identity_cap_trigger BEFORE INSERT OR UPDATE OF admitted ON c5_identity_roster
FOR EACH ROW EXECUTE FUNCTION c5_identity_cap();`;

function normalize(error) {
  if (error instanceof ServiceError) return error;
  if (error?.code === '23505') return conflict();
  if (error?.code === '23514' || error?.code === '23503') return unavailable();
  return unavailable();
}
function validate(id) { if (!validId(id)) throw invalid(); }
function runFrom(row) {
  const run = { id: row.id, task: row.task, state: row.state, mode: row.mode, events: [], createdAt: row.created_at.toISOString() };
  if (row.request_id !== null) run.requestId = row.request_id;
  if (row.reason !== null) run.reason = row.reason;
  if (row.author_id !== null) run.author = { id: row.author_id, ...(row.author_login !== null ? { login: row.author_login } : {}) };
  if (row.queue_order !== null) run.queueOrder = Number(row.queue_order);
  if (row.generation) run.generation = row.generation;
  return run;
}
function sessionFrom(row) { return { id: row.id, createdAt: row.created_at.toISOString(), runs: [], ...(row.turn_id !== null && row.turn_id !== undefined ? { turnHolder: { id: row.turn_id, ...(row.turn_login !== null ? { login: row.turn_login } : {}) } } : {}) }; }

export class PostgresStore {
  constructor(url, { timeout = 5000 } = {}) {
    if (typeof url !== 'string' || !url) throw new Error('DATABASE_URL is required for STORE_BACKEND=postgres.');
    try { const parsed = new URL(url); if (!['postgres:', 'postgresql:'].includes(parsed.protocol) || !parsed.hostname) throw new Error(); }
    catch { throw new Error('DATABASE_URL must be a PostgreSQL URL.'); }
    const { Pool } = createRequire(import.meta.url)('pg');
    this.pool = new Pool({ connectionString: url, max: 8, connectionTimeoutMillis: timeout, query_timeout: timeout, statement_timeout: timeout, idleTimeoutMillis: 30000, allowExitOnIdle: true });
    this.pool.on('error', () => {});
  }
  async query(text, values) {
    try { return await this.pool.query(text, values); } catch (error) { throw normalize(error); }
  }
  async transaction(fn, readOnly = false) {
    let client;
    try {
      client = await this.pool.connect();
      await client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      throw normalize(error);
    } finally { if (client) client.release(); }
  }
  async init() {
    await this.transaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(1700321050)');
      await client.query(schema);
    });
  }
  async health() { await this.query('SELECT 1'); }
  async close() { await this.pool.end(); }
  async roster() {
    const result = await this.query('SELECT id,login FROM c5_identity_roster WHERE admitted=true ORDER BY id');
    return result.rows;
  }
  async account(id) {
    const result = await this.query('SELECT id,login,admitted FROM c5_identity_roster WHERE id=$1', [id]);
    return result.rows[0];
  }
  async accountLogin(id, login) {
    await this.query('UPDATE c5_identity_roster SET login=$2 WHERE id=$1 AND admitted=true', [id, login]);
  }
  async admit({ id, login }) {
    return this.transaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(1700321051)');
      const existing = await client.query('SELECT admitted FROM c5_identity_roster WHERE id=$1', [id]);
      if (existing.rowCount) return true;
      const count = await client.query('SELECT count(*)::int AS count FROM c5_identity_roster WHERE admitted=true');
      if (count.rows[0].count >= 10) return false;
      await client.query('INSERT INTO c5_identity_roster (id,login) VALUES ($1,$2)', [id, login || id]);
      return true;
    });
  }
  async revoke(id) { await this.query('UPDATE c5_identity_roster SET admitted=false WHERE id=$1', [id]); }
  async browser(hash) {
    const result = await this.query('SELECT account,expires FROM c5_identity_browsers WHERE hash=$1', [hash]);
    return result.rows[0];
  }
  async createBrowser(value) { await this.query('INSERT INTO c5_identity_browsers (hash,account,expires) VALUES ($1,$2,$3)', [value.hash, value.account, value.expires]); }
  async deleteBrowser(hash) { await this.query('DELETE FROM c5_identity_browsers WHERE hash=$1', [hash]); }
  async oauthState(value) { await this.query('INSERT INTO c5_identity_oauth (hash,verifier,origin,expires) VALUES ($1,$2,$3,$4)', [value.hash, value.verifier, value.origin, value.expires]); }
  async consumeOAuth(hash) {
    const result = await this.query('DELETE FROM c5_identity_oauth WHERE hash=$1 RETURNING hash,verifier,origin,expires', [hash]);
    return result.rows[0];
  }
  async read(client, id, lock = false) {
    validate(id);
    const session = await client.query(`SELECT id, created_at, turn_id, turn_login FROM c5_sessions WHERE id=$1${lock ? ' FOR UPDATE' : ''}`, [id]);
    if (!session.rowCount) throw missing();
    const value = sessionFrom(session.rows[0]);
    const runs = await client.query('SELECT * FROM c5_runs WHERE session_id=$1 ORDER BY ordinal', [id]);
    const events = await client.query('SELECT e.run_id, e.seq, e.type, e.text FROM c5_events e JOIN c5_runs r ON r.id=e.run_id WHERE r.session_id=$1 ORDER BY e.run_id, e.seq', [id]);
    const byId = new Map();
    for (const row of runs.rows) { const run = runFrom(row); value.runs.push(run); byId.set(run.id, run); }
    for (const row of events.rows) byId.get(row.run_id).events.push({ seq: row.seq, type: row.type, text: row.text });
    return value;
  }
  async raw(id) {
    validate(id);
    return this.transaction(client => this.read(client, id), true);
  }
  async load(id) {
    validate(id);
    return this.transaction(async client => {
      const value = await this.read(client, id, true);
      for (const run of value.runs) if (run.state === 'active') {
        run.state = 'interrupted'; run.reason = interrupted;
        await client.query('UPDATE c5_runs SET state=$2, reason=$3 WHERE id=$1', [run.id, run.state, run.reason]);
      }
      return value;
    });
  }
  async list() {
    const result = await this.query('SELECT id, created_at FROM c5_sessions ORDER BY created_at DESC, id DESC');
    return result.rows.map(({ id, created_at }) => ({ id, createdAt: created_at.toISOString() }));
  }
  async create({ id, createdAt = new Date().toISOString(), actor }) {
    validate(id);
    return this.transaction(async client => {
      const result = await client.query('INSERT INTO c5_sessions (id, created_at, turn_id, turn_login) VALUES ($1,$2,$3,$4) RETURNING id,created_at,turn_id,turn_login', [id, createdAt, actor?.id ?? null, actor?.login ?? null]);
      return sessionFrom(result.rows[0]);
    });
  }
  async change(id, fn) {
    validate(id);
    return this.transaction(async client => {
      const before = await this.read(client, id, true);
      const value = structuredClone(before);
      await fn(value);
      if (value.id !== id) throw invalid();
      if (value.createdAt !== before.createdAt) await client.query('UPDATE c5_sessions SET created_at=$2 WHERE id=$1', [id, value.createdAt]);
      if (JSON.stringify(value.turnHolder) !== JSON.stringify(before.turnHolder)) await client.query('UPDATE c5_sessions SET turn_id=$2,turn_login=$3 WHERE id=$1', [id, value.turnHolder?.id ?? null, value.turnHolder?.login ?? null]);
      const previous = new Map(before.runs.map(run => [run.id, run]));
      const current = new Set();
      for (const [ordinal, run] of value.runs.entries()) {
        if (!validId(run.id) || current.has(run.id)) throw conflict();
        current.add(run.id);
        if (run.requestId !== undefined && (run.requestId !== null && !validId(run.requestId))) throw invalid();
        const old = previous.get(run.id);
        if (!old) {
          await client.query('INSERT INTO c5_runs (id,session_id,ordinal,request_id,task,state,mode,reason,created_at,author_id,author_login,queue_order,generation) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
            [run.id, id, ordinal, run.requestId ?? null, run.task, run.state, run.mode, run.reason ?? null, run.createdAt, run.author?.id ?? null, run.author?.login ?? null, run.queueOrder ?? null, run.generation ?? 0]);
        } else if (['requestId', 'task', 'state', 'mode', 'reason', 'createdAt', 'author', 'queueOrder', 'generation'].some(key => JSON.stringify(run[key]) !== JSON.stringify(old[key]))) {
          if (run.requestId !== old.requestId) throw conflict();
          if (JSON.stringify(run.author) !== JSON.stringify(old.author)) throw conflict();
          await client.query('UPDATE c5_runs SET task=$2,state=$3,mode=$4,reason=$5,created_at=$6,ordinal=$7,queue_order=$8,generation=$9 WHERE id=$1',
            [run.id, run.task, run.state, run.mode, run.reason ?? null, run.createdAt, ordinal, run.queueOrder ?? null, run.generation ?? 0]);
        } else if (ordinal !== before.runs.indexOf(old)) {
          await client.query('UPDATE c5_runs SET ordinal=$2 WHERE id=$1', [run.id, ordinal]);
        }
        const oldEvents = old?.events || [];
        for (const [index, event] of (run.events || []).entries()) {
          if (event.seq !== index + 1) throw conflict();
          if (index < oldEvents.length) {
            if (JSON.stringify(event) !== JSON.stringify(oldEvents[index])) throw conflict();
          } else await client.query('INSERT INTO c5_events (run_id,seq,type,text) VALUES ($1,$2,$3,$4)', [run.id, event.seq, event.type, event.text]);
        }
        if (oldEvents.length > (run.events || []).length) throw conflict();
      }
      for (const run of before.runs) if (!current.has(run.id)) await client.query('DELETE FROM c5_runs WHERE id=$1', [run.id]);
      return value;
    });
  }
  async recover() {
    await this.init();
    await this.query('UPDATE c5_runs SET state=$1, reason=$2 WHERE state=$3', ['interrupted', interrupted, 'active']);
  }
  async queued() {
    const result = await this.query("SELECT DISTINCT session_id FROM c5_runs WHERE state='queued'");
    return result.rows.map(row => row.session_id);
  }
}
