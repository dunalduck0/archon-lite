import type pg from 'pg';
import { migrationRole } from '../identity/migrations.js';

const login = `'^[A-Za-z0-9][A-Za-z0-9-]{0,38}$'`;
const repository = `'^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}$'`;

/**
 * Sessions' own tables. Applied in order by the separate migration role; each version runs once.
 * The runtime role may add sessions, messages and queued runs and record activity, but cannot rewrite
 * history, authorship, turn holders or run state.
 */
export const migrations: ReadonlyArray<{ version: number; sql: string }> = [
  {
    version: 1,
    sql: `
      CREATE TABLE sessions_sessions (
        id uuid PRIMARY KEY,
        title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 1000),
        repository text NOT NULL CHECK (repository ~ ${repository}),
        creator_id bigint NOT NULL CHECK (creator_id > 0),
        creator_login text CHECK (creator_login ~ ${login}),
        turn_holder_id bigint NOT NULL CHECK (turn_holder_id > 0),
        created_at timestamptz NOT NULL DEFAULT now(),
        last_activity_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE sessions_messages (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        session_id uuid NOT NULL REFERENCES sessions_sessions (id),
        author_id bigint NOT NULL CHECK (author_id > 0),
        author_login text CHECK (author_login ~ ${login}),
        body text NOT NULL CHECK (body <> ''),
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (id, session_id)
      );
      CREATE INDEX sessions_messages_session ON sessions_messages (session_id, id);
      CREATE TABLE sessions_runs (
        id uuid PRIMARY KEY,
        session_id uuid NOT NULL REFERENCES sessions_sessions (id),
        message_id bigint NOT NULL UNIQUE,
        position bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
        author_id bigint NOT NULL CHECK (author_id > 0),
        author_login text CHECK (author_login ~ ${login}),
        repository text NOT NULL CHECK (repository ~ ${repository}),
        request_id uuid NOT NULL,
        request_hash bytea NOT NULL CHECK (octet_length(request_hash) = 32),
        state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'waiting', 'stopped', 'blocked', 'finished')),
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (author_id, request_id),
        FOREIGN KEY (message_id, session_id) REFERENCES sessions_messages (id, session_id)
      );
      CREATE INDEX sessions_runs_session ON sessions_runs (session_id, position);
      CREATE INDEX sessions_runs_author ON sessions_runs (author_id, session_id);
      REVOKE ALL ON sessions_sessions, sessions_messages, sessions_runs, sessions_migrations FROM PUBLIC;
      GRANT SELECT ON sessions_migrations TO archon_app;
      GRANT SELECT, INSERT (id, title, repository, creator_id, creator_login, turn_holder_id), UPDATE (last_activity_at)
        ON sessions_sessions TO archon_app;
      GRANT SELECT, INSERT (session_id, author_id, author_login, body) ON sessions_messages TO archon_app;
      GRANT SELECT, INSERT (id, session_id, message_id, author_id, author_login, repository, request_id, request_hash)
        ON sessions_runs TO archon_app;
    `
  }
];

/** Only the operator's separate migration role may run this. */
export async function migrate(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const role = await client.query<{ user: string }>('SELECT current_user AS user');
    if (role.rows[0]?.user !== migrationRole) throw new Error('Sessions migrations require the separate migration role');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('archon-lite sessions migrations'))");
    await client.query(
      'CREATE TABLE IF NOT EXISTS sessions_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())'
    );
    const applied = new Set(
      (await client.query<{ version: number }>('SELECT version FROM sessions_migrations')).rows.map(row => row.version)
    );
    for (const migration of migrations) {
      if (applied.has(migration.version)) continue;
      await client.query(migration.sql);
      await client.query('INSERT INTO sessions_migrations (version) VALUES ($1)', [migration.version]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function verifyMigrations(pool: pg.Pool): Promise<void> {
  const result = await pool.query<{ version: number }>('SELECT version FROM sessions_migrations');
  const versions = new Set(result.rows.map(row => row.version));
  if (migrations.some(migration => !versions.has(migration.version))) throw new Error('Sessions migrations are not current');
}
