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
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(host)) throw new Error('PGHOST is invalid');
  const port = Number(env.PGPORT ?? '5432');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PGPORT must be between 1 and 65535');
  const config: Config = {
    host, port,
    database: identifier(env.PGDATABASE, 'archon', 'PGDATABASE'),
    user: identifier(env.PGUSER, 'archon', 'PGUSER')
  };
  if (env.PGPASSWORD_FILE) {
    try {
      const password = readFileSync(env.PGPASSWORD_FILE, 'utf8').replace(/\r?\n$/, '');
      if (!password) throw new Error('empty');
      config.password = password;
    } catch {
      throw new Error('PGPASSWORD_FILE is unavailable');
    }
  } else if (env.PGPASSWORD) {
    config.password = env.PGPASSWORD;
  }
  return config;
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  databaseReady(databaseConfig(process.env)).then(() => console.log('PostgreSQL 17 ready')).catch(() => {
    console.error('PostgreSQL readiness failed');
    process.exitCode = 1;
  });
}
