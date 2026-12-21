import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { ServiceError, validId, protect, publicSession, protectMemory, publicMemory, sanitized, taskHash, protectPR, protectFollow, followTransition, sdkFileScope, sdkFileRegistration, sdkFileRun, sdkFileEntry, replayAdvance, replayLimit } from '../common.js';
import { discover, discoveryOptions } from '../discovery.js';
import { protectArtifact } from '../../artifacts/index.js';

const interrupted = 'Service restarted while this run was active; it was not retried.';
const unavailable = () => new ServiceError(503, 'Storage unavailable.');
const missing = () => new ServiceError(404, 'Session or run not found.');
const invalid = () => new ServiceError(400, 'Invalid session or run ID.');
const conflict = () => new ServiceError(409, 'Session, run or request already exists.');
const schema = `
CREATE TABLE IF NOT EXISTS c5_safety (id integer PRIMARY KEY CHECK (id=1), reason text NOT NULL CHECK (reason IN ('isolation','attribution')));
CREATE TABLE IF NOT EXISTS c5_restore_fence (id integer PRIMARY KEY CHECK (id=1));
CREATE TABLE IF NOT EXISTS c5_sessions (id text PRIMARY KEY, created_at timestamptz NOT NULL, turn_id text, turn_login text, creator_id text, creator_login text, updated_at timestamptz);
CREATE TABLE IF NOT EXISTS c5_runs (
  id text PRIMARY KEY, session_id text NOT NULL REFERENCES c5_sessions(id) ON DELETE CASCADE,
  ordinal integer NOT NULL, request_id text, task text NOT NULL, state text NOT NULL,
  mode text NOT NULL, reason text, created_at timestamptz NOT NULL, author_id text, author_login text, queue_order bigint, generation integer NOT NULL DEFAULT 0, task_hash text, follow_id text,
  UNIQUE (session_id, ordinal), UNIQUE (session_id, request_id)
);
ALTER TABLE c5_sessions ADD COLUMN IF NOT EXISTS turn_id text;
ALTER TABLE c5_sessions ADD COLUMN IF NOT EXISTS turn_login text;
ALTER TABLE c5_sessions ADD COLUMN IF NOT EXISTS creator_id text;
ALTER TABLE c5_sessions ADD COLUMN IF NOT EXISTS creator_login text;
ALTER TABLE c5_sessions ADD COLUMN IF NOT EXISTS updated_at timestamptz;
ALTER TABLE c5_sessions ADD COLUMN IF NOT EXISTS replay_head bigint NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS c5_session_replay (
  session_id text NOT NULL REFERENCES c5_sessions(id) ON DELETE CASCADE, seq bigint NOT NULL, data jsonb NOT NULL,
  PRIMARY KEY (session_id,seq)
);
CREATE TABLE IF NOT EXISTS c5_session_participants (
  session_id text NOT NULL REFERENCES c5_sessions(id) ON DELETE CASCADE, actor_id text NOT NULL, actor_login text, ordinal integer NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, actor_id)
);
ALTER TABLE c5_session_participants ADD COLUMN IF NOT EXISTS ordinal integer NOT NULL DEFAULT 0;
ALTER TABLE c5_runs ADD COLUMN IF NOT EXISTS author_id text;
ALTER TABLE c5_runs ADD COLUMN IF NOT EXISTS author_login text;
ALTER TABLE c5_runs ADD COLUMN IF NOT EXISTS queue_order bigint;
ALTER TABLE c5_runs ADD COLUMN IF NOT EXISTS generation integer NOT NULL DEFAULT 0;
ALTER TABLE c5_runs ADD COLUMN IF NOT EXISTS task_hash text;
ALTER TABLE c5_runs ADD COLUMN IF NOT EXISTS follow_id text;
ALTER TABLE c5_runs ADD COLUMN IF NOT EXISTS repository text;
ALTER TABLE c5_runs ADD COLUMN IF NOT EXISTS questions jsonb;
ALTER TABLE c5_runs ADD COLUMN IF NOT EXISTS blocker text;
CREATE UNIQUE INDEX IF NOT EXISTS c5_runs_session_id_idx ON c5_runs(session_id,id);
CREATE TABLE IF NOT EXISTS c5_events (
  run_id text NOT NULL REFERENCES c5_runs(id) ON DELETE CASCADE, seq integer NOT NULL CHECK (seq > 0),
  type text NOT NULL, text text NOT NULL, PRIMARY KEY (run_id, seq)
);
CREATE TABLE IF NOT EXISTS c5_session_notes (
  id text PRIMARY KEY, session_id text NOT NULL REFERENCES c5_sessions(id) ON DELETE CASCADE,
  run_id text NOT NULL REFERENCES c5_runs(id) ON DELETE CASCADE, operation text NOT NULL,
  request_id text NOT NULL, author_id text NOT NULL, author_login text, text text NOT NULL,
  content_hash text NOT NULL, created_at timestamptz NOT NULL, ordinal integer NOT NULL,
  UNIQUE (run_id, operation, request_id), UNIQUE (session_id, ordinal)
);
CREATE TABLE IF NOT EXISTS c5_artifacts (
  id text PRIMARY KEY, session_id text NOT NULL REFERENCES c5_sessions(id) ON DELETE CASCADE,
  run_id text NOT NULL, operation text NOT NULL CHECK (operation='artifact_create'), request_id text NOT NULL,
  actor_id text NOT NULL, actor_login text, title text NOT NULL, type text NOT NULL CHECK (type IN ('markdown','json')),
  content text NOT NULL, title_hash text NOT NULL, content_hash text NOT NULL, created_at timestamptz NOT NULL,
  ordinal bigserial NOT NULL, UNIQUE (session_id,run_id,operation,request_id), UNIQUE (session_id,ordinal),
  FOREIGN KEY (session_id,run_id) REFERENCES c5_runs(session_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS c5_sdk_files (
  sdk_session_id text PRIMARY KEY, session_id text NOT NULL REFERENCES c5_sessions(id) ON DELETE CASCADE,
  run_id text NOT NULL, actor_id text NOT NULL, actor_login text, created_at timestamptz NOT NULL,
  ordinal bigserial NOT NULL, UNIQUE (session_id,run_id,sdk_session_id),
  FOREIGN KEY (session_id,run_id) REFERENCES c5_runs(session_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS c5_memory_entries (
  id text PRIMARY KEY, text text NOT NULL, author_id text NOT NULL, author_login text,
  source_run_id text NOT NULL, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL, content_hash text
);
CREATE TABLE IF NOT EXISTS c5_memory_requests (
  run_id text NOT NULL, operation text NOT NULL CHECK (operation IN ('create','update')), request_id text NOT NULL,
  actor_id text NOT NULL, entry_id text NOT NULL, content_hash text NOT NULL, result jsonb NOT NULL,
  PRIMARY KEY (run_id, operation, request_id)
);
CREATE TABLE IF NOT EXISTS c5_identity_roster (
  id text PRIMARY KEY, login text NOT NULL, admitted boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS c5_identity_browsers (
  hash text PRIMARY KEY, account text NOT NULL REFERENCES c5_identity_roster(id), expires timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS c5_identity_oauth (
  hash text PRIMARY KEY, verifier text NOT NULL, origin text NOT NULL, expires timestamptz NOT NULL, device jsonb
);
ALTER TABLE c5_identity_oauth ADD COLUMN IF NOT EXISTS device jsonb;
CREATE TABLE IF NOT EXISTS c5_identity_grants (
  account text PRIMARY KEY REFERENCES c5_identity_roster(id), encrypted text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS c5_pull_requests (
  id text PRIMARY KEY, session_id text NOT NULL REFERENCES c5_sessions(id) ON DELETE CASCADE,
  run_id text NOT NULL, operation text NOT NULL, request_id text NOT NULL, state text NOT NULL,
  fields_hash text NOT NULL, pr_url text UNIQUE, data jsonb NOT NULL, created_at timestamptz NOT NULL,
  UNIQUE (session_id,run_id,operation,request_id),
  FOREIGN KEY (session_id,run_id) REFERENCES c5_runs(session_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS c5_pr_follows (
  id text PRIMARY KEY, session_id text NOT NULL REFERENCES c5_sessions(id) ON DELETE CASCADE,
  run_id text NOT NULL, intent_id text NOT NULL UNIQUE, request_id text NOT NULL, pr_url text NOT NULL UNIQUE,
  generation integer NOT NULL, state text NOT NULL, data jsonb NOT NULL,
  UNIQUE (session_id,run_id,request_id),
  FOREIGN KEY (session_id,run_id) REFERENCES c5_runs(session_id,id) ON DELETE CASCADE
);
ALTER TABLE c5_pr_follows ADD COLUMN IF NOT EXISTS claim_id text;
ALTER TABLE c5_pr_follows ADD COLUMN IF NOT EXISTS claim_until timestamptz;
ALTER TABLE c5_pr_follows ADD COLUMN IF NOT EXISTS failures integer NOT NULL DEFAULT 0;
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
  if (row.task_hash) run.taskHash = row.task_hash;
  if (row.follow_id) run.followId = row.follow_id;
  if (row.repository) run.repository = row.repository;
  if (row.questions) run.questions = row.questions;
  if (row.blocker) run.blocker = row.blocker;
  return run;
}
function sessionFrom(row) { return { id: row.id, createdAt: row.created_at.toISOString(), runs: [], ...(row.turn_id !== null && row.turn_id !== undefined ? { turnHolder: { id: row.turn_id, ...(row.turn_login !== null ? { login: row.turn_login } : {}) } } : {}), ...(row.creator_id ? { creator: { id: row.creator_id, ...(row.creator_login ? { login: row.creator_login } : {}) } } : {}), ...(row.updated_at ? { updatedAt: row.updated_at.toISOString() } : {}) }; }
const artifactFrom = row => ({ id: row.id, sessionId: row.session_id, runId: row.run_id, operation: row.operation, requestId: row.request_id, actor: { id: row.actor_id, ...(row.actor_login ? { login: row.actor_login } : {}) }, title: row.title, type: row.type, content: row.content, titleHash: row.title_hash, contentHash: row.content_hash, createdAt: row.created_at.toISOString() });
const artifactConflict = () => new ServiceError(409, 'Request ID already belongs to a different artifact.');
const staleArtifact = () => new ServiceError(409, 'Agent tool scope is stale.');

export class PostgresStore {
  memorySupported = true;
  artifactsSupported = true;
  pullRequestsSupported = true;
  constructor(url, { timeout = 5000, redactor, now } = {}) {
    if (typeof url !== 'string' || !url) throw new Error('DATABASE_URL is required for STORE_BACKEND=postgres.');
    this.redactor = redactor;
    this.now = now;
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
  async safety(reason) {
    await this.init();
    if (reason === 'restore') await this.query('INSERT INTO c5_restore_fence (id) VALUES (1) ON CONFLICT DO NOTHING');
    else if (reason) await this.query('INSERT INTO c5_safety (id,reason) VALUES (1,$1) ON CONFLICT (id) DO NOTHING', [reason]);
    const result = await this.query('SELECT reason FROM c5_safety WHERE id=1');
    if (result.rowCount) return { suspended: true, reason: result.rows[0].reason };
    return (await this.query('SELECT id FROM c5_restore_fence WHERE id=1')).rowCount ? { suspended: true, reason: 'restore' } : undefined;
  }
  async clearRestoreFence() {
    await this.query('DELETE FROM c5_restore_fence WHERE id=1');
    return this.safety();
  }
  async pendingPushes() {
    const result = await this.query("SELECT DISTINCT run_id FROM (SELECT run_id,substring(text from '^Git push ([a-f0-9]{64}):') AS key,substring(text from ': (pending|confirmed)\\.$') AS state, row_number() OVER (PARTITION BY run_id,substring(text from '^Git push ([a-f0-9]{64}):') ORDER BY seq DESC) AS rank FROM c5_events WHERE text ~ '^Git push [a-f0-9]{64}: (pending|confirmed)\\.$') latest WHERE rank=1 AND state='pending'");
    return result.rows.map(row => row.run_id);
  }
  async prLock(operation) {
    const previous = this.prOperation || Promise.resolve();
    const next = previous.catch(() => {}).then(operation);
    this.prOperation = next;
    next.finally(() => { if (this.prOperation === next) this.prOperation = undefined; }).catch(() => {});
    return next;
  }
  async prOperationLock(key, operation) {
    let client;
    try {
      client = await this.pool.connect();
      await client.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [key]);
      return await operation();
    } catch (error) { throw normalize(error); }
    finally {
      if (client) {
        await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [key]).catch(() => {});
        client.release();
      }
    }
  }
  async prPending() {
    const result = await this.query("SELECT data FROM c5_pull_requests WHERE state='pending' ORDER BY created_at,id");
    return Promise.all(result.rows.map(row => protectPR(row.data, this.redactor)));
  }
  async prAdmission(client, scope) {
    if (scope.checkAdmission === true) {
      const admitted = await client.query('SELECT admitted FROM c5_identity_roster WHERE id=$1', [scope.actor.id]);
      if (!admitted.rows[0]?.admitted) throw new ServiceError(403, 'Not admitted.');
    }
    if (typeof scope.checkAdmission === 'function') await scope.checkAdmission();
  }
  async prReaderAccess(scope, operation) {
    if (!scope?.sessionId || !scope?.actor?.id) throw new ServiceError(403, 'Pull request reader scope is required.');
    return this.transaction(async client => {
      const session = await client.query('SELECT id FROM c5_sessions WHERE id=$1', [scope.sessionId]);
      if (!session.rowCount) throw missing();
      await this.prAdmission(client, scope);
      let active = false;
      if (scope.runId) {
        const run = await client.query('SELECT state,generation,author_id FROM c5_runs WHERE id=$1 AND session_id=$2', [scope.runId, scope.sessionId]);
        if (!run.rowCount) throw missing();
        if ((run.rows[0].generation || 0) !== (scope.generation || 0) || scope.shared && run.rows[0].author_id !== scope.actor.id) throw new ServiceError(409, 'Agent tool scope is stale.');
        active = run.rows[0].state === 'active' && (!scope.active || scope.active());
      }
      const result = await client.query('SELECT data FROM c5_pull_requests WHERE session_id=$1 ORDER BY created_at,id FOR UPDATE', [scope.sessionId]);
      const entries = await Promise.all(result.rows.map(row => protectPR(row.data, this.redactor)));
      const follows = await client.query('SELECT data FROM c5_pr_follows WHERE session_id=$1 ORDER BY id', [scope.sessionId]);
      return operation({ entries, follows: follows.rows.map(row => protectFollow(row.data)), active, save: () => this.prSave(client, entries) });
    });
  }
  async prAccess(scope, operation) {
    if (!scope?.sessionId || !scope?.runId || !scope?.actor?.id) throw new ServiceError(403, 'Pull request runtime scope is required.');
    return this.transaction(async client => {
      const run = await client.query('SELECT state,generation,author_id,follow_id FROM c5_runs WHERE id=$1 AND session_id=$2', [scope.runId, scope.sessionId]);
      if (!run.rowCount) throw missing();
      const current = run.rows[0];
      if (scope.recovery) {
        const registered = current.state === 'active' && (await client.query('SELECT 1 FROM c5_sdk_files WHERE session_id=$1 AND run_id=$2 AND actor_id=$3 LIMIT 1', [scope.sessionId, scope.runId, current.author_id || 'operator'])).rowCount;
        if ((!['interrupted', 'stopped'].includes(current.state) && !(scope.recoverFollow && current.state === 'waiting' && current.follow_id) && !registered) || scope.actor.id !== (current.author_id || 'operator')) return operation({ entries: [], recoverable: false });
      } else if ((current.generation || 0) !== (scope.generation || 0)) throw new ServiceError(409, 'Agent tool scope is stale.');
      else if (scope.shared && current.author_id !== scope.actor.id) throw new ServiceError(scope.allowWaiting ? 403 : 409, scope.allowWaiting ? 'Only the original pull request run author may request a reviewer.' : 'Agent tool scope is stale.');
      if (scope.automatic && (!current.follow_id || current.follow_id !== scope.followId || current.state !== 'waiting')) throw new ServiceError(409, 'Agent tool scope is stale.');
      await this.prAdmission(client, scope);
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`pr-session:${scope.sessionId}`]);
      const result = await client.query('SELECT data FROM c5_pull_requests ORDER BY created_at,id FOR UPDATE');
      const entries = await Promise.all(result.rows.map(row => protectPR(row.data, this.redactor)));
      return operation({ entries, active: (current.state === 'active' || scope.allowWaiting && current.state === 'waiting') && (!scope.active || scope.allowWaiting && current.state === 'waiting' && current.follow_id || scope.active()), recoverable: !!scope.recovery, save: () => this.prSave(client, entries) });
    });
  }
  async prSave(client, entries) {
    for (const entry of entries) {
      const safe = await protectPR(entry, this.redactor);
      await client.query('INSERT INTO c5_pull_requests (id,session_id,run_id,operation,request_id,state,fields_hash,pr_url,data,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (id) DO UPDATE SET state=EXCLUDED.state,pr_url=EXCLUDED.pr_url,data=EXCLUDED.data WHERE c5_pull_requests.pr_url IS NULL OR c5_pull_requests.pr_url=EXCLUDED.pr_url', [safe.id, safe.sessionId, safe.runId, safe.operation, safe.requestId, safe.state, safe.fieldsHash, safe.operation === 'pr_open' ? safe.pr?.url || null : null, safe, safe.createdAt]);
    }
  }
  async prFollowAccess(scope, operation) {
    if (!scope?.sessionId || !scope?.runId || !scope?.actor?.id) throw new ServiceError(403, 'Pull request runtime scope is required.');
    return this.transaction(async client => {
      await client.query('SELECT id FROM c5_sessions WHERE id=$1 FOR UPDATE', [scope.sessionId]);
      const result = await client.query('SELECT * FROM c5_runs WHERE id=$1 AND session_id=$2', [scope.runId, scope.sessionId]);
      if (!result.rowCount) throw missing();
      const run = runFrom(result.rows[0]);
      if (scope.shared && run.author?.id !== scope.actor.id) throw new ServiceError(403, 'Only the original pull request run author may follow.');
      if ((run.generation || 0) !== (scope.generation || 0) || !['active', 'waiting'].includes(run.state) || run.state === 'active' && scope.active && !scope.active()) throw new ServiceError(409, 'Agent tool scope is stale.');
      await this.prAdmission(client, scope);
      const entries = await client.query("SELECT data FROM c5_pull_requests WHERE session_id=$1 AND operation='pr_open' ORDER BY created_at,id", [scope.sessionId]);
      const follows = await client.query('SELECT data FROM c5_pr_follows WHERE session_id=$1 AND run_id=$2', [scope.sessionId, scope.runId]);
      const data = { entries: await Promise.all(entries.rows.map(row => protectPR(row.data, this.redactor))), follows: follows.rows.map(row => protectFollow(row.data)), run, active: run.state === 'active' && (!scope.active || scope.active()), save: async () => {
        for (const entry of data.follows) {
          const safe = protectFollow(entry);
          await client.query('INSERT INTO c5_pr_follows (id,session_id,run_id,intent_id,request_id,pr_url,generation,state,data) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO UPDATE SET generation=EXCLUDED.generation,state=EXCLUDED.state,data=EXCLUDED.data', [safe.id, scope.sessionId, scope.runId, safe.intentId, safe.requestId, safe.pr.url, safe.generation, safe.state, safe]);
        }
        await client.query('UPDATE c5_runs SET state=$2,follow_id=$3 WHERE id=$1', [scope.runId, run.state, run.followId || null]);
        await client.query('UPDATE c5_sessions SET updated_at=now() WHERE id=$1', [scope.sessionId]);
      } };
      return operation(data);
    });
  }
  async prFollowClaim({ now, lease, sessionId }) {
    return this.transaction(async client => {
      const result = await client.query(`SELECT f.id,f.data,f.failures FROM c5_pr_follows f JOIN c5_runs r ON r.id=f.run_id AND r.session_id=f.session_id
        WHERE f.state IN ('waiting','blocked') AND r.state='waiting' AND r.follow_id=f.id AND r.generation=f.generation
        AND NULLIF(f.data->>'dueAt','')::timestamptz <= $1::timestamptz
        AND (f.claim_until IS NULL OR f.claim_until <= $1::timestamptz)
        AND ($2::text IS NULL OR f.session_id=$2)
        ORDER BY NULLIF(f.data->>'dueAt','')::timestamptz,f.id LIMIT 1 FOR UPDATE OF f SKIP LOCKED`, [new Date(now).toISOString(), sessionId || null]);
      const row = result.rows[0];
      if (!row) return;
      const follow = protectFollow(row.data);
      const admitted = await client.query('SELECT admitted FROM c5_identity_roster WHERE id=$1', [follow.actor.id]);
      const stamp = new Date(now).toISOString();
      const skip = async (blocker, nextAction, reset) => {
        follow.state = 'blocked'; follow.blocker = blocker; follow.nextAction = nextAction; follow.dueAt = new Date(now + 30000).toISOString(); follow.observedAt = stamp;
        await client.query('UPDATE c5_pr_follows SET state=$2,data=$3,claim_id=NULL,claim_until=NULL,failures=CASE WHEN $4 THEN 0 ELSE failures END WHERE id=$1', [follow.id, follow.state, follow, reset]);
        return { skipped: true };
      };
      if (!admitted.rows[0]?.admitted) {
        return skip('revoked', 'signin', true);
      }
      const parent = await client.query("SELECT data FROM c5_pull_requests WHERE id=$1 AND session_id=$2 AND run_id=$3 AND operation='pr_open'", [follow.intentId, follow.sessionId, follow.runId]);
      if (!parent.rowCount || !parent.rows[0].data.pr || parent.rows[0].data.actor?.id !== follow.actor.id || parent.rows[0].data.headSha !== follow.headSha) {
        return skip('unavailable', 'retry', false);
      }
      const token = randomUUID();
      await client.query('UPDATE c5_pr_follows SET claim_id=$2,claim_until=$3 WHERE id=$1', [follow.id, token, new Date(now + lease).toISOString()]);
      return { follow, parent: await protectPR(parent.rows[0].data, this.redactor), token, failures: row.failures };
    });
  }
  async prFollowSave(claim, outcome) {
    return this.transaction(async client => {
      await client.query('SELECT id FROM c5_sessions WHERE id=$1 FOR UPDATE', [claim.follow.sessionId]);
      const row = await client.query('SELECT data,claim_id FROM c5_pr_follows WHERE id=$1 AND session_id=$2 FOR UPDATE', [claim.follow.id, claim.follow.sessionId]);
      const current = row.rows[0];
      if (!current || current.claim_id !== claim.token) return false;
      const run = await client.query('SELECT state,generation,follow_id,author_id FROM c5_runs WHERE id=$1 AND session_id=$2', [claim.follow.runId, claim.follow.sessionId]);
      const value = run.rows[0];
      if (!value || value.state !== 'waiting' || value.follow_id !== claim.follow.id || value.generation !== claim.follow.generation || value.author_id !== claim.follow.actor.id) return false;
      const follow = protectFollow(current.data);
      const admitted = await client.query('SELECT admitted FROM c5_identity_roster WHERE id=$1', [follow.actor.id]);
      let saved = outcome.follow; let failures = outcome.failures || 0;
      if (!admitted.rows[0]?.admitted) {
        saved = { ...follow, state: 'blocked', blocker: 'revoked', nextAction: 'signin', dueAt: new Date(new Date(outcome.follow.observedAt).getTime() + 30000).toISOString(), observedAt: outcome.follow.observedAt }; failures = 0;
      } else if (outcome.parent) {
        const parent = await client.query("SELECT data FROM c5_pull_requests WHERE id=$1 AND session_id=$2 AND operation='pr_open' FOR UPDATE", [follow.intentId, follow.sessionId]);
        const original = parent.rows[0]?.data;
        if (!original?.pr || original.runId !== follow.runId || original.actor?.id !== follow.actor.id || original.headSha !== follow.headSha || original.pr.number !== follow.pr.number || original.pr.url !== follow.pr.url) return false;
        await this.prSave(client, [outcome.parent]);
      }
      const safe = protectFollow(saved);
      await client.query('UPDATE c5_pr_follows SET state=$2,data=$3,claim_id=NULL,claim_until=NULL,failures=$4 WHERE id=$1', [follow.id, safe.state, safe, failures]);
      return true;
    });
  }
  async prFollowTransition(client, run, previous) {
    if (!run.followId) return;
    const found = await client.query('SELECT data FROM c5_pr_follows WHERE id=$1 AND session_id=$2', [run.followId, run.sessionId]);
    const follow = found.rows[0]?.data;
    if (!follow) return;
    const before = JSON.stringify(follow);
    followTransition(run, previous, follow, this.now);
    if (JSON.stringify(follow) !== before) {
      const safe = protectFollow(follow);
      await client.query('UPDATE c5_pr_follows SET generation=$2,state=$3,data=$4,claim_id=NULL,claim_until=NULL,failures=CASE WHEN $5 THEN 0 ELSE failures END WHERE id=$1', [safe.id, safe.generation, safe.state, safe, previous?.state === 'stopped' && run.state === 'waiting']);
    }
  }
  async roster() {
    const result = await this.query('SELECT id,login FROM c5_identity_roster WHERE admitted=true ORDER BY id');
    return result.rows;
  }
  async account(id) {
    const result = await this.query('SELECT id,login,admitted FROM c5_identity_roster WHERE id=$1', [id]);
    return result.rows[0];
  }
  async artifactAdmission(client, scope) {
    if (!scope?.sessionId) throw new ServiceError(403, 'Artifact runtime scope is required.');
    validate(scope.sessionId);
    if (scope.shared || scope.checkAdmission) {
      if (!scope.actor?.id) throw new ServiceError(403, 'An admitted actor is required.');
      if (typeof scope.checkAdmission === 'function') await scope.checkAdmission();
      else if (scope.shared || scope.checkAdmission === true) {
        const admitted = await client.query('SELECT admitted FROM c5_identity_roster WHERE id=$1', [scope.actor.id]);
        if (!admitted.rows[0]?.admitted) throw new ServiceError(403, 'Not admitted.');
      }
    }
  }
  async artifactSession(client, scope, lock = false) {
    await this.artifactAdmission(client, scope);
    const session = await client.query(`SELECT id FROM c5_sessions WHERE id=$1${lock ? ' FOR UPDATE' : ''}`, [scope.sessionId]);
    if (!session.rowCount) throw missing();
  }
  async artifactCreate(scope, entry) {
    if (!scope?.sessionId || !scope?.runId || !scope?.actor?.id) throw new ServiceError(403, 'Artifact runtime scope is required.');
    validate(scope.sessionId); validate(scope.runId);
    if (!entry || !validId(entry.id) || !validId(entry.requestId) || entry.operation !== 'artifact_create' || !['markdown', 'json'].includes(entry.type)) throw invalid();
    if (entry.sessionId !== scope.sessionId || entry.runId !== scope.runId || entry.actor?.id !== scope.actor.id) throw new ServiceError(403, 'Artifact runtime scope cannot be changed.');
    return this.transaction(async client => {
      await this.artifactSession(client, scope, true);
      const run = await client.query('SELECT id,author_id,state,generation FROM c5_runs WHERE id=$1 AND session_id=$2', [scope.runId, scope.sessionId]);
      if (!run.rowCount) throw missing();
      const current = run.rows[0];
      if ((current.generation || 0) !== (scope.generation || 0) || current.state !== 'active' || (scope.shared && current.author_id !== scope.actor.id) || scope.active && !scope.active()) throw staleArtifact();
      if (scope.shared && entry.actor.id !== current.author_id) throw staleArtifact();
      const safe = await protectArtifact(entry, this.redactor);
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`artifact-request:${scope.sessionId}:${scope.runId}:${entry.operation}:${entry.requestId}`]);
      const prior = await client.query('SELECT * FROM c5_artifacts WHERE session_id=$1 AND run_id=$2 AND operation=$3 AND request_id=$4', [scope.sessionId, scope.runId, entry.operation, entry.requestId]);
      if (prior.rowCount) {
        const existing = prior.rows[0];
        if (existing.actor_id !== scope.actor.id || existing.title_hash !== safe.titleHash || existing.type !== safe.type || existing.content_hash !== safe.contentHash) throw artifactConflict();
        return protectArtifact(artifactFrom(existing), this.redactor);
      }
      const result = await client.query('INSERT INTO c5_artifacts (id,session_id,run_id,operation,request_id,actor_id,actor_login,title,type,content,title_hash,content_hash,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *', [safe.id, scope.sessionId, scope.runId, safe.operation, safe.requestId, scope.actor.id, scope.actor.login ?? null, safe.title, safe.type, safe.content, safe.titleHash, safe.contentHash, safe.createdAt]);
      return protectArtifact(artifactFrom(result.rows[0]), this.redactor);
    });
  }
  async artifactList(scope, { limit, offset }) {
    return this.transaction(async client => {
      await this.artifactSession(client, scope);
      const result = await client.query('SELECT * FROM c5_artifacts WHERE session_id=$1 ORDER BY ordinal LIMIT $2 OFFSET $3', [scope.sessionId, limit, offset]);
      return Promise.all(result.rows.map(row => protectArtifact(artifactFrom(row), this.redactor)));
    }, true);
  }
  async artifactRead(scope, id) {
    validate(id);
    return this.transaction(async client => {
      await this.artifactSession(client, scope);
      const result = await client.query('SELECT * FROM c5_artifacts WHERE session_id=$1 AND id=$2', [scope.sessionId, id]);
      return result.rowCount ? protectArtifact(artifactFrom(result.rows[0]), this.redactor) : undefined;
    }, true);
  }
  async sdkFileRegister(scope, sdkSessionId, options) {
    sdkFileRegistration(scope, sdkSessionId, options);
    return this.transaction(async client => {
      await this.artifactSession(client, scope, true);
      const run = await client.query('SELECT author_id,author_login,state,generation FROM c5_runs WHERE id=$1 AND session_id=$2', [scope.runId, scope.sessionId]);
      if (!run.rowCount) throw missing();
      const current = run.rows[0];
      sdkFileRun({ state: current.state, generation: current.generation, author: current.author_id ? { id: current.author_id } : undefined }, scope);
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`sdk-file:${sdkSessionId}`]);
      const prior = await client.query('SELECT * FROM c5_sdk_files WHERE sdk_session_id=$1', [sdkSessionId]);
      if (prior.rowCount) {
        const value = prior.rows[0];
        if (value.session_id !== scope.sessionId || value.run_id !== scope.runId || value.actor_id !== scope.actor.id) throw new ServiceError(409, 'SDK session ID already belongs to another run or author.');
        return sdkFileEntry({ sessionId: value.session_id, runId: value.run_id, sdkSessionId: value.sdk_session_id, actor: { id: value.actor_id, ...(value.actor_login ? { login: value.actor_login } : {}) }, createdAt: value.created_at.toISOString() });
      }
      const value = { sessionId: scope.sessionId, runId: scope.runId, sdkSessionId, actor: scope.shared ? { id: current.author_id, ...(current.author_login ? { login: current.author_login } : {}) } : { id: 'operator', login: 'Standalone operator' }, createdAt: new Date().toISOString() };
      await client.query('INSERT INTO c5_sdk_files (sdk_session_id,session_id,run_id,actor_id,actor_login,created_at) VALUES ($1,$2,$3,$4,$5,$6)', [sdkSessionId, scope.sessionId, scope.runId, scope.actor.id, scope.actor.login ?? null, value.createdAt]);
      return value;
    });
  }
  async sdkFileList(scope) {
    sdkFileScope(scope);
    return this.transaction(async client => {
      await this.artifactSession(client, scope);
      const result = await client.query('SELECT * FROM c5_sdk_files WHERE session_id=$1 AND ($2::text IS NULL OR run_id=$2) ORDER BY ordinal', [scope.sessionId, scope.runId || null]);
      return result.rows.map(row => sdkFileEntry({ sessionId: row.session_id, runId: row.run_id, sdkSessionId: row.sdk_session_id, actor: { id: row.actor_id, ...(row.actor_login ? { login: row.actor_login } : {}) }, createdAt: row.created_at.toISOString() }));
    }, true);
  }
  async memoryRead(id) {
    if (!validId(id)) throw invalid();
    const result = await this.query('SELECT * FROM c5_memory_entries WHERE id=$1', [id]);
    return result.rowCount ? this.memoryEntry(result.rows[0]) : undefined;
  }
  async memoryList() {
    const result = await this.query('SELECT * FROM c5_memory_entries ORDER BY updated_at DESC,id DESC');
    return Promise.all(result.rows.map(row => this.memoryEntry(row)));
  }
  async memoryEntry(row) {
    return protectMemory({ id: row.id, text: row.text, author: { id: row.author_id, ...(row.author_login ? { login: row.author_login } : {}) }, sourceRunId: row.source_run_id, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(), contentHash: row.content_hash }, this.redactor);
  }
  async memoryWrite(scope, operation, requestId, id, text, hash) {
    if (!scope || !validId(scope.sessionId) || !validId(scope.runId) || !scope.actor?.id || !validId(requestId) || !['create', 'update'].includes(operation) || id !== undefined && !validId(id) || operation === 'update' && id === undefined) throw invalid();
    if (typeof text !== 'string' || !text.trim() || text.length > 4000) throw new ServiceError(400, 'Memory text must contain 1–4000 characters.');
    hash ||= taskHash(text);
    text = await sanitized(text, this.redactor);
    return this.transaction(async client => {
      const session = await client.query('SELECT id FROM c5_sessions WHERE id=$1 FOR UPDATE', [scope.sessionId]);
      if (!session.rowCount) throw missing();
      const run = await client.query('SELECT id,author_id,state,generation FROM c5_runs WHERE id=$1 AND session_id=$2', [scope.runId, scope.sessionId]);
      if (!run.rowCount) throw missing();
      if (run.rows[0].state !== 'active' || (run.rows[0].generation || 0) !== (scope.generation || 0) || run.rows[0].author_id !== scope.actor.id) throw new ServiceError(409, 'Agent tool scope is stale.');
      if (scope.checkAdmission) {
        const admitted = await client.query('SELECT admitted FROM c5_identity_roster WHERE id=$1', [scope.actor.id]);
        if (!admitted.rows[0]?.admitted) throw new ServiceError(403, 'Not admitted.');
      }
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`memory-request:${scope.runId}:${operation}:${requestId}`]);
      const prior = await client.query('SELECT * FROM c5_memory_requests WHERE run_id=$1 AND operation=$2 AND request_id=$3', [scope.runId, operation, requestId]);
      if (prior.rowCount) {
        const existing = prior.rows[0];
        if (existing.actor_id !== scope.actor.id || existing.content_hash !== hash || id !== undefined && existing.entry_id !== id) throw new ServiceError(409, 'Request ID already belongs to a different actor or Memory entry.');
        return publicMemory(await protectMemory(existing.result, this.redactor));
      }
      const entryId = id || randomUUID();
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`memory-entry:${entryId}`]);
      const previous = await client.query('SELECT * FROM c5_memory_entries WHERE id=$1 FOR UPDATE', [entryId]);
      if (operation === 'create' && previous.rowCount) throw new ServiceError(409, 'Memory ID already exists.');
      if (operation === 'update' && !previous.rowCount) throw new ServiceError(404, 'Memory entry not found.');
      const now = new Date().toISOString();
      const created = operation === 'create' ? now : previous.rows[0].created_at.toISOString();
      const value = { id: entryId, text, author: { id: scope.actor.id, ...(scope.actor.login ? { login: scope.actor.login } : {}) }, sourceRunId: scope.runId, createdAt: created, updatedAt: now };
      if (operation === 'create') await client.query('INSERT INTO c5_memory_entries (id,text,author_id,author_login,source_run_id,created_at,updated_at,content_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [entryId, text, scope.actor.id, scope.actor.login ?? null, scope.runId, created, now, hash]);
      else await client.query('UPDATE c5_memory_entries SET text=$2,author_id=$3,author_login=$4,source_run_id=$5,updated_at=$6,content_hash=$7 WHERE id=$1', [entryId, text, scope.actor.id, scope.actor.login ?? null, scope.runId, now, hash]);
      await client.query('INSERT INTO c5_memory_requests (run_id,operation,request_id,actor_id,entry_id,content_hash,result) VALUES ($1,$2,$3,$4,$5,$6,$7)', [scope.runId, operation, requestId, scope.actor.id, entryId, hash, value]);
      return value;
    });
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
  async oauthState(value) { await this.query('INSERT INTO c5_identity_oauth (hash,verifier,origin,expires,device) VALUES ($1,$2,$3,$4,$5)', [value.hash, value.verifier, value.origin, value.expires, value.device || null]); }
  async peekOAuth(hash) {
    const result = await this.query('SELECT hash,verifier,origin,expires,device FROM c5_identity_oauth WHERE hash=$1', [hash]);
    return result.rows[0];
  }
  async saveGrant(account, encrypted) { await this.query('INSERT INTO c5_identity_grants (account,encrypted) VALUES ($1,$2) ON CONFLICT (account) DO UPDATE SET encrypted=EXCLUDED.encrypted,updated_at=now()', [account, encrypted]); }
  async grant(account) {
    const result = await this.query('SELECT encrypted FROM c5_identity_grants WHERE account=$1', [account]);
    return result.rows[0]?.encrypted;
  }
  async updateGrant(account, expected, encrypted) {
    const result = await this.query('UPDATE c5_identity_grants SET encrypted=$3,updated_at=now() WHERE account=$1 AND encrypted=$2', [account, expected, encrypted]);
    return result.rowCount === 1;
  }
  async consumeOAuth(hash) {
    const result = await this.query('DELETE FROM c5_identity_oauth WHERE hash=$1 RETURNING hash,verifier,origin,expires', [hash]);
    return result.rows[0];
  }
  async read(client, id, lock = false) {
    validate(id);
    const session = await client.query(`SELECT * FROM c5_sessions WHERE id=$1${lock ? ' FOR UPDATE' : ''}`, [id]);
    if (!session.rowCount) throw missing();
    const value = sessionFrom(session.rows[0]);
    const runs = await client.query('SELECT * FROM c5_runs WHERE session_id=$1 ORDER BY ordinal', [id]);
    const events = await client.query('SELECT e.run_id, e.seq, e.type, e.text FROM c5_events e JOIN c5_runs r ON r.id=e.run_id WHERE r.session_id=$1 ORDER BY e.run_id, e.seq', [id]);
    const participants = await client.query('SELECT actor_id,actor_login FROM c5_session_participants WHERE session_id=$1 ORDER BY ordinal,actor_id', [id]);
    const notes = await client.query('SELECT * FROM c5_session_notes WHERE session_id=$1 ORDER BY ordinal', [id]);
    const replay = await client.query('SELECT seq,data FROM c5_session_replay WHERE session_id=$1 ORDER BY seq', [id]);
    value.replay = { head: Number(session.rows[0].replay_head || 0), entries: replay.rows.map(row => ({ seq: Number(row.seq), ...row.data })) };
    value.participants = participants.rows.map(row => ({ id: row.actor_id, ...(row.actor_login ? { login: row.actor_login } : {}) }));
    if (notes.rowCount) value.notes = notes.rows.map(row => ({ id: row.id, runId: row.run_id, operation: row.operation, requestId: row.request_id, author: { id: row.author_id, ...(row.author_login ? { login: row.author_login } : {}) }, text: row.text, contentHash: row.content_hash, createdAt: row.created_at.toISOString() }));
    const byId = new Map();
    for (const row of runs.rows) { const run = runFrom(row); value.runs.push(run); byId.set(run.id, run); }
    for (const row of events.rows) byId.get(row.run_id).events.push({ seq: row.seq, type: row.type, text: row.text });
    return protect(value, this.redactor);
  }
  async raw(id, internal = false) {
    validate(id);
    const value = await this.transaction(client => this.read(client, id), true);
    return internal ? value : publicSession(value);
  }
  async load(id) {
    validate(id);
    return this.transaction(async client => {
      const value = await this.read(client, id, true);
      const previous = structuredClone(value);
      for (const run of value.runs) if (run.state === 'completed' && run.followId) {
        const follow = await client.query('SELECT state FROM c5_pr_follows WHERE id=$1 AND session_id=$2', [run.followId, id]);
        if (['waiting', 'blocked'].includes(follow.rows[0]?.state)) {
          run.state = 'waiting'; await client.query('UPDATE c5_runs SET state=$2 WHERE id=$1', [run.id, run.state]);
        }
      }
      for (const run of value.runs) if (['active', 'waiting'].includes(run.state) && !run.followId && !(run.state === 'waiting' && run.blocker === 'author_answer')) {
        if (run.state === 'active' && (await client.query('SELECT 1 FROM c5_sdk_files WHERE session_id=$1 AND run_id=$2 AND actor_id=$3 LIMIT 1', [id, run.id, run.author?.id || 'operator'])).rowCount) continue;
        run.state = 'interrupted'; run.reason = interrupted;
        await client.query('UPDATE c5_runs SET state=$2, reason=$3 WHERE id=$1', [run.id, run.state, run.reason]);
      }
      replayAdvance(previous, value);
      if (value.replay.head !== previous.replay.head) await this.replaySave(client, id, previous, value);
      return publicSession(value);
    });
  }
  async replaySave(client, id, previous, value) {
    await client.query('UPDATE c5_sessions SET replay_head=$2 WHERE id=$1', [id, value.replay.head]);
    for (const entry of value.replay.entries.filter(item => item.seq > previous.replay.head)) {
      const { seq, ...data } = entry;
      await client.query('INSERT INTO c5_session_replay (session_id,seq,data) VALUES ($1,$2,$3)', [id, seq, data]);
    }
    await client.query('DELETE FROM c5_session_replay WHERE session_id=$1 AND seq <= $2', [id, value.replay.head - replayLimit]);
  }
  async list(options = {}, actor) {
    discoveryOptions(options, actor);
    return this.transaction(async client => {
      const result = await client.query('SELECT id FROM c5_sessions');
      const values = [];
      for (const row of result.rows) values.push(await this.read(client, row.id));
      return discover(values, options, actor);
    }, true);
  }
  async create({ id, createdAt = new Date().toISOString(), actor }) {
    validate(id);
    return this.transaction(async client => {
      const result = await client.query('INSERT INTO c5_sessions (id, created_at, turn_id, turn_login, creator_id, creator_login) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [id, createdAt, actor?.id ?? null, actor?.login ?? null, actor?.id ?? null, actor?.login ?? null]);
      if (actor) await client.query('INSERT INTO c5_session_participants (session_id,actor_id,actor_login) VALUES ($1,$2,$3)', [id, actor.id, actor.login ?? null]);
      return { ...sessionFrom(result.rows[0]), ...(actor ? { participants: [actor] } : {}) };
    });
  }
  async change(id, fn) {
    validate(id);
    return this.transaction(async client => {
      const before = await this.read(client, id, true);
      const value = structuredClone(before);
      await fn(value, { admitted: async id => !!(id && (await client.query('SELECT admitted FROM c5_identity_roster WHERE id=$1', [id])).rows[0]?.admitted) });
      const safe = await protect(value, this.redactor);
      value.runs = safe.runs;
      value.notes = safe.notes;
      value.participants = safe.participants;
      replayAdvance(before, value);
      if (value.replay?.head !== before.replay?.head) await this.replaySave(client, id, before, value);
      if (value.id !== id) throw invalid();
      const oldNotes = before.notes || [];
      for (const [index, note] of oldNotes.entries()) if (JSON.stringify(note) !== JSON.stringify(value.notes?.[index])) throw conflict();
      if (value.createdAt !== before.createdAt) await client.query('UPDATE c5_sessions SET created_at=$2 WHERE id=$1', [id, value.createdAt]);
      if (JSON.stringify(value.turnHolder) !== JSON.stringify(before.turnHolder)) await client.query('UPDATE c5_sessions SET turn_id=$2,turn_login=$3 WHERE id=$1', [id, value.turnHolder?.id ?? null, value.turnHolder?.login ?? null]);
      if (JSON.stringify(value.creator) !== JSON.stringify(before.creator)) await client.query('UPDATE c5_sessions SET creator_id=$2,creator_login=$3 WHERE id=$1', [id, value.creator?.id ?? null, value.creator?.login ?? null]);
      if (value.updatedAt === before.updatedAt && (JSON.stringify(value.runs) !== JSON.stringify(before.runs) || JSON.stringify(value.turnHolder) !== JSON.stringify(before.turnHolder) || JSON.stringify(value.notes) !== JSON.stringify(before.notes))) value.updatedAt = new Date().toISOString();
      if (value.updatedAt !== before.updatedAt) await client.query('UPDATE c5_sessions SET updated_at=$2 WHERE id=$1', [id, value.updatedAt ?? null]);
      if (JSON.stringify(value.participants) !== JSON.stringify(before.participants)) {
        for (const actor of before.participants || []) if (!value.participants.some(item => item.id === actor.id)) await client.query('DELETE FROM c5_session_participants WHERE session_id=$1 AND actor_id=$2', [id, actor.id]);
        for (const [ordinal, actor] of (value.participants || []).entries()) if (!before.participants?.some(item => item.id === actor.id)) await client.query('INSERT INTO c5_session_participants (session_id,actor_id,actor_login,ordinal) VALUES ($1,$2,$3,$4) ON CONFLICT (session_id,actor_id) DO NOTHING', [id, actor.id, actor.login ?? null, ordinal]);
      }
      const previous = new Map(before.runs.map(run => [run.id, run]));
      const current = new Set();
      for (const [ordinal, run] of value.runs.entries()) {
        if (!validId(run.id) || current.has(run.id)) throw conflict();
        current.add(run.id);
        if (run.requestId !== undefined && (run.requestId !== null && !validId(run.requestId))) throw invalid();
        const old = previous.get(run.id);
        await this.prFollowTransition(client, { ...run, sessionId: id }, old);
        if (!old) {
          await client.query('INSERT INTO c5_runs (id,session_id,ordinal,request_id,task,state,mode,reason,created_at,author_id,author_login,queue_order,generation,task_hash,repository,questions,blocker) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)',
            [run.id, id, ordinal, run.requestId ?? null, run.task, run.state, run.mode, run.reason ?? null, run.createdAt, run.author?.id ?? null, run.author?.login ?? null, run.queueOrder ?? null, run.generation ?? 0, run.taskHash ?? null, run.repository ?? null, run.questions ? JSON.stringify(run.questions) : null, run.blocker ?? null]);
        } else if (['requestId', 'task', 'state', 'mode', 'reason', 'createdAt', 'author', 'queueOrder', 'generation', 'taskHash', 'followId', 'repository', 'questions', 'blocker'].some(key => JSON.stringify(run[key]) !== JSON.stringify(old[key]))) {
          if (run.requestId !== old.requestId) throw conflict();
          if (JSON.stringify(run.author) !== JSON.stringify(old.author)) throw conflict();
          if (run.repository !== old.repository) throw conflict();
          await client.query('UPDATE c5_runs SET task=$2,state=$3,mode=$4,reason=$5,created_at=$6,ordinal=$7,queue_order=$8,generation=$9,task_hash=$10,follow_id=$11,questions=$12,blocker=$13 WHERE id=$1',
            [run.id, run.task, run.state, run.mode, run.reason ?? null, run.createdAt, ordinal, run.queueOrder ?? null, run.generation ?? 0, run.taskHash ?? null, run.followId ?? null, run.questions ? JSON.stringify(run.questions) : null, run.blocker ?? null]);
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
      for (const [ordinal, note] of (value.notes || []).entries()) {
        if (ordinal < oldNotes.length) { if (JSON.stringify(note) !== JSON.stringify(oldNotes[ordinal])) throw conflict(); }
        else {
          if (!validId(note.id) || !validId(note.requestId) || !current.has(note.runId) || note.operation !== 'append_note' || !note.author?.id || typeof note.text !== 'string' || !note.contentHash) throw invalid();
          await client.query('INSERT INTO c5_session_notes (id,session_id,run_id,operation,request_id,author_id,author_login,text,content_hash,created_at,ordinal) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [note.id, id, note.runId, note.operation, note.requestId, note.author.id, note.author.login ?? null, note.text, note.contentHash, note.createdAt, ordinal]);
        }
      }
      if (oldNotes.length > (value.notes || []).length) throw conflict();
      return value;
    });
  }
  async recover() {
    await this.init();
    const result = await this.query("SELECT DISTINCT session_id FROM c5_runs WHERE state IN ('active','waiting') AND follow_id IS NULL AND (state <> 'waiting' OR blocker IS DISTINCT FROM 'author_answer') OR state='completed' AND follow_id IS NOT NULL");
    for (const row of result.rows) await this.load(row.session_id);
  }
  async queued() {
    const result = await this.query("SELECT DISTINCT session_id FROM c5_runs WHERE state='queued'");
    return result.rows.map(row => row.session_id);
  }
  async recoverable() {
    const result = await this.query("SELECT DISTINCT r.session_id FROM c5_runs r WHERE r.state='active' AND EXISTS (SELECT 1 FROM c5_sdk_files f WHERE f.session_id=r.session_id AND f.run_id=r.id AND f.actor_id=COALESCE(r.author_id,'operator'))");
    return result.rows.map(row => row.session_id);
  }
}
