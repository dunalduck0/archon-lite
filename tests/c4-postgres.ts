import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import type { DatabaseSettings } from '../src/conversation/snapshot-store.ts';
import type { Snapshot } from '../src/conversation/index.ts';

const docker = (...args: string[]) => execFileSync('docker', args, {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 25_000,
}).trim();

export async function arenaScratch(prefix: string) {
  assert.equal(process.platform, 'linux');
  return mkdtemp(join(await realpath(join(homedir(), 'arena/c4')), `c4-${prefix}-`));
}

export async function assertFree(host: string, port: number) {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, host, () => probe.close(error => error ? reject(error) : resolve()));
  });
}

export async function sql<T>(settings: DatabaseSettings, action: (client: pg.Client) => Promise<T>) {
  const client = new pg.Client({ ...settings, host: '127.0.0.1', ssl: false,
    connectionTimeoutMillis: 1_500, query_timeout: 3_000, statement_timeout: 2_500,
    application_name: 'c4-verification-reader' });
  client.on('error', () => {});
  try {
    await client.connect();
    return await action(client);
  } finally {
    await client.end();
  }
}

export function inspectTranscript(settings: DatabaseSettings) {
  return sql(settings, async client => {
    const present = await client.query("SELECT to_regclass('public.c4_transcript') IS NOT NULL AS present");
    if (!present.rows[0].present) return undefined;
    const result = await client.query<{
      version: number; payload: Pick<Snapshot, 'messages' | 'pending' | 'error'>; source_digest: string | null;
    }>('SELECT version, payload, source_digest FROM public.c4_transcript');
    assert.equal(result.rowCount, 1);
    assert.equal(result.rows[0].version, 1);
    return result.rows[0];
  });
}

export function inspectWorkspace(settings: DatabaseSettings) {
  return sql(settings, async client => {
    await client.query('BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ');
    const sessions = (await client.query('SELECT id, title, claimant FROM public.c4_session ORDER BY id')).rows;
    const turns = (await client.query(`SELECT session_id, position, author, prompt, reply, status, failure, context_lost, legacy
      FROM public.c4_turn ORDER BY session_id, position`)).rows;
    await client.query('COMMIT');
    return { sessions, turns };
  });
}

