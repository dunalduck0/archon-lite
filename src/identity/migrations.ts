import type pg from 'pg';

/** Identity's own tables. Applied in order; each version runs once. */
export const migrations: ReadonlyArray<{ version: number; sql: string }> = [
  {
    version: 1,
    sql: `
      CREATE TABLE identity_members (
        github_id bigint PRIMARY KEY CHECK (github_id > 0),
        login text CHECK (login ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,38}$'),
        admitted_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE identity_sessions (
        token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
        github_id bigint NOT NULL REFERENCES identity_members (github_id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL
      );
      CREATE INDEX identity_sessions_expires_at ON identity_sessions (expires_at);
    `
  },
  {
    version: 2,
    sql: `
      ALTER TABLE identity_sessions ADD COLUMN browser_hash bytea CHECK (octet_length(browser_hash) = 32);
      CREATE INDEX identity_sessions_browser_hash ON identity_sessions (browser_hash);
    `
  }
];

export async function migrate(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('archon-lite identity migrations'))");
    await client.query(
      'CREATE TABLE IF NOT EXISTS identity_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())'
    );
    const applied = new Set(
      (await client.query<{ version: number }>('SELECT version FROM identity_migrations')).rows.map(row => row.version)
    );
    for (const migration of migrations) {
      if (applied.has(migration.version)) continue;
      await client.query(migration.sql);
      await client.query('INSERT INTO identity_migrations (version) VALUES ($1)', [migration.version]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
