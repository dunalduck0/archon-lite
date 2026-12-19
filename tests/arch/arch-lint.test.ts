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

const peerTemplates = {
  'deploy/postgres/pg_hba.conf': fs.readFileSync('deploy/postgres/pg_hba.conf', 'utf8'),
  'deploy/postgres/pg_ident.conf': fs.readFileSync('deploy/postgres/pg_ident.conf', 'utf8'),
};

const VALID_COMPOSE_TEST_YML = `services:
  postgres:
    image: ${VALID_GHCR_PG16_DIGEST}
    environment:
      POSTGRES_USER: \${ARCHON_TEST_PG_USER:-archon_test_admin}
      POSTGRES_PASSWORD: \${ARCHON_TEST_PG_PASSWORD:?required}
      POSTGRES_DB: \${ARCHON_TEST_PG_DB:-archon_lite_test}
    ports:
      - "127.0.0.1:0:5432"
    tmpfs:
      - /var/lib/postgresql/data:rw,size=512m
`;

const BACKUP_SERVICE = `[Unit]
Description=Offline database backup
[Service]
Type=oneshot
User=archon-admin
ExecStart=/usr/bin/node /opt/archon-lite/dist/app/index.js backup
UMask=0077
ProtectSystem=strict
ReadWritePaths=/var/lib/archon-backup
NoNewPrivileges=yes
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
ReadWritePaths=%h/.local/state/archon-lite %h/.local/state/archon-lite/copilot-home
NoNewPrivileges=yes
KillMode=control-group
Restart=on-failure
LoadCredential=master_key:/etc/archon-lite/creds/master_key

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
LoadCredential=master_key:/etc/archon-lite/creds/master_key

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

describe('A-01: component imports and process.env isolation', () => {
  // Contract table, keyed by the dependency rather than the importer.
  const callers: Record<string, string[]> = {
    app: [],
    'pr-clock': ['app'],
    orchestrator: ['app', 'pr-clock'],
    sandbox: ['app', 'orchestrator'],
    search: ['orchestrator'],
    auth: ['app', 'orchestrator', 'sandbox', 'search', 'pr-clock'],
    storage: ['app', 'orchestrator', 'search', 'pr-clock', 'auth'],
    shared: ['app', 'orchestrator', 'sandbox', 'search', 'pr-clock', 'auth', 'storage'],
  };

  for (const [target, allowed] of Object.entries(callers)) {
    for (const caller of Object.keys(callers)) {
      if (caller === target) continue;
      const permitted = allowed.includes(caller);
      it(`${permitted ? 'allows' : 'rejects'} ${caller} -> ${target}`, () => {
        const file = `src/${caller}/caller.ts`;
        const violations = lintRepository(createFixture({ [file]: `\nimport '../${target}/index.js';` }));
        if (permitted) {
          expect(violations).toEqual([]);
        } else {
          const violation = expectViolation(violations, 'A-01', file, /remove.*dependency/i);
          expect(violation.line).toBe(2);
          expect(violation.remediation).toContain(`${caller} -> ${target}`);
        }
      });
    }
  }

  it('allows unused permissions and a single app config import', () => {
    expect(Object.keys(callers)).toHaveLength(8);
    expect(Object.values(callers).flat()).toHaveLength(23);
    expect(lintRepository(createFixture({
      'src/app/index.ts': `import { loadConfig } from '../shared/index.js'; loadConfig(process.env);`,
    }))).toEqual([]);
  });

  it.each(['web', 'session', 'memory', 'toolbox', 'mcp', 'unknown'])(
    'rejects both the %s directory and imports targeting it',
    target => {
      const file = `src/${target}/index.ts`;
      const caller = 'src/app/old.ts';
      const violations = lintRepository(createFixture({
        [file]: 'export const removed = true;',
        [caller]: `\nimport '../${target}/index.js';`,
      }));
      const unknown = expectViolation(violations, 'A-01', file, /component directories/);
      expect(formatViolation(unknown)).not.toMatch(/\b11\b/);
      expect(expectViolation(violations, 'A-01', caller, /remove.*dependency/i).line).toBe(2);
    },
  );

  it.each([
    `import type { SessionStorePort } from '../storage/index.js';`,
    `import { type SessionStorePort as Store } from '../storage/index.js';`,
    `type Store = import('../storage/index.js').SessionStorePort;`,
    `import type * as Db from '../storage/index.js'; type Store = Db.SessionStorePort;`,
    `import type { SessionId as SessionStorePort } from '../shared/index.js';`,
    `export type { SessionId as SessionStorePort } from '../shared/index.js';`,
    `type SessionStorePort = import('../shared/index.js').SessionId;`,
    `import type * as Shared from '../shared/index.js'; type Id = Shared.SessionId;`,
    `import type * as Shared from '../shared/index.js'; type Store = import('../storage/index.js').SessionStorePort;`,
  ])('allows storage ports and unrelated shared bindings: %s', source => {
    expect(lintRepository(createFixture({ 'src/orchestrator/store.ts': source }))).toEqual([]);
  });

  it.each([
    `import type { SessionStorePort } from '../shared/index.js';`,
    `import { type SessionStorePort as Store } from '../shared/index.js';`,
    `export type { SessionStorePort as Store } from '../shared/index.js';`,
    `type Store = import('../shared/index.js').SessionStorePort;`,
    `import type * as Shared from '../shared/index.js'; type Store = Shared.SessionStorePort;`,
    `import type Shared = require('../shared/index.js'); type Store = Shared.SessionStorePort;`,
    `import type { SessionStorePort } from '../shared/ports/session-store-port.js';`,
    `import type { SessionStorePort } from '../storage/ports/session.js';`,
    `type Store = import('../storage/ports/session.js').SessionStorePort;`,
  ])('requires the storage barrel for the orchestrator port: %s', source => {
    const file = 'src/orchestrator/store.ts';
    const violations = lintRepository(createFixture({ [file]: `\n${source}` }));
    expect(violations).toHaveLength(1);
    expect(expectViolation(violations, 'A-01', file, /src\/storage\/index\.ts/).line).toBe(2);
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

  it('rejects inline TypeScript import() type nodes bypassing A-01 barrel and pg, A-02, and A-07 SDK isolation', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/sandbox/internal/docker.ts': 'export interface Internal { ok: true }\n',
      'src/orchestrator/index.ts': `export type Internal = import('../sandbox/internal/docker.js').Internal;\nexport type Client = import('@github/copilot-sdk').CopilotClient;\n`,
      'src/search/index.ts': `export type RawPool = import('pg').Pool;\nexport type Az = import('@azure/identity').DefaultAzureCredential;\n`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-01', 'src/orchestrator/index.ts', /src\/sandbox\/index\.ts|barrel/i);
    expectViolation(violations, 'A-07', 'src/orchestrator/index.ts', /src\/orchestrator\/sdk-client\.ts/);
    expectViolation(violations, 'A-01', 'src/search/index.ts', /storage-core/i);
    expectViolation(violations, 'A-02', 'src/search/index.ts', /Azure|cloud/i);
  });

  it('rejects circular import storage-core -> auth-principal', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/auth/index.ts': `import { db } from '../storage/index.js';\nexport const auth = db;\n`,
      'src/storage/index.ts': `import { auth } from '../auth/index.js';\nexport const db = auth;\n`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-01', 'src/storage/index.ts', /storage -> auth/);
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

  it('allows just one config reader across app files and no direct settings reads', () => {
    const violations = lintRepository(createFixture({
      'src/app/index.ts': 'loadConfig(process.env);',
      'src/app/reload.ts': 'loadConfig(process.env);',
      'src/app/settings.ts': 'const host = process.env.PGHOST;',
      'src/auth/settings.ts': 'const auth = loadConfig({});',
    }));
    for (const file of ['app/reload', 'app/settings', 'auth/settings']) {
      expectViolation(violations, 'A-01', file, /loadConfig/);
    }
  });

  it('rejects process.env bracket access, template literals, constant/variable aliasing, and node:process env imports outside src/app/', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/auth/bracket.ts': `export const a = process['env'];\nexport const b = globalThis.process['env'];\nexport const c = process[\`env\`];\n`,
      'src/sandbox/alias.ts': `const KEY = 'env';\nconst proc = process;\nexport const a = process[KEY];\nexport const b = proc['env'];\nexport const c = proc.env;\n`,
      'src/search/node-proc.ts': `import { env } from 'node:process';\nexport const x = env.SECRET;\n`,
      'src/auth/reflect.ts': `export const r = Reflect.get(globalThis['process'], 'en' + 'v');\n`,
    });

    const violations = lintRepository(dir);
    expect(violations.filter((v) => v.ruleId === 'A-01' && v.file === 'src/auth/bracket.ts').length).toBeGreaterThanOrEqual(3);
    expect(violations.filter((v) => v.ruleId === 'A-01' && v.file === 'src/sandbox/alias.ts').length).toBeGreaterThanOrEqual(3);
    expectViolation(violations, 'A-01', 'src/search/node-proc.ts', /loadConfig/i);
    expectViolation(violations, 'A-01', 'src/auth/reflect.ts', /loadConfig/i);
  });
});

