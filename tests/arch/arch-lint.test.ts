import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ALLOWED_EDGES,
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
# System-managed daemon, user Docker with linger enabled.
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=archon-lite
RuntimeDirectory=archon-lite
RuntimeDirectoryMode=0700
StateDirectory=archon-lite
StateDirectoryMode=0700
EnvironmentFile=/etc/archon-lite/postgres.env
Environment=DOCKER_HOST=unix:///run/user/1001/docker.sock
ExecStartPre=/usr/bin/timeout 10 /usr/bin/docker info
ExecStart=/usr/bin/node /opt/archon-lite/dist/app/index.js daemon
UMask=0077
ProtectSystem=strict
ReadWritePaths=/var/lib/archon-lite /run/archon-lite
NoNewPrivileges=yes
KillMode=control-group
Restart=on-failure
LoadCredential=master_key:/etc/archon-lite/creds/master_key

[Install]
WantedBy=multi-user.target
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

describe('A-01: component policy, barrel imports & process.env isolation', () => {
  it('exercises every cross-component import from the single policy', () => {
    const count = Object.values(ALLOWED_EDGES).reduce((n, targets) => n + targets.size, 0);
    expect(count).toBe(33);
    const valid: Record<string, string> = {};
    const forbidden: Record<string, string> = {};
    for (const [caller, allowed] of Object.entries(ALLOWED_EDGES)) {
      for (const target of Object.keys(ALLOWED_EDGES)) {
        if (caller === target) continue;
        const fixtures = allowed.has(target) ? valid : forbidden;
        fixtures[`src/${caller}/${target}.ts`] = `import '../${target}/index.js';`;
      }
    }
    valid['src/app/index.ts'] = `import { loadConfig } from '../shared/index.js'; loadConfig(process.env);`;
    expect(lintRepository(createFixture(valid))).toEqual([]);
    const violations = lintRepository(createFixture(forbidden));
    const matrix = new RegExp(`${count}-edge`);
    for (const file of Object.keys(forbidden)) expectViolation(violations, 'A-01', file, matrix);
  });

  const design = 'docs/design-docs/design.md';
  const original = fs.readFileSync(design, 'utf8');
  it.each([
    ['diagram', 'http-web-api --> session', ''],
    ['diagram', 'http-web-api --> session', '$&\n  http-web-api --> memory'],
    ['diagram', 'http-web-api --> session', '$&\n  $&'],
    ['diagram', 'session["session"]', 'session["memory"]'],
    ['diagram', 'session["session"]', '$&\n    $&'],
    ['diagram', 'subgraph L3', 'subgraph L2'],
    ['diagram', 'session["session"]', ''],
    ['table', '`src/session/index.ts`', '`src/web/index.ts`'],
    ['table', '`src/session/index.ts` | `agent-orchestrator`,', '`src/session/index.ts` |'],
    ['table', '`src/session/index.ts` |', '$& `memory`,'],
    ['table', '`src/session/index.ts` |', '$& `daemon-app`,'],
    ['table', '`C-11` | `session`', '`C-11` | `memory`'],
    ['table', '| `C-11`', '| `C-12`'],
    ['table', '### Runtime ports', '| `C-11` | `session` | `src/session/index.ts` | None |\n### Runtime ports'],
  ])('rejects independent %s drift (%#)', (mirror, before, after) => {
    const bad = original.replace(before, after);
    expectViolation(lintRepository(createFixture({ [design]: bad })), 'A-01', design, new RegExp(mirror));
  });

  it('enforces isolation even if both mirrors and the permission count were updated', () => {
    const denied = {
      'src/web/memory.ts': `import '../memory/index.js'`,
      'src/web/sandbox.ts': `import '../sandbox/index.js'`,
      'src/session/auth.ts': `import '../auth/index.js'`,
      'src/memory/session.ts': `import '../session/index.js'`,
      'src/web/escape.ts': `import '../../scripts/secret.js'`,
      'src/web/dynamic.ts': 'import(target)',
      'src/web/alias.ts': `import 'src/memory/index.js'`,
      'src/web/alternate.ts': `import '../session/index.mts'`,
      'src/session/unknown.ts': `import '../unknown/index.js'`,
    };
    const violations = lintRepository(createFixture(denied));
    for (const file of Object.keys(denied)) expectViolation(violations, 'A-01', file, /barrel|matrix/);
  });

  it.each([
    ['web', 'AuthWebPort'], ['session', 'SessionStorePort'], ['sandbox', 'BrokerStorePort'],
    ['memory', 'MemoryStorePort'], ['search', 'SearchStorePort'], ['pr-clock', 'PrClockStorePort'],
  ])('restricts injected port ownership to %s and the wiring/provider boundaries', (owner, port) => {
    const source = `import type { ${port} as Port } from '../shared/index.js';`;
    expect(lintRepository(createFixture({ [`src/${owner}/index.ts`]: source }))).toEqual([]);
    const file = 'src/orchestrator/ports.ts';
    expectViolation(lintRepository(createFixture({ [file]: source })), 'A-01', file, /port/i);
  });

  it('rejects SDK in Session, direct session storage in orchestration and removed paths', () => {
    const violations = lintRepository(createFixture({
      'src/session/client.ts': `import '@github/copilot-sdk';`,
      'src/orchestrator/store.ts': `import type { SessionStorePort } from '../shared/index.js';`,
      'src/app/old.ts': `import '../toolbox/index.js';`,
    }));
    for (const file of ['session/client', 'orchestrator/store', 'app/old']) {
      expectViolation(violations, 'A-01', file, /matrix|session/i);
    }
    expectViolation(violations, 'A-07', 'session/client', /sdk-client/);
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
    expectViolation(violations, 'A-01', 'src/web/index.ts', /AuthWebPort/i);
    expect(
      violations.filter((v) => v.ruleId === 'A-01' && v.file === 'src/web/index.ts').length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('directs L3 storage bypasses to their service boundaries', () => {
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
    expectViolation(violations, 'A-01', 'src/search/index.ts', /SearchStorePort/);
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
    for (const caller of ['search', 'sandbox', 'orchestrator', 'web']) {
      expectViolation(violations, 'A-01', `src/${caller}/index.ts`, /same-layer/i);
    }
  });

  it('rejects removed toolbox and MCP directories as unknown components', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/search/index.ts': 'export const s = 1;\n',
      'src/storage/index.ts': 'export const st = 1;\n',
      'src/toolbox/index.ts': `import { s } from '../search/index.js';
import { st } from '../storage/index.js';
export const m = [s, st];
`,
      'src/mcp/x.ts': 'export const removed = true;\n',
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-01', 'src/toolbox/index.ts', /11 designated component|unknown/i);
    expectViolation(violations, 'A-01', 'src/mcp/x.ts', /11 designated component|unknown/i);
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
    expectViolation(violations.filter(v => /cycle/i.test(v.message)), 'A-01', 'src/storage/index.ts', /acyclic/i);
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
      'src/auth/namespace.ts': `import * as kernel from '../shared/index.js'; kernel.loadConfig({});`,
    }));
    for (const file of ['app/reload', 'app/settings', 'auth/settings', 'auth/namespace']) {
      expectViolation(violations, 'A-01', file, /loadConfig/);
    }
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
  it('requires the SDK capability-probe version', () => {
    const file = 'package.json';
    expectViolation(lintRepository(createFixture({ [file]: VALID_PACKAGE_JSON.replace('1.0.34', '^1.0.34') })),
      'A-02', file, /pin/i);
  });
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
      'src/web/index.ts': `export const routes = ['/api/sessions', '/api/sessions/events'];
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

describe('A-04/A-12: production proxy and CLI separation', () => {
  const proxy = 'deploy/proxy/Caddyfile';
  const config = 'deploy/daemon.env';
  const env = 'ALLOWED_GITHUB_USER_IDS=42,17\nHTTP_PORT=3000\nCLI_DEV_PORT=3001';
  const upstream = 'reverse_proxy 127.0.0.1:{$HTTP_PORT}';
  it('accepts numeric users and Host-preserving production loopback', () => {
    expect(lintRepository(createFixture({ [config]: env, [proxy]: upstream }))).toEqual([]);
  });
  it.each([
    [config, env.replace('17', 'name')], [config, env.replace('3001', '3000')],
    [config, 'AUTH_MODE=cli\nALLOWED_GITHUB_USER_IDS=12'],
    [proxy, upstream.replace('HTTP_PORT', 'CLI_DEV_PORT')],
    [proxy, upstream.replace('{$HTTP_PORT}', '3001')],
    [proxy, upstream + ' {\n header_up Host other\n}'],
    [proxy, upstream + ' {\n header_up X-User {http.request.header.Tailscale-User-Login}\n}'],
    [proxy, upstream + ' {\n header_up X-User {header.X-Forwarded-User}\n}'],
  ])('rejects unsafe settings in %s (%#)', (file, text) => {
    expectViolation(lintRepository(createFixture({ [file]: text })), 'A-04', file, /HTTP_PORT/);
  });
  it('rejects a non-loopback production target', () => {
    expectViolation(lintRepository(createFixture({ [proxy]: upstream.replace('127.0.0.1', '0.0.0.0') })),
      'A-12', proxy, /loopback/);
  });
});

describe('A-05: Private pg in storage-core, no plaintext DB passwords, 127.0.0.1 compose ports & immutable PG16 digest pin', () => {
  it.each([['migrate', 'archon-migrator'], ['migrate --bootstrap', 'archon-admin']])(
    'restricts %s to its offline peer', (command, peer) => {
      const file = 'deploy/postgres/commands.conf';
      const argv = `sudo -u ${peer} node dist/app/index.js ${command}`;
      expect(lintRepository(createFixture({ ...peerTemplates, [file]: argv }))).toEqual([]);
      expectViolation(lintRepository(createFixture({ ...peerTemplates, [file]: argv.replace(peer, 'archon-lite') })),
        'A-05', file, /peer/);
    });
  it.each(['install -d -o archon-lite -m 0750', 'install -d -m 0777', 'install -d -m 1777',
    'chmod 2770', 'chmod o+w', 'chmod a+rwx', 'chmod -R 777', 'chmod -v o+w',
    'install -dm 0777'])('rejects writable socket directory: %s', command => {
    const file = 'deploy/postgres/provision.conf';
    expectViolation(lintRepository(createFixture({ ...peerTemplates, [file]: `${command} /run/archon-pg` })),
      'A-05', file, /socket/);
  });
  it('permits a setgid socket directory without group or other write access', () => {
    expect(lintRepository(createFixture({ ...peerTemplates,
      'deploy/postgres/provision.conf': 'install -d -o postgres -m 2750 /run/archon-pg',
    }))).toEqual([]);
  });
  it('requires a single literal socket setting in the protected file', () => {
    const file = 'deploy/postgres.env';
    const host = 'PGHOST=/run/archon-pg\n';
    expect(lintRepository(createFixture({ [file]: host }))).toEqual([]);
    for (const extra of [host, 'PGDATABASE=archon_lite\n']) {
      expectViolation(lintRepository(createFixture({ [file]: host + extra })), 'A-05', file, /socket/);
    }
  });
  it('accepts private pg inside src/storage/, typed repo exports, 127.0.0.1 ports, and @sha256 PG16 pin', () => {
    const dir = createFixture({
      ...peerTemplates,
      'package.json': VALID_PACKAGE_JSON,
      'docker-compose.test.yml': VALID_COMPOSE_TEST_YML,
      'src/storage/pool.ts': `import { Pool } from 'pg';
export function createPrivatePool() { return new Pool({ host: config.host, user: config.user }); }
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

  it('rejects pg imports outside storage, including orchestrator tools', () => {
    const violations = lintRepository(createFixture({
      'src/search/index.ts': `import { Pool } from 'pg';`,
      'src/orchestrator/tools.ts': `import { Client } from 'pg';`,
    }));
    expectViolation(violations, 'A-05', 'src/search/index.ts', /storage-core/i);
    expectViolation(violations, 'A-05', 'src/orchestrator/tools.ts', /storage-core/i);
    expectViolation(violations, 'A-09', 'src/orchestrator/tools.ts', /typed|private/i);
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
  const broker = 'src/sandbox/runtime.ts';
  const operator = 'docker/workspace/prepare.ts';
  const prepare = `execFile('npm', ['ci','--ignore-scripts','--no-audit','--no-fund'])`;
  const run = `['run', '--read-only', '--network=none', '--mount', 'type=bind,src=/sealed,dst=/deps,readonly', image]`;
  it('separates operator preparation, linked worktree administration and offline views', () => {
    expect(lintRepository(createFixture({
      [operator]: prepare,
      [broker]: `import {execFile as runProcess} from 'node:child_process';
        import * as child from 'child_process';
        runProcess('git', ['--git-dir', mirror, 'worktree', 'add', '-b', ref, tree, head]);
        const args = ${run}; child.execFile('docker', args);
        /pattern/.exec(text); runtime.exec(checkId);`,
    }))).toEqual([]);
  });
  it.each([
    [operator, prepare.replace("'--ignore-scripts',", '')],
    [operator, prepare.replace("'--no-fund'", "'--no-fund', ...args")],
    [broker, prepare], [broker, `spawn('npm', ['install'])`],
    [broker, `spawn('git', ['clone', repo, tree])`],
    [broker, `execFile('git', argv)`],
    [broker, `execFile('git', ['-C', tree, subcommand])`],
    [broker, `execFile('docker', input.argv)`],
    [broker, `const args = ${run}; args.push(...input); execFile('docker', args)`],
    [broker, `execFile('docker', ['exec', box, command])`],
    [broker, `execFile('docker', ['exec', '-u', 'root', box, command])`],
    [broker, `import * as proc from 'node:child_process'; proc.exec(command)`],
    [broker, `import { exec as run } from 'child_process'; run(command)`],
    [broker, `require('node:child_process').exec(command)`],
    [broker, `export { exec as run } from 'node:child_process'`],
    [broker, `process.getBuiltinModule('child_process').exec(command)`],
    [broker, `createRequire(import.meta.url)('node:child_process').exec(command)`],
    [broker, `import cp from 'node:child_process'; promisify(cp.exec)`],
    [broker, `import {fork} from 'node:child_process'; fork(script)`],
    ['src/orchestrator/run.ts', `execFile('git', ['status'])`],
    ['src/orchestrator/run.ts', `prepareDependencies(repo)`],
    ['src/orchestrator/run.ts', `import '../../docker/workspace/prepare.js'`],
    [broker, `exec(command)`], [broker, `execFile(input.program, input.argv)`],
    [broker, `spawn('docker', ['exec', box, 'npm', 'install'])`],
    [broker, `spawn('docker', ['network', 'connect', net, box])`],
    [broker, `spawn('docker', ['exec', box, 'sh', '-c', command])`],
    [broker, `spawn('docker', ['exec', box, ...argv])`],
    [broker, `execFile('docker', ['run', '--read-only', '--network=none', '--mount', 'type=bind,src=/tools,dst=/toolchain,readonly=false', image])`],
    [broker, `execFile('git', ['worktree', 'add', '/workspace', head])`],
    [broker, `const command = 'git clone origin target'`],
    [broker, `const bind = \`\${mirror}/.git:/git:ro\``],
    [broker, `const bind = \`\${cache}:/deps:rw\``],
    [broker, `const opts = ['--mount', 'type=bind,src=/sealed,dst=/deps']`],
    [broker, `const args = ${run.replace('readonly', 'rw')}`],
    [broker, `const args = ${run.replace('/sealed', '/tree/.git')}`],
    [broker, `const args = ${run.replace('/sealed', '/run/postgresql')}`],
    [broker, `const args = ${run.replace("'--read-only',", '')}`],
    [broker, `const args = ${run.replace("'--network=none',", '')}`],
    [broker, `const args = ${run.replace('=none', '=bridge')}`],
    [broker, `const args = ${run.replace('image]', "'--net','bridge',image]")}`],
    [broker, `const args = ${run.replace('image]', "'--read-only=false',image]")}`],
    [broker, `const args = ['-v','cache:/workspace/node_modules:rw']`],
    [broker, `const host = {NetworkMode:'bridge', ReadonlyRootfs:false}`],
  ])('rejects unsafe execution or mounts in %s (%#)', (file, text) => {
    expectViolation(lintRepository(createFixture({ [file]: text })), 'A-06', file, /broker|offline|network=none|read-only/);
  });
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
  it('rejects persisted resume even with explicit tools and a replacement prompt', () => {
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
    expectViolation(violations, 'A-07', 'sdk-client.ts', /resume/i);
  });

  it('accepts fresh creation for an isolated reviewer', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/orchestrator/sdk-client.ts': `import { CopilotClient } from '@github/copilot-sdk';
export async function createReviewSession(promptContent: string) {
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

  it('allows callbacks closing over an immutable generation fence', () => {
    const file = 'src/orchestrator/sdk-client.ts';
    const source = `const fence = Object.freeze({lease, actor, scope});
      session.on(event => receive(fence, event)); session.setTools(bindTools(fence));`;
    expect(lintRepository(createFixture({ [file]: source }))).toEqual([]);
  });
  it.each([
    `session.on(event => receive(currentLease, event))`,
    `session.setTools(bindTools(currentLease))`,
    `session.setTools(tools)`,
    `const fence = Object.freeze({lease, actor, scope}); session.on(event => receive(fence, currentLease))`,
    `const fence = Object.freeze({lease, actor, scope}); session.setTools(build(fence, currentLease))`,
    `function runUserTurn() { return client.createSession({availableTools: [], systemMessage:{mode:'replace',content:prompt}}) }`,
    `const followUp = () => client.createSession({availableTools: [], systemMessage:{mode:'replace',content:prompt}})`,
  ])('rejects unfenced continuity (%#)', source => {
    const file = 'src/orchestrator/sdk-client.ts';
    expectViolation(lintRepository(createFixture({ [file]: source })), 'A-07', file, /generation|live/);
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

describe('A-08: publication evidence and dispatch ownership', () => {
  const review = 'src/orchestrator/review.ts';
  const broker = 'src/sandbox/publish.ts';
  const evidence = `type ReviewerRole = 'code-reviewer' | 'security-reviewer';
    interface ReviewerResult { verdict: Verdict; findings: Finding[] }
    interface TrustedReviewRun { manifestDigest: string; role: ReviewerRole; runId: string;
      promptVersion: string; promptHash: string; actualModel: string; completedAt: string; coverage: Coverage }
    const publicationRoles = ['code-reviewer', 'security-reviewer'] as const;
    export function submitPublishApproval(manifest: Manifest, humanActor: HumanActor, expectedFeatureSha: string|null) {}`;
  const dispatch = `async function executeConditionalPublish(lease: GenerationLease, call: BrokerToolCall) {
    await store.assertGenerationAndRecordDispatch(lease, call);
    await github.createComment(call);
  }`;
  it('accepts separate reviewer output, trusted evidence, human approval and fenced writes', () => {
    expect(lintRepository(createFixture({
      [review]: `${evidence}\nfetch(url); fetch(url, {method: 'HEAD'}); fetch(url, {headers});`,
      [broker]: dispatch,
    }))).toEqual([]);
  });
  it.each([
    [review, evidence.replace(" | 'security-reviewer'", '')],
    [review, evidence.replace(", 'security-reviewer'", '')],
    [review, evidence.replace('verdict:', 'actualModel: string; verdict:')],
    [review, evidence.replace('findings:', 'role: ReviewerRole; findings:')],
    [review, evidence.replace('runId: string;', '')],
    [review, evidence.replace('actualModel: string', 'actualModel?: string')],
    [review, evidence.replace('humanActor: HumanActor', 'actor: AgentActor')],
    [review, 'await github.createComment(input)'],
    [review, `await github.requestJson({method:'POST', path, token, body})`],
    ['src/search/provider.ts', `await github.createComment(input)`],
    [review, `fetch(url, {method: 'PATCH'})`],
    [review, `const options = {method: 'POST'}; fetch(url, options)`],
    [review, `fetch(url, {method: 'GET', ...options})`],
    [broker, dispatch.replace('await store.assertGenerationAndRecordDispatch(lease, call);', '')],
    [broker, dispatch.replace('await store.', 'store.')],
    [broker, dispatch.replace('await github.createComment(call);', '$& await github.createComment(call);')],
    [broker, dispatch.replace('await github.createComment(call);', 'await Promise.all([github.createComment(call), github.createComment(call)])')],
    ['src/shared/ports/broker-store-port.ts', 'interface BrokerStorePort { recordOperation(): Promise<void> }'],
    ['src/sandbox/index.ts', 'export { replayOperation } from "./publish.js"'],
    ['src/orchestrator/sdk-client.ts', `defineTool('approve_publication', {})`],
  ])('rejects unsafe publication boundaries in %s (%#)', (file, text) => {
    expectViolation(lintRepository(createFixture({ [file]: text })), 'A-08', file, /review|broker|human/i);
  });
});

describe('A-09: direct SDK catalog and closed schemas', () => {
  const fields = {
    list_sessions: { actor: 'string', limit: 'integer' },
    get_session_events: { sessionId: 'string', afterSeq: 'integer' },
    hybrid_search: { query: 'string', corpus: 'string' },
    save_memory: { title: 'string', content: 'string' },
    request_memory_change: { action: 'string', selection: 'string' },
    publish_changes: {},
    read_file: { path: 'string' },
    apply_patch: { path: 'string', contentHash: 'string', patch: 'string' },
    run_check: { checkId: 'string' },
  };
  function tool(name: keyof typeof fields) {
    const properties = fields[name];
    const schema = Object.entries(properties).map(([field, type]) => `${field}: { type: '${type}' }`);
    const required = name === 'list_sessions' ? [] : name === 'request_memory_change' ? ['action'] : Object.keys(properties);
    return `defineTool('${name}', {
      parameters: { type: 'object', properties: { ${schema.join(', ')} }, required: ${JSON.stringify(required)}, additionalProperties: false },
      handler: handlers.${name},
    })`;
  }
  const catalog = (names: (keyof typeof fields)[], role = 'Interactive') => `import { CopilotClient, defineTool } from '@github/copilot-sdk';
    function create${role}Session() {
    const client = new CopilotClient({ mode: 'empty', useStdio: true });
    client.createSession({
      tools: [${names.map(tool).join(',\n')}],
      availableTools: ${JSON.stringify(names)},
      systemMessage: { mode: 'replace', content: prompt },
    }); }`;
  const local = ['read_file', 'apply_patch', 'run_check', 'get_session_events'] as const;
  const full = ['list_sessions', 'hybrid_search', 'publish_changes', ...local] as const;
  const sdk = catalog([...full, 'request_memory_change']);
  const extraction = catalog(['save_memory'], 'Extraction');
  const file = 'src/orchestrator/sdk-client.ts';
  it.each([sdk, catalog([...local], 'Local'), catalog([...full], 'Unattended'), extraction])(
    'accepts the exact role-specific catalog (%#)', source => {
      expect(lintRepository(createFixture({ [file]: source }))).toEqual([]);
  });

  it('accepts read-only reviewer tools', () => {
    expect(lintRepository(createFixture({ [file]: catalog(['read_file'], 'Review') }))).toEqual([]);
  });

  it('accepts omission of required for schemas with no mandatory properties', () => {
    expect(lintRepository(createFixture({ [file]: sdk.replaceAll('required: [], ', '') }))).toEqual([]);
  });

  it.each([
    catalog(['read_file'], 'Review').replace('required: ["path"], ', ''),
    catalog(['read_file'], 'Review').replace('required: ["path"]', 'required: []'),
    catalog([...local, 'list_sessions'], 'Local'),
    catalog([...full], 'Interactive'),
    catalog([...full, 'request_memory_change'], 'Unattended'),
    catalog([...full, 'save_memory']),
    catalog(['save_memory', 'read_file'], 'Extraction'),
    catalog([...local], 'Review'),
    catalog(['save_memory'], 'Unattended'),
    extraction.replace('title: {', "actorUserId: {type:'string'}, title: {"),
    sdk.replace('action: {', "lease: {type:'string'}, action: {"),
    sdk.replaceAll('request_memory_change', 'update_memory'),
    sdk.replaceAll('request_memory_change', 'archive_memory'),
    sdk.replaceAll('run_check', 'run_command'),
    sdk.replace('checkId: {', 'command: {'),
    sdk.replace('handler: handlers.run_check', 'handler: (input: any) => send(input)'),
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
    sdk.replace('"request_memory_change"', '"shell"'),
    sdk.replace('"request_memory_change"', '"*"'),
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

  it('names the approved broker tool when arbitrary exec is registered', () => {
    const source = sdk.replaceAll('run_check', 'run_command');
    expectViolation(lintRepository(createFixture({ [file]: source })), 'A-06', file, /run_check/);
  });

  it.each([
    ['src/shared/ports/sql.ts', 'interface Store { executeSql(sql: string): Promise<void> }'],
    ['src/shared/ports/sql.ts', 'interface Store { query(sql: string): Promise<void> }'],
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

describe('A-09–A-11: Memory, search and clock surfaces', () => {
  const memory = 'src/shared/ports/memory-store-port.ts';
  const clock = 'src/shared/ports/pr-clock-store-port.ts';
  const search = 'src/shared/ports/search-store-port.ts';
  const change = `type MemoryChange = {action:'add'; content:string} |
    {action:'update'|'delete'; expected:{memoryId:string;revision:number;revisionDigest:string}}`;
  const poll = `interface PrClockStorePort {
    commitPoll(input: PollCommit): Promise<void>;
    scheduleWakeTimer(input: Wake): Promise<Delivery>;
    claimDueDeliveries(now: string, limit: number): Promise<Delivery[]>;
  }`;
  it('accepts CAS, scoped dual corpus, active eligibility, volatile signals and atomic scheduling', () => {
    expect(lintRepository(createFixture({
      [memory]: change, [clock]: poll,
      'src/shared/ports/session-store-port.ts': `interface SessionStorePort { admitAutonomousTurnWithBudget(input: Admission): Promise<Lease> }`,
      'src/web/search.ts': `unifiedSearch(query, scope, actor, {corpus:'sessions'})`,
      'src/search/worker.ts': `interface EmbeddingProvider { embed(input: Input): Promise<Vector> }
        const cooldown = new Map(); unifiedSearch(query, scope, actor, {corpus:'all'})`,
      'src/pr-clock/poll.ts': `await github.get(url, {ifNoneMatch: validator})`,
      'db/migrations/search.sql': `CREATE TABLE memories (embedding vector(1024)); SELECT * FROM memories WHERE status='active'`,
    }))).toEqual([]);
  });
  it.each([
    ['A-09', memory, change.replace('expected:', 'expected?:')],
    ['A-09', memory, change.replace(';revisionDigest:string', '')],
    ['A-09', 'src/web/route.ts', `post('/api/memories', change)`],
    ['A-09', 'src/web/route.ts', `post('/api/sessions/extract-memory', run)`],
    ['A-09', 'src/web/route.ts', `post('/api/memory-approval', run)`],
    ['A-09', 'src/web/route.ts', `post('/api/extraction', run)`],
    ['A-09', 'src/web/route.ts', `get('/api/memory-review-queue', list)`],
    ['A-09', 'src/web/ui.ts', `const tabs=['Memory approval queue']`],
    ['A-09', 'src/orchestrator/extraction.ts', `session.appendSessionEvent(transcript)`],
    ['A-10', 'src/web/search.ts', `unifiedSearch(q, scope, actor, {corpus:'all'})`],
    ['A-10', 'src/web/search.ts', `unifiedSearch(q, scope, actor, {corpus:'memories'})`],
    ['A-10', 'src/web/search.ts', `unifiedSearch(q, scope, actor, {corpus: request.corpus})`],
    ['A-10', 'src/web/search.ts', `const options = {corpus:'all'}`],
    ['A-10', 'src/search/provider.ts', `interface EmbeddingProvider { embed(input: any): Promise<Vector> }`],
    ['A-10', 'src/memory/index.ts', `import '../search/index.js'`],
    ['A-10', 'src/orchestrator/sdk-client.ts', `store.searchMemoriesLexical(filter)`],
    ['A-10', 'src/storage/search.ts', `const q = "SELECT * FROM memories WHERE status='candidate'"`],
    ['A-10', 'src/storage/search.ts', `const q = "SELECT * FROM public.memories WHERE status IN ('active', 'candidate')"`],
    ['A-10', search, 'interface SearchStorePort { setEmbeddingCooldown(user: Id): Promise<void> }'],
    ['A-10', 'db/migrations/vector.sql', 'CREATE TABLE items (v vector(1536))'],
    ['A-10', 'src/search/provider.ts', 'const request = {dimensions: 1536}'],
    ['A-11', clock, poll.replace('PollCommit', 'any')],
    ['A-11', clock, poll.replace('commitPoll', 'debitAutonomyBudget')],
    ['A-11', 'src/storage/clock.ts', 'const claim = `UPDATE sessions SET autonomy_budget = autonomy_budget - 1`'],
    ['A-11', 'src/pr-clock/poll.ts', `github.post(url, {ifNoneMatch: validator})`],
    ['A-11', 'src/auth/check.ts', `github.get(url, {ifNoneMatch: validator})`],
    ['A-11', 'src/auth/check.ts', `github.requestJson({method:'GET', path, token, etag})`],
    ['A-11', 'src/pr-clock/poll.ts', `github.requestJson({method:'POST', path, token, etag})`],
  ] as const)('%s rejects an unsafe surface in %s (%#)', (rule, file, text) => {
    expectViolation(lintRepository(createFixture({ [file]: text })), rule, file, /Memory|search|clock|poll|admission|validator/i);
  });

  it.each([
    ['T-08', 'A-11', clock, 'getHttpCacheEntry'],
    ['T-08', 'A-11', clock, 'putHttpCacheEntry'],
    ['T-08', 'A-11', 'src/storage/index.ts', 'clockFor'],
    ['T-08', 'A-10', 'src/storage/credentials.ts', 'embedding_quarantined_at'],
    ['T-09', 'A-09', memory, 'approveMemory'],
    ['T-09', 'A-09', memory, 'saveCandidate'],
    ['T-09', 'A-09', 'src/storage/index.ts', 'CandidateTransactions'],
    ['T-09', 'A-09', 'src/shared/ports/session-store-port.ts', 'taintTurn'],
    ['T-09', 'A-10', search, 'includeCandidates'],
    ['T-10', 'A-11', clock, 'recordPrObservation'],
    ['T-10', 'A-11', clock, 'enqueueDelivery'],
    ['T-11', 'A-11', clock, 'claimDueWakeTimers'],
  ] as const)('%s activates %s retirement of %s: %s', (owner, rule, file, symbol) => {
    const dir = createFixture({ [file]: `interface Legacy { ${symbol}(): Promise<void> }` });
    expectViolation(lintRepository(dir, [owner]), rule, file, /remove|retire/i);
  });

  it('accepts replacement ports and preserves immutable historical SQL with all retirements active', () => {
    const dir = createFixture({
      [clock]: poll, [memory]: change,
      'src/pr-clock/poll.ts': `github.requestJson({method:'GET', path, token, etag})`,
      'db/migrations/baseline.sql': 'CREATE TABLE github_http_cache(id int); CREATE TABLE pr_observations(id int);',
    });
    expect(lintRepository(dir, ['T-08', 'T-09', 'T-10', 'T-11'])).toEqual([]);
  });

  it.each([
    ['T-08', 'github_http_cache'], ['T-10', 'pr_observations'], ['T-11', 'wake_timers'],
  ] as const)('%s rejects retired live SQL for %s', (owner, table) => {
    const file = 'src/storage/clock.ts';
    const dir = createFixture({ [file]: `const sql = 'SELECT * FROM public.${table}'` });
    expectViolation(lintRepository(dir, [owner]), 'A-11', file, /retired/);
  });
});

describe('A-12: Web UI raw HTML guard & rootless system unit', () => {
  it('accepts safe web output and a non-root system unit using user Docker', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/web/index.ts': `export function renderSafe(text: string): string {
  return text.replace(/</g, '&lt;');
}
`,
      'deploy/systemd/rootless/archon-lite.service': VALID_ROOTLESS_SERVICE,
    });

    const violations = lintRepository(dir);
    expect(violations, violations.map(formatViolation).join('\n')).toEqual([]);
  });

  it.each([
    ['maintenance', BACKUP_SERVICE],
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

  it.each([
    ['rootful', VALID_ROOTFUL_SERVICE],
    ['rootless', VALID_ROOTLESS_SERVICE.replace('User=archon-lite', '')],
    ['rootless', VALID_ROOTLESS_SERVICE.replace('StateDirectoryMode=0700', 'StateDirectoryMode=0755')],
    ['rootless', VALID_ROOTLESS_SERVICE.replace('/run/user/1001', '/var/run')],
    ['rootless', VALID_ROOTLESS_SERVICE.replace('/run/archon-lite', '/var/lib')],
    ['rootless', VALID_ROOTLESS_SERVICE.replace('/run/archon-lite', '/etc/archon-lite/controls')],
    ['rootless', VALID_ROOTLESS_SERVICE.replace('EnvironmentFile=/etc/archon-lite/postgres.env', '')],
  ])('rejects unsupported deployment %s (%#)', (profile, text) => {
    const file = `deploy/systemd/${profile}/archon-lite.service`;
    expectViolation(lintRepository(createFixture({ [file]: text })), 'A-12', file, /rootless|archon-lite|0700|Docker/);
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

  it('diagnoses both missing daemon identity and unsupported rootful Docker', () => {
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
