import { spawn } from 'node:child_process';
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { open, unlink } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ConfigError, KeyProviderError, RecoveryModeBlockedError, type KeyEscrowBundle, type SecretKeyProvider,
} from '../shared/index.js';
import { decrypt, encrypt } from './crypto.js';
import { hash, lockId, roles, validateTarget, type StorageConfig } from './database.js';
import { candidates, checksum, privileges, runMigrations, schema } from './migrations.js';

export const PG16_IMAGE = 'ghcr.io/dunalduck0/archon-lite/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30';
export interface MaintenanceConfig extends StorageConfig { readonly keys: SecretKeyProvider }
export interface EncryptedBackup {
  readonly roles: Buffer;
  readonly database: Buffer;
  readonly escrow: KeyEscrowBundle;
  readonly id: string;
}

const commands = {
  psql: ['psql', '-X', '--no-password', '--set=ON_ERROR_STOP=1', '--set=VERBOSITY=verbose', '--quiet'],
  roles: ['pg_dumpall', '--no-password', '--roles-only'],
  dump: ['pg_dump', '--no-password', '-Fc'],
  restore: ['pg_restore', '--clean', '--if-exists', '--exit-on-error', '--file=-'],
};

// Only the passfile line and public root CA precede the tool's stdin stream.
// Never let Docker log a dump, a role verifier, or a failing SQL statement.
const launch = `
  umask 077
  export PGPASSFILE=/run/pg/pass
  trap 'rm -f "$PGPASSFILE" /run/pg/ca' EXIT
  IFS= read -r line
  printf '%s\\n' "$line" >"$PGPASSFILE"
  unset line
  test "$(stat -f -c %T /run/pg)" = tmpfs
  test "$(stat -c %u:%a "$PGPASSFILE")" = "$(id -u):600"
  IFS= read -r ca
  if [ -n "$ca" ]; then
    export PGSSLROOTCERT=/run/pg/ca
    printf '%s' "$ca" | base64 -d >"$PGSSLROOTCERT"
  fi
  "$@"
`;

async function run(
  config: MaintenanceConfig, tool: keyof typeof commands, input: Buffer | string = '',
  onRestoreLock?: () => Promise<void>,
) {
  const p = config.postgres;
  validateTarget(p);
  const { username, password } = await config.keys.getAdminBootstrapCredential();
  if (username !== 'archon_admin' || !password || /[\r\n\0]/.test(password)) {
    throw new KeyProviderError('Invalid maintenance credential');
  }
  const ca = p.sslMode === 'verify-full' ? readFileSync(p.sslRootCert!).toString('base64') : '';
  const line = `*:*:*:archon_admin:${password.replace(/[:\\]/g, '\\$&')}\n${ca}\n`;
  const args = ['run', '--rm', '-i', '--log-driver=none', '--network=host', '--user=999:999',
    '--label', `archon.pg-tool=${hash(config.stateDirectory)}`,
    '--cap-drop=ALL', '--security-opt=no-new-privileges', '--read-only',
    '--tmpfs=/run/pg:rw,noexec,nosuid,nodev,uid=999,gid=999,mode=0700',
    '-e', `PGHOST=${p.host}`, '-e', `PGPORT=${p.port}`, '-e', `PGDATABASE=${p.database}`,
    '-e', `PGSSLMODE=${p.sslMode}`, '-e', 'PGUSER=archon_admin', '-e', 'PGCONNECT_TIMEOUT=5',
    '--entrypoint=sh', PG16_IMAGE, '-ec', launch, 'pg-tool', ...commands[tool]];
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn('docker', args, { stdio: 'pipe' });
    const chunks: Buffer[] = [];
    const failure = new ConfigError(`PG16 ${tool} failed`);
    child.on('error', () => reject(failure));
    child.stdin.on('error', () => reject(failure));
    let diagnostic = '';
    child.stderr.on('data', (chunk: Buffer) => {
      const state = /\b(?:ERROR|FATAL):\s+([A-Z0-9]{5}):/.exec(chunk.toString());
      const line = /\bLINE (\d+):/.exec(chunk.toString());
      if (state) diagnostic += ` SQLSTATE ${state[1]}`;
      if (line) diagnostic += ` line ${line[1]}`;
      if (/connection to server .* failed/.test(chunk.toString())) diagnostic += ' connection failed';
      const problem = /Connection refused|timeout expired|no password supplied|password authentication failed|no pg_hba.conf entry|could not connect|server closed the connection|does not exist|invalid port number|connection timed out/i.exec(chunk.toString());
      if (problem) diagnostic += ` ${problem[0]}`;
    });
    let locked = false;
    child.stdout.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      if (onRestoreLock && !locked && Buffer.concat(chunks).toString().includes('ARCHON_LOCKED\n')) {
        locked = true;
        onRestoreLock().then(() => child.stdin.end(input), () => {
          child.stdin.end('ROLLBACK;\n');
          reject(new RecoveryModeBlockedError('Could not persist restore marker'));
        });
      }
    });
    child.on('close', code => code === 0 && (!onRestoreLock || locked) ? resolve(Buffer.concat(chunks)) :
      reject(new ConfigError(`PG16 ${tool} failed (exit ${code})${diagnostic}`)));
    child.stdin.write(line);
    if (onRestoreLock) {
      // Keep this very same transaction open while the host fsyncs the marker.
      // No database overwrite SQL is sent until exclusive ownership is proven.
      child.stdin.write(`BEGIN;
        DO $$ BEGIN IF NOT pg_try_advisory_xact_lock(${lockId}) THEN RAISE EXCEPTION 'active lease'; END IF; END $$;
        \\echo ARCHON_LOCKED
      `);
    } else child.stdin.end(input);
  });
}

