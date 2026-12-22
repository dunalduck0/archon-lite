import type pg from 'pg';

export const runtimeRole = 'archon_app';
export const migrationRole = 'archon_migrate';
export const operatorRole = 'archon_operator';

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
      REVOKE ALL ON identity_members, identity_sessions, identity_migrations FROM PUBLIC;
      GRANT SELECT ON identity_migrations TO archon_app;
      GRANT SELECT, UPDATE (login) ON identity_members TO archon_app;
      GRANT SELECT, INSERT (github_id) ON identity_members TO archon_operator;
      GRANT SELECT, INSERT, DELETE ON identity_sessions TO archon_app;
    `
  },
  {
    version: 2,
    sql: `
      REVOKE ALL ON identity_members FROM archon_app, archon_operator;
      REVOKE UPDATE (github_id, login, admitted_at), INSERT (github_id, login, admitted_at) ON identity_members FROM archon_app;
      GRANT SELECT, UPDATE (login) ON identity_members TO archon_app;
      GRANT SELECT, INSERT (github_id) ON identity_members TO archon_operator;
      GRANT SELECT ON identity_migrations TO archon_operator;
    `
  }
];

/** Only the operator's separate migration role may run this. */
export async function migrate(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const role = await client.query<{ user: string }>('SELECT current_user AS user');
    if (role.rows[0]?.user !== migrationRole) throw new Error('Identity migrations require the separate migration role');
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

export async function verifyMigrations(pool: pg.Pool): Promise<void> {
  const result = await pool.query<{ version: number }>('SELECT version FROM identity_migrations');
  const versions = new Set(result.rows.map(row => row.version));
  if (migrations.some(migration => !versions.has(migration.version))) throw new Error('Identity migrations are not current');
}
