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

function assertLockedTarball(entry, redact = false) {
  if (!entry.resolved) return;
  assert.match(entry.integrity, /^sha512-/);
  if (redact) {
    assert.equal(entry.resolved, 'https://github.com/dunalduck0/redact/releases/download/v0.2.0/redact-0.2.0.tgz');
  } else {
    assert.match(entry.resolved, /^https:\/\/registry\.npmjs\.org\//, 'other tarballs must come from public npm');
  }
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
  const cli = spawnSync(process.execPath, [fileURLToPath(new URL('dist/server/database.js', root))], {
    env: process.env, encoding: 'utf8'
  });
  assert.notEqual(cli.status, 0, 'the readiness command must not accept superuser access');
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
  assert.match(ci, /name: Linux Verification Gate \(Offline \+ Docker\/Postgres Integration\)/);
  assert.match(ci, /npm ci/);
  assert.match(ci, /npm run gate/);
  assert.match(ci, /ghcr\.io\/dunalduck0\/archon-lite\/postgres:17-bookworm/);
  assert.match(ci, /DIGEST: sha256:[a-f0-9]{64}/);
  assert.match(ci, /packages: write/);
  assert.match(ci, /docker\/login-action@[a-f0-9]{40}/);
  assert.match(ci, /if: github\.ref == 'refs\/heads\/main' && github\.event_name == 'push'/);
  assert.match(ci, /npm_config_registry: https:\/\/registry\.npmjs\.org/);
  assert.match(ci, /npm_config_replace_registry_host: npmjs/);
  const dockerfile = await read('deploy/Dockerfile');
  assert.equal((dockerfile.match(/npm_config_replace_registry_host=npmjs/g) ?? []).length, 2);
  const restore = await read('deploy/restore-check.sh');
  assert.match(restore, /-P null=NULL/);
  assert.match(restore, /docker stop --time 30 "\$container"/);
  assert.ok(restore.indexOf('docker stop --time 30 "$container"') < restore.indexOf('docker compose up -d --force-recreate postgres'));
  assert.match(restore, /docker compose run --rm db-setup/);
  assert.match(restore, /docker compose run --rm db-migrate/);
  assert.match(restore, /database-roles\.sql/);
  assert.match(restore, /hba_file=\/etc\/postgresql\/archon_hba\.conf/);
  assert.match(await read('deploy/backup.sh'), /pg_dump -h 127\.0\.0\.1/);
  assert.match(await read('deploy/Dockerfile'), /COPY deploy\/database-roles\.sql/);
  assert.match(await read('.github/agents/plan-feature.agent.md'), /docs\/operations\.md/);
  assert.match(await read('.github/agent-templates/AGENTS.md'), /docs\/operations\.md/);
  assert.match(restore, /Rollback volume:/);
  assert.match(restore, /docker compose --profile operator run --rm db-check\r?\n\s+bash \.\/persist-volume\.sh "\$volume"/);
  assert.match(await read('deploy/.gitignore'), /^\.env$/m);
  const lock = JSON.parse(await read('package-lock.json'));
  const redact = lock.packages['node_modules/redact'];
  assert.equal(redact.version, '0.2.0');
  assert.equal(redact.resolved, 'https://github.com/dunalduck0/redact/releases/download/v0.2.0/redact-0.2.0.tgz');
  assert.equal(redact.integrity, 'sha512-W4299Dfdxl04tYLBa8qtXreVngMZBQa/da04MBqj5MnxKm9X7optPKTqW74izLPzplWOgKczQkQYG7+kbQlTIg==');
  assert.equal(redact.license, 'MIT');
  for (const entry of Object.values(lock.packages)) {
    assertLockedTarball(entry, entry === redact);
  }
  assertLockedTarball({ resolved: redact.resolved, integrity: 'sha512-pinned' }, true);
  assert.throws(() => assertLockedTarball({ resolved: redact.resolved, integrity: 'sha512-pinned' }), /public npm/);
  assert.throws(() => assertLockedTarball({ resolved: 'https://github.com/dunalduck0/redact/releases/download/v1/redact.tgz', integrity: 'sha512-pinned' }, true), /v0\.2\.0/);
  assert.throws(() => assertLockedTarball({ resolved: 'https://api.github.com/repos/dunalduck0/redact/releases/assets/123', integrity: 'sha512-pinned' }, true), /v0\.2\.0/);
  assert.throws(() => assertLockedTarball({ resolved: 'https://github.com/another/project/releases/download/v1/file.tgz', integrity: 'sha512-pinned' }), /public npm/);
  assert.throws(() => assertLockedTarball({ resolved: redact.resolved, integrity: 'sha1-unpinned' }, true), /sha512/);
});

