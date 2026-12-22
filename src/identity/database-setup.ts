import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { configPassword, databaseConfig } from '../server/database.js';
import { migrationRole, runtimeRole } from './migrations.js';

/** Operator-only setup; it transfers legacy ownership but never changes existing admission data. */
export async function setupDatabase(config: pg.ClientConfig, migrationPassword?: string, runtimePassword?: string): Promise<void> {
  if (!migrationPassword) throw new Error('migration password is required');
  for (let attempt = 0; ; attempt += 1) {
    try {
      await setup(config, migrationPassword, runtimePassword);
      return;
    } catch (error) {
      // Separate test databases can initialize these cluster-global roles concurrently.
      const concurrent = error instanceof Error && 'code' in error &&
        (['23505', '42710'].includes(String(error.code)) || (error.code === 'XX000' && error.message === 'tuple concurrently updated'));
      if (attempt >= 6 || !concurrent) throw error;
      await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
}

async function setup(config: pg.ClientConfig, migrationPassword: string, runtimePassword: string | undefined): Promise<void> {
  const client = new pg.Client(config);
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('archon-lite database setup'))");
    const superuser = await client.query<{ superuser: boolean }>('SELECT rolsuper AS superuser FROM pg_roles WHERE rolname = current_user');
    if (!superuser.rows[0]?.superuser) throw new Error('database setup requires a superuser');
    const sql = readFileSync(new URL('../../deploy/database-roles.sql', import.meta.url), 'utf8');
    await client.query(sql);
    for (const [role, password] of [[migrationRole, migrationPassword], [runtimeRole, runtimePassword]] as const) {
      if (password !== undefined) {
        const literal = await client.query<{ value: string }>('SELECT quote_literal($1) AS value', [password]);
        await client.query(`ALTER ROLE ${role} PASSWORD ${literal.rows[0]!.value}`);
      } else await client.query(`ALTER ROLE ${role} PASSWORD NULL`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const migrationPassword = configPassword(process.env.PGMIGRATE_PASSWORD_FILE, process.env.PGMIGRATE_PASSWORD, 'PGMIGRATE_PASSWORD_FILE');
    const runtimePassword = configPassword(process.env.PGAPP_PASSWORD_FILE, process.env.PGAPP_PASSWORD, 'PGAPP_PASSWORD_FILE');
    await setupDatabase(databaseConfig(process.env), migrationPassword, runtimePassword);
    console.log('PostgreSQL roles ready');
  } catch {
    console.error('PostgreSQL setup failed');
    process.exitCode = 1;
  }
}
