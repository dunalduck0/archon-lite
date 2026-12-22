import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import pg from 'pg';
import { configPassword, databaseConfig, normalizeDatabasePassword } from '../server/database.js';
import { migrationRole, operatorRole, runtimeRole } from './migrations.js';

/** PostgreSQL's SCRAM-SHA-256 verifier; no plaintext is sent to the database. */
export function scramVerifier(password: string, salt = randomBytes(16)): string {
  if (salt.length !== 16) throw new Error('SCRAM salt must be 16 bytes');
  const iterations = 4096;
  const salted = pbkdf2Sync(normalizeDatabasePassword(password), salt, iterations, 32, 'sha256');
  const key = (name: string) => createHmac('sha256', salted).update(name).digest();
  const stored = createHash('sha256').update(key('Client Key')).digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${stored.toString('base64')}:${key('Server Key').toString('base64')}`;
}

export function rolePasswordSql(role: string, verifier: string): string {
  if (role !== migrationRole && role !== runtimeRole && role !== operatorRole) throw new Error('database role is invalid');
  if (!/^SCRAM-SHA-256\$4096:[A-Za-z0-9+/]+={0,2}\$[A-Za-z0-9+/]+={0,2}:[A-Za-z0-9+/]+={0,2}$/.test(verifier)) {
    throw new Error('database password verifier is invalid');
  }
  return `ALTER ROLE ${role} PASSWORD '${verifier}'`;
}

/** Operator-only setup; it transfers legacy ownership but never changes existing admission data. */
export async function setupDatabase(config: pg.ClientConfig, migrationPassword?: string, runtimePassword?: string, operatorPassword?: string): Promise<void> {
  if (!migrationPassword) throw new Error('migration password is required');
  for (let attempt = 0; ; attempt += 1) {
    try {
      await setup(config, migrationPassword, runtimePassword, operatorPassword);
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

async function setup(config: pg.ClientConfig, migrationPassword: string, runtimePassword: string | undefined, operatorPassword: string | undefined): Promise<void> {
  const client = new pg.Client(config);
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('archon-lite database setup'))");
    const superuser = await client.query<{ superuser: boolean }>('SELECT rolsuper AS superuser FROM pg_roles WHERE rolname = current_user');
    if (!superuser.rows[0]?.superuser) throw new Error('database setup requires a superuser');
    const sql = readFileSync(new URL('../../deploy/database-roles.sql', import.meta.url), 'utf8');
    await client.query(sql);
    for (const [role, password] of [[migrationRole, migrationPassword], [runtimeRole, runtimePassword], [operatorRole, operatorPassword]] as const) {
      if (password !== undefined) await client.query(rolePasswordSql(role, scramVerifier(password)));
      else await client.query(`ALTER ROLE ${role} PASSWORD NULL`);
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
    const operatorPassword = configPassword(process.env.PGOPERATOR_PASSWORD_FILE, process.env.PGOPERATOR_PASSWORD, 'PGOPERATOR_PASSWORD_FILE');
    if (!operatorPassword) throw new Error('operator password is required');
    await setupDatabase(databaseConfig(process.env), migrationPassword, runtimePassword, operatorPassword);
    console.log('PostgreSQL roles ready');
  } catch {
    console.error('PostgreSQL setup failed');
    process.exitCode = 1;
  }
}