export async function disposablePostgres(port = 4435, ownershipFixture?: string) {
  await assertFree('127.0.0.1', port);
  assert.match(docker('info', '--format', '{{json .SecurityOptions}}'), /"name=rootless"/);
  docker('image', 'inspect', 'postgres:17-alpine', '--format', '{{.Id}}');
  const root = await arenaScratch('postgres');
  const name = `c4-pg-${randomBytes(8).toString('hex')}`;
  const settings = { port, database: name, user: 'postgres', password: randomBytes(32).toString('hex') };
  const settingsFile = join(root, 'database.json');
  const passwordFile = join(root, 'password');
  let volume = false;
  let container: string | undefined;
  let stage = 'private settings and owned resources';
  let cleanup: Promise<void> | undefined;
  const close = () => cleanup ??= (async () => {
    try {
      if (container) docker('rm', '-f', container);
      if (volume) docker('volume', 'rm', name);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  })();
  async function ready() {
    const deadline = Date.now() + 12_000;
    while (Date.now() < deadline) {
      try {
        const row = await sql(settings, async client => (await client.query(
          `SELECT current_database() AS db, current_user AS usr, current_setting('server_version_num')::int AS version,
           current_setting('fsync') AS fsync, current_setting('synchronous_commit') AS sync`
        )).rows[0]);
        assert.equal(row.db, name);
        assert.equal(row.usr, 'postgres');
        assert.equal(Math.floor(row.version / 10_000), 17);
        assert.equal(row.fsync, 'on');
        assert.equal(row.sync, 'on');
        return;
      } catch {
        await delay(250);
      }
    }
    throw new Error('Disposable PostgreSQL authenticated TCP readiness failed');
  }
  try {
    await writeFile(settingsFile, JSON.stringify(settings), { mode: 0o600, flag: 'wx' });
    await writeFile(passwordFile, settings.password, { mode: 0o600, flag: 'wx' });
    assert.equal(docker('volume', 'ls', '--filter', `name=${name}`, '--format', '{{.Name}}'), '');
    docker('volume', 'create', name);
    volume = true;
    const fixtureMount = ownershipFixture ?
      ['--mount', `type=bind,source=${ownershipFixture},target=/run/c4-owner-fixture`] : [];
    container = docker('create', '--pull=never', '--name', name, '--memory', '512m',
      '--publish', `127.0.0.1:${port}:5432`,
      '--mount', `type=volume,source=${name},target=/var/lib/postgresql/data`,
      '--mount', `type=bind,source=${passwordFile},target=/run/c4-password,readonly`,
      ...fixtureMount,
      '-e', 'POSTGRES_PASSWORD_FILE=/run/c4-password', '-e', `POSTGRES_DB=${name}`,
      '-e', 'POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256', 'postgres:17-alpine',
      '-c', 'log_statement=none', '-c', 'log_min_error_statement=panic', '-c', 'log_error_verbosity=terse',
      '-c', 'log_parameter_max_length=0', '-c', 'log_parameter_max_length_on_error=0');
    docker('start', container);
    stage = 'authenticated TCP readiness';
    await ready();
    stage = 'wrong password and loopback bind';
    await assert.rejects(sql({ ...settings, password: 'synthetic-incorrect-password' }, async () => {}),
      { code: '28P01' }, 'TCP must reject a wrong password');
    assert.equal(docker('port', container, '5432/tcp'), `127.0.0.1:${port}`);
    stage = 'memory and mount configuration';
    assert.equal(docker('inspect', '--format', '{{.HostConfig.Memory}}', container), '536870912');
    const mounts = [`volume:${name}:/var/lib/postgresql/data:true`, 'bind::/run/c4-password:false'];
    if (ownershipFixture) mounts.push('bind::/run/c4-owner-fixture:true');
    assert.deepEqual(docker('inspect', '--format',
      '{{range .Mounts}}{{.Type}}:{{.Name}}:{{.Destination}}:{{.RW}} {{end}}', container).split(' ').sort(), mounts.sort());
    stage = 'effective data ownership and cgroup memory';
    assert.equal(docker('exec', container, 'sh', '-c', 'stat -c "%U %a" "$PGDATA"; cat /sys/fs/cgroup/memory.max'),
      'postgres 700\n536870912');
    if (ownershipFixture) {
      stage = 'foreign-owner fixture';
      docker('exec', '--user', '0', container, 'chown', 'postgres', '/run/c4-owner-fixture');
    }
    return {
      settings, settingsFile, close,
      backup() {
        docker('exec', '--user', 'postgres', name, 'sh', '-ec',
          'pg_dump --format=custom --file="$PGDATA/c4-rollback.dump" -- "$POSTGRES_DB"');
      },
      restoreBackup() {
        const database = `${name}-restore`;
        docker('exec', '--user', 'postgres', name, 'createdb', '--', database);
        docker('exec', '--user', 'postgres', name, 'sh', '-ec',
          'pg_restore --exit-on-error --dbname="$1" "$PGDATA/c4-rollback.dump"', 'restore', database);
        return { ...settings, database };
      },
      async start() { docker('start', name); await ready(); },
      stop() { docker('stop', '-t', '5', name); },
      async restart() { docker('restart', '-t', '5', name); await ready(); },
      diagnostics(since: string) {
        const result = spawnSync('docker', ['logs', '--timestamps', '--since', since, name], {
          encoding: 'utf8', timeout: 10_000, maxBuffer: 32_768,
        });
        assert.ok(result.status === 0 && !result.error, 'bounded owned PostgreSQL logs must be complete');
        return result.stdout + result.stderr;
      },
      assertQuiet(values: string[]) {
        const result = spawnSync('docker', ['logs', name], { encoding: 'utf8', timeout: 10_000 });
        assert.equal(result.status, 0, 'owned database logs readable');
        const logs = result.stdout + result.stderr;
        assert.ok([settings.password, ...values].every(value => value && !logs.includes(value)),
          'PostgreSQL diagnostics must not contain secrets or transcript text');
      },
    };
  } catch {
    await close();
    throw new Error(`Disposable PostgreSQL qualification failed at ${stage}`);
  }
}
