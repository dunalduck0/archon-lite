import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  formatViolation,
  lintRepository,
  type ArchViolation,
} from '../../scripts/arch-lint.js';

const tempDirs: string[] = [];

function createFixture(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archon-lint-fixture-'));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content, 'utf8');
  }
  return dir;
}

const VALID_PACKAGE_JSON = JSON.stringify(
  {
    name: 'archon-lite-fixture',
    private: true,
    type: 'module',
    dependencies: {
      '@github/copilot-sdk': '1.0.34',
      pg: '8.23.1',
    },
  },
  null,
  2,
);

const VALID_PG16_DIGEST =
  'pgvector/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30';
const VALID_GHCR_PG16_DIGEST =
  'ghcr.io/dunalduck0/archon-lite/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30';

const VALID_COMPOSE_TEST_YML = `services:
  postgres:
    image: ${VALID_PG16_DIGEST}
    environment:
      POSTGRES_USER: \${ARCHON_TEST_PG_USER:-archon_test_admin}
      POSTGRES_PASSWORD: \${ARCHON_TEST_PG_PASSWORD:?required}
      POSTGRES_DB: \${ARCHON_TEST_PG_DB:-archon_lite_test}
    ports:
      - "127.0.0.1:0:5432"
    tmpfs:
      - /var/lib/postgresql/data:rw,size=512m
`;

const VALID_ROOTLESS_SERVICE = `[Unit]
Description=Archon-Lite Daemon (Rootless Docker Profile)
# Runs under user systemd with user docker.service (linger enabled); never depends on system docker.service.
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
Environment=DOCKER_HOST=unix:///run/user/%U/docker.sock
ExecStartPre=/usr/bin/node /opt/archon-lite/dist/app/index.js check-docker
ExecStart=/usr/bin/node /opt/archon-lite/dist/app/index.js daemon
UMask=0077
ProtectSystem=strict
ReadWritePaths=/var/lib/archon-lite /var/lib/archon-lite/copilot-home /var/lib/archon-lite/backups
NoNewPrivileges=yes
KillMode=control-group
Restart=on-failure
LoadCredential=db_app_password:/etc/archon-lite/creds/db_app_password

[Install]
WantedBy=default.target
`;

const VALID_ROOTFUL_SERVICE = `[Unit]
Description=Archon-Lite Daemon (Rootful Docker Fallback Profile)
# Threat model: daemon compromise == host root under rootful Docker.
After=network-online.target docker.service
Requires=docker.service

[Service]
Type=simple
User=archon-lite
RuntimeDirectory=archon-lite
RuntimeDirectoryMode=0700
StateDirectory=archon-lite
ExecStart=/usr/bin/node /opt/archon-lite/dist/app/index.js daemon
UMask=0077
ProtectSystem=strict
ReadWritePaths=/var/lib/archon-lite /var/lib/archon-lite/copilot-home
NoNewPrivileges=yes
KillMode=control-group
Restart=on-failure
LoadCredential=db_app_password:/etc/archon-lite/creds/db_app_password

[Install]
WantedBy=multi-user.target
`;

function expectViolation(
  violations: ArchViolation[],
  ruleId: ArchViolation['ruleId'],
  fileFragment: string,
  remediationPattern: RegExp,
): ArchViolation {
  const match = violations.find(
    (v) => v.ruleId === ruleId && v.file.includes(fileFragment),
  );
  expect(
    match,
    `Expected ${ruleId} violation in "${fileFragment}", got:\n${violations.map(formatViolation).join('\n')}`,
  ).toBeDefined();
  expect(match!.line).toBeGreaterThanOrEqual(1);
  expect(match!.remediation).toMatch(remediationPattern);
  const formatted = formatViolation(match!);
  expect(formatted).toContain(`[${ruleId}]`);
  expect(formatted).toContain(`${match!.file}:${match!.line}`);
  expect(formatted).toContain('Remediation:');
  return match!;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Repository clean baseline', () => {
  it('passes arch-lint with zero violations on the real repository', () => {
    const violations = lintRepository(process.cwd());
    expect(
      violations,
      violations.map(formatViolation).join('\n'),
    ).toEqual([]);
  });
});

