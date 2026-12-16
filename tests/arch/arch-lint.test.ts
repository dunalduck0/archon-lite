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

const VALID_TOOLBOX_TOOLS_YAML = `sources:
  pg_search_ro:
    kind: postgres
    host: \${TOOLBOX_PG_HOST}
    port: \${TOOLBOX_PG_PORT}
    database: \${TOOLBOX_PG_DATABASE}
    user: \${TOOLBOX_PG_SEARCH_RO_USER}
    password: \${TOOLBOX_PG_SEARCH_RO_PASSWORD}
    queryParams:
      sslmode: \${TOOLBOX_PG_SSLMODE}
      sslrootcert: \${TOOLBOX_PG_SSLROOTCERT}
  pg_memory_rw:
    kind: postgres
    host: \${TOOLBOX_PG_HOST}
    port: \${TOOLBOX_PG_PORT}
    database: \${TOOLBOX_PG_DATABASE}
    user: \${TOOLBOX_PG_MEMORY_RW_USER}
    password: \${TOOLBOX_PG_MEMORY_RW_PASSWORD}
    queryParams:
      sslmode: \${TOOLBOX_PG_SSLMODE}
      sslrootcert: \${TOOLBOX_PG_SSLROOTCERT}

tools:
  list_sessions:
    kind: postgres-sql
    source: pg_search_ro
    description: List authorized sessions with optional filters.
    parameters:
      - name: allowed_repo_ids
        type: array
        description: Authorized GitHub repository IDs
        items:
          name: repo_id
          type: integer
          description: Repository ID
      - name: actor
        type: string
        description: Optional GitHub login or display name filter
      - name: repo
        type: string
        description: Optional repository full_name filter
      - name: status
        type: string
        description: Optional session status filter
      - name: since
        type: string
        description: Optional lower timestamp bound
      - name: until
        type: string
        description: Optional upper timestamp bound
      - name: limit
        type: integer
        description: Maximum rows to return
    statement: |
      SELECT session_id, title, github_repo_id, repo_full_name, github_login, display_name, status, created_at, updated_at
      FROM v_sessions
      WHERE github_repo_id = ANY($1::bigint[])
        AND ($2::text IS NULL OR $2::text = '' OR lower(github_login) = lower($2::text) OR lower(display_name) = lower($2::text))
        AND ($3::text IS NULL OR $3::text = '' OR lower(repo_full_name) = lower($3::text))
        AND ($4::text IS NULL OR $4::text = '' OR status = $4::text)
        AND ($5::timestamptz IS NULL OR created_at >= $5::timestamptz)
        AND ($6::timestamptz IS NULL OR created_at <= $6::timestamptz)
      ORDER BY updated_at DESC
      LIMIT LEAST(GREATEST(COALESCE($7::int, 25), 1), 100)
  get_session_events:
    kind: postgres-sql
    source: pg_search_ro
    description: Read bounded redacted events for an authorized session.
    parameters:
      - name: allowed_repo_ids
        type: array
        description: Authorized GitHub repository IDs
        items:
          name: repo_id
          type: integer
          description: Repository ID
      - name: session_id
        type: string
        description: Target session UUID
      - name: after_seq
        type: integer
        description: Exclusive lower sequence bound
      - name: limit
        type: integer
        description: Maximum rows to return
    statement: |
      SELECT session_id, seq, event_type, actor_user_id, redacted_text, source_repo_ids, created_at
      FROM v_session_events
      WHERE github_repo_id = ANY($1::bigint[])
        AND source_repo_ids <@ $1::bigint[]
        AND session_id = $2::uuid
        AND seq > COALESCE($3::bigint, 0)
      ORDER BY seq ASC
      LIMIT LEAST(GREATEST(COALESCE($4::int, 50), 1), 100)
  search_sessions_lexical:
    kind: postgres-sql
    source: pg_search_ro
    description: Lexical search over authorized searchable messages.
    parameters:
      - name: allowed_repo_ids
        type: array
        description: Authorized GitHub repository IDs
        items:
          name: repo_id
          type: integer
          description: Repository ID
      - name: query
        type: string
        description: Search query text
      - name: actor
        type: string
        description: Optional actor filter
      - name: repo
        type: string
        description: Optional repository full_name filter
      - name: status
        type: string
        description: Optional session status filter
      - name: since
        type: string
        description: Optional lower timestamp bound
      - name: until
        type: string
        description: Optional upper timestamp bound
      - name: limit
        type: integer
        description: Maximum rows to return
    statement: |
      SELECT id, session_id, github_repo_id, repo_full_name, github_login, display_name, status, content, source_repo_ids, created_at
      FROM v_searchable_messages
      WHERE github_repo_id = ANY($1::bigint[])
        AND source_repo_ids <@ $1::bigint[]
        AND ($3::text IS NULL OR $3::text = '' OR lower(github_login) = lower($3::text) OR lower(display_name) = lower($3::text))
        AND ($4::text IS NULL OR $4::text = '' OR lower(repo_full_name) = lower($4::text))
        AND ($5::text IS NULL OR $5::text = '' OR status = $5::text)
        AND ($6::timestamptz IS NULL OR created_at >= $6::timestamptz)
        AND ($7::timestamptz IS NULL OR created_at <= $7::timestamptz)
        AND (search_tsv @@ websearch_to_tsquery('english', $2::text) OR strpos(lower(content), lower($2::text)) > 0)
      ORDER BY ts_rank_cd(search_tsv, websearch_to_tsquery('english', $2::text)) DESC, created_at DESC
      LIMIT LEAST(GREATEST(COALESCE($8::int, 25), 1), 100)
  search_memory_lexical:
    kind: postgres-sql
    source: pg_search_ro
    description: Lexical search over approved memories in authorized repos.
    parameters:
      - name: allowed_repo_ids
        type: array
        description: Authorized GitHub repository IDs
        items:
          name: repo_id
          type: integer
          description: Repository ID
      - name: query
        type: string
        description: Search query text
      - name: repo
        type: string
        description: Optional repository full_name filter
      - name: since
        type: string
        description: Optional lower timestamp bound
      - name: until
        type: string
        description: Optional upper timestamp bound
      - name: limit
        type: integer
        description: Maximum rows to return
    statement: |
      SELECT memory_id, github_repo_id, title, content, revision, updated_at
      FROM v_memories
      WHERE cardinality($1::bigint[]) > 0
        AND (github_repo_id IS NULL OR github_repo_id = ANY($1::bigint[]))
        AND ($3::text IS NULL OR $3::text = '' OR lower(repo_full_name) = lower($3::text))
        AND ($4::timestamptz IS NULL OR updated_at >= $4::timestamptz)
        AND ($5::timestamptz IS NULL OR updated_at <= $5::timestamptz)
        AND (search_tsv @@ websearch_to_tsquery('english', $2::text) OR strpos(lower(title), lower($2::text)) > 0 OR strpos(lower(content), lower($2::text)) > 0)
      ORDER BY ts_rank_cd(search_tsv, websearch_to_tsquery('english', $2::text)) DESC, updated_at DESC
      LIMIT LEAST(GREATEST(COALESCE($6::int, 25), 1), 100)
  query_readonly_views:
    kind: postgres-execute-sql
    source: pg_search_ro
    description: Execute AST-validated read-only SELECT queries against the 6 safe views.
  save_memory:
    kind: postgres-sql
    source: pg_memory_rw
    description: Save a candidate memory via generation-fenced DB function.
    parameters:
      - name: actor_user_id
        type: integer
        description: Acting GitHub user ID
      - name: github_repo_id
        type: integer
        description: Target repository ID
      - name: session_id
        type: string
        description: Session UUID
      - name: expected_generation
        type: integer
        description: Expected generation lease
      - name: instance_epoch
        type: integer
        description: Expected instance epoch
      - name: title
        type: string
        description: Memory title
      - name: content
        type: string
        description: Memory content
    statement: |
      SELECT * FROM public.save_candidate_memory($1::bigint, $2::bigint, $3::uuid, $4::bigint, $5::bigint, $6::text, $7::text)
  update_memory:
    kind: postgres-sql
    source: pg_memory_rw
    description: Edit a candidate memory via generation-fenced DB function.
    parameters:
      - name: actor_user_id
        type: integer
        description: Acting GitHub user ID
      - name: session_id
        type: string
        description: Session UUID
      - name: expected_generation
        type: integer
        description: Expected generation lease
      - name: instance_epoch
        type: integer
        description: Expected instance epoch
      - name: allowed_repo_ids
        type: array
        description: Authorized GitHub repository IDs
        items:
          name: repo_id
          type: integer
          description: Repository ID
      - name: memory_id
        type: string
        description: Target memory UUID
      - name: title
        type: string
        description: Updated title
      - name: content
        type: string
        description: Updated content
      - name: reason
        type: string
        description: Revision reason
    statement: |
      SELECT * FROM public.edit_candidate_memory($1::bigint, $2::uuid, $3::bigint, $4::bigint, $5::bigint[], $6::uuid, $7::text, $8::text, $9::text)
  archive_memory:
    kind: postgres-sql
    source: pg_memory_rw
    description: Archive a candidate memory via generation-fenced DB function.
    parameters:
      - name: actor_user_id
        type: integer
        description: Acting GitHub user ID
      - name: session_id
        type: string
        description: Session UUID
      - name: expected_generation
        type: integer
        description: Expected generation lease
      - name: instance_epoch
        type: integer
        description: Expected instance epoch
      - name: allowed_repo_ids
        type: array
        description: Authorized GitHub repository IDs
        items:
          name: repo_id
          type: integer
          description: Repository ID
      - name: memory_id
        type: string
        description: Target memory UUID
      - name: reason
        type: string
        description: Archive reason
    statement: |
      SELECT * FROM public.archive_memory($1::bigint, $2::uuid, $3::bigint, $4::bigint, $5::bigint[], $6::uuid, $7::text)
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
export type ToolboxMcpPort = { start(): void };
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
      'src/toolbox/index.ts': `import type { ToolboxMcpPort } from '../shared/index.js';