describe('A-02: Zero cloud/K8s SDKs, native DB addons, K8s manifests, or .sh scripts', () => {
  it('accepts clean Node.js 24 TS deps (pure-JS pg, pinned @github/copilot-sdk)', () => {
    const dir = createFixture({
      ...peerTemplates,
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
      'src/app/index.ts': `export const routes = ['/api/sessions'];
export const tabs = ['Session'];
`,
      'db/migrations/001_init.sql': `CREATE TABLE sessions (id UUID PRIMARY KEY);\n`,
    });
    expect(lintRepository(dir)).toEqual([]);
  });

  it.each([
    ['src/teams/index.ts', 'export const teams = true;', /module/],
    ['src/app/routes.ts', `export const badRoute = '/api/projects';`, /API routes/],
    ['db/migrations/002_legacy.sql', 'CREATE TABLE projects (id TEXT PRIMARY KEY);', /tables/],
  ] as const)('rejects legacy domains in %s', (file, source, remedy) => {
    expectViolation(lintRepository(createFixture({ [file]: source })), 'A-03', file, remedy);
  });

  it.each(['flint', 'mnemos', 'meetings'])('rejects the legacy %s tab in app', tab => {
    const file = 'src/app/tabs.ts';
    const violations = lintRepository(createFixture({ [file]: `\nexport const tabs = ['Session', '${tab}'];` }));
    expect(expectViolation(violations, 'A-03', file, /single-tab Session UI/).line).toBe(2);
  });
});

