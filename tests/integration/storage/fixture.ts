import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withPeerFixture } from './peer-fixture.js';

const peers = {
  daemon: ['archon-lite', 'archon_app'],
  migrate: ['archon-migrator', 'archon_migrator'],
  bootstrap: ['archon-admin', 'archon_admin'],
} as const;
type Command = keyof typeof peers;
type Peer = Parameters<Parameters<typeof withPeerFixture>[1]>[0];
const root = '/opt/archon-test';

// Run the actual storage barrel inside the disconnected fixture as each Linux
// identity. Neither the socket nor a host directory is mounted into a container.
function installClient(id: string): void {
  const out = mkdtempSync(join(tmpdir(), 'archon-client-'));
  try {
    execFileSync(process.execPath, [
      'node_modules/typescript/bin/tsc', '--target', 'ES2023', '--module', 'NodeNext',
      '--strict', '--skipLibCheck', '--rootDir', '.', '--outDir', out, 'src/storage/index.ts',
    ], { stdio: 'inherit' });
    const dependencies = readdirSync('node_modules')
      .filter(name => /^(pg$|pg-|pgpass$|postgres-|split2$|xtend$)/.test(name))
      .map(name => `node_modules/${name}`);
    const archive = execFileSync('tar', [
      'cf', '-', 'package.json', 'db/migrations', ...dependencies, '-C', out, 'src',
    ], { maxBuffer: 16 * 1024 * 1024 });
    execFileSync('docker', ['exec', id, 'install', '-d', '-m', '0755', root]);
    execFileSync('docker', ['cp', '-L', process.execPath, `${id}:${root}/node`]);
    execFileSync('docker', ['exec', '-i', id, 'tar', '--no-same-owner', '-xf', '-', '-C', root], { input: archive });
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

function storageFixture(peer: Peer) {
  const admin = (sql: string) => peer.query(...peers.bootstrap, sql);
  const id = admin("SELECT pg_read_file('/etc/hostname')");
  if (!/^[a-f0-9]{12}$/.test(id) ||
      execFileSync('docker', ['inspect', '--format', '{{.Id}} {{.HostConfig.NetworkMode}}', id],
        { encoding: 'utf8' }).trim().match(/^([a-f0-9]{64}) none$/)?.[1]?.slice(0, 12) !== id) {
    throw new Error('Expected the disconnected peer fixture');
  }
  const socket = admin('SHOW unix_socket_directories');
  const chmod = (mode: string, path = socket) =>
    execFileSync('docker', ['exec', id, 'chmod', mode, path]);
  chmod('2750');
  installClient(id);
  const writeIdent = (contents: string) => execFileSync('docker', [
    'exec', '-i', '--user', 'postgres', id, 'dd', `of=${admin('SHOW ident_file')}`, 'status=none',
  ], { input: contents });
  const ident = readFileSync('deploy/postgres/pg_ident.conf', 'utf8');
  // Require a fresh backend to observe the reload after the file timestamp
  // boundary. A true return from pg_reload_conf alone only confirms signaling.
  function reload() {
    const before = admin('SELECT pg_conf_load_time()');
    if (admin('SELECT pg_sleep(1.05); SELECT pg_reload_conf()') !== 't') throw new Error('Reload failed');
    for (let attempt = 0; attempt < 10; attempt++) {
      if (admin('SELECT pg_conf_load_time()') !== before) return;
    }
    throw new Error('Reload not observed');
  }
  reload();
  function run(command: Command, code: string, user: string = peers[command][0]): string {
    const result = spawnSync('docker', [
      'exec', '-i', '-w', root, '--user', user, id, 'env', '-i', 'PATH=/usr/bin:/bin',
      `${root}/node`, '--input-type=module',
    ], {
      input: `
        import * as storage from './src/storage/index.js';
        import { postgresForCommand } from './src/shared/index.js';
        const config = postgresForCommand({host:${JSON.stringify(socket)}}, '${command}');
        ${code}`,
      timeout: 15_000, encoding: 'utf8',
    });
    if (result.error || result.status !== 0) throw new Error(result.stderr || 'Peer client failed');
    return result.stdout.trim();
  }
  function denied(command: Command, sql?: string): string {
    const [user, role] = peers[command];
    const args = sql ? ['psql', '-XAt', '-v', 'VERBOSITY=verbose', '-c', sql]
      : ['pg_dumpall', '--roles-only', '--no-role-passwords', '-l', 'archon_lite'];
    const result = spawnSync('docker', [
      'exec', '--user', user, id, 'env', '-i', 'PATH=/usr/bin:/bin', `PGHOST=${socket}`, `PGUSER=${role}`,
      'PGDATABASE=archon_lite', ...args,
    ], { encoding: 'utf8', timeout: 10_000 });
    if (result.status !== 1 && result.status !== 3) throw new Error('Expected SQL denial');
    return result.stderr;
  }
  return { peer, admin, run, denied, chmod, socket, ident, writeIdent, reload };
}

type StorageCheck = (db: ReturnType<typeof storageFixture>) => void;

export async function withFreshStorage(check: StorageCheck): Promise<void> {
  await withPeerFixture('fresh', peer => {
    check(storageFixture(peer));
  }, singleUser => {
    singleUser('postgres', 'CREATE ROLE archon_admin LOGIN SUPERUSER;\nCREATE DATABASE archon_lite;\n');
  });
}

export async function withStorage(check: StorageCheck): Promise<void> {
  await withFreshStorage(db => {
    db.run('bootstrap', 'await storage.bootstrapRolesAndSchema(config)');
    check(db);
  });
}