// Send a salted SCRAM verifier, never a runtime password in SQL or server logs.
function verifier(password: string) {
  if (!/^[\x21-\x7e]+$/.test(password)) throw new KeyProviderError('Expected printable ASCII DB credential');
  const salt = randomBytes(16);
  const key = pbkdf2Sync(password, salt, 4096, 32, 'sha256');
  const client = createHmac('sha256', key).update('Client Key').digest();
  const stored = createHash('sha256').update(client).digest('base64');
  const server = createHmac('sha256', key).update('Server Key').digest('base64');
  key.fill(0);
  return `SCRAM-SHA-256$4096:${salt.toString('base64')}$${stored}:${server}`;
}

export async function bootstrapRolesAndSchema(config: MaintenanceConfig) {
  const runtime = await config.keys.getRuntimeDbCredentials();
  const create = [...roles, 'archon_owner', 'archon_memory_owner'].map(role => `
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='${role}') THEN CREATE ROLE ${role}; END IF;`).join('');
  const logins = roles.map(role => {
    if (runtime[role].username !== role) throw new KeyProviderError('Incorrect DB role');
    return `ALTER ROLE ${role} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
      PASSWORD '${verifier(runtime[role].password)}';`;
  }).join('\n');
  await run(config, 'psql', `BEGIN;
    SELECT pg_advisory_xact_lock(74005);
    DO $$ BEGIN ${create} END $$;
    ${logins}
    ALTER ROLE archon_owner NOLOGIN;
    ALTER ROLE archon_memory_owner NOLOGIN;
    CREATE EXTENSION IF NOT EXISTS vector;
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
    ${privileges}
    ${schema}
    ${candidates}
    INSERT INTO public.schema_migrations VALUES(1,'${checksum}') ON CONFLICT DO NOTHING;
    DO $$ BEGIN IF NOT EXISTS(SELECT FROM public.schema_migrations WHERE version=1 AND checksum='${checksum}')
      THEN RAISE EXCEPTION 'migration checksum mismatch'; END IF; END $$;
    COMMIT;`);
  await runMigrations(config);
}

export async function createEncryptedBackup(config: MaintenanceConfig, passphrase: string): Promise<EncryptedBackup> {
  const escrow = await config.keys.exportEscrow(passphrase);
  const key = await config.keys.importEscrow(escrow, passphrase);
  const id = randomBytes(16).toString('hex');
  try {
    return {
      id, escrow, roles: encrypt(key, `roles:${id}`, await run(config, 'roles')),
      database: encrypt(key, `database:${id}`, await run(config, 'dump')),
    };
  } finally { key.fill(0); }
}

async function syncDirectory(directory: string) {
  const dir = await open(directory, 'r');
  try { await dir.sync(); } finally { await dir.close(); }
}

export const markerPath = (config: StorageConfig) => join(config.stateDirectory, 'restore-in-progress');

export async function restoreIntoRecoveryMode(
  config: MaintenanceConfig, backup: EncryptedBackup, passphrase: string,
  verifyPriorShutdown: () => Promise<boolean>,
) {
  const key = await config.keys.importEscrow(backup.escrow, passphrase);
  try {
    const rolesSql = decrypt(key, `roles:${backup.id}`, backup.roles).toString();
    if (!rolesSql.includes('CREATE ROLE archon_admin;') || !roles.every(r => rolesSql.includes(`CREATE ROLE ${r};`))) {
      throw new KeyProviderError('Missing PostgreSQL role dump');
    }
    // Keep the target bootstrap superuser and its local maintenance password.
    const replay = rolesSql.replace(/^(?:CREATE|ALTER) ROLE archon_admin\b.*;$/gm, '');
    const dump = decrypt(key, `database:${backup.id}`, backup.database);
    if (await verifyPriorShutdown() !== true) {
      throw new RecoveryModeBlockedError('Prior instance shutdown not verified');
    }
    // Render the custom archive through pg_restore so role replay, schema/data
    // replacement and fencing share one transaction and one advisory lock.
    const restored = await run(config, 'restore', dump);
    const epoch = Date.now();
    const finish = `
      SET search_path=pg_catalog,public;
      ${privileges}
      DELETE FROM public.browser_sessions;
      DELETE FROM public.oauth_states;
      UPDATE public.system_state SET restore_epoch=greatest(restore_epoch+1,${epoch}),
        auth_epoch=greatest(auth_epoch+1,${epoch}),instance_epoch=greatest(instance_epoch+1,${epoch}),
        recovery_mode=true,reason='restored',updated_at=now();
      COMMIT;`;
    await run(config, 'psql', Buffer.concat([Buffer.from(replay), restored, Buffer.from(finish)]), async () => {
      const marker = await open(markerPath(config), 'wx', 0o600);
      try { await marker.writeFile(backup.id); await marker.sync(); } finally { await marker.close(); }
      await syncDirectory(config.stateDirectory);
    })
      .catch((error: unknown) => {
        throw new RecoveryModeBlockedError(`Restore failed: active lease or SQL replay error${error instanceof ConfigError ? ` (${error.message})` : ''}`);
      });
    await runMigrations(config);
    await unlink(markerPath(config));
    await syncDirectory(config.stateDirectory);
    return Buffer.from(key);
  } finally { key.fill(0); }
}