describe('A-05: Private pg in storage-core, no plaintext DB passwords, 127.0.0.1 compose ports & immutable PG16 digest pin', () => {
  it('accepts private pg inside src/storage/, typed repo exports, 127.0.0.1 ports, and @sha256 PG16 pin', () => {
    const dir = createFixture({
      ...peerTemplates,
      'package.json': VALID_PACKAGE_JSON,
      'docker-compose.test.yml': VALID_COMPOSE_TEST_YML,
      'src/storage/pool.ts': `import { Pool } from 'pg';
export function createPrivatePool() { return new Pool({ host: config.host, user: config.user }); }
`,
      'src/storage/ports/session.ts': `export interface SessionStorePort { ping(): Promise<void>; }`,
      'src/storage/index.ts': `import { createPrivatePool } from './pool.js';
export type { SessionStorePort } from './ports/session.js';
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

  it('A-01: rejects pg imports and re-exports outside storage, including orchestrator tools', () => {
    const violations = lintRepository(createFixture({
      'src/search/index.ts': `import { Pool } from 'pg';`,
      'src/orchestrator/tools.ts': `import { Client } from 'pg';`,
      'src/app/index.ts': `export const ok = true;\nexport type { Pool as Db } from 'pg';`,
      'src/shared/index.ts': `export * from 'pg';`,
      'src/auth/index.ts': `import type { Client } from 'pg';`,
    }));
    expectViolation(violations, 'A-01', 'src/search/index.ts', /storage-core/i);
    expectViolation(violations, 'A-01', 'src/orchestrator/tools.ts', /storage-core/i);
    expect(expectViolation(violations, 'A-01', 'src/app/index.ts', /storage-core/i).line).toBe(2);
    expectViolation(violations, 'A-01', 'src/shared/index.ts', /storage-core/i);
    expectViolation(violations, 'A-01', 'src/auth/index.ts', /storage-core/i);
    expectViolation(violations, 'A-09', 'src/orchestrator/tools.ts', /typed|private/i);
  });

  it.each([
    `import type { PoolClient as Db } from 'pg';\nexport interface Store { run(fn: (db: Db) => void): void }`,
    `export interface Store { open(): Promise<import('pg').Pool> }`,
    `export type { Client as Db } from 'pg';`,
  ])('A-01: rejects pg in storage ports (case %#)', source => {
    const file = 'src/storage/ports/session.ts';
    expectViolation(lintRepository(createFixture({ [file]: source })), 'A-01', file, /private.*ports/i);
  });

  it('allows storage ports to use sibling types and the shared barrel', () => {
    expect(lintRepository(createFixture({
      'src/shared/index.ts': `export type SessionId = string;`,
      'src/storage/ports/session.ts': `import type { SessionId } from '../../shared/index.js';
export interface Session { id: SessionId; parent?: Session }`,
      'src/storage/ports/broker.ts': `import type { Session } from './session.js';
export interface Broker { session: Session }`,
      'src/storage/index.ts': `export type { Broker } from './ports/broker.js';`,
    }))).toEqual([]);
  });

  it.each([
    `import type { Lease } from '../lease.js';\nexport interface Store { lease: Lease }`,
    `export type { Lease } from './nested/../../lease.js';`,
    `export interface Store { lease: import('../../storage/lease.js').Lease }`,
    `import type db = require('../lease.js');\nexport interface Store { lease: db.Lease }`,
    `export type Options = import('../index.js').LeaseOptions;`,
  ])('A-01: rejects storage port dependencies on implementations or the barrel (case %#)', source => {
    const file = 'src/storage/ports/session.ts';
    const violations = lintRepository(createFixture({ [file]: `\n${source}` }));
    expect(expectViolation(violations, 'A-01', file, /ports.*shared/i).line).toBe(2);
  });

  it('rejects the port-to-lease edge even when the barrel reaches the lease first in a cycle', () => {
    const file = 'src/storage/ports/session.ts';
    const violations = lintRepository(createFixture({
      'src/storage/index.ts': `import type { LeaseOptions } from './lease.js';
export type { LeaseOptions };
export type { SessionStorePort } from './ports/session.js';`,
      'src/storage/lease.ts': `import type { PoolClient } from 'pg';
import type { SessionStorePort } from './ports/session.js';
export interface LeaseOptions { session: SessionStorePort }
export interface Lease { transaction(work: (db: PoolClient) => void): void }`,
      [file]: `import type { Lease } from '../lease.js';\nexport interface SessionStorePort { lease: Lease }`,
    }));
    expectViolation(violations, 'A-01', file, /ports.*shared/i);
  });

  it.each(['Client', 'Pool', 'PoolClient'])('allows unrelated %s types in storage interfaces', name => {
    const violations = lintRepository(createFixture({
      'src/storage/index.ts': `interface ${name} { id: string }
export interface Store { customer: ${name} }`,
    }));
    expect(violations).toEqual([]);
  });

  it('distinguishes a local namespace member from a pg import alias', () => {
    const violations = lintRepository(createFixture({
      'src/storage/domain.ts': `export interface Customer { id: string }`,
      'src/storage/index.ts': `import type { Client as Customer } from 'pg';
import type * as domain from './domain.js';
export interface Store { customer: domain.Customer }`,
    }));
    expect(violations).toEqual([]);
  });

  it('retains the existing bare Client ban for re-exported type aliases', () => {
    const barrel = 'src/storage/index.ts';
    const violations = lintRepository(createFixture({
      'src/storage/types.ts': `interface Client { id: string }\nexport type Handle = Client;`,
      [barrel]: `export type { Handle } from './types.js';`,
    }));
    expectViolation(violations, 'A-05', barrel, /private/i);
  });

  it.each([
    `export interface Store { open(): Promise<import('pg').Pool> }`,
    `import type { PoolClient as Db } from 'pg';\nexport interface Store { run(fn: (db: Db) => void): void }`,
    `type Handle = import('pg').Client;\ninterface Store { readonly db: Handle }\nexport type { Store };`,
    `import type { Client as Db } from 'pg';\nexport interface Store extends Db {}`,
    `import { Pool } from 'pg';\ndeclare const pool: Pool;\nexport interface Store { db: typeof pool }`,
    `import type * as driver from 'pg';\nexport interface Store { db: driver.PoolClient }`,
    `import driver = require('pg');\nexport interface Store { db: driver.Pool }`,
    `import type driver = require('pg');\nexport interface Store { db: driver.Client }`,
    `import driver from 'pg';\nexport interface Store { db: driver.Pool }`,
    `import { default as driver } from 'pg';\nexport interface Store { db: driver.Pool }`,
  ])('rejects pg handles in public storage interfaces (case %#)', source => {
    const barrel = 'src/storage/index.ts';
    expectViolation(lintRepository(createFixture({ [barrel]: source })), 'A-05', barrel, /private/i);
  });

  it('does not treat a non-pg import-equals namespace as pg', () => {
    expect(lintRepository(createFixture({
      'src/storage/domain.ts': `export interface Pool { id: string }`,
      'src/storage/index.ts': `import type domain = require('./domain.js');\nexport interface Store { pool: domain.Pool }`,
    }))).toEqual([]);
  });

  it.each([
    `import driver = require('pg');\nexport { driver };`,
    `export import driver = require('pg');`,
  ])('rejects exporting an import-equals pg namespace (case %#)', source => {
    const barrel = 'src/storage/index.ts';
    expectViolation(lintRepository(createFixture({ [barrel]: source })), 'A-05', barrel, /private/i);
  });

  it('rejects re-exporting a local import-equals pg namespace', () => {
    const barrel = 'src/storage/index.ts';
    const violations = lintRepository(createFixture({
      'src/storage/driver.ts': `export import driver = require('pg');`,
      [barrel]: `export { driver } from './driver.js';`,
    }));
    expectViolation(violations, 'A-05', barrel, /private/i);
  });

  it('propagates pg handles through a reverse-ordered recursive chain beyond four passes', () => {
    const barrel = 'src/storage/index.ts';
    const violations = lintRepository(createFixture({
      'src/storage/lease.ts': `import type { PoolClient } from 'pg';
export interface Store { a: A }
interface A { b: B }
interface B { c: C }
interface C { d: D }
interface D { parent?: A; db: PoolClient }`,
      [barrel]: `export type { Store } from './lease.js';`,
    }));
    expectViolation(violations, 'A-05', barrel, /private/i);
  });

  it('rejects a pg handle reached through a local namespace type', () => {
    const barrel = 'src/storage/index.ts';
    const violations = lintRepository(createFixture({
      'src/storage/lease.ts': `export type Handle = import('pg').Client;`,
      [barrel]: `import type * as lease from './lease.js';\nexport interface Store { db: lease.Handle }`,
    }));
    expectViolation(violations, 'A-05', barrel, /private/i);
  });

  it('rejects a local default interface re-export exposing a pg client', () => {
    const barrel = 'src/storage/index.ts';
    const violations = lintRepository(createFixture({
      'src/storage/lease.ts': `import type { Client } from 'pg';\nexport default interface Lease { db: Client }`,
      [barrel]: `export type { default as Store } from './lease.js';`,
    }));
    expectViolation(violations, 'A-05', barrel, /private/i);
  });

  it('rejects a local interface re-export exposing a pg client through a callback', () => {
    const barrel = 'src/storage/index.ts';
    const violations = lintRepository(createFixture({
      'src/storage/lease.ts': `import type { PoolClient as Db } from 'pg';
export interface Lease { transaction<T>(work: (db: Db) => Promise<T>): Promise<T> }`,
      [barrel]: `export type { Lease as SessionStorePort } from './lease.js';`,
    }));
    expectViolation(violations, 'A-05', barrel, /private/i);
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
    image: ${VALID_GHCR_PG16_DIGEST}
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

  it.each(['5432:5432', '0.0.0.0:0:5432', '127.0.0.1:5432:5432', '${ARCHON_PG_BIND_IP:?}:0:5432'])(
    'rejects test port %s and every production DB service', binding => {
      const violations = lintRepository(createFixture({
        'docker-compose.test.yml': VALID_COMPOSE_TEST_YML.replace('127.0.0.1:0:5432', binding),
        'deploy/compose.prod.yml': VALID_COMPOSE_TEST_YML,
      }));
      expectViolation(violations, 'A-05', 'docker-compose.test.yml', /127\.0\.0\.1:0/);
      expectViolation(violations, 'A-05', 'deploy/compose.prod.yml', /socket|native/i);
    },
  );

  it('requires the pinned GHCR mirror even for a digest-pinned upstream test image', () => {
    const dir = createFixture({
      'docker-compose.test.yml': VALID_COMPOSE_TEST_YML.replace(VALID_GHCR_PG16_DIGEST, VALID_PG16_DIGEST),
    });
    expectViolation(lintRepository(dir), 'A-05', 'docker-compose.test.yml', /ghcr.io/);
  });

  const postgres = `listen_addresses = ''
unix_socket_directories = '/run/archon-pg'
unix_socket_group = 'archon-peer'
unix_socket_permissions = 0770
`;
  const hba = `local archon_lite archon_app peer map=archon_local
local archon_lite archon_migrator peer map=archon_local
local archon_lite archon_admin peer map=archon_local
local all all reject
`;
  const ident = `archon_local archon-lite archon_app
archon_local archon-migrator archon_migrator
archon_local archon-admin archon_admin
`;
  const deployment = {
    'deploy/postgres/postgresql.conf': postgres,
    'deploy/postgres/pg_hba.conf': hba,
    'deploy/postgres/pg_ident.conf': ident,
    'deploy/daemon.env': 'PGHOST=/run/archon-pg\nPGDATABASE=archon_lite',
  };

  it('accepts socket-only production configuration and exact login rules', () => {
    expect(lintRepository(createFixture(deployment))).toEqual([]);
  });

  it('matches PGHOST to the last socket directory with optional assignment separators', () => {
    const config = postgres.replace(/ = /g, ' ') + "unix_socket_directories '/run/final'\n";
    const files = { ...deployment, 'deploy/postgres/postgresql.conf': config };
    expectViolation(lintRepository(createFixture(files)), 'A-05', 'deploy/daemon.env', /socket/);
    expect(lintRepository(createFixture({ ...files, 'deploy/daemon.env': 'PGHOST=/run/final' }))).toEqual([]);
  });

  it.each([
    ['src/storage/pool.ts', `import { Pool } from 'pg'; new Pool();`],
    ['src/storage/pool.ts', `import { Pool } from 'pg'; new Pool({host: 'localhost'});`],
    ['src/storage/pool.ts', `import { Pool } from 'pg'; new Pool({host: config.host || '/tmp'});`],
    ['src/storage/pool.ts', `import { Client } from 'pg'; new Client({host: config.host, ssl: true});`],
    ['deploy/runtime.env', `PGDATABASE=archon_lite`],
    ['deploy/runtime.env', `PGHOST=/run/not-configured\nPGDATABASE=archon_lite`],
    ['deploy/runtime.env', `PGHOST=/run/archon-pg\nARCHON_APP_PASSWORD=bad`],
    ['deploy/runtime.env', `Environment="PGHOST=/run/archon-pg" "PGHOST=localhost"`],
    ['docker/workspace/Dockerfile', `FROM scratch\nENV OTHER=1 PGSSLMODE=require`],
    ['compose.yml', `services: {app: {environment: {PGHOST: localhost}}}`],
  ])('rejects production overrides and implicit endpoints in %s (%#)', (file, body) => {
    const dir = createFixture({ ...deployment, [file]: body });
    expectViolation(lintRepository(dir), 'A-05', file, /peer|socket/);
  });

  it.each([
    ['postgres/postgresql.conf', postgres.replace("''", "'localhost'")],
    ['postgres/postgresql.conf', postgres.replace('0770', '0777')],
    ['postgres/postgresql.conf', postgres.replace('archon-peer', '')],
    ['postgres/postgresql.conf', postgres + "listen_addresses='*'"],
    ['postgres/postgresql.conf', postgres + "listen_addresses '*'"],
    ['postgres/postgresql.conf', postgres + 'unix_socket_permissions 0777'],
    ['postgres/overrides.conf', "include 'other.conf'"],
    ['postgres/pg_hba.conf', 'local all all trust\n' + hba],
    ['postgres/pg_hba.conf', hba.replace('peer', 'scram-sha-256')],
    ['postgres/pg_hba.conf', hba.replace('archon_lite', 'all')],
    ['postgres/pg_hba.conf', hba + 'host all all all trust'],
    ['postgres/pg_ident.conf', ident.replace('archon_app', 'archon_admin')],
    ['postgres/pg_ident.conf', 'archon_local /.*/ archon_admin\n' + ident],
    ...['PGHOST=127.0.0.1', 'PGHOST=relative', 'PGHOST=', 'PGHOST=${PGHOST:-/tmp}',
      'PGUSER=archon_migrator', 'PGPASSWORD=x', 'PGSSLMODE=disable', 'PGSERVICEFILE=/etc/pg',
      'DATABASE_URL=postgres://host/db'].map((setting): [string, string] => ['daemon.env', setting]),
  ] as const)('rejects non-peer production config in %s: %s', (filename, content) => {
    const file = `deploy/${filename}`;
    const dir = createFixture({ ...deployment, [file]: content });
    expectViolation(lintRepository(dir), 'A-05', file, /socket|peer/i);
  });

  it('rejects Compose YAML anchors, aliases, merge keys, extends, and top-level include indirection under A-05', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'deploy/compose.prod.yml': `x-bad-ports: &bad_ports
  - "0.0.0.0:5432:5432"

include:
  - ./hidden-service.yml

services:
  postgres:
    image: ${VALID_GHCR_PG16_DIGEST}
    ports: *bad_ports
`,
      'docker-compose.test.yml': `services:
  postgres:
    extends:
      file: other.yml
      service: pg
    image: ${VALID_GHCR_PG16_DIGEST}
    ports:
      - "127.0.0.1:0:5432"
`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-05', 'deploy/compose.prod.yml', /anchor|alias|explicit/i);
    expect(
      violations.some(
        (v) => v.ruleId === 'A-05' && v.file === 'deploy/compose.prod.yml' && /include/i.test(v.message),
      ),
    ).toBe(true);
    expectViolation(violations, 'A-05', 'docker-compose.test.yml', /extends/i);
  });

  it('rejects symlinked deploy/toolbox/ parent directory, ignored-basename symlinks inside src/, and symlinked .sh scripts fail-closed', () => {
    const externalDir = createFixture({
      'tools.yaml': 'sources: {}',
      'bad-src.ts': `import { Pool } from 'pg';\nexport const p = Pool;\n`,
      'script.sh': '#!/bin/sh\necho bad\n',
    });
    const repoDir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'deploy/.keep': '',
      'src/toolbox/.keep': '',
    });
    fs.symlinkSync(externalDir, path.join(repoDir, 'deploy/toolbox'));
    fs.symlinkSync(
      path.join(externalDir, 'bad-src.ts'),
      path.join(repoDir, 'src/toolbox/index.ts'),
    );
    fs.symlinkSync(externalDir, path.join(repoDir, 'src/toolbox/dist'));
    fs.symlinkSync(
      path.join(externalDir, 'script.sh'),
      path.join(repoDir, 'run.sh'),
    );

    const violations = lintRepository(repoDir);
    expectViolation(violations, 'A-09', 'deploy/toolbox', /symlink/i);
    expectViolation(violations, 'A-01', 'src/toolbox/index.ts', /symlink/i);
    expectViolation(violations, 'A-01', 'src/toolbox/dist', /symlink/i);
    expectViolation(violations, 'A-02', 'run.sh', /\.sh|TypeScript/i);
  });

  it('rejects symlinked Compose, db/migrations SQL/dir, and Dockerfile artifacts outside deploy/ fail-closed', () => {
    const externalDir = createFixture({
      'compose.extra.yml': `services:\n  postgres:\n    image: pgvector/pgvector:pg16\n    ports:\n      - "5432:5432"\n`,
      '001_legacy.sql': 'CREATE TABLE projects (id TEXT PRIMARY KEY);\n',
      'Dockerfile': 'FROM debian:bookworm-slim\nENV POSTGRES_PASSWORD=hardcoded\n',
    });
    const repoDir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'db/.keep': '',
    });
    fs.symlinkSync(
      path.join(externalDir, 'compose.extra.yml'),
      path.join(repoDir, 'compose.local.yml'),
    );
    fs.symlinkSync(externalDir, path.join(repoDir, 'db/migrations'));
    fs.symlinkSync(
      path.join(externalDir, 'Dockerfile'),
      path.join(repoDir, 'Dockerfile.custom'),
    );

    const violations = lintRepository(repoDir);
    expectViolation(violations, 'A-05', 'compose.local.yml', /symlink/i);
    expectViolation(violations, 'A-05', 'db/migrations', /symlink/i);
    expectViolation(violations, 'A-05', 'Dockerfile.custom', /symlink/i);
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
    expectViolation(violations, 'A-05', 'docker-compose.test.yml', /ghcr\.io\/dunalduck0\/archon-lite\/pgvector:pg16@sha256:/);
    expectViolation(violations, 'A-05', 'deploy/compose.prod.yml', /ghcr\.io\/dunalduck0\/archon-lite\/pgvector:pg16@sha256:/);
  });

  it('permits the pinned GHCR mirror only in the test Compose file', () => {
    const dir = createFixture({
      ...peerTemplates,
      'docker-compose.test.yml': VALID_COMPOSE_TEST_YML,
      'src/storage/maintenance.ts': `export const PG_IMAGE = '${VALID_GHCR_PG16_DIGEST}';`,
    });
    const violations = lintRepository(dir);
    expectViolation(violations, 'A-05', 'src/storage/maintenance.ts', /test|native/);
    expect(violations).toHaveLength(1);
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
    tools: { availableTools: [] },
    systemMessage: { mode: 'replace', content: promptContent },
  });
  await client.resumeSession('sess-1', {
    tools: { availableTools: [] },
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
    tools: { availableTools: [] },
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

  it('requires explicit stdio even with an empty SDK client mode', () => {
    const file = 'src/orchestrator/sdk-client.ts';
    const dir = createFixture({ [file]: `new CopilotClient({ mode: 'empty', useStdio: false });` });
    expectViolation(lintRepository(dir), 'A-07', file, /stdio/i);
  });

  it('rejects create or resume omitting systemMessage, using mode: append, or referencing default coding-agent prompt', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/orchestrator/sdk-client.ts': `import { CopilotClient } from '@github/copilot-sdk';
export async function badPrompts(toolsList: string[]) {
  const client = new CopilotClient({ mode: 'empty', useStdio: true });
  await client.createSession({
    tools: { availableTools: [] },
  });
  await client.resumeSession('s1', {
    tools: { availableTools: [] },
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
    tools: { availableTools: [] },
    systemMessage: undefined,
  });
  await client.createSession({
    tools: { availableTools: [] },
    systemMessage,
  });
  await client.createSession({
    tools: { availableTools: [] },
    systemMessage: buildMsg(),
  });
  await client.resumeSession('s1', {
    tools: { availableTools: [] },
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

describe('A-09: direct SDK catalog and closed schemas', () => {
  const fields = {
    list_sessions: { actor: 'string', limit: 'integer' },
    get_session_events: { sessionId: 'string', afterSeq: 'integer' },
    hybrid_search: { query: 'string', corpus: 'string' },
    save_memory: { title: 'string', content: 'string' },
    update_memory: { memoryId: 'string', content: 'string' },
    archive_memory: { memoryId: 'string', reason: 'string' },
    publish_changes: {},
    read_file: { path: 'string' },
    apply_patch: { path: 'string', contentHash: 'string', patch: 'string' },
    run_command: { command: 'string' },
  };
  function tool(name: keyof typeof fields) {
    const properties = fields[name];
    const schema = Object.entries(properties).map(([field, type]) => `${field}: { type: '${type}' }`);
    const required = name === 'list_sessions' ? [] : Object.keys(properties);
    return `defineTool('${name}', {
      parameters: { type: 'object', properties: { ${schema.join(', ')} }, required: ${JSON.stringify(required)}, additionalProperties: false },
      handler: handlers.${name},
    })`;
  }
  const catalog = (names: (keyof typeof fields)[]) => `import { CopilotClient, defineTool } from '@github/copilot-sdk';
    const client = new CopilotClient({ mode: 'empty', useStdio: true });
    client.createSession({
      tools: [${names.map(tool).join(',\n')}],
      availableTools: ${JSON.stringify(names)},
      systemMessage: { mode: 'replace', content: prompt },
    });`;
  const sdk = catalog([
    'list_sessions', 'get_session_events', 'hybrid_search', 'save_memory', 'update_memory',
    'archive_memory', 'publish_changes', 'read_file', 'apply_patch', 'run_command',
  ]);
  const file = 'src/orchestrator/sdk-client.ts';
  it('accepts six typed tools alongside approved broker tools', () => {
    expect(lintRepository(createFixture({ [file]: sdk }))).toEqual([]);
  });

  it('accepts read-only reviewer tools without the six direct tools', () => {
    expect(lintRepository(createFixture({ [file]: catalog(['read_file']) }))).toEqual([]);
  });

  it('accepts omission of required for schemas with no mandatory properties', () => {
    expect(lintRepository(createFixture({ [file]: sdk.replaceAll('required: [], ', '') }))).toEqual([]);
  });

  it.each([
    catalog(['read_file']).replace('required: ["path"], ', ''),
    catalog(['read_file']).replace('required: ["path"]', 'required: []'),
    sdk.replace('required: ["path","contentHash","patch"]', 'required: ["path","patch"]'),
    sdk.replace('required: ["query","corpus"]', 'required: ["query"]'),
    sdk.replace('required: []', 'required: ["undeclared"]'),
    sdk.replace('required: []', 'required: ["actor","actor"]'),
    sdk.replace('required: []', 'required: [fieldName]'),
    sdk.replace('required: []', 'required: fromInput'),
    sdk.replace('required: []', 'required'),
    catalog(['read_file', 'list_sessions']),
    catalog(['apply_patch']),
    catalog(['publish_changes']),
    sdk.replaceAll('read_file', 'unknown_tool'),
    sdk.replace("contentHash: { type: 'string' }, ", ''),
    sdk.replaceAll('list_sessions', 'execute_sql'),
    sdk.replaceAll('get_session_events', 'database'),
    sdk.replaceAll('hybrid_search', 'search_memory_lexical'),
    sdk.replace('"save_memory"', '"shell"'),
    sdk.replace('"save_memory"', '"*"'),
    sdk.replace(/availableTools: \[.*\]/, 'availableTools: fromInput'),
    sdk.replace('systemMessage:', '...other, systemMessage:'),
    sdk.replace('additionalProperties: false', 'additionalProperties: true'),
    sdk.replace("actor: { type: 'string' }", 'actor: {}'),
    sdk.replace('actor: {', 'sql: {'),
    sdk.replace('actor: {', 'allowedRepoIds: {'),
    sdk.replace('actor: {', 'unrecognized: {'),
    sdk.replace('handler: handlers.list_sessions', 'handler: undefined'),
    sdk.replace('handler: handlers.hybrid_search', 'handler: handlers.search_sessions_lexical'),
    sdk.replace("actor: { type: 'string' }", "actor: { type: 'object' }"),
    sdk.replace('additionalProperties: false', 'additionalProperties: false, patternProperties: {}'),
    sdk.replace("query: { type: 'string' }, ", ''),
    sdk.replace(tool('list_sessions') + ',', ''),
    sdk.replace('parameters:', 'untyped:'),
    sdk.replace('tools: [', 'tools: [...unknown,'),
    sdk.replace('tools: [', 'mcpServers: {}, tools: ['),
  ])('rejects unsafe tools or allowlist drift (case %#)', source => {
    expectViolation(lintRepository(createFixture({ [file]: source })), 'A-09', file, /typed|allowlist/);
  });

  it.each([
    ['src/shared/ports/sql.ts', 'interface Store { executeSql(sql: string): Promise<void> }'],
    ['src/shared/ports/sql.ts', 'interface Store { query(sql: string): Promise<void> }'],
    ['src/storage/ports/sql.ts', 'interface Store { query(sql: string): Promise<void> }'],
    ['src/storage/ports/sql.ts', 'interface Store { execute(sql: string): Promise<void> }'],
    ['src/storage/ports/sql.ts', 'interface Store { executeSql(sql: string): Promise<void> }'],
    ['src/orchestrator/sdk-client.ts', `const tools = [defineTool('shell', {})]`],
    ['src/orchestrator/sdk-client.ts', `client.createSession(unverifiedOptions)`],
    ['src/orchestrator/catalog.ts', `const config = { availableTools: ['bash'] }`],
    ['src/orchestrator/bad.ts', `spawn('postgres-mcp')`],
    ['src/orchestrator/bad.ts', `db.query('SELECT 1')`],
    ['deploy/toolbox/tools.yaml', 'sources: {}'],
    ['deploy/mcp.json', '{"mcpServers":{"postgres":{}}}'],
    ['src/orchestrator/bad.ts', `defineTool('query_readonly_views', {})`],
  ])('rejects removed DB access in %s', (path, source) => {
    expectViolation(lintRepository(createFixture({ [path]: source })), 'A-09', path, /typed|private/);
  });
});

describe('A-12: App UI raw HTML guard & rootless/rootful systemd unit profile validator', () => {
  it('accepts clean src/app/ plus valid rootless and rootful systemd unit fixtures', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/app/index.ts': `export function renderSafe(el: HTMLElement, text: string) {
  el.textContent = text;
}
`,
      'deploy/systemd/rootless/archon-lite.service': VALID_ROOTLESS_SERVICE,
      'deploy/systemd/rootful/archon-lite.service': VALID_ROOTFUL_SERVICE,
      'deploy/systemd/maintenance/archon-lite-backup.service': BACKUP_SERVICE,
    });

    const violations = lintRepository(dir);
    expect(violations, violations.map(formatViolation).join('\n')).toEqual([]);
  });

  it.each([
    ['rootless', BACKUP_SERVICE],
    ['rootful', BACKUP_SERVICE],
    ['maintenance', BACKUP_SERVICE.replace('archon-admin', 'archon-lite')],
    ['maintenance', BACKUP_SERVICE + 'User=archon-lite'],
    ['maintenance', BACKUP_SERVICE.replace('[Unit]', '[Unit]\nRequires=docker.service')],
    ['maintenance', BACKUP_SERVICE + 'ExecStartPre=/usr/bin/docker info'],
    ['maintenance', BACKUP_SERVICE + 'Environment=PGPASSWORD=bad'],
  ])('rejects misplaced or privileged backup configuration (%s)', (profile, content) => {
    const file = `deploy/systemd/${profile}/archon-lite-backup.service`;
    expectViolation(lintRepository(createFixture({ [file]: content })), 'A-12', file, /archon-admin/);
  });

  it.each(['User=root', 'Group=postgres', 'DynamicUser=yes'])('rejects rootless identity changes: %s', directive => {
    const file = 'deploy/systemd/rootless/archon-lite.service';
    const unit = VALID_ROOTLESS_SERVICE.replace('[Install]', `${directive}\n[Install]`);
    expectViolation(lintRepository(createFixture({ [file]: unit })), 'A-12', file, /identity/);
  });

  it.each(['Environment=PGUSER=archon_migrator', 'User=archon-admin',
    'LoadCredential=db_app_password:/etc/creds', 'Environment=PGPASSWORD=bad',
  ])('rejects daemon maintenance or credentials: %s', directive => {
    for (const [profile, unit] of [['rootless', VALID_ROOTLESS_SERVICE], ['rootful', VALID_ROOTFUL_SERVICE]] as const) {
      const file = `deploy/systemd/${profile}/archon-lite.service`;
      const dir = createFixture({ [file]: unit.replace('[Install]', `${directive}\n[Install]`) });
      expectViolation(lintRepository(dir), 'A-12', file, /maintenance|peer/);
    }
  });

  it.each([
    ['el.innerHTML = html;', /textContent/],
    ['el.outerHTML = html;', /textContent/],
    [`el.insertAdjacentHTML('beforeend', html);`, /escaped text/],
    ['document.write(html);', /escaped text/],
    ['const props = { dangerouslySetInnerHTML: { __html: html } };', /escaped text/],
    ['const options = { html: true };', /html: false/],
    ['const options = { allowDangerousHtml: true };', /html: false/],
    ['const options = { sanitize: false };', /sanitization enabled.*src\/app/],
  ] as const)('rejects raw HTML in app: %s', (source, remedy) => {
    const file = 'src/app/render.ts';
    const violations = lintRepository(createFixture({ [file]: `\n${source}` }));
    const violation = expectViolation(violations, 'A-12', file, remedy);
    expect(violation.line).toBe(2);
    expect(violation.message).toContain('daemon-app');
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
