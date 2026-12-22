import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

type Config = { host: string; port: number; database: string; user: string; password?: string };

const rtl = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Adlam}\p{Script=Hanifi_Rohingya}\p{Script=Imperial_Aramaic}\p{Script=Old_South_Arabian}\p{Script=Phoenician}\p{Script=Lydian}\p{Script=Avestan}\p{Script=Inscriptional_Parthian}\p{Script=Inscriptional_Pahlavi}]/u;

/** SASLprep-safe password normalization for PostgreSQL and the pg driver, which sends passwords unchanged. */
export function normalizeDatabasePassword(password: string): string {
  const mapped = password.replace(/[\u00AD\u034F\u1806\u180B-\u180D\u200B-\u200D\u2060\uFE00-\uFE0F\uFEFF\uFFF9-\uFFFB\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0001}\u{E0020}-\u{E007F}\u{E0100}-\u{E01EF}]/gu, '')
    .replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/gu, ' ');
  const value = mapped.normalize('NFKC');
  if (!value || /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)) throw new Error('database password cannot be normalized safely');
  const chars = Array.from(value);
  if (chars.some(char => rtl.test(char))) {
    if (!rtl.test(chars[0]!) || !rtl.test(chars.at(-1)!) ||
      chars.some(char => /\p{Letter}/u.test(char) && !rtl.test(char))) throw new Error('database password has invalid bidirectional text');
  }
  return value;
}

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
      return normalizeDatabasePassword(password);
    } catch {
      throw new Error(`${name} is unavailable`);
    }
  }
  return value ? normalizeDatabasePassword(value) : undefined;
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
      for (const user of ['archon', 'archon_migrate', 'archon_operator']) {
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

export async function assertDenied(client: pg.Client, sql: string): Promise<void> {
  await client.query('BEGIN');
  try {
    await client.query(sql);
  } catch (error) {
    if (error instanceof Error && 'code' in error && ['42501', '0A000'].includes(String(error.code))) return;
    throw error;
  } finally {
    await client.query('ROLLBACK');
  }
  throw new Error('privileged operation succeeded');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runtimeDatabaseReady(databaseConfig(process.env)).then(() => console.log('PostgreSQL 17 ready')).catch(() => {
    console.error('PostgreSQL readiness failed');
    process.exitCode = 1;
  });
}
