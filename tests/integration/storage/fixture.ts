import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from 'pg';
import {
  LinuxSecretKeyProvider, parseGithubRepoId, parseGithubUserId,
  type PostgresConfig, type RuntimeDbRoleName,
} from '../../../src/shared/index.js';
import { bootstrapRolesAndSchema, PG16_IMAGE } from '../../../src/storage/index.js';

export const actor = parseGithubUserId(101);
export const repo = parseGithubRepoId(12345678901);
export const sessionInput = {
  title: 'Storage', createdByUserId: actor, githubRepoId: repo,
  repoFullName: 'demo/storage', githubLogin: 'octo', displayName: 'Octavia', baseBranch: 'main',
};
export const roles = ['archon_app', 'archon_migrator', 'archon_search_mcp_ro', 'archon_memory_mcp'] as const;
const password = () => randomBytes(32).toString('hex');

export const generation = 7;
export const epoch = 11;

export async function seedSession(client: Client) {
  const id = randomUUID();
  await client.query(`INSERT INTO sessions(session_id,title,github_repo_id,repo_full_name,github_login,
    display_name,base_branch,created_by_user_id,holder_user_id,generation)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8,$9)`, [id, sessionInput.title, repo, sessionInput.repoFullName,
    sessionInput.githubLogin, sessionInput.displayName, sessionInput.baseBranch, actor, generation]);
  return id;
}

export function docker(args: string[], input?: string): string {
  return execFileSync('docker', args, { input, encoding: 'utf8', stdio: 'pipe' }).trim();
}

// Each suite gets a separate cluster: SCRAM logins and ALTER ROLE are cluster-wide.
export async function cluster(bootstrap = true) {
  const project = process.env.ARCHON_TEST_COMPOSE_PROJECT;
  if (!project || !/^archon-lite-test-[a-z0-9]+-[a-f0-9]{8}$/.test(project)) throw new Error('Missing test project');
  const network = docker(['network', 'ls', '-q', '--no-trunc', '--filter', `label=com.docker.compose.project=${project}`,
    '--filter', 'label=com.docker.compose.network=archon-test-net']);
  if (!/^[a-f0-9]{64}$/.test(network)) throw new Error('Expected a single isolated Compose network');
  const stateDirectory = mkdtempSync(join(tmpdir(), 'archon-test-'));
  const name = `archon-lite-test-${randomUUID()}`;
  const credential = (username: string) => ({ username, password: password() });
  const admin = credential('archon_admin');
  const runtime = {
    archon_app: credential('archon_app'), archon_migrator: credential('archon_migrator'),
    archon_search_mcp_ro: credential('archon_search_mcp_ro'), archon_memory_mcp: credential('archon_memory_mcp'),
  };
  const db = '/var/lib/postgresql/data';
  const clients: Client[] = [];
  const secrets = mkdtempSync('/dev/shm/archon-test-');
  let started = false;
  const dispose = async () => {
    try {
      await Promise.all(clients.map(client => client.end()));
    } finally {
      rmSync(secrets, { recursive: true, force: true });
      rmSync(stateDirectory, { recursive: true, force: true });
      if (started) docker(['rm', '-f', name]);
    }
  };
  try {
    const master = password();
    function provider(allowAdminBootstrap: boolean) {
      const credentialsDirectory = join(secrets, allowAdminBootstrap ? 'bootstrap' : 'runtime');
      mkdirSync(credentialsDirectory, { mode: 0o700 });
      writeFileSync(join(credentialsDirectory, 'master_key'), master, { mode: 0o600 });
      for (const entry of [...Object.values(runtime), ...(allowAdminBootstrap ? [admin] : [])]) {
        writeFileSync(join(credentialsDirectory, `db_${entry.username}_password`), entry.password, { mode: 0o600 });
      }
      return new LinuxSecretKeyProvider({ credentialsDirectory, allowAdminBootstrap });
    }
    docker(['run', '--rm', '--pull=never', '-d', '--name', name, '--network', network, '-p', '127.0.0.1::5432',
      '--tmpfs', `${db}:rw,size=256m,uid=999,gid=999,mode=0700`, '--user', '999:999',
      '--entrypoint', 'sh', PG16_IMAGE, '-ec', `
      cd ${db}
      while [ ! -e ready ]; do sleep .05; done
      initdb -D data -U archon_admin --auth=scram-sha-256 --pwfile=pw >/dev/null
      echo 'host all all samenet scram-sha-256' >>data/pg_hba.conf
      rm pw
      openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=wrong.invalid -out data/server.crt -keyout data/server.key 2>/dev/null
      exec postgres -D data -c ssl=on -c listen_addresses='*' -c log_min_error_statement=panic`]);
    started = true;
    docker(['exec', '-i', name, 'sh', '-ec', `cd ${db}; umask 077; cat >pw; touch ready`], admin.password);
    const port = Number(/^127\.0\.0\.1:(\d+)$/.exec(docker(['port', name, '5432/tcp']))?.[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Missing ephemeral loopback port');
    const postgres: PostgresConfig = { host: '127.0.0.1', port, database: 'archon_test', sslMode: 'disable' };
    const config = { postgres, keys: provider(true), stateDirectory, hostId: 'fixture', embeddingProfile: 'test:v1' };
    const runtimeConfig = { ...config, keys: provider(false) };
    const connect = async (role: RuntimeDbRoleName | 'archon_admin' = 'archon_admin', pw?: string, database = postgres.database) => {
      const client = new Client({ ...postgres, database, user: role, ssl: false, connectionTimeoutMillis: 5000,
        password: pw ?? (role === 'archon_admin' ? admin.password : runtime[role].password) });
      await client.connect();
      clients.push(client);
      return client;
    };
    for (let i = 0; ; i++) {
      try {
        docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', admin.username, '-d', 'postgres']);
        break;
      } catch (error) {
        if (i >= 80) throw error;
        await delay(100);
      }
    }
    const cert = join(stateDirectory, 'ca.pem');
    writeFileSync(cert, docker(['exec', name, 'cat', `${db}/data/server.crt`]) + '\n');
    // Neither stock database may double as the application database.
    const setup = await connect('archon_admin', undefined, 'postgres');
    await setup.query('CREATE DATABASE archon_test');
    if (bootstrap) await bootstrapRolesAndSchema(config);
    return { config, runtimeConfig, connect, name, admin, runtime, cert, dispose };
  } catch (error) {
    const log = started ? spawnSync('docker', ['logs', name], { encoding: 'utf8' }).stderr : '';
    await dispose();
    if (log.includes('no pg_hba.conf entry')) throw new Error('Test bridge rejected by pg_hba', { cause: error });
    if (log.includes('password authentication failed')) throw new Error('Fixture SCRAM login failed', { cause: error });
    throw error;
  }
}
