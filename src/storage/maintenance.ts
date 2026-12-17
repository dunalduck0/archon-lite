import { spawn } from 'node:child_process';
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { ConfigError, KeyProviderError, type SecretKeyProvider } from '../shared/index.js';
import { hash, pinnedRoot, roles, type StorageConfig } from './database.js';
import { candidates, checksum, definitionsChecksumExpr, privileges, runMigrations, schema, verifySchemaSql } from './migrations.js';

export const PG16_IMAGE = 'ghcr.io/dunalduck0/archon-lite/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30';
export interface MaintenanceConfig extends StorageConfig { readonly keys: SecretKeyProvider }

const commands = {
  psql: ['psql', '-X', '--no-password', '--set=ON_ERROR_STOP=1', '--set=VERBOSITY=verbose', '--quiet'],
};

// Only the passfile line and public root CA precede the tool's stdin stream.
// Never let Docker log a dump, a role verifier, or a failing SQL statement.
const launch = `
  umask 077
  export PGPASSFILE=/run/pg/pass
  test "$(stat -f -c %T /run/pg)" = tmpfs
  test "$(stat -c %u:%a /run/pg)" = "$(id -u):700"
  trap 'rm -f "$PGPASSFILE" /run/pg/ca' EXIT
  trap 'exit 143' TERM
  trap 'exit 130' INT
  IFS= read -r line
  printf '%s\\n' "$line" >"$PGPASSFILE"
  unset line
  test "$(stat -c %u:%a "$PGPASSFILE")" = "$(id -u):600"
  IFS= read -r ca
  if [ -n "$ca" ]; then
    export PGSSLROOTCERT=/run/pg/ca
    printf '%s' "$ca" | base64 -d >"$PGSSLROOTCERT"
  fi
  # An interruptible wait lets PID 1 unlink the passfile even if psql is blocked.
  exec 3<&0
  "$@" <&3 3<&- &
  wait "$!"
`;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

async function run(
  config: MaintenanceConfig, tool: keyof typeof commands, input: Buffer | string = '',
) {
  const p = config.postgres;
  const ca = pinnedRoot(p)?.toString('base64') ?? '';
  const { username, password } = await config.keys.getAdminBootstrapCredential();
  if (username !== 'archon_admin' || !password || hasControlChar(password)) {
    throw new KeyProviderError('Invalid maintenance credential');
  }
  const line = `*:*:*:archon_admin:${password.replace(/[:\\]/g, '\\$&')}\n${ca}\n`;
  const args = ['run', '--rm', '--pull=never', '-i', '--log-driver=none', '--network=host', '--user=999:999',
    '--label', `archon.pg-tool=${hash(config.stateDirectory)}`,
    '--cap-drop=ALL', '--security-opt=no-new-privileges', '--read-only',
    '--tmpfs=/run/pg:rw,noexec,nosuid,nodev,uid=999,gid=999,mode=0700',
    '-e', `PGHOST=${p.host}`, '-e', `PGPORT=${p.port}`, '-e', `PGDATABASE=${p.database}`,
    '-e', `PGSSLMODE=${p.sslMode}`, '-e', 'PGUSER=archon_admin', '-e', 'PGCONNECT_TIMEOUT=5',
    '-e', 'PGREQUIREAUTH=scram-sha-256',
    ...(p.sslMode === 'verify-full' ? ['-e', 'PGCHANNELBINDING=require'] : []),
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
    child.stdout.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    child.on('close', code => code === 0 ? resolve(Buffer.concat(chunks)) :
      reject(new ConfigError(`PG16 ${tool} failed (exit ${code})${diagnostic}`)));
    child.stdin.write(line);
    child.stdin.end(input);
  });
}

// Apply PostgreSQL-compatible SCRAM normalization (SASLprep/NFKC) and send
// only a salted verifier, never a runtime password in SQL or server logs.
function verifier(password: string) {
  if (!password || hasControlChar(password)) {
    throw new KeyProviderError('Invalid DB credential');
  }
  const normalized = password.normalize('NFKC').replace(/[\u00a0\u1680\u2000-\u200b\u202f\u205f\u3000]/g, ' ');
  const salt = randomBytes(16);
  const key = pbkdf2Sync(Buffer.from(normalized, 'utf8'), salt, 4096, 32, 'sha256');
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
    ALTER ROLE archon_owner NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
    ALTER ROLE archon_memory_owner NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
    CREATE EXTENSION IF NOT EXISTS vector;
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
    ${privileges}
    ${schema}
    ${candidates}
    INSERT INTO public.schema_migrations(version,checksum,definitions_checksum)
      VALUES(1,'${checksum}',${definitionsChecksumExpr}) ON CONFLICT DO NOTHING;
    DO $$ DECLARE verified boolean; BEGIN
      IF NOT EXISTS(SELECT FROM public.schema_migrations WHERE version=1 AND checksum='${checksum}'
        AND definitions_checksum=${definitionsChecksumExpr})
        THEN RAISE EXCEPTION 'migration checksum mismatch'; END IF;
      SELECT ok INTO verified FROM (${verifySchemaSql}) AS _verify;
      IF verified IS DISTINCT FROM true
        THEN RAISE EXCEPTION 'storage schema or role privilege verification failed'; END IF;
    END $$;
    COMMIT;`);
  await runMigrations(config);
}
