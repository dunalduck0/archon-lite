import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { assertLinuxEnvironment } from '../../../scripts/check-linux-env.js';

const data = '/var/lib/postgresql/data';
const socket = '/run/archon-pg';
const users = ['archon-lite', 'archon-migrator', 'archon-admin', 'unmapped'] as const;
type Peer = typeof users[number];
type Role = 'archon_app' | 'archon_migrator' | 'archon_admin';

interface PeerFixture {
  uid(user: Peer): string;
  query(user: Peer, role: Role, sql: string): string;
  hasTcpListener(): boolean;
}

function docker(args: string[], input?: Buffer | string): string {
  const result = spawnSync('docker', args, { input, encoding: 'utf8', timeout: 15_000 });
  if (result.error || result.status !== 0) {
    // A denied login must not be confused with an unavailable server or failed exec.
    if (/FATAL:\s+Peer authentication failed/i.test(result.stderr ?? '')) {
      throw new Error('Peer authentication failed');
    }
    const step = args[0] === 'exec' ? args[5] : args[0];
    throw new Error(`Peer fixture ${step} failed (status ${result.status})`);
  }
  return result.stdout.trim();
}

/** No Compose network, published ports, host mounts, or host accounts. Fresh mode
 * supplies an empty initdb to the bootstrap callback before any server starts. */
export async function withPeerFixture(
  mode: 'logins' | 'fresh',
  check: (fixture: PeerFixture) => void | Promise<void>,
  bootstrap?: (singleUser: (database: 'postgres' | 'archon_lite', sql: string) => void) => void,
): Promise<void> {
  assertLinuxEnvironment();
  const compose = readFileSync('docker-compose.test.yml', 'utf8');
  const image = /^\s*image:\s*(ghcr\.io\/dunalduck0\/archon-lite\/pgvector:pg16@sha256:[a-f0-9]{64})\s*$/m.exec(compose)?.[1];
  if (!image) throw new Error('Missing pinned PG16 test mirror');
  const id = docker([
    'run', '--rm', '--detach', '--pull=never', '--network=none',
    '--tmpfs', `${data}:rw,size=512m`, '--entrypoint', 'sleep', image, '180',
  ]);
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid fixture container ID');
  const exec = (user: Peer | 'postgres' | 'root', args: string[], input?: Buffer | string) =>
    docker(['exec', '-i', '--user', user, id, ...args], input);
  try {
    exec('root', ['groupadd', 'archon-peer']);
    for (const user of users) {
      exec('root', ['useradd', '--no-create-home', '-g', 'archon-peer', user]);
    }
    exec('root', ['install', '-d', '-o', 'postgres', '-g', 'archon-peer', '-m', '2770', socket]);
    exec('root', ['chown', 'postgres', data]);
    exec('postgres', ['initdb', '-D', data, '--auth-local=peer', '--auth-host=scram-sha-256']);
    for (const file of ['pg_hba.conf', 'pg_ident.conf']) {
      const bytes = readFileSync(`deploy/postgres/${file}`);
      // Write inside the running mount namespace, not via docker cp into a tmpfs path.
      exec('postgres', ['dd', `of=${data}/${file}`, 'status=none'], bytes);
      exec('postgres', ['cmp', '-', `${data}/${file}`], bytes);
    }
    // Single-user mode seeds the isolated cluster without adding any login exception.
    const singleUser = (database: 'postgres' | 'archon_lite', sql: string): void => {
      exec('postgres', ['postgres', '--single', '-D', data, '-c', 'exit_on_error=on', database], sql);
    };
    if (mode === 'logins') {
      singleUser('postgres', [
        'CREATE DATABASE archon_lite;',
        'CREATE ROLE archon_app LOGIN;',
        'CREATE ROLE archon_migrator LOGIN;',
        'CREATE ROLE archon_admin LOGIN;',
        '',
      ].join('\n'));
    } else {
      bootstrap?.(singleUser);
    }
    exec('postgres', [
      'pg_ctl', '-D', data, '-l', `${data}/server.log`, '-w', '-t', '10',
      '-o', `-c listen_addresses= -k ${socket} -c unix_socket_permissions=0770`, 'start',
    ]);
    await check({
      uid: user => exec(user, ['id', '-u']),
      query: (user, role, sql) => exec(user, [
        'psql', '-XAtw', '-v', 'ON_ERROR_STOP=1', '-h', socket, '-U', role, '-d', 'archon_lite', '-c', sql,
      ]),
      hasTcpListener: () => exec('postgres', ['cat', '/proc/net/tcp', '/proc/net/tcp6'])
        .split('\n').some(line => line.trim().split(/\s+/)[3] === '0A'),
    });
  } finally {
    docker(['rm', '--force', id]);
  }
}
