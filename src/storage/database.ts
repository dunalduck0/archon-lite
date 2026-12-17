import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import {
  ArchonError, ConfigError, postgresForCommand, type PostgresConfig,
} from '../shared/index.js';

type Operation = 'daemon' | 'bootstrap' | 'migrate';

function checkSocket(config: PostgresConfig, operation: Operation): void {
  const expected = postgresForCommand(config, operation);
  const { host } = config;
  if (process.platform !== 'linux' || userInfo().username !== expected.osUser ||
      config.osUser !== expected.osUser || config.user !== expected.user ||
      config.port !== expected.port || config.database !== expected.database ||
      Object.keys(config).some(key => !Object.hasOwn(expected, key)) ||
      typeof host !== 'string' || !/^(?:\/(?!\.{1,2}(?:\/|$))[\w.-]+)+$/.test(host) ||
      Buffer.byteLength(`${host}/.s.PGSQL.5432`) >= 108) {
    throw new ConfigError('Invalid PostgreSQL peer configuration.');
  }
  const postgres = Number(execFileSync('/usr/bin/id', ['-u', 'postgres'], { env: {}, encoding: 'utf8' }));
  const dir = lstatSync(host);
  const socket = lstatSync(`${host}/.s.PGSQL.5432`);
  if (realpathSync(host) !== host || !dir.isDirectory() || !socket.isSocket() ||
      dir.uid !== postgres || socket.uid !== postgres || dir.gid !== socket.gid ||
      !process.getgroups?.().includes(dir.gid) || (dir.mode & 0o027) !== 0 ||
      (socket.mode & 0o007) !== 0 || (socket.mode & 0o660) !== 0o660) {
    throw new ConfigError('Unsafe PostgreSQL socket or directory.');
  }
  for (let parent = dirname(host); parent !== '/'; parent = dirname(parent)) {
    const stat = lstatSync(parent);
    if ((stat.uid !== 0 && stat.uid !== postgres) || (stat.mode & 0o022) !== 0) {
      throw new ConfigError('Unsafe PostgreSQL socket ancestor.');
    }
  }
}

/** A single checked-out connection owns the transaction. Destroy it on any
 * failure (including ambiguous commit); never retry on another transport. */
export async function withDatabase<T>(
  input: PostgresConfig, operation: Operation, work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const config = { ...input };
  let pool: Pool | undefined;
  let client: PoolClient | undefined;
  try {
    checkSocket(config, operation);
    pool = new Pool({
      host: config.host, port: config.port, database: config.database, user: config.user,
      max: 1, connectionTimeoutMillis: 3000,
      options: '-c search_path=pg_catalog -c work_mem=4MB',
      statement_timeout: operation === 'daemon' ? 5000 : 30_000, lock_timeout: 1000,
    });
    client = await pool.connect();
    await client.query(operation === 'daemon' ? 'BEGIN READ ONLY' : 'BEGIN');
    const { rows } = await client.query<{ valid: boolean }>(`
      SELECT current_user=$1 AND session_user=$1 AND SYSTEM_USER=$2
        AND current_database()='archon_lite' AND inet_server_addr() IS NULL
        AND current_setting('server_version_num')::int >= 160000
        AND current_setting('listen_addresses')='' AS valid`, [config.user, `peer:${config.osUser}`]);
    if (rows[0]?.valid !== true) throw new ConfigError('Invalid PostgreSQL server or peer.');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    if (error instanceof ArchonError) throw error;
    const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
      && /^[0-9A-Z]{5}$/.test(error.code) ? ` (${error.code})` : '';
    throw new ConfigError(`PostgreSQL ${operation} failed${code}.`);
  } finally {
    client?.release(true);
    await pool?.end();
  }
}
