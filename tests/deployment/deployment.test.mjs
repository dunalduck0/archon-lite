import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { databaseConfig, databaseReady } from '../../dist/server/database.js';

const root = new URL('../../', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');

test('database readiness uses real PostgreSQL 17 and returns no credentials', async () => {
  assert.ok(process.env.PGHOST, 'PGHOST must select the real PostgreSQL service');
  assert.equal(process.env.PGUSER, 'archon');
  assert.equal(process.env.PGDATABASE, 'archon');
  const config = databaseConfig(process.env);
  assert.equal(config.host, process.env.PGHOST || '127.0.0.1');
  assert.equal(config.port, 5432);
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
  const postgres = compose.split('  postgres:')[1];
  assert.ok(postgres);
  assert.doesNotMatch(postgres, /\bports:/);
  assert.doesNotMatch(postgres, /docker\.sock|privileged:|network_mode:/);
  assert.match(compose, /internal: true/);
  const ci = await read('.github/workflows/ci.yml');
  assert.match(ci, /name: Linux tests/);
  assert.match(ci, /npm ci/);
  assert.match(ci, /npm run gate/);
  assert.match(ci, /ghcr\.io\/dunalduck0\/archon-lite\/postgres:17-bookworm@sha256:/);
  assert.match(ci, /packages: write/);
});