describe('A-01: 5-layer downward-or-same-layer-acyclic 28-edge dependency matrix, barrel imports & process.env isolation', () => {
  it('accepts valid 5-layer port-injected downward and same-layer acyclic imports', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/shared/index.ts': `export type AuthWebPort = { login(): void };
export type SessionStorePort = { create(): void };
export type BrokerStorePort = { record(): void };
export type SearchMemoryStorePort = { search(): void };
export type PrClockStorePort = { poll(): void };
export function loadConfig(env: NodeJS.ProcessEnv) { return { env }; }
`,
      'src/storage/index.ts': `import type { SessionStorePort } from '../shared/index.js';
export function createRepositories(): SessionStorePort { return { create() {} }; }
`,
      'src/auth/index.ts': `import type { AuthWebPort } from '../shared/index.js';
import { createRepositories } from '../storage/index.js';
export function createAuth(): AuthWebPort { void createRepositories; return { login() {} }; }
`,
      'src/sandbox/index.ts': `import type { BrokerStorePort } from '../shared/index.js';
import { createAuth } from '../auth/index.js';
export function createSandbox(store: BrokerStorePort) { void store; void createAuth; }
`,
      'src/search/index.ts': `import type { SearchMemoryStorePort } from '../shared/index.js';
import { createAuth } from '../auth/index.js';
export function createSearch(store: SearchMemoryStorePort) { void store; void createAuth; }
`,
      'src/orchestrator/index.ts': `import type { SessionStorePort } from '../shared/index.js';
import { createAuth } from '../auth/index.js';
import { createSandbox } from '../sandbox/index.js';
import { createSearch } from '../search/index.js';
export function createOrchestrator(store: SessionStorePort) {
  void store; void createAuth; void createSandbox; void createSearch;
}
`,
      'src/pr-clock/index.ts': `import type { PrClockStorePort } from '../shared/index.js';
import { createAuth } from '../auth/index.js';
import { createOrchestrator } from '../orchestrator/index.js';
export function createPrClock(store: PrClockStorePort) {
  void store; void createAuth; void createOrchestrator;
}
`,
      'src/mcp/index.ts': `import type { AuthWebPort } from '../shared/index.js';
export function createMcp(p: AuthWebPort) { void p; }
`,
      'src/web/index.ts': `import type { AuthWebPort } from '../shared/index.js';
import { createSearch } from '../search/index.js';
import { createOrchestrator } from '../orchestrator/index.js';
import { createPrClock } from '../pr-clock/index.js';
export function createWeb(auth: AuthWebPort) {
  void auth; void createSearch; void createOrchestrator; void createPrClock;
}
`,
      'src/app/index.ts': `import { loadConfig } from '../shared/index.js';
import { createRepositories } from '../storage/index.js';
import { createAuth } from '../auth/index.js';
import { createSandbox } from '../sandbox/index.js';
import { createSearch } from '../search/index.js';
import { createOrchestrator } from '../orchestrator/index.js';
import { createPrClock } from '../pr-clock/index.js';
import { createMcp } from '../mcp/index.js';
import { createWeb } from '../web/index.js';
export function boot() {
  const cfg = loadConfig(process.env);
  void cfg; void createRepositories; void createAuth; void createSandbox;
  void createSearch; void createOrchestrator; void createPrClock; void createMcp; void createWeb;
}
`,
    });

    const violations = lintRepository(dir);
    expect(violations, violations.map(formatViolation).join('\n')).toEqual([]);
  });

  it('rejects skip-layer import http-web-api -> auth-principal and http-web-api -> storage-core', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/auth/index.ts': 'export const auth = 1;\n',
      'src/storage/index.ts': 'export const storage = 1;\n',
      'src/web/index.ts': `import { auth } from '../auth/index.js';
import { storage } from '../storage/index.js';
export const web = [auth, storage];
`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-01', 'src/web/index.ts', /AuthWebPort|28-edge/i);
    expect(
      violations.filter((v) => v.ruleId === 'A-01' && v.file === 'src/web/index.ts').length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('rejects L3 -> storage-core skip-layer imports for all four L3 components', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/storage/index.ts': 'export const storage = 1;\n',
      'src/sandbox/index.ts': `import { storage } from '../storage/index.js';\nexport const a = storage;\n`,
      'src/search/index.ts': `import { storage } from '../storage/index.js';\nexport const b = storage;\n`,
      'src/orchestrator/index.ts': `import { storage } from '../storage/index.js';\nexport const c = storage;\n`,
      'src/pr-clock/index.ts': `import { storage } from '../storage/index.js';\nexport const d = storage;\n`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-01', 'src/sandbox/index.ts', /BrokerStorePort/);
    expectViolation(violations, 'A-01', 'src/search/index.ts', /SearchMemoryStorePort/);
    expectViolation(violations, 'A-01', 'src/orchestrator/index.ts', /SessionStorePort/);
    expectViolation(violations, 'A-01', 'src/pr-clock/index.ts', /PrClockStorePort/);
  });

  it('rejects reversed same-layer edges (search->orchestrator, sandbox->orchestrator, orchestrator->pr-clock, web->app)', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/orchestrator/index.ts': `import { clock } from '../pr-clock/index.js';\nexport const orch = clock;\n`,
      'src/pr-clock/index.ts': 'export const clock = 1;\n',
      'src/search/index.ts': `import { orch } from '../orchestrator/index.js';\nexport const s = orch;\n`,
      'src/sandbox/index.ts': `import { orch } from '../orchestrator/index.js';\nexport const sb = orch;\n`,
      'src/app/index.ts': 'export const app = 1;\n',
      'src/web/index.ts': `import { app } from '../app/index.js';\nexport const w = app;\n`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-01', 'src/search/index.ts', /28-edge|same-layer/i);
    expectViolation(violations, 'A-01', 'src/sandbox/index.ts', /28-edge|same-layer/i);
    expectViolation(violations, 'A-01', 'src/orchestrator/index.ts', /28-edge|same-layer/i);
    expectViolation(violations, 'A-01', 'src/web/index.ts', /28-edge|same-layer/i);
  });

  it('rejects mcp-servers importing search-memory or storage-core', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/search/index.ts': 'export const s = 1;\n',
      'src/storage/index.ts': 'export const st = 1;\n',
      'src/mcp/index.ts': `import { s } from '../search/index.js';
import { st } from '../storage/index.js';
export const m = [s, st];
`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-01', 'src/mcp/index.ts', /shared-kernel|src\/shared\/index\.ts/i);
  });

  it('rejects deep internal cross-component imports bypassing index.ts barrel', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/sandbox/internal/docker.ts': 'export const docker = 1;\n',
      'src/orchestrator/index.ts': `import { docker } from '../sandbox/internal/docker.js';
export const run = docker;
`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-01', 'src/orchestrator/index.ts', /src\/sandbox\/index\.ts|barrel/i);
  });

  it('rejects inline TypeScript import() type nodes bypassing A-01 barrel, A-02, A-05 pg, and A-07 SDK isolation', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/sandbox/internal/docker.ts': 'export interface Internal { ok: true }\n',
      'src/orchestrator/index.ts': `export type Internal = import('../sandbox/internal/docker.js').Internal;\nexport type Client = import('@github/copilot-sdk').CopilotClient;\n`,
      'src/search/index.ts': `export type RawPool = import('pg').Pool;\nexport type Az = import('@azure/identity').DefaultAzureCredential;\n`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-01', 'src/orchestrator/index.ts', /src\/sandbox\/index\.ts|barrel/i);
    expectViolation(violations, 'A-07', 'src/orchestrator/index.ts', /src\/orchestrator\/sdk-client\.ts/);
    expectViolation(violations, 'A-05', 'src/search/index.ts', /storage-core/i);
    expectViolation(violations, 'A-02', 'src/search/index.ts', /Azure|cloud/i);
  });

  it('rejects circular import storage-core -> auth-principal', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/auth/index.ts': `import { db } from '../storage/index.js';\nexport const auth = db;\n`,
      'src/storage/index.ts': `import { auth } from '../auth/index.js';\nexport const db = auth;\n`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-01', 'src/storage/index.ts', /28-edge|circular|acyclic/i);
  });

  it('rejects direct process.env reads outside src/app/', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/auth/index.ts': `export const token = process.env.GITHUB_CLIENT_SECRET;\n`,
      'src/sandbox/index.ts': `export const host = process.env['DOCKER_HOST'];\n`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-01', 'src/auth/index.ts', /loadConfig/i);
    expectViolation(violations, 'A-01', 'src/sandbox/index.ts', /loadConfig/i);
  });

  it('rejects process.env bracket access, template literals, constant/variable aliasing, and node:process env imports outside src/app/', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/auth/bracket.ts': `export const a = process['env'];\nexport const b = globalThis.process['env'];\nexport const c = process[\`env\`];\n`,
      'src/sandbox/alias.ts': `const KEY = 'env';\nconst proc = process;\nexport const a = process[KEY];\nexport const b = proc['env'];\nexport const c = proc.env;\n`,
      'src/search/node-proc.ts': `import { env } from 'node:process';\nexport const x = env.SECRET;\n`,
      'src/web/reflect.ts': `export const r = Reflect.get(globalThis['process'], 'en' + 'v');\n`,
    });

    const violations = lintRepository(dir);
    expect(violations.filter((v) => v.ruleId === 'A-01' && v.file === 'src/auth/bracket.ts').length).toBeGreaterThanOrEqual(3);
    expect(violations.filter((v) => v.ruleId === 'A-01' && v.file === 'src/sandbox/alias.ts').length).toBeGreaterThanOrEqual(3);
    expectViolation(violations, 'A-01', 'src/search/node-proc.ts', /loadConfig/i);
    expectViolation(violations, 'A-01', 'src/web/reflect.ts', /loadConfig/i);
  });
});