test('Docker build context includes the SQL copied by the runtime image but not deployment secrets', async () => {
  const dockerfile = await read('deploy/Dockerfile');
  const copies = [...dockerfile.matchAll(/^COPY (deploy\/\S+) \.\/(deploy\/\S+)$/gm)];
  assert.ok(copies.length, 'runtime must copy its database role SQL');
  const rules = (await read('deploy/Dockerfile.dockerignore')).trim().split(/\r?\n/);
  assert.equal(rules[0], '**');
  assert.ok(rules.indexOf('deploy/**') > rules.indexOf('!deploy/'));
  assert.ok(rules.indexOf('!deploy/database-roles.sql') > rules.indexOf('deploy/**'));
  for (const [, source, destination] of copies) {
    assert.equal(source, destination);
    assert.match(await read(source), /CREATE ROLE archon_migrate/);
    const directory = source.slice(0, source.lastIndexOf('/') + 1);
    const parent = rules.indexOf(`!${directory}`);
    const file = rules.indexOf(`!${source}`);
    assert.ok(parent > 0 && file > parent, `${source} and its parent must be explicitly included in order`);
    assert.ok(!rules.slice(file + 1).some(rule => rule === directory || rule === source || rule === '**'),
      `${source} must not be excluded again`);
  }
  for (const excluded of ['deploy/secrets/postgres-password', 'deploy/backups/example.dump', 'deploy/compose.yaml', 'docs/operations.md']) {
    assert.ok(!rules.includes(`!${excluded}`), excluded);
  }
  assert.match(await read('.github/workflows/ci.yml'), /bash tests\/deployment\/docker-context\.sh/);
});

test('deployment separates bootstrap, migrations and runtime; local superuser login is rejected', async () => {
  const compose = await read('deploy/compose.yaml');
  assert.match(service(compose, 'app'), /PGUSER: archon_app/);
  assert.doesNotMatch(service(compose, 'app'), /PGPASSWORD|networks: \[[^\]]*database/);
  assert.match(service(compose, 'db-setup'), /PGUSER: archon/);
  assert.match(service(compose, 'db-setup'), /PGMIGRATE_PASSWORD_FILE/);
  assert.match(service(compose, 'db-migrate'), /PGUSER: archon_migrate/);
  assert.match(service(compose, 'db-migrate'), /condition: service_completed_successfully/);
  assert.match(service(compose, 'identity-admin'), /PGUSER: archon_operator/);
  assert.match(service(compose, 'identity-admin'), /PGPASSWORD_FILE: \/run\/secrets\/postgres-operator-password/);
  assert.match(service(compose, 'identity-admin'), /networks: \[database\]/);
  assert.match(service(compose, 'db-check'), /PGUSER: archon_app/);
  assert.doesNotMatch(service(compose, 'db-check'), /PGPASSWORD|networks: \[[^\]]*database/);
  const hba = await read('deploy/pg_hba.conf');
  assert.match(hba, /local\s+archon\s+archon_app\s+trust/);
  assert.match(hba, /local\s+all\s+all\s+reject/);
  assert.match(hba, /host\s+all\s+all\s+0\.0\.0\.0\/0\s+scram-sha-256/);
  const ci = await read('.github/workflows/ci.yml');
  assert.match(ci, /needs\.mirror\.outputs\.image/);
  assert.match(ci, /docker\.io\/library\/postgres@/);
  assert.match(ci, /PGMIGRATE_PASSWORD: ci-migrate-only/);
  assert.match(ci, /PGAPP_PASSWORD: ci-runtime-only/);
  assert.match(ci, /PGOPERATOR_PASSWORD: ci-operator-only/);
  assert.match(ci, /bash tests\/deployment\/postgres-hba\.sh/);
  assert.match(await read('README.md'), /docs\/operations\.md/);
  assert.match(await read('AGENTS.md'), /docs\/operations\.md/);
  assert.match(await read('docs/operations.md'), /rollback/i);
});

