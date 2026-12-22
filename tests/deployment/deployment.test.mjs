import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { databaseConfig, databaseReady } from '../../dist/server/database.js';

const root = new URL('../../', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');
const persistVolume = fileURLToPath(new URL('deploy/persist-volume.sh', root));

function service(compose, name) {
  const lines = compose.split(/\r?\n/);
  const start = lines.indexOf(`  ${name}:`);
  assert.notEqual(start, -1);
  const end = lines.findIndex((line, index) => index > start && /^  [a-z][a-z-]*:$/.test(line));
  return lines.slice(start, end < 0 ? undefined : end).join('\n');
}

function assertPrivatePostgres(compose) {
  assert.doesNotMatch(service(compose, 'postgres'), /\bports:/);
  assert.match(service(compose, 'postgres'), /networks: \[database\]/);
  assert.match(service(compose, 'app'), /networks: \[web\]/);
  assert.doesNotMatch(service(compose, 'app'), /networks: \[[^\]]*database/);
}

test('database readiness uses real PostgreSQL 17 and returns no credentials', async () => {
  assert.ok(process.env.PGHOST, 'PGHOST must select the real PostgreSQL service');
  assert.equal(process.env.PGUSER, 'archon');
  assert.equal(process.env.PGDATABASE, 'archon');
  const config = databaseConfig(process.env);
  assert.equal(config.host, process.env.PGHOST || '127.0.0.1');
  assert.equal(config.port, Number(process.env.PGPORT || '5432'));
  assert.equal(config.database, 'archon');
  assert.equal(config.user, 'archon');
  assert.equal(await databaseReady(config), true);
  await assert.rejects(databaseReady({ ...config, port: 1 }), /PostgreSQL readiness failed/);
  assert.throws(() => databaseConfig({ ...process.env, PGPORT: 'not-a-port' }), /PGPORT/);
  assert.throws(() => databaseConfig({ ...process.env, PGHOST: 'not a host' }), /PGHOST/);
  assert.throws(() => databaseConfig({ ...process.env, PGPASSWORD_FILE: 'missing' }), /PGPASSWORD_FILE/);
});

test('deployment publishes only HTTPS and keeps database and Docker controls private', async () => {
  const compose = await read('deploy/compose.yaml');
  assert.match(compose, /192\.168\.1\.55:\$\{APP_PORT:-4543\}:8443/);
  assert.match(compose, /postgres:17-bookworm@sha256:[a-f0-9]{64}/);
  assert.match(compose, /condition: service_healthy/);
  assert.match(compose, /volumes:/);
  assert.match(compose, /pgdata:/);
  assert.match(compose, /read_only: true/);
  assert.match(await read('deploy/Dockerfile.dockerignore'), /!src\/\*\*/);
  assert.match(await read('deploy/.gitattributes'), /eol=lf/);
  assert.doesNotMatch(compose, /docker\.sock|privileged:|network_mode:\s*host|ports:\s*\n\s+-\s*["']?(?:0\.0\.0\.0|127\.|[0-9]+:)/);
  assertPrivatePostgres(compose);
  assert.throws(() => assertPrivatePostgres(compose.replace('    networks: [database]', '    ports:\n      - "192.168.1.55:5432:5432"\n    networks: [database]')));
  assert.throws(() => assertPrivatePostgres(compose.replace('    networks: [web]', '    networks: [web, database]')));
  assert.match(compose, /internal: true/);
  const ci = await read('.github/workflows/ci.yml');
  assert.match(ci, /name: Linux tests/);
  assert.match(ci, /npm ci/);
  assert.match(ci, /npm run gate/);
  assert.match(ci, /ghcr\.io\/dunalduck0\/archon-lite\/postgres:17-bookworm@sha256:/);
  assert.match(ci, /packages: write/);
  assert.match(ci, /docker\/login-action@[a-f0-9]{40}/);
  assert.match(ci, /if: github\.ref == 'refs\/heads\/main' && github\.event_name == 'push'/);
  assert.match(ci, /npm_config_registry: https:\/\/registry\.npmjs\.org/);
  const restore = await read('deploy/restore-check.sh');
  assert.match(restore, /-P null=NULL/);
  assert.match(restore, /docker stop --time 30 "\$container"/);
  assert.ok(restore.indexOf('docker stop --time 30 "$container"') < restore.indexOf('docker compose up -d --force-recreate postgres app'));
  assert.match(restore, /Rollback volume:/);
  assert.match(restore, /docker compose --profile operator run --rm db-check\r?\n\s+bash \.\/persist-volume\.sh "\$volume"/);
  assert.match(await read('deploy/.gitignore'), /^\.env$/m);
  const lock = JSON.parse(await read('package-lock.json'));
  for (const entry of Object.values(lock.packages)) {
    if (!entry.resolved) continue;
    assert.match(entry.resolved, /^https:\/\/registry\.npmjs\.org\//);
    assert.match(entry.integrity, /^sha512-/);
  }
});

test('recovery persists the selected volume and preserves other environment settings', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'archon-volume-env-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = join(dir, '.env');
  const script = join(dir, 'persist-volume.sh');
  await copyFile(persistVolume, script);
  const run = volume => spawnSync('bash', [script, volume], { cwd: dir, encoding: 'utf8' });
  assert.equal(run('archon-lite-r1-m01-recovery-first').status, 0);
  assert.equal(await readFile(env, 'utf8'), 'PG_VOLUME=archon-lite-r1-m01-recovery-first\n');
  if (process.platform !== 'win32') assert.equal((await stat(env)).mode & 0o777, 0o600);
  await writeFile(env, '# candidate\nAPP_PORT=4543\nexport PG_VOLUME=old\nPG_VOLUME=duplicate\nOTHER=value\n');
  assert.equal(run('archon-lite-r1-m01-recovery-second').status, 0);
  assert.equal(await readFile(env, 'utf8'), '# candidate\nAPP_PORT=4543\nPG_VOLUME=archon-lite-r1-m01-recovery-second\nOTHER=value\n');
  assert.equal(run('archon-lite-r1-m01-recovery-second').status, 0);
  assert.equal(await readFile(env, 'utf8'), '# candidate\nAPP_PORT=4543\nPG_VOLUME=archon-lite-r1-m01-recovery-second\nOTHER=value\n');
  assert.equal(run('archon-lite-r1-m01_pgdata').status, 0);
  assert.equal(await readFile(env, 'utf8'), '# candidate\nAPP_PORT=4543\nPG_VOLUME=archon-lite-r1-m01_pgdata\nOTHER=value\n');
  const invalid = run('another-project_pgdata');
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /outside this project/);
  assert.equal(await readFile(env, 'utf8'), '# candidate\nAPP_PORT=4543\nPG_VOLUME=archon-lite-r1-m01_pgdata\nOTHER=value\n');
});

test('recovery preserves multiline quoted settings and replaces only top-level volume entries', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'archon-volume-env-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = join(dir, '.env');
  const script = join(dir, 'persist-volume.sh');
  await copyFile(persistVolume, script);
  const run = volume => spawnSync('bash', [script, volume], { cwd: dir, encoding: 'utf8' });
  const notes = "NOTES='rollback example\nPG_VOLUME=archon-lite-r1-m01_pgdata\nend'\n";
  const quoted = 'DETAILS="first\nPG_VOLUME=not-an-assignment\nlast"\n';
  const original = `${notes}APP_PORT=4543\n${quoted}export PG_VOLUME=archon-lite-r1-m01-recovery-first\nPG_VOLUME=archon-lite-r1-m01-recovery-duplicate\n`;
  await writeFile(env, original);
  assert.equal(run('archon-lite-r1-m01-recovery-second').status, 0);
  assert.equal(await readFile(env, 'utf8'), `${notes}APP_PORT=4543\n${quoted}PG_VOLUME=archon-lite-r1-m01-recovery-second\n`);
  const invalid = "NOTES='unterminated\n";
  await writeFile(env, invalid);
  const failed = run('archon-lite-r1-m01-recovery-third');
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /Unterminated quoted value/);
  assert.equal(await readFile(env, 'utf8'), invalid);
});
