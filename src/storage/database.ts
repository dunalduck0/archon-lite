import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname } from 'node:path';
import { Client, Pool, type ClientConfig, type PoolClient } from 'pg';
import { ArchonError, ConfigError, type PostgresConfig } from '../shared/index.js';

const admin = { osUser: 'archon-admin', user: 'archon_admin' } as const;
const peers = {
  daemon: { osUser: 'archon-lite', user: 'archon_app' },
  migrate: { osUser: 'archon-migrator', user: 'archon_migrator' },
  bootstrap: admin, backup: admin, restore: admin,
} as const;
export type DatabaseCommand = keyof typeof peers;

/** The CLI selects the command, never a caller-provided role or OS user. */
export function postgresForCommand(config: PostgresConfig, command: DatabaseCommand): PostgresConfig {
  if (!Object.hasOwn(peers, command)) throw new ConfigError('Unknown database command.');
  return { host: config.host, port: 5432, database: 'archon_lite', ...peers[command] };
}

type Operation = 'daemon' | 'bootstrap' | 'migrate';
let postgresUid: number | undefined;
let runtime: { host: string; pool: Pool } | undefined;

// pg otherwise consults a local passfile on receipt of a password challenge,
// before the server's authenticated SYSTEM_USER can be inspected.
class PeerClient extends Client {
  constructor(options?: ClientConfig) {
    super({
      ...options,
      password: () => { throw new ConfigError('PostgreSQL password authentication is forbidden.'); },
    });
    if (this.ssl) throw new ConfigError('Unexpected PostgreSQL transport.');
  }
}

function poolFor(config: PostgresConfig, operation: Operation): Pool {
  const daemon = operation === 'daemon';
  if (daemon && runtime) {
    if (runtime.host !== config.host) throw new ConfigError('PostgreSQL socket changed.');
    return runtime.pool;
  }
  const pool = new Pool({
    Client: PeerClient, host: config.host, port: config.port, database: config.database, user: config.user,
    // Bound concurrency but authenticate afresh: a reused backend can have a
    // different configuration load time than the postmaster accepting peers.
    max: daemon ? 8 : 1, maxUses: 1, connectionTimeoutMillis: 3000, allowExitOnIdle: true,
    options: '-c search_path=pg_catalog -c work_mem=4MB',
    statement_timeout: daemon ? 5000 : 30_000, lock_timeout: 1000,
  });
  pool.on('error', () => process.emitWarning('PostgreSQL idle peer disconnected.'));
  if (daemon) runtime = { host: config.host, pool };
  return pool;
}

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
  if (postgresUid === undefined) {
    const uid = execFileSync('/usr/bin/id', ['-u', 'postgres'], { env: {}, encoding: 'utf8' }).trim();
    if (!/^[1-9]\d*$/.test(uid) || !Number.isSafeInteger(Number(uid))) {
      throw new ConfigError('Invalid PostgreSQL owner.');
    }
    postgresUid = Number(uid);
  }
  const dir = lstatSync(host);
  const socket = lstatSync(`${host}/.s.PGSQL.5432`);
  if (realpathSync(host) !== host || !dir.isDirectory() || !socket.isSocket() ||
      dir.uid !== postgresUid || socket.uid !== postgresUid || dir.gid !== socket.gid ||
      !process.getgroups?.().includes(dir.gid) || (dir.mode & 0o027) !== 0 ||
      (socket.mode & 0o007) !== 0 || (socket.mode & 0o660) !== 0o660) {
    throw new ConfigError('Unsafe PostgreSQL socket or directory.');
  }
  // GNU ls marks extended ACLs with '+', and indeterminate access with '?'.
  // Accept only a plain mode and no alternate access mechanism on either path.
  const modes = execFileSync('/usr/bin/ls', [
    '-ldn', '--color=never', '--', host, `${host}/.s.PGSQL.5432`,
  ], { env: { LC_ALL: 'C' }, encoding: 'utf8', timeout: 1000 }).trimEnd().split('\n');
  if (modes.length !== 2 || modes.some(line => !/^[ds][rwxSsTt-]{9} /.test(line))) {
    throw new ConfigError('Unexpected PostgreSQL socket ACL.');
  }
  for (let parent = dirname(host); parent !== '/'; parent = dirname(parent)) {
    const stat = lstatSync(parent);
    if ((stat.uid !== 0 && stat.uid !== postgresUid) || (stat.mode & 0o022) !== 0) {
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
  let committed = false;
  let disconnected = false;
  let deadline: NodeJS.Timeout | undefined;
  const started = performance.now();
  const onDisconnect = () => { disconnected = true; };
  try {
    checkSocket(config, operation);
    pool = poolFor(config, operation);
    client = await pool.connect();
    client.on('error', onDisconnect);
    if (operation === 'daemon') {
      const remaining = 6000 - (performance.now() - started);
      if (remaining <= 0) throw new ConfigError('PostgreSQL read deadline exceeded.');
      const stream = client.connection.stream;
      deadline = setTimeout(() => {
        disconnected = true;
        stream.destroy(new ConfigError('PostgreSQL read deadline exceeded.'));
      }, remaining);
    }
    await client.query(operation === 'daemon' ? 'BEGIN READ ONLY' : 'BEGIN');
    const { rows } = await client.query<{ valid: boolean }>(`
      SELECT current_user=$1 AND session_user=$1 AND SYSTEM_USER=$2
        AND current_database()='archon_lite' AND inet_server_addr() IS NULL
        AND current_setting('server_version_num')::int >= 160000
        AND current_setting('listen_addresses')='' AS valid`, [config.user, `peer:${config.osUser}`]);
    if (rows[0]?.valid !== true) throw new ConfigError('Invalid PostgreSQL server or peer.');
    const result = await work(client);
    await client.query('COMMIT');
    if (disconnected) throw new ConfigError('PostgreSQL peer disconnected.');
    committed = true;
    return result;
  } catch (error) {
    if (error instanceof ArchonError) throw error;
    const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
      && /^(?:[0-9A-Z]{5}|ENOENT|EACCES|ECONNREFUSED|ECONNRESET|ETIMEDOUT)$/.test(error.code)
      ? ` (${error.code})` : '';
    throw new ConfigError(`PostgreSQL ${operation} failed${code}.`);
  } finally {
    clearTimeout(deadline);
    client?.off('error', onDisconnect);
    client?.release(!committed || disconnected);
    if (operation !== 'daemon') await pool?.end();
  }
}