test('fresh and existing PostgreSQL volumes allow only the init OS user to reach the maintenance database', async () => {
  const compose = await read('deploy/compose.yaml');
  const postgres = service(compose, 'postgres');
  const hba = await read('deploy/pg_hba.conf');
  const ident = await read('deploy/pg_ident.conf');
  assert.match(postgres, /hba_file=\/etc\/postgresql\/archon_hba\.conf/);
  assert.match(postgres, /ident_file=\/etc\/postgresql\/archon_ident\.conf/);
  assert.match(postgres, /pg_ident\.conf:\/etc\/postgresql\/archon_ident\.conf:ro/);
  assert.match(hba, /local\s+postgres\s+archon\s+peer\s+map=archon_operator/);
  assert.match(ident, /^archon_operator\s+postgres\s+archon$/m);
  assert.ok(hba.indexOf('map=archon_operator') < hba.indexOf('local   all   all'));
  const restore = await read('deploy/restore-check.sh');
  assert.match(restore, /pg_ident\.conf:\/etc\/postgresql\/archon_ident\.conf:ro/);
  assert.match(restore, /ident_file=\/etc\/postgresql\/archon_ident\.conf/);
  assert.match(restore, /\[\[ -f "\$PWD\/pg_hba\.conf" && -f "\$PWD\/pg_ident\.conf" \]\]/);
  assert.match(await read('deploy/recover.sh'), /restore-check\.sh/);
  assert.match(await read('tests/deployment/postgres-hba.sh'), /deploy\/restore-check\.sh/);
  assert.match(await read('tests/deployment/postgres-hba.sh'), /deploy\/recover\.sh/);
});

test('recovery writes only the selected volume to its environment file', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'archon-volume-env-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = join(dir, '.env');
  const script = join(dir, 'persist-volume.sh');
  await copyFile(persistVolume, script);
  const run = volume => spawnSync('bash', [script, volume], { cwd: dir, encoding: 'utf8' });
  assert.equal(run('archon-lite-r1-m01-recovery-first').status, 0);
  assert.equal(await readFile(env, 'utf8'), 'PG_VOLUME=archon-lite-r1-m01-recovery-first\n');
  if (process.platform !== 'win32') assert.equal((await stat(env)).mode & 0o777, 0o600);
  await writeFile(env, 'PG_VOLUME=old\nOTHER=value\n');
  assert.equal(run('archon-lite-r1-m01-recovery-second').status, 0);
  assert.equal(await readFile(env, 'utf8'), 'PG_VOLUME=archon-lite-r1-m01-recovery-second\n');
  assert.equal(run('archon-lite-r1-m01-recovery-second').status, 0);
  assert.equal(await readFile(env, 'utf8'), 'PG_VOLUME=archon-lite-r1-m01-recovery-second\n');
  assert.equal(run('archon-lite-r1-m01_pgdata').status, 0);
  assert.equal(await readFile(env, 'utf8'), 'PG_VOLUME=archon-lite-r1-m01_pgdata\n');
  const invalid = run('another-project_pgdata');
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /outside this project/);
  assert.equal(await readFile(env, 'utf8'), 'PG_VOLUME=archon-lite-r1-m01_pgdata\n');
});