describe('A-02: Zero cloud/K8s SDKs, native DB addons, K8s manifests, or .sh scripts', () => {
  it('accepts clean Node.js 24 TS deps (pure-JS pg, pinned @github/copilot-sdk)', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'docker-compose.test.yml': VALID_COMPOSE_TEST_YML,
    });
    expect(lintRepository(dir)).toEqual([]);
  });

  it('rejects forbidden Azure, Kubernetes, and native DB packages in package.json', () => {
    const dir = createFixture({
      'package.json': JSON.stringify({
        name: 'bad',
        dependencies: {
          '@azure/keyvault-secrets': '4.0.0',
          '@azure/openai': '2.0.0',
          '@kubernetes/client-node': '1.0.0',
          'better-sqlite3': '11.0.0',
        },
      }),
    });

    const violations = lintRepository(dir);
    expect(violations.filter((v) => v.ruleId === 'A-02').length).toBeGreaterThanOrEqual(4);
    expectViolation(violations, 'A-02', 'package.json', /pure-JS|plain.*fetch|Docker/i);
  });

  it('rejects forbidden package imports in src/', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/storage/index.ts': `import { parse } from 'libpg-query';\nexport const p = parse;\n`,
      'src/search/index.ts': `import { AzureOpenAI } from '@azure/openai';\nexport const o = AzureOpenAI;\n`,
      'src/sandbox/index.ts': `import * as k8s from '@kubernetes/client-node';\nexport const k = k8s;\n`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-02', 'src/storage/index.ts', /pure-JS|native/i);
    expectViolation(violations, 'A-02', 'src/search/index.ts', /plain.*fetch|Azure/i);
    expectViolation(violations, 'A-02', 'src/sandbox/index.ts', /Docker|Kubernetes/i);
  });

  it('rejects Kubernetes manifest YAML and .sh scripts anywhere in repo (including deploy/)', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'deploy/k8s-deployment.yaml': `apiVersion: apps/v1
kind: Deployment
metadata:
  name: archon-lite
spec:
  replicas: 1
`,
      'deploy/setup.sh': `#!/usr/bin/env bash
echo "forbidden shell script"
`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-02', 'deploy/k8s-deployment.yaml', /Kubernetes|Docker/i);
    expectViolation(violations, 'A-02', 'deploy/setup.sh', /TypeScript|\.sh/i);
  });
});