export function createToolbox(p: ToolboxMcpPort) { void p; }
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
import { createToolbox } from '../toolbox/index.js';
import { createWeb } from '../web/index.js';
export function boot() {
  const cfg = loadConfig(process.env);
  void cfg; void createRepositories; void createAuth; void createSandbox;
  void createSearch; void createOrchestrator; void createPrClock; void createToolbox; void createWeb;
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

  it('rejects toolbox-mcp importing search-memory or storage-core and rejects removed src/mcp/ directory as unknown component', () => {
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
    expectViolation(violations, 'A-01', 'src/toolbox/index.ts', /shared-kernel|src\/shared\/index\.ts/i);
    expectViolation(violations, 'A-01', 'src/mcp/x.ts', /10 designated component|unknown/i);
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

  it('rejects pg imports outside src/storage/ (including src/toolbox/)', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/search/index.ts': `import { Pool } from 'pg';\nexport const p = Pool;\n`,
      'src/toolbox/index.ts': `import { Client } from 'pg';\nexport const c = Client;\n`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-05', 'src/search/index.ts', /storage-core/i);
    expectViolation(violations, 'A-05', 'src/toolbox/index.ts', /storage-core/i);
    expectViolation(violations, 'A-09', 'src/toolbox/index.ts', /shared-kernel|toolbox/i);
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

  it('accepts ${ARCHON_PG_BIND_IP:?}: on deploy/compose.prod.yml while rejecting wildcard/unprefixed ports and non-127.0.0.1 test compose ports', () => {
    const okProdDir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'deploy/compose.prod.yml': `services:
  postgres:
    image: ${VALID_GHCR_PG16_DIGEST}
    environment:
      POSTGRES_PASSWORD: \${ARCHON_ADMIN_PASSWORD:?required}
    ports:
      - "\${ARCHON_PG_BIND_IP:?ARCHON_PG_BIND_IP required}:5432:5432"
`,
    });
    expect(lintRepository(okProdDir)).toEqual([]);

    const badDir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'docker-compose.test.yml': `services:
  postgres:
    image: ${VALID_PG16_DIGEST}
    ports:
      - "\${ARCHON_PG_BIND_IP:?}:5432:5432"
`,
      'deploy/compose.prod.yml': `services:
  postgres:
    image: ${VALID_PG16_DIGEST}
    ports:
      - "0.0.0.0:5432:5432"
      - "5432:5432"
      - "\${ARCHON_PG_BIND_IP:-0.0.0.0}:5432:5432"
`,
    });

    const violations = lintRepository(badDir);
    expectViolation(violations, 'A-05', 'docker-compose.test.yml', /127\.0\.0\.1:/);
    expect(
      violations.filter((v) => v.ruleId === 'A-05' && v.file === 'deploy/compose.prod.yml').length,
    ).toBeGreaterThanOrEqual(3);
    expectViolation(violations, 'A-05', 'deploy/compose.prod.yml', /ARCHON_PG_BIND_IP|127\.0\.0\.1:/);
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
      'tools.yaml': VALID_TOOLBOX_TOOLS_YAML.replace(
        'password: ${TOOLBOX_PG_MEMORY_RW_PASSWORD}',
        'password: leaked-via-dir-symlink',
      ),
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

describe('A-09: toolbox-mcp isolation & strict deploy/toolbox/tools.yaml policy', () => {
  it('accepts src/toolbox/ importing only src/shared/index.ts and a valid deploy/toolbox/tools.yaml with query_readonly_views on pg_search_ro', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/shared/index.ts': 'export type ToolboxMcpPort = { start(): Promise<void> };\n',
      'src/toolbox/index.ts': `import type { ToolboxMcpPort } from '../shared/index.js';
export function wire(port: ToolboxMcpPort) { void port; }
`,
      'deploy/toolbox/tools.yaml': VALID_TOOLBOX_TOOLS_YAML,
    });

    const violations = lintRepository(dir);
    expect(violations, violations.map(formatViolation).join('\n')).toEqual([]);
  });

  it('rejects postgres-execute-sql bound to pg_memory_rw in deploy/toolbox/tools.yaml', () => {
    const badYaml = VALID_TOOLBOX_TOOLS_YAML.replace(
      `  query_readonly_views:
    kind: postgres-execute-sql
    source: pg_search_ro`,
      `  query_readonly_views:
    kind: postgres-execute-sql
    source: pg_memory_rw`,
    );
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'deploy/toolbox/tools.yaml': badYaml,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-09', 'deploy/toolbox/tools.yaml', /pg_search_ro|postgres-execute-sql/i);
  });

  it('rejects templateParameters, unknown tool kinds, and unknown tool keys in deploy/toolbox/tools.yaml', () => {
    const withTemplate = VALID_TOOLBOX_TOOLS_YAML.replace(
      `  list_sessions:
    kind: postgres-sql
    source: pg_search_ro
    description: List authorized sessions with optional filters.`,
      `  list_sessions:
    kind: postgres-sql
    source: pg_search_ro
    description: List authorized sessions with optional filters.
    templateParameters:
      - name: table_name
        type: string
        description: Unsafe template param`,
    );
    expectViolation(
      lintRepository(createFixture({ 'package.json': VALID_PACKAGE_JSON, 'deploy/toolbox/tools.yaml': withTemplate })),
      'A-09',
      'deploy/toolbox/tools.yaml',
      /templateParameters/i,
    );

    const withUnknownKind = VALID_TOOLBOX_TOOLS_YAML.replace(
      `  list_sessions:
    kind: postgres-sql`,
      `  list_sessions:
    kind: http-request`,
    );
    expectViolation(
      lintRepository(createFixture({ 'package.json': VALID_PACKAGE_JSON, 'deploy/toolbox/tools.yaml': withUnknownKind })),
      'A-09',
      'deploy/toolbox/tools.yaml',
      /postgres-sql/i,
    );

    const withUnknownKey = VALID_TOOLBOX_TOOLS_YAML.replace(
      `  list_sessions:
    kind: postgres-sql
    source: pg_search_ro`,
      `  list_sessions:
    kind: postgres-sql
    source: pg_search_ro
    authRequired: []`,
    );
    expectViolation(
      lintRepository(createFixture({ 'package.json': VALID_PACKAGE_JSON, 'deploy/toolbox/tools.yaml': withUnknownKey })),
      'A-09',
      'deploy/toolbox/tools.yaml',
      /allowed keys/i,
    );
  });

  it('rejects plaintext DB passwords and privileged roles in deploy/toolbox/tools.yaml (A-05)', () => {
    const badYaml = VALID_TOOLBOX_TOOLS_YAML.replace(
      'user: ${TOOLBOX_PG_SEARCH_RO_USER}',
      'user: archon_admin',
    ).replace(
      'password: ${TOOLBOX_PG_MEMORY_RW_PASSWORD}',
      'password: plaintext-secret-pw',
    );
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'deploy/toolbox/tools.yaml': badYaml,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-05', 'deploy/toolbox/tools.yaml', /plaintext|privileged|TOOLBOX_PG_/i);
    expect(
      violations.filter((v) => v.ruleId === 'A-05' && v.file === 'deploy/toolbox/tools.yaml').length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('rejects arbitrary write SQL on pg_memory_rw, missing/comment-bypassed/non-enforced allowed_repo_ids, and any SQL deviation from approved canonical templates on pg_search_ro', () => {
    const badWriteYaml = VALID_TOOLBOX_TOOLS_YAML.replace(
      'SELECT * FROM public.save_candidate_memory($1::bigint, $2::bigint, $3::uuid, $4::bigint, $5::bigint, $6::text, $7::text)',
      'INSERT INTO memories (title, content) VALUES ($6, $7)',
    );
    expectViolation(
      lintRepository(createFixture({ 'package.json': VALID_PACKAGE_JSON, 'deploy/toolbox/tools.yaml': badWriteYaml })),
      'A-09',
      'deploy/toolbox/tools.yaml',
      /APPROVED_TOOLBOX_SQL_TEMPLATES\.save_memory/i,
    );

    // Comment-bypassed $1 on pg_search_ro
    const commentBypassYaml = VALID_TOOLBOX_TOOLS_YAML.replace(
      'WHERE github_repo_id = ANY($1::bigint[])',
      'WHERE TRUE -- $1',
    );
    expectViolation(
      lintRepository(createFixture({ 'package.json': VALID_PACKAGE_JSON, 'deploy/toolbox/tools.yaml': commentBypassYaml })),
      'A-09',
      'deploy/toolbox/tools.yaml',
      /APPROVED_TOOLBOX_SQL_TEMPLATES|comment/i,
    );

    // Non-enforcing OR TRUE bypass on pg_search_ro
    const orTrueBypassYaml = VALID_TOOLBOX_TOOLS_YAML.replace(
      'WHERE github_repo_id = ANY($1::bigint[])',
      'WHERE github_repo_id = ANY($1::bigint[]) OR TRUE',
    );
    expectViolation(
      lintRepository(createFixture({ 'package.json': VALID_PACKAGE_JSON, 'deploy/toolbox/tools.yaml': orTrueBypassYaml })),
      'A-09',
      'deploy/toolbox/tools.yaml',
      /APPROVED_TOOLBOX_SQL_TEMPLATES\.list_sessions/i,
    );

    // set_config / pg_sleep / query_to_xml on pg_search_ro
    const forbiddenFnYaml = VALID_TOOLBOX_TOOLS_YAML.replace(
      'SELECT session_id, title, github_repo_id, repo_full_name, github_login, display_name, status, created_at, updated_at',
      "SELECT set_config('statement_timeout','0',false), session_id",
    );
    expectViolation(
      lintRepository(createFixture({ 'package.json': VALID_PACKAGE_JSON, 'deploy/toolbox/tools.yaml': forbiddenFnYaml })),
      'A-09',
      'deploy/toolbox/tools.yaml',
      /APPROVED_TOOLBOX_SQL_TEMPLATES\.list_sessions/i,
    );

    const listSessionsCanonicalBlock = `      SELECT session_id, title, github_repo_id, repo_full_name, github_login, display_name, status, created_at, updated_at
      FROM v_sessions
      WHERE github_repo_id = ANY($1::bigint[])
        AND ($2::text IS NULL OR $2::text = '' OR lower(github_login) = lower($2::text) OR lower(display_name) = lower($2::text))
        AND ($3::text IS NULL OR $3::text = '' OR lower(repo_full_name) = lower($3::text))
        AND ($4::text IS NULL OR $4::text = '' OR status = $4::text)
        AND ($5::timestamptz IS NULL OR created_at >= $5::timestamptz)
        AND ($6::timestamptz IS NULL OR created_at <= $6::timestamptz)
      ORDER BY updated_at DESC
      LIMIT LEAST(GREATEST(COALESCE($7::int, 25), 1), 100)`;

    // Dollar-quoting / escape-string bypasses, comma-join / self-join bypasses,
    // double-quoted identifier / BETWEEN / CASE / array-bracket bypasses, query_to_xml nested SQL, and NULL/unbounded LIMIT
    for (const bypassSql of [
      "SELECT session_id FROM v_sessions WHERE github_repo_id = ANY($1::bigint[]) AND title = $$'$$ OR TRUE OR title = $$'$$ LIMIT LEAST($7::int, 100)",
      "SELECT session_id FROM v_sessions WHERE github_repo_id = ANY($1::bigint[]) AND title = E'\\'' OR TRUE OR title = '' LIMIT LEAST($7::int, 100)",
      'SELECT m.content FROM v_sessions v, v_memories m WHERE v.github_repo_id = ANY($1::bigint[]) LIMIT LEAST($7::int, 100)',
      'SELECT o.* FROM v_sessions v JOIN v_sessions o ON TRUE WHERE v.github_repo_id = ANY($1::bigint[]) LIMIT LEAST($7::int, 100)',
      'SELECT title, $1::bigint[] AS "FROM v_sessions WHERE github_repo_id = ANY($1::bigint[]) LIMIT " FROM v_sessions LIMIT LEAST($7::int, 100)',
      'SELECT session_id FROM v_sessions WHERE FALSE BETWEEN FALSE AND (github_repo_id = ANY($1::bigint[])) LIMIT LEAST($7::int, 100)',
      'SELECT session_id FROM v_sessions WHERE CASE WHEN FALSE AND github_repo_id = ANY($1::bigint[]) THEN FALSE ELSE TRUE END LIMIT LEAST($7::int, 100)',
      'SELECT session_id FROM v_sessions WHERE (ARRAY[FALSE AND github_repo_id = ANY($1::bigint[])])[1] IS NOT TRUE LIMIT LEAST($7::int, 100)',
      "SELECT query_to_xml('SELECT * FROM v_sessions', true, true, '')::text AS title FROM v_sessions WHERE github_repo_id = ANY($1::bigint[]) LIMIT LEAST($7::int, 100)",
      'SELECT session_id FROM v_sessions WHERE github_repo_id = ANY($1::bigint[]) LIMIT NULLIF($7::int, $7::int)',
    ]) {
      const bypassYaml = VALID_TOOLBOX_TOOLS_YAML.replace(
        listSessionsCanonicalBlock,
        `      ${bypassSql}`,
      );
      expect(bypassYaml).not.toBe(VALID_TOOLBOX_TOOLS_YAML);
      expectViolation(
        lintRepository(createFixture({ 'package.json': VALID_PACKAGE_JSON, 'deploy/toolbox/tools.yaml': bypassYaml })),
        'A-09',
        'deploy/toolbox/tools.yaml',
        /APPROVED_TOOLBOX_SQL_TEMPLATES\.list_sessions/i,
      );
    }

    // Bare nullable-repo search_memory_lexical without outer nonempty-scope conjunct MUST fail closed
    const bareNullableMemoryYaml = VALID_TOOLBOX_TOOLS_YAML.replace(
      `      WHERE cardinality($1::bigint[]) > 0
        AND (github_repo_id IS NULL OR github_repo_id = ANY($1::bigint[]))`,
      `      WHERE (github_repo_id IS NULL OR github_repo_id = ANY($1::bigint[]))`,
    );
    expect(bareNullableMemoryYaml).not.toBe(VALID_TOOLBOX_TOOLS_YAML);
    expectViolation(
      lintRepository(createFixture({ 'package.json': VALID_PACKAGE_JSON, 'deploy/toolbox/tools.yaml': bareNullableMemoryYaml })),
      'A-09',
      'deploy/toolbox/tools.yaml',
      /APPROVED_TOOLBOX_SQL_TEMPLATES\.search_memory_lexical/i,
    );
  });

  it('rejects symlinked deploy/toolbox/tools.yaml (A-09)', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'deploy/toolbox/real-tools.yaml': VALID_TOOLBOX_TOOLS_YAML,
    });
    fs.symlinkSync(
      path.join(dir, 'deploy/toolbox/real-tools.yaml'),
      path.join(dir, 'deploy/toolbox/tools.yaml'),
    );

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-09', 'deploy/toolbox/tools.yaml', /symlink/i);
  });

  it('rejects src/toolbox/ importing src/search/, src/storage/, or pg with A-09 and A-01/A-05 diagnostics', () => {
    const dir = createFixture({
      'package.json': VALID_PACKAGE_JSON,
      'src/search/index.ts': 'export const s = 1;\n',
      'src/storage/index.ts': 'export const st = 1;\n',
      'src/toolbox/index.ts': `import { s } from '../search/index.js';
import { st } from '../storage/index.js';
import { Pool } from 'pg';
export const bad = [s, st, Pool];
`,
    });

    const violations = lintRepository(dir);
    expectViolation(violations, 'A-09', 'src/toolbox/index.ts', /shared-kernel|toolbox/i);
    expectViolation(violations, 'A-01', 'src/toolbox/index.ts', /shared-kernel/i);
    expectViolation(violations, 'A-05', 'src/toolbox/index.ts', /storage-core/i);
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
