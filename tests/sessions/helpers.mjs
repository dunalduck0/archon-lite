import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { migrate } from '../../dist/sessions/migrations.js';
import { Sessions } from '../../dist/sessions/sessions.js';
import { query, temporaryDatabase } from '../identity/helpers.mjs';

export const alice = { githubId: 583231, login: 'alice' };
export const bob = { githubId: 9001, login: 'bob' };
export const carol = { githubId: 777, login: 'carol' };

export const migrationPassword = process.env.PGMIGRATE_PASSWORD ?? 'ci-migrate-only';

/** Runs Sessions' migrations with the separate migration role, as the operator's migration step does. */
export async function migrateSessions(config) {
  const pool = new pg.Pool({ ...config.admin, user: 'archon_migrate', password: migrationPassword });
  try { await migrate(pool); } finally { await pool.end(); }
}

/** A temporary database with Identity's and Sessions' tables; `config` itself uses the runtime role. */
export async function sessionsDatabase(t) {
  const config = await temporaryDatabase(t);
  await migrateSessions(config);
  return config;
}

export function runtimeConfig(config) {
  const { host, port, database, user, password } = config;
  return { host, port, database, user, password };
}

export async function startSessions(t) {
  const config = await sessionsDatabase(t);
  const sessions = Sessions.fromConfig(runtimeConfig(config));
  t.after(() => sessions.close());
  return { config, sessions };
}

export const newRequest = () => randomUUID();

export async function count(config, table, where = 'true', values = []) {
  return (await query(config, `SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, values)).rows[0].n;
}

/**
 * Makes PostgreSQL reject the run for `requestId` after its message was inserted in the same transaction,
 * so a submission fails between the two writes (#96).
 */
export async function failRunInsert(config, requestId) {
  if (!/^[0-9a-f-]{36}$/.test(requestId)) throw new Error('request ID must be a UUID');
  await query(config, `CREATE FUNCTION test_fail_run() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'simulated run insert failure'; END $$`);
  await query(config, `CREATE TRIGGER test_fail_run BEFORE INSERT ON sessions_runs FOR EACH ROW
    WHEN (NEW.request_id = '${requestId}'::uuid) EXECUTE FUNCTION test_fail_run()`);
}