describe('A-03: Sessions-only domain scope (no legacy Archon domains)', () => {
  it('accepts sessions-only paths, routes, tables, and UI', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/web/index.ts': `export const routes = ['/api/sessions', '/api/memories'];
export const tabs = ['Session'];
`,
      'db/migrations/001_init.sql': `CREATE TABLE sessions (id UUID PRIMARY KEY);\n`,
    });
    expect(lintRepository(dir)).toEqual([]);
  });

  it('rejects src/teams/, /api/projects route, CREATE TABLE projects, and legacy UI tabs', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/teams/index.ts': 'export const teams = true;\n',
      'src/web/index.ts': `export const badRoute = '/api/projects';
export const tabs = ['Session', 'flint', 'mnemos', 'meetings'];
`,
      'db/migrations/002_legacy.sql': `CREATE TABLE projects (id TEXT PRIMARY KEY);\n`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-03', 'src/teams/index.ts', /sessions-only|remove/i);
    expectViolation(violations, 'A-03', 'src/web/index.ts', /sessions-only|remove/i);
    expectViolation(violations, 'A-03', 'db/migrations/002_legacy.sql', /sessions-only|remove/i);
  });
});

describe('A-05: Private pg in storage-core, no plaintext DB passwords, 127.0.0.1 compose ports & immutable PG16 digest pin', () => {
  it('accepts private pg inside src/storage/, typed repo exports, 127.0.0.1 ports, and @sha256 PG16 pin', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'docker-compose.test.yml': VALID_COMPOSE_TEST_YML,
      'deploy/compose.prod.yml': `services:
  postgres:
    image: ${VALID_PG16_DIGEST}
    environment:
      POSTGRES_PASSWORD: \${ARCHON_ADMIN_PASSWORD:?required}
    ports:
      - "127.0.0.1:5432:5432"
`,
      'src/storage/pool.ts': `import { Pool } from 'pg';
export function createPrivatePool() { return new Pool(); }
`,
      'src/storage/index.ts': `import { createPrivatePool } from './pool.js';
export interface SessionRepo { ping(): Promise<void>; }
export function createSessionRepo(): SessionRepo {
  const pool = createPrivatePool();
  return { async ping() { await pool.query('SELECT 1'); } };
}
`,
    });

    const violations = lintRepository(dir);
    expect(violations, violations.map(formatViolation).join('\n')).toEqual([]);
  });

  it('rejects pg imports outside src/storage/', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/search/index.ts': `import { Pool } from 'pg';\nexport const p = Pool;\n`,
      'src/mcp/index.ts': `import { Client } from 'pg';\nexport const c = Client;\n`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-05', 'src/search/index.ts', /storage-core/i);
    expectViolation(violations, 'A-05', 'src/mcp/index.ts', /storage-core/i);
  });

  it('rejects src/storage/index.ts exporting raw pg Pool or Pool factory', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/storage/index.ts': `import { Pool } from 'pg';
export function getRawPool(): Pool { return new Pool(); }
`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-05', 'src/storage/index.ts', /private|raw.*pg.*pool/i);
  });

  it('rejects src/storage/index.ts leaking raw pg pools via local re-exports, named export lists, unannotated new Pool(), or export default', () => {
    // 1. Local barrel re-export
    const reexportDir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/storage/pool.ts': `import { Pool } from 'pg';
export function createPrivatePool() { return new Pool(); }
`,
      'src/storage/index.ts': `export { createPrivatePool } from './pool.js';\n`,
    });
    expectViolation(lintRepository(reexportDir), 'A-05', 'src/storage/index.ts', /private|raw.*pg.*pool/i);

    // 2. Wildcard re-export from internal pool module
    const wildcardDir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/storage/pool.ts': `import { Pool } from 'pg';
export const internalDb = new Pool();
`,
      'src/storage/index.ts': `export * from './pool.js';\n`,
    });
    expectViolation(lintRepository(wildcardDir), 'A-05', 'src/storage/index.ts', /wildcard|raw.*pg.*pool/i);

    // 3. Unannotated `new Pool()` variable (`pool` / `db`) and local named export list
    const unannotatedDir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/storage/index.ts': `import { Pool } from 'pg';
export const pool = new Pool();
const hidden = new Pool();
export { hidden };
export type LeakedPool = import('pg').Pool;
`,
    });
    const unannotatedViolations = lintRepository(unannotatedDir);
    expect(unannotatedViolations.filter((v) => v.ruleId === 'A-05').length).toBeGreaterThanOrEqual(3);
    expectViolation(unannotatedViolations, 'A-05', 'src/storage/index.ts', /private|raw.*pg.*pool/i);

    // 4. `export default` raw Pool / factory
    const defaultExportDir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/storage/index.ts': `import { Pool } from 'pg';
export default new Pool();
`,
    });
    expectViolation(lintRepository(defaultExportDir), 'A-05', 'src/storage/index.ts', /private|raw.*pg.*pool/i);
  });

  it('rejects plaintext DB passwords in compose or Dockerfile', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'docker-compose.test.yml': `services:
  postgres:
    image: ${VALID_PG16_DIGEST}
    environment:
      POSTGRES_PASSWORD: super-secret-plaintext-password
    ports:
      - "127.0.0.1:0:5432"
`,
      'docker/workspace/Dockerfile': `FROM debian:bookworm-slim
ENV POSTGRES_PASSWORD=hardcoded_pw
`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-05', 'docker-compose.test.yml', /plaintext|SecretKeyProvider|env/i);
    expectViolation(violations, 'A-05', 'docker/workspace/Dockerfile', /plaintext|SecretKeyProvider|password/i);
  });

  it('rejects compose ports not prefixed with 127.0.0.1:', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'docker-compose.test.yml': `services:
  postgres:
    image: ${VALID_PG16_DIGEST}
    ports:
      - "5432:5432"
`,
      'deploy/compose.prod.yml': `services:
  postgres:
    image: ${VALID_PG16_DIGEST}
    ports:
      - "0.0.0.0:5432:5432"
`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-05', 'docker-compose.test.yml', /127\.0\.0\.1:/);
    expectViolation(violations, 'A-05', 'deploy/compose.prod.yml', /127\.0\.0\.1:/);
  });

  it('rejects mutable pgvector/pgvector:pg16 tag without immutable @sha256: digest pin', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'docker-compose.test.yml': `services:
  postgres:
    image: pgvector/pgvector:pg16
    ports:
      - "127.0.0.1:0:5432"
`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-05', 'docker-compose.test.yml', /@sha256:/);
  });

  it('rejects unallowlisted non-pgvector DB images in Compose files even when digest-pinned', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'docker-compose.test.yml': `services:
  postgres:
    image: postgres:16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30
    ports:
      - "127.0.0.1:0:5432"
`,
      'deploy/compose.prod.yml': `services:
  db:
    image: evil.registry.example/pgvector/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30
    ports:
      - "127.0.0.1:5432:5432"
`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-05', 'docker-compose.test.yml', /pgvector\/pgvector:pg16@sha256:/);
    expectViolation(violations, 'A-05', 'deploy/compose.prod.yml', /pgvector\/pgvector:pg16@sha256:/);
  });

  it('accepts allowlisted GHCR mirror ghcr.io/dunalduck0/archon-lite/pgvector:pg16@sha256:<64-hex> in compose and src/', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'docker-compose.test.yml': `services:
  postgres:
    image: ${VALID_GHCR_PG16_DIGEST}
    ports:
      - "127.0.0.1:0:5432"
`,
      'deploy/compose.prod.yml': `services:
  postgres:
    image: ${VALID_GHCR_PG16_DIGEST}
    ports:
      - "127.0.0.1:5432:5432"
`,
      'src/storage/maintenance.ts': `export const PG_IMAGE = '${VALID_GHCR_PG16_DIGEST}';\n`,
    });

    expect(lintRepository(dir)).toEqual([]);
  });

  it('rejects unallowlisted GHCR pgvector repo and unpinned GHCR mirror in compose and src/', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'docker-compose.test.yml': `services:
  postgres:
    image: ghcr.io/evil/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30
    ports:
      - "127.0.0.1:0:5432"
`,
      'deploy/compose.prod.yml': `services:
  postgres:
    image: ghcr.io/dunalduck0/archon-lite/pgvector:pg16
    ports:
      - "127.0.0.1:5432:5432"
`,
      'src/storage/bad-ghcr-unpinned.ts': `export const PG_IMAGE = 'ghcr.io/dunalduck0/archon-lite/pgvector:pg16';\n`,
      'src/storage/bad-ghcr-evil.ts': `export const PG_IMAGE = 'ghcr.io/evil/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30';\n`,
    });

    const violations = lintRepository(dir);
    expectViolation(
      violations,
      'A-05',
      'docker-compose.test.yml',
      /allowlisted.*ghcr\.io\/dunalduck0\/archon-lite\/pgvector:pg16@sha256:/i,
    );
    expect(
      violations.some(
        (v) =>
          v.ruleId === 'A-05' &&
          v.file === 'docker-compose.test.yml' &&
          /unallowlisted/i.test(v.message),
      ),
    ).toBe(true);
    expectViolation(violations, 'A-05', 'deploy/compose.prod.yml', /@sha256:/);
    expectViolation(violations, 'A-05', 'src/storage/bad-ghcr-unpinned.ts', /@sha256:/);
    expectViolation(
      violations,
      'A-05',
      'src/storage/bad-ghcr-evil.ts',
      /allowlisted.*ghcr\.io\/dunalduck0\/archon-lite\/pgvector:pg16@sha256:/i,
    );
    expect(
      violations.some(
        (v) =>
          v.ruleId === 'A-05' &&
          v.file === 'src/storage/bad-ghcr-evil.ts' &&
          /unallowlisted/i.test(v.message),
      ),
    ).toBe(true);
  });
});

describe('A-06: Hardened container static guards (no Docker socket, no host git on workspace, no forbidden flags/PortBindings)', () => {
  it('accepts hardened src/sandbox/ container flags', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/sandbox/index.ts': `export function buildDockerArgs(image: string): string[] {
  return [
    'run', '--pull=never', '--read-only', '--cap-drop=ALL',
    '--security-opt=no-new-privileges:true', '--network=none',
    '--tmpfs', '/tmp:rw,noexec,nosuid,size=256m',
    '--user', '10001:10001', image,
  ];
}
`,
    });
    expect(lintRepository(dir)).toEqual([]);
  });

  it('rejects /var/run/docker.sock bind-mount in src/sandbox/', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/sandbox/docker.ts': `export const binds = ['/var/run/docker.sock:/var/run/docker.sock'];\n`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-06', 'src/sandbox/docker.ts', /docker\.sock/i);
  });

  it('rejects host git invoked on container-writable workspace path in src/sandbox/', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/sandbox/git.ts': `import { execFileSync } from 'node:child_process';
export function badGit() {
  return execFileSync('git', ['-C', '/workspace', 'status']);
}
`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-06', 'src/sandbox/git.ts', /bare mirror|exportBundle|workspace/i);
  });

  it('rejects --privileged, --pid=host, --network=host, --userns=host, and PortBindings in src/sandbox/', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/sandbox/flags.ts': `export const args = ['run', '--privileged', '--pid=host', '--network=host', '--userns=host'];
export const hostConfig = {
  PortBindings: { '8080/tcp': [{ HostPort: '8080' }] },
};
`,
    });

    const violations = lintRepository(dir);
    expect(violations.filter((v) => v.ruleId === 'A-06').length).toBeGreaterThanOrEqual(5);
    expectViolation(violations, 'A-06', 'src/sandbox/flags.ts', /hardened|PortBindings|privileged/i);
  });

  it('rejects publish flags (-p, --publish, -P, --publish-all), split host namespace pairs, and --privileged=true in src/sandbox/', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/sandbox/bypass-flags.ts': `export const a = ['run', '-p', '8080:80', 'img'];
export const b = ['run', '--publish', '8080:80', 'img'];
export const c = ['run', '--publish=127.0.0.1:8080:80', 'img'];
export const d = ['run', '-P', 'img'];
export const e = ['run', '--publish-all', 'img'];
export const f = ['run', '--network', 'host', '--pid', 'host', '--userns', 'host', 'img'];
export const g = ['run', '--privileged=true', 'img'];
`,
    });

    const violations = lintRepository(dir);
    expect(violations.filter((v) => v.ruleId === 'A-06').length).toBeGreaterThanOrEqual(9);
    expectViolation(violations, 'A-06', 'src/sandbox/bypass-flags.ts', /publish|PortBindings|host|hardened/i);
  });
});

describe('A-07: Single-file src/ @github/copilot-sdk isolation, mode: empty, tools.availableTools & systemMessage mode: replace', () => {
  it('accepts compliant branch (a): sdk-client.ts with create + resume both passing systemMessage mode: replace', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/orchestrator/sdk-client.ts': `import { CopilotClient } from '@github/copilot-sdk';
export async function run(promptContent: string, toolsList: string[]) {
  const client = new CopilotClient({ mode: 'empty', useStdio: true });
  await client.createSession({
    tools: { availableTools: toolsList },
    systemMessage: { mode: 'replace', content: promptContent },
  });
  await client.resumeSession('sess-1', {
    tools: { availableTools: toolsList },
    systemMessage: { mode: 'replace', content: promptContent },
  });
}
`,
    });

    const violations = lintRepository(dir);
    expect(violations, violations.map(formatViolation).join('\n')).toEqual([]);
  });

  it('accepts compliant branch (b): fresh-session-only sdk-client.ts with create passing systemMessage mode: replace and no resume call', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/orchestrator/sdk-client.ts': `import { CopilotClient } from '@github/copilot-sdk';
export async function runFreshOnly(promptContent: string, toolsList: string[]) {
  const client = new CopilotClient({ mode: 'empty', useStdio: true });
  await client.createSession({
    tools: { availableTools: toolsList },
    systemMessage: { mode: 'replace', content: promptContent },
  });
}
`,
    });

    const violations = lintRepository(dir);
    expect(violations, violations.map(formatViolation).join('\n')).toEqual([]);
  });

  it('explicitly permits disposable live probe scripts under tests/spikes/ importing @github/copilot-sdk', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'tests/spikes/sdk-resume-probe.ts': `import { CopilotClient } from '@github/copilot-sdk';
export const probe = CopilotClient;
`,
    });

    const violations = lintRepository(dir);
    expect(violations, violations.map(formatViolation).join('\n')).toEqual([]);
  });

  it('rejects @github/copilot-sdk imported under src/ outside src/orchestrator/sdk-client.ts', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/orchestrator/index.ts': `import { CopilotClient } from '@github/copilot-sdk';\nexport const c = CopilotClient;\n`,
      'src/app/index.ts': `import { CopilotClient } from '@github/copilot-sdk';\nexport const a = CopilotClient;\n`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-07', 'src/orchestrator/index.ts', /src\/orchestrator\/sdk-client\.ts/);
    expectViolation(violations, 'A-07', 'src/app/index.ts', /src\/orchestrator\/sdk-client\.ts/);
  });

  it('rejects CopilotClient missing mode: empty or session missing tools.availableTools', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/orchestrator/sdk-client.ts': `import { CopilotClient } from '@github/copilot-sdk';
export async function bad(promptContent: string) {
  const client = new CopilotClient({ useStdio: true });
  await client.createSession({
    systemMessage: { mode: 'replace', content: promptContent },
  });
}
`,
    });

    const violations = lintRepository(dir);
    expect(violations.filter((v) => v.ruleId === 'A-07').length).toBeGreaterThanOrEqual(2);
    expect(violations.some((v) => v.remediation.includes('mode: "empty"'))).toBe(true);
    expect(violations.some((v) => v.remediation.includes('tools.availableTools'))).toBe(true);
  });

  it('rejects create or resume omitting systemMessage, using mode: append, or referencing default coding-agent prompt', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/orchestrator/sdk-client.ts': `import { CopilotClient } from '@github/copilot-sdk';
export async function badPrompts(toolsList: string[]) {
  const client = new CopilotClient({ mode: 'empty', useStdio: true });
  await client.createSession({
    tools: { availableTools: toolsList },
  });
  await client.resumeSession('s1', {
    tools: { availableTools: toolsList },
    systemMessage: { mode: 'append', content: 'coding-agent' },
  });
}
`,
    });

    const violations = lintRepository(dir);
    expect(violations.filter((v) => v.ruleId === 'A-07').length).toBeGreaterThanOrEqual(3);
    expectViolation(violations, 'A-07', 'src/orchestrator/sdk-client.ts', /mode:\s*"replace"/i);
  });

  it('fails closed when systemMessage uses undefined, shorthand, a variable, a helper call, or spread instead of an inline { mode: "replace", content } literal', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/orchestrator/sdk-client.ts': `import { CopilotClient } from '@github/copilot-sdk';
function buildMsg() { return { mode: 'append' as const, content: 'hi' }; }
export async function sneaky(toolsList: string[]) {
  const client = new CopilotClient({ mode: 'empty', useStdio: true });
  const systemMessage = { mode: 'append' as const, content: 'hi' };
  await client.createSession({
    tools: { availableTools: toolsList },
    systemMessage: undefined,
  });
  await client.createSession({
    tools: { availableTools: toolsList },
    systemMessage,
  });
  await client.createSession({
    tools: { availableTools: toolsList },
    systemMessage: buildMsg(),
  });
  await client.resumeSession('s1', {
    tools: { availableTools: toolsList },
    systemMessage: { mode: 'replace', content: 'x', ...systemMessage },
  });
}
`,
    });

    const violations = lintRepository(dir);
    expect(violations.filter((v) => v.ruleId === 'A-07').length).toBeGreaterThanOrEqual(4);
    expectViolation(violations, 'A-07', 'src/orchestrator/sdk-client.ts', /inline|mode:\s*"replace"/i);
  });
});

describe('A-09: Structured MCP tools only (no raw SQL tools and shared-kernel-only imports)', () => {
  it('accepts allowlisted structured MCP tools importing only src/shared/index.ts', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/shared/index.ts': 'export type IpcClient = { call(): void };\n',
      'src/mcp/index.ts': `import type { IpcClient } from '../shared/index.js';
export const postgresTools = [
  { name: 'search_sessions' },
  { name: 'get_session_events' },
  { name: 'search_all' },
];
export const memoryTools = [
  { name: 'search_memories' },
  { name: 'get_memory' },
  { name: 'propose_memory' },
  { name: 'edit_memory' },
];
export function wire(client: IpcClient) { void client; }
`,
    });
    expect(lintRepository(dir)).toEqual([]);
  });

  it('rejects arbitrary SQL execution tool registered in src/mcp/', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/mcp/index.ts': `export function register(server: { registerTool(name: string): void }) {
  server.registerTool('execute_sql');
}
`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-09', 'src/mcp/index.ts', /structured|SQL|IPC/i);
  });

  it('rejects src/mcp/ importing src/search/, src/storage/, or pg with A-09 and A-01/A-05 diagnostics', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/search/index.ts': 'export const s = 1;\n',
      'src/storage/index.ts': 'export const st = 1;\n',
      'src/mcp/index.ts': `import { s } from '../search/index.js';
import { st } from '../storage/index.js';
import { Pool } from 'pg';
export const bad = [s, st, Pool];
`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-09', 'src/mcp/index.ts', /IPC|shared-kernel/i);
    expectViolation(violations, 'A-01', 'src/mcp/index.ts', /shared-kernel/i);
    expectViolation(violations, 'A-05', 'src/mcp/index.ts', /storage-core/i);
  });
});

describe('A-12: Web UI raw HTML guard & rootless/rootful systemd unit profile validator', () => {
  it('accepts clean src/web/ plus valid rootless and rootful systemd unit fixtures', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/web/index.ts': `export function renderSafe(text: string): string {
  return text.replace(/</g, '&lt;');
}
`,
      'deploy/systemd/rootless/archon-lite.service': VALID_ROOTLESS_SERVICE,
      'deploy/systemd/rootful/archon-lite.service': VALID_ROOTFUL_SERVICE,
      'deploy/systemd/rootless/archon-lite-backup.service': `[Unit]
Description=Archon-Lite Backup (Rootless)
[Service]
Type=oneshot
Environment=DOCKER_HOST=unix:///run/user/%U/docker.sock
ExecStartPre=/usr/bin/node /opt/archon-lite/dist/app/index.js check-docker
ExecStart=/usr/bin/node /opt/archon-lite/dist/app/index.js backup
UMask=0077
ProtectSystem=strict
ReadWritePaths=/var/lib/archon-lite/backups
NoNewPrivileges=yes
LoadCredential=archon_admin:/etc/archon-lite/creds/archon_admin
`,
    });

    const violations = lintRepository(dir);
    expect(violations, violations.map(formatViolation).join('\n')).toEqual([]);
  });

  it('rejects raw HTML bypasses in src/web/', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/web/render.ts': `export function unsafe(el: { innerHTML: string }, html: string) {
  el.innerHTML = html;
  return { dangerouslySetInnerHTML: { __html: html }, markdownOpts: { html: true } };
}
`,
    });

    const violations = lintRepository(dir);
    expect(violations.filter((v) => v.ruleId === 'A-12').length).toBeGreaterThanOrEqual(3);
    expectViolation(violations, 'A-12', 'src/web/render.ts', /sanitized|raw HTML/i);
  });

  it('rejects rootless systemd unit depending on system docker.service or setting ReadWritePaths=/run/user/...', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'deploy/systemd/rootless/archon-lite.service': `[Unit]
Description=Bad Rootless Unit
After=network-online.target docker.service
Requires=docker.service

[Service]
Environment=DOCKER_HOST=unix:///run/user/%U/docker.sock
ExecStartPre=/usr/bin/node /opt/archon-lite/dist/app/index.js check-docker
ExecStart=/usr/bin/node /opt/archon-lite/dist/app/index.js daemon
UMask=0077
ProtectSystem=strict
ReadWritePaths=/run/user/1000 /var/lib/archon-lite
NoNewPrivileges=yes
KillMode=control-group
Restart=on-failure
`,
    });

    const violations = lintRepository(dir);
    expect(
      violations.filter(
        (v) => v.ruleId === 'A-12' && v.file === 'deploy/systemd/rootless/archon-lite.service',
      ).length,
    ).toBeGreaterThanOrEqual(3);
    expect(violations.some((v) => v.message.includes('docker.service'))).toBe(true);
    expect(violations.some((v) => v.message.includes('/run/user/'))).toBe(true);
  });

  it('rejects rootful systemd unit omitting User=archon-lite or After=/Requires=docker.service', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'deploy/systemd/rootful/archon-lite.service': `[Unit]
Description=Bad Rootful Unit
After=network-online.target

[Service]
RuntimeDirectory=archon-lite
RuntimeDirectoryMode=0700
StateDirectory=archon-lite
ExecStart=/usr/bin/node /opt/archon-lite/dist/app/index.js daemon
UMask=0077
ProtectSystem=strict
ReadWritePaths=/var/lib/archon-lite
NoNewPrivileges=yes
KillMode=control-group
Restart=on-failure
`,
    });

    const violations = lintRepository(dir);
    expect(
      violations.some(
        (v) => v.ruleId === 'A-12' && v.message.includes('User=archon-lite'),
      ),
    ).toBe(true);
    expect(
      violations.some(
        (v) => v.ruleId === 'A-12' && v.message.includes('docker.service'),
      ),
    ).toBe(true);
  });

  it('rejects MemoryDenyWriteExecute=yes in either profile', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'deploy/systemd/rootless/archon-lite.service':
        VALID_ROOTLESS_SERVICE + '\nMemoryDenyWriteExecute=yes\n',
      'deploy/systemd/rootful/archon-lite.service':
        VALID_ROOTFUL_SERVICE + '\nMemoryDenyWriteExecute=yes\n',
    });

    const violations = lintRepository(dir);
    expectViolation(
      violations,
      'A-12',
      'deploy/systemd/rootless/archon-lite.service',
      /V8 JIT|MemoryDenyWriteExecute/i,
    );
    expectViolation(
      violations,
      'A-12',
      'deploy/systemd/rootful/archon-lite.service',
      /V8 JIT|MemoryDenyWriteExecute/i,
    );
  });

  it('rejects runtime archon-lite.service loading archon_admin in either profile', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'deploy/systemd/rootless/archon-lite.service':
        VALID_ROOTLESS_SERVICE +
        '\nLoadCredential=archon_admin:/etc/archon-lite/creds/archon_admin\n',
      'deploy/systemd/rootful/archon-lite.service':
        VALID_ROOTFUL_SERVICE +
        '\nLoadCredential=archon_admin:/etc/archon-lite/creds/archon_admin\n',
    });

    const violations = lintRepository(dir);
    expectViolation(
      violations,
      'A-12',
      'deploy/systemd/rootless/archon-lite.service',
      /archon_admin|maintenance/i,
    );
    expectViolation(
      violations,
      'A-12',
      'deploy/systemd/rootful/archon-lite.service',
      /archon_admin|maintenance/i,
    );
  });

  it('enforces section-specific and override/reset-aware systemd directive checks', () => {
    // 1. Later-line scalar override (`NoNewPrivileges=yes` then `NoNewPrivileges=no`) and list reset (`ReadWritePaths=`)
    const overrideDir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'deploy/systemd/rootless/archon-lite.service': `[Unit]
Description=Overridden Rootless Unit
After=network-online.target

[Service]
Environment=DOCKER_HOST=unix:///run/user/%U/docker.sock
ExecStartPre=/usr/bin/node /opt/archon-lite/dist/app/index.js check-docker
ExecStart=/usr/bin/node /opt/archon-lite/dist/app/index.js daemon
UMask=0077
ProtectSystem=strict
ReadWritePaths=/var/lib/archon-lite
ReadWritePaths=
NoNewPrivileges=yes
NoNewPrivileges=no
KillMode=control-group
Restart=on-failure
`,
    });
    const overrideViolations = lintRepository(overrideDir);
    expectViolation(
      overrideViolations,
      'A-12',
      'deploy/systemd/rootless/archon-lite.service',
      /NoNewPrivileges=yes/i,
    );
    expect(
      overrideViolations.some((v) => v.message.includes('ReadWritePaths=')),
    ).toBe(true);

    // 2. Wrong INI section (`NoNewPrivileges=yes` and `User=archon-lite` in [Unit]; `After=/Requires=docker.service` in [Service])
    const wrongSectionDir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'deploy/systemd/rootful/archon-lite.service': `[Unit]
Description=Wrong Section Rootful Unit
User=archon-lite
NoNewPrivileges=yes

[Service]
After=network-online.target docker.service
Requires=docker.service
RuntimeDirectory=archon-lite
RuntimeDirectoryMode=0700
StateDirectory=archon-lite
ExecStart=/usr/bin/node /opt/archon-lite/dist/app/index.js daemon
UMask=0077
ProtectSystem=strict
ReadWritePaths=/var/lib/archon-lite
KillMode=control-group
Restart=on-failure
`,
    });
    const wrongSectionViolations = lintRepository(wrongSectionDir);
    expect(
      wrongSectionViolations.filter(
        (v) =>
          v.ruleId === 'A-12' &&
          v.file === 'deploy/systemd/rootful/archon-lite.service',
      ).length,
    ).toBeGreaterThanOrEqual(3);
    expect(
      wrongSectionViolations.some((v) => v.message.includes('User=archon-lite')),
    ).toBe(true);
    expect(
      wrongSectionViolations.some((v) =>
        v.message.includes('NoNewPrivileges=yes'),
      ),
    ).toBe(true);
    expect(
      wrongSectionViolations.some((v) => v.message.includes('docker.service')),
    ).toBe(true);
  });
});
