import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

type Config = { host: string; port: number; database: string; user: string; password?: string };

function identifier(value: string | undefined, fallback: string, name: string): string {
  const result = value ?? fallback;
  if (!/^[a-zA-Z0-9_-]+$/.test(result)) throw new Error(`${name} is invalid`);
  return result;
}

export function databaseConfig(env: NodeJS.ProcessEnv): Config {
  const host = env.PGHOST ?? '127.0.0.1';
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(host) && !/^\/[A-Za-z0-9_./-]+$/.test(host)) throw new Error('PGHOST is invalid');
  const port = Number(env.PGPORT ?? '5432');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PGPORT must be between 1 and 65535');
  const config: Config = {
    host, port,
    database: identifier(env.PGDATABASE, 'archon', 'PGDATABASE'),
    user: identifier(env.PGUSER, 'archon', 'PGUSER')
  };
  const password = configPassword(env.PGPASSWORD_FILE, env.PGPASSWORD, 'PGPASSWORD_FILE');
  if (password !== undefined) config.password = password;
  return config;
}

export function configPassword(file: string | undefined, value: string | undefined, name: string): string | undefined {
  if (file) {
    try {
      const password = readFileSync(file, 'utf8').replace(/\r?\n$/, '');
      if (!password) throw new Error('empty');
      return password;
    } catch {
      throw new Error(`${name} is unavailable`);
    }
  }
  return value || undefined;
}

export async function databaseReady(config: Config): Promise<boolean> {
  const client = new pg.Client({ ...config, connectionTimeoutMillis: 5000, query_timeout: 5000 });
  try {
    await client.connect();
    const result = await client.query<{ version: number; database: string }>(
      "SELECT current_setting('server_version_num')::int AS version, current_database() AS database"
    );
    const row = result.rows[0];
    if (!row || row.version < 170000 || row.version >= 180000 || row.database !== config.database) {
      throw new Error('database version or name mismatch');
    }
    return true;
  } catch {
    throw new Error('PostgreSQL readiness failed');
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Operator probe using only the application's access; never accepts superuser access as a success. */
export async function runtimeDatabaseReady(config: Config): Promise<boolean> {
  if (config.user !== 'archon_app') throw new Error('runtime database user is invalid');
  const client = new pg.Client({ ...config, connectionTimeoutMillis: 5000, query_timeout: 5000 });
  try {
    await client.connect();
    const result = await client.query<{ user: string; superuser: boolean; roles: boolean; databases: boolean }>(
      'SELECT current_user AS user, rolsuper AS superuser, rolcreaterole AS roles, rolcreatedb AS databases FROM pg_roles WHERE rolname = current_user'
    );
    if (result.rows[0]?.user !== 'archon_app' || result.rows[0].superuser || result.rows[0].roles || result.rows[0].databases) throw new Error('unsafe runtime role');
    await assertDenied(client, 'CREATE TABLE runtime_privilege_probe (id int)');
    await assertDenied(client, 'CREATE ROLE runtime_privilege_probe');
    await assertDenied(client, 'ALTER TABLE identity_members ADD COLUMN runtime_privilege_probe int');
    if (config.host.startsWith('/')) {
      for (const user of ['archon', 'archon_migrate']) {
        const privileged = new pg.Client({ ...config, user, password: undefined, connectionTimeoutMillis: 5000 });
        try {
          await privileged.connect();
          throw new Error('privileged socket login succeeded');
        } catch (error) {
          if (!(error instanceof Error) || !('code' in error) || error.code !== '28000') throw error;
        } finally {
          await privileged.end().catch(() => undefined);
        }
      }
    }
    return await databaseReady(config);
  } catch {
    throw new Error('PostgreSQL runtime access check failed');
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function assertDenied(client: pg.Client, sql: string): Promise<void> {
  try {
    await client.query(sql);
  } catch (error) {
    if (error instanceof Error && 'code' in error && ['42501', '0A000'].includes(String(error.code))) return;
    throw error;
  }
  throw new Error('privileged operation succeeded');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = databaseConfig(process.env);
  const check = config.user === 'archon_app' ? runtimeDatabaseReady(config) : databaseReady(config);
  check.then(() => console.log('PostgreSQL 17 ready')).catch(() => {
    console.error('PostgreSQL readiness failed');
    process.exitCode = 1;
  });
}
