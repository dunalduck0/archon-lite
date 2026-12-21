import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import {
  AllowlistDeniedError,
  ApprovalRequiredError,
  ArchonError,
  AutonomyBudgetExhaustedError,
  BudgetExhaustedError,
  BundleValidationError,
  CliAuthForbiddenError,
  ConfigError,
  EgressBlockedError,
  EmbeddingProviderError,
  EmbeddingValidationError,
  GenerationStaleError,
  GitHubApiClient,
  GitHubRateLimitError,
  KeyProviderError,
  LinuxSecretKeyProvider,
  PublishConflictError,
  RecoveryModeBlockedError,
  RedactedEditConflictError,
  RepoAccessDeniedError,
  ReviewIncompleteError,
  SandboxPolicyError,
  UnauthorizedError,
  ValidationError,
  buildMinimalChildEnv,
  exportKeyEscrow,
  importKeyEscrow,
  loadConfig,
  parseEmbeddingState,
  parseGenerationLease,
  parseGithubRepoId,
  parseGithubUserId,
  parsePatchEditRequest,
  parsePrReadinessState,
  parseReviewInputManifest,
  parseReviewerAttestation,
  parseSemanticStatus,
  parseSessionId,
  redactSensitive,
  type AuthWebPort,
  type PostgresConfig,
} from '../../../src/shared/index.js';
import {
  postgresForCommand,
  type openStorage,
  type AppendSessionEventInput,
  type BrokerStorePort,
  type CreateMemoryInput,
  type DatabaseCommand,
  type EditMemoryInput,
  type MemoryRecord,
  type MemoryWriteAuthorization,
  type PendingEmbeddingRow,
  type PrClockStorePort,
  type RecoveryModeState,
  type SearchStorePort,
  type MemoryStorePort,
  type SearchQueryFilter,
  type SessionEventRecord,
  type SessionStorePort,
  type VectorQueryFilter,
} from '../../../src/storage/index.js';

const VALID_DIGEST_A = 'a'.repeat(64);
const VALID_DIGEST_B = 'b'.repeat(64);
const VALID_DEFAULT_IMAGE = `ghcr.io/archon-lite/workspace@sha256:${VALID_DIGEST_A}`;
const VALID_RUST_IMAGE = `ghcr.io/archon-lite/workspace-rust@sha256:${VALID_DIGEST_B}`;

function makeValidProdEnv(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    NODE_ENV: 'production',
    HTTP_BIND_HOST: '127.0.0.1',
    HTTP_PORT: '3000',
    PUBLIC_ORIGINS: 'https://archon.example.ts.net',
    TRUST_PROXY: 'loopback',
    RUNTIME_DIRECTORY: '/run/archon-lite',
    CREDENTIALS_DIRECTORY: '/run/credentials/archon-lite.service',
    AUTH_MODE: 'oauth',
    GITHUB_APP_CLIENT_ID: 'Iv1.1234567890abcdef',
    ALLOWED_GITHUB_USER_IDS: '1001,1002',
    DEFAULT_WORKSPACE_IMAGE: VALID_DEFAULT_IMAGE,
    WORKSPACE_IMAGE_ALLOWLIST: `${VALID_DEFAULT_IMAGE},${VALID_RUST_IMAGE}`,
    REPO_WORKSPACE_IMAGES: JSON.stringify({ '424242': VALID_RUST_IMAGE }),
    EMBEDDING_PROVIDER: 'copilot',
    EMBEDDING_PROFILE: 'copilot:metis-1024-I16-Binary:1024',
    PGHOST: '/run/archon-pg',
    PGDATABASE: 'archon_lite',
    ...overrides,
  };
}

const tempDirs: string[] = [];

function createTempDir(prefix = 'archon-m02-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('C-01 / A-04 / A-12: loadConfig(env)', () => {
  it('projects SDK base environment from the single config read without daemon credentials', () => {
    const env = makeValidProdEnv({ PATH: '/usr/bin', GITHUB_TOKEN: 'private', DOCKER_HOST: 'private' });
    const config = loadConfig(env);
    expect(config.sdkCliEnv).toEqual({ PATH: '/usr/bin', NODE_ENV: 'production' });
    expect(buildMinimalChildEnv(config.sdkCliEnv, { COPILOT_HOME: '/home/cli' }, { profile: 'sdk_cli' }))
      .toEqual({ PATH: '/usr/bin', NODE_ENV: 'production', COPILOT_HOME: '/home/cli' });
  });

  it('accepts a valid production config with loopback bind, PUBLIC_ORIGINS, allowlist <= 10, digest-pinned images, and single embedding_profile', () => {
    const cfg = loadConfig(makeValidProdEnv());
    expect(cfg.http.bindHost).toBe('127.0.0.1');
    expect(cfg.http.port).toBe(3000);
    expect(cfg.http.bindSocket).toBeUndefined();
    expect(cfg.http.publicOrigins).toEqual(['https://archon.example.ts.net']);
    expect(cfg.http.trustProxy).toEqual(['loopback']);
    expect(cfg.runtimeDirectory).toBe('/run/archon-lite');
    expect(cfg.credentialsDirectory).toBe('/run/credentials/archon-lite.service');
    expect(cfg.auth.mode).toBe('oauth');
    expect(cfg.auth.allowedGithubUserIds).toEqual([1001, 1002]);
    expect(cfg.workspaceImages.defaultImage).toBe(VALID_DEFAULT_IMAGE);
    expect(cfg.workspaceImages.allowlist).toContain(VALID_RUST_IMAGE);
    expect(cfg.workspaceImages.perRepoById[424242]).toBe(VALID_RUST_IMAGE);
    expect(cfg.embedding.provider).toBe('copilot');
    expect(cfg.embedding.activeProfile).toBe('copilot:metis-1024-I16-Binary:1024');
    expect(cfg.embedding.dimensions).toBe(1024);
    expect(cfg.postgres).toEqual({
      host: '/run/archon-pg', database: 'archon_lite', port: 5432,
      osUser: 'archon-lite', user: 'archon_app',
    });
    expect(cfg).not.toHaveProperty('toolbox');
  });

  it.each([undefined, '', 'localhost', '127.0.0.1', '::1', 'relative', '/', '/tmp/../pg',
    '/run//pg', '/tmp/pg,localhost', '/tmp/pg:5432', '/run/pg\0', 'postgres://user@host/db',
  ])('requires an explicit normalized PGHOST socket directory, not %s', PGHOST => {
    expect(() => loadConfig(makeValidProdEnv({ PGHOST }))).toThrow(ConfigError);
  });

  it.each(['PGUSER', 'PGPASSWORD', 'PGPASSFILE', 'PGSERVICE', 'PGSERVICEFILE', 'PGOPTIONS',
    'PGSSLMODE', 'PGSSLROOTCERT', 'PGSSLCERT', 'PGHOSTADDR', 'PGPORT', 'DATABASE_URL',
    'POSTGRES_URL', 'ARCHON_ADMIN_PASSWORD', 'ARCHON_PG_BIND_IP', 'ARCHON_DB_PASSWORD',
  ])('rejects %s overrides without echoing values', key => {
    const load = () => loadConfig(makeValidProdEnv({ [key]: 'archon_admin' }));
    expect(load).toThrow(ConfigError);
    expect(load).not.toThrow(/archon_admin/);
  });

  it('rejects missing or unmapped databases and all runtime maintenance identities', () => {
    for (const PGDATABASE of [undefined, '', 'postgres', 'archon_lite host=other']) {
      expect(() => loadConfig(makeValidProdEnv({ PGDATABASE }))).toThrow(ConfigError);
    }
    expect(() => loadConfig(makeValidProdEnv({ PGUSER: 'archon_migrator' }))).toThrow(ConfigError);
  });

  it('accepts an optional Caddy/Nginx proxy-to-daemon Unix domain socket HTTP bind', () => {
    const cfg = loadConfig(
      makeValidProdEnv({
        HTTP_BIND_HOST: undefined,
        HTTP_BIND_SOCKET: '/run/archon-lite/http.sock',
        TRUST_PROXY: 'unix',
      }),
    );
    expect(cfg.http.bindSocket).toBe('/run/archon-lite/http.sock');
    expect(cfg.http.bindHost).toBeUndefined();
  });

  it.each([
    ['daemon', 'archon-lite', 'archon_app'],
    ['migrate', 'archon-migrator', 'archon_migrator'],
    ['bootstrap', 'archon-admin', 'archon_admin'],
    ['backup', 'archon-admin', 'archon_admin'],
    ['restore', 'archon-admin', 'archon_admin'],
  ] as const)('pins the OS and SQL peer for %s', (command, osUser, user) => {
    const config = loadConfig(makeValidProdEnv());
    expect(postgresForCommand(config.postgres, command)).toEqual({
      host: config.postgres.host, database: 'archon_lite', port: 5432, osUser, user,
    });
    expect(config.postgres.user).toBe('archon_app');
  });

  it('accepts valid CIDR entries in TRUST_PROXY', () => {
    const cfg = loadConfig(
      makeValidProdEnv({
        TRUST_PROXY: '127.0.0.1/32,100.64.0.0/10,::1/128',
      }),
    );
    expect(cfg.http.trustProxy).toEqual(['127.0.0.1/32', '100.64.0.0/10', '::1/128']);
  });

  it('accepts AUTH_MODE=cli strictly on 127.0.0.1 with dedicated CLI_DEV_PORT distinct from HTTP_PORT', () => {
    const cfg = loadConfig(
      makeValidProdEnv({
        NODE_ENV: 'development',
        AUTH_MODE: 'cli',
        HTTP_BIND_HOST: '127.0.0.1',
        HTTP_PORT: '3000',
        CLI_DEV_PORT: '3100',
        PUBLIC_ORIGINS: 'http://127.0.0.1:3100',
        RUNTIME_DIRECTORY: undefined,
        ARCHON_DEV_RUNTIME_DIR: '/tmp/archon-dev-runtime',
      }),
    );
    expect(cfg.auth.mode).toBe('cli');
    expect(cfg.auth.cliDevPort).toBe(3100);
    expect(cfg.runtimeDirectory).toBe('/tmp/archon-dev-runtime');
  });

  it('accepts optional plain-fetch OpenAI-compatible/Azure OpenAI fallback embedding override with dimensions=1024', () => {
    const cfg = loadConfig(
      makeValidProdEnv({
        EMBEDDING_PROVIDER: 'openai_compatible',
        EMBEDDING_PROFILE: 'openai_compatible:text-embedding-3-large:1024',
        EMBEDDING_FALLBACK_URL: 'https://embeddings.example.com/v1/embeddings',
        EMBEDDING_FALLBACK_MODEL: 'text-embedding-3-large',
        EMBEDDING_DIMENSIONS: '1024',
      }),
    );
    expect(cfg.embedding.provider).toBe('openai_compatible');
    expect(cfg.embedding.dimensions).toBe(1024);
    expect(cfg.embedding.fallback?.url).toBe('https://embeddings.example.com/v1/embeddings');
    expect(cfg.embedding.fallback?.model).toBe('text-embedding-3-large');
  });

  it('rejects non-loopback HTTP bind addresses (0.0.0.0, LAN IP, hostname) with ConfigError', () => {
    for (const badHost of ['0.0.0.0', '192.168.1.10', '::', 'archon.local']) {
      expect(() =>
        loadConfig(makeValidProdEnv({ HTTP_BIND_HOST: badHost })),
      ).toThrow(ConfigError);
    }
  });

  it('rejects non-HTTPS production PUBLIC_ORIGINS and malformed origins', () => {
    for (const badOrigin of [
      'http://archon.example.ts.net',
      'https://archon.example.ts.net/path',
      'https://archon.example.ts.net?foo=bar',
      'not-a-url',
      '',
    ]) {
      expect(() =>
        loadConfig(makeValidProdEnv({ PUBLIC_ORIGINS: badOrigin })),
      ).toThrow(ConfigError);
    }
  });

  it('rejects missing RUNTIME_DIRECTORY in production instead of hard-coding /run/archon-lite', () => {
    expect(() =>
      loadConfig(
        makeValidProdEnv({
          RUNTIME_DIRECTORY: undefined,
          ARCHON_DEV_RUNTIME_DIR: '/tmp/dev-only',
        }),
      ),
    ).toThrow(ConfigError);
  });

  it('rejects >10 allowlist entries, empty allowlist, or non-numeric GitHub user IDs', () => {
    const elevenIds = Array.from({ length: 11 }, (_, i) => String(1000 + i)).join(',');
    expect(() =>
      loadConfig(makeValidProdEnv({ ALLOWED_GITHUB_USER_IDS: elevenIds })),
    ).toThrow(ConfigError);
    expect(() =>
      loadConfig(makeValidProdEnv({ ALLOWED_GITHUB_USER_IDS: '' })),
    ).toThrow(ConfigError);
    expect(() =>
      loadConfig(makeValidProdEnv({ ALLOWED_GITHUB_USER_IDS: '1001,octocat' })),
    ).toThrow(ConfigError);
    expect(() =>
      loadConfig(makeValidProdEnv({ ALLOWED_GITHUB_USER_IDS: '0,-5' })),
    ).toThrow(ConfigError);
  });

  it('rejects AUTH_MODE=cli in production even with a distinct CLI_DEV_PORT, and enforces loopback/distinct port in dev mode', () => {
    // Production MUST always reject AUTH_MODE=cli with ConfigError
    expect(() =>
      loadConfig(
        makeValidProdEnv({
          NODE_ENV: 'production',
          AUTH_MODE: 'cli',
          HTTP_BIND_HOST: '127.0.0.1',
          HTTP_PORT: '3000',
          CLI_DEV_PORT: '3100',
        }),
      ),
    ).toThrow(ConfigError);

    // Development mode enforces strict 127.0.0.1 + explicit distinct CLI_DEV_PORT
    expect(() =>
      loadConfig(
        makeValidProdEnv({
          NODE_ENV: 'development',
          AUTH_MODE: 'cli',
          HTTP_BIND_HOST: '0.0.0.0',
          CLI_DEV_PORT: '3100',
          PUBLIC_ORIGINS: 'http://127.0.0.1:3100',
        }),
      ),
    ).toThrow(CliAuthForbiddenError);
    expect(() =>
      loadConfig(
        makeValidProdEnv({
          NODE_ENV: 'development',
          AUTH_MODE: 'cli',
          HTTP_BIND_HOST: '127.0.0.1',
          HTTP_PORT: '3000',
          CLI_DEV_PORT: undefined,
          PUBLIC_ORIGINS: 'http://127.0.0.1:3100',
        }),
      ),
    ).toThrow(CliAuthForbiddenError);
    expect(() =>
      loadConfig(
        makeValidProdEnv({
          NODE_ENV: 'development',
          AUTH_MODE: 'cli',
          HTTP_BIND_HOST: '127.0.0.1',
          HTTP_PORT: '3000',
          CLI_DEV_PORT: '3000',
          PUBLIC_ORIGINS: 'http://127.0.0.1:3100',
        }),
      ),
    ).toThrow(CliAuthForbiddenError);
  });

  it('rejects malformed TRUST_PROXY CIDRs including /0 all-address ranges', () => {
    for (const badProxy of [
      '999.0.0.1/24',
      '127.0.0.1/33',
      '0.0.0.0/0',
      '::/0',
      'not-a-cidr',
      '::1/129',
    ]) {
      expect(() =>
        loadConfig(makeValidProdEnv({ TRUST_PROXY: badProxy })),
      ).toThrow(ConfigError);
    }
  });

  it('does not echo credential-bearing PUBLIC_ORIGINS or EMBEDDING_FALLBACK_URL values in ConfigError messages', () => {
    try {
      loadConfig(
        makeValidProdEnv({
          PUBLIC_ORIGINS: 'https://alice:TopSecretOriginPass@archon.example.ts.net',
        }),
      );
      expect.unreachable('Expected ConfigError');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as ConfigError).message).not.toContain('TopSecretOriginPass');
    }

    try {
      loadConfig(
        makeValidProdEnv({
          EMBEDDING_PROVIDER: 'openai_compatible',
          EMBEDDING_FALLBACK_URL: 'https://bob:TopSecretEmbedPass@embeddings.example.com/v1',
          EMBEDDING_FALLBACK_MODEL: 'text-embedding-3-large',
        }),
      );
      expect.unreachable('Expected ConfigError');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as ConfigError).message).not.toContain('TopSecretEmbedPass');
    }
  });

  it('rejects non-digest-pinned default/custom workspace images, mutable owner/name keys, and unallowlisted per-repo selections', () => {
    // Mutable tag-only default image
    expect(() =>
      loadConfig(
        makeValidProdEnv({
          DEFAULT_WORKSPACE_IMAGE: 'ghcr.io/archon-lite/workspace:latest',
        }),
      ),
    ).toThrow(ConfigError);

    // Mutable tag-only allowlist entry
    expect(() =>
      loadConfig(
        makeValidProdEnv({
          WORKSPACE_IMAGE_ALLOWLIST: `${VALID_DEFAULT_IMAGE},rust:1.85`,
        }),
      ),
    ).toThrow(ConfigError);

    // Mutable owner/name key in REPO_WORKSPACE_IMAGES
    expect(() =>
      loadConfig(
        makeValidProdEnv({
          REPO_WORKSPACE_IMAGES: JSON.stringify({ 'octocat/hello-world': VALID_RUST_IMAGE }),
        }),
      ),
    ).toThrow(ConfigError);

    // Valid numeric repo ID pointing to digest-pinned image NOT in allowlist
    const unallowlisted = `ghcr.io/other/image@sha256:${'c'.repeat(64)}`;
    expect(() =>
      loadConfig(
        makeValidProdEnv({
          REPO_WORKSPACE_IMAGES: JSON.stringify({ '424242': unallowlisted }),
        }),
      ),
    ).toThrow(ConfigError);
  });

  it('rejects fallback embedding dimensions !== 1024, fixed-1536 text-embedding-ada-002, malformed URLs, and multiple active embedding profiles', () => {
    expect(() =>
      loadConfig(
        makeValidProdEnv({
          EMBEDDING_PROVIDER: 'openai_compatible',
          EMBEDDING_FALLBACK_URL: 'https://embeddings.example.com/v1/embeddings',
          EMBEDDING_FALLBACK_MODEL: 'text-embedding-3-large',
          EMBEDDING_DIMENSIONS: '1536',
        }),
      ),
    ).toThrow(ConfigError);

    expect(() =>
      loadConfig(
        makeValidProdEnv({
          EMBEDDING_PROVIDER: 'openai_compatible',
          EMBEDDING_FALLBACK_URL: 'https://embeddings.example.com/v1/embeddings',
          EMBEDDING_FALLBACK_MODEL: 'text-embedding-ada-002',
          EMBEDDING_DIMENSIONS: '1024',
        }),
      ),
    ).toThrow(ConfigError);

    expect(() =>
      loadConfig(
        makeValidProdEnv({
          EMBEDDING_PROVIDER: 'openai_compatible',
          EMBEDDING_FALLBACK_URL: 'http://insecure.example.com/v1/embeddings',
          EMBEDDING_FALLBACK_MODEL: 'text-embedding-3-large',
          EMBEDDING_DIMENSIONS: '1024',
        }),
      ),
    ).toThrow(ConfigError);

    expect(() =>
      loadConfig(
        makeValidProdEnv({
          EMBEDDING_PROFILE: 'profile-a,profile-b',
        }),
      ),
    ).toThrow(ConfigError);

    // Reusing copilot profile ID while switching to openai_compatible override MUST fail closed
    expect(() =>
      loadConfig(
        makeValidProdEnv({
          EMBEDDING_PROVIDER: 'openai_compatible',
          EMBEDDING_FALLBACK_URL: 'https://embeddings.example.com/v1/embeddings',
          EMBEDDING_FALLBACK_MODEL: 'text-embedding-3-large',
          EMBEDDING_PROFILE: 'copilot:metis-1024-I16-Binary:1024',
        }),
      ),
    ).toThrow(ConfigError);

    // Changing fallback model while keeping old model's profile ID MUST fail closed
    expect(() =>
      loadConfig(
        makeValidProdEnv({
          EMBEDDING_PROVIDER: 'openai_compatible',
          EMBEDDING_FALLBACK_URL: 'https://embeddings.example.com/v1/embeddings',
          EMBEDDING_FALLBACK_MODEL: 'text-embedding-3-small',
          EMBEDDING_PROFILE: 'openai_compatible:text-embedding-3-large:1024',
        }),
      ),
    ).toThrow(ConfigError);

    // Explicit revision suffix on canonical profile is accepted
    const revised = loadConfig(
      makeValidProdEnv({
        EMBEDDING_PROFILE: 'copilot:metis-1024-I16-Binary:1024:v2',
      }),
    );
    expect(revised.embedding.activeProfile).toBe('copilot:metis-1024-I16-Binary:1024:v2');
  });
});

describe('C-01: Complete typed ArchonError hierarchy', () => {
  it('instantiates all 20 concrete ArchonError subclasses with distinct codes and Error inheritance', () => {
    const instances = [
      new ConfigError('bad config'),
      new ValidationError('bad input'),
      new KeyProviderError('key missing'),
      new UnauthorizedError('unauth'),
      new AllowlistDeniedError('denied'),
      new RepoAccessDeniedError('no repo access'),
      new CliAuthForbiddenError('cli forbidden'),
      new SandboxPolicyError('policy violation'),
      new EgressBlockedError('egress blocked'),
      new BundleValidationError('dirty bundle'),
      new PublishConflictError('base moved'),
      new RedactedEditConflictError('redacted overlap'),
      new RecoveryModeBlockedError('in recovery'),
      new ApprovalRequiredError('needs human'),
      new GenerationStaleError('stale gen'),
      new AutonomyBudgetExhaustedError('autonomy exhausted'),
      new BudgetExhaustedError('budget exhausted'),
      new ReviewIncompleteError('review incomplete'),
      new EmbeddingProviderError('embed error'),
      new EmbeddingValidationError('bad vector'),
    ];

    const codes = new Set<string>();
    for (const err of instances) {
      expect(err).toBeInstanceOf(Error);
      expect(err).toBeInstanceOf(ArchonError);
      expect(err.code.length).toBeGreaterThan(0);
      codes.add(err.code);
    }
    expect(codes.size).toBe(20);

    const leaky = new UnauthorizedError(
      'Failed auth with ghu_1234567890abcdefghijklmnopqrstuvwxyzABCD',
    );
    expect(leaky.message).not.toContain('ghu_1234567890');
    expect(leaky.message).toContain('[REDACTED]');
    expect(leaky.toSafeJSON().code).toBe('UNAUTHORIZED');
  });
});

describe('C-01: Boundary schemas & runtime validators', () => {
  it('validates SessionId, GithubUserId, GenerationLease (incl. instanceEpoch), ReviewInputManifest, ReviewerAttestation, PrReadinessState, PatchEditRequest, EmbeddingState, and SemanticStatus', () => {
    const sessionId = parseSessionId('550e8400-e29b-41d4-a716-446655440000');
    const userId = parseGithubUserId(123456);
    expect(sessionId).toBe('550e8400-e29b-41d4-a716-446655440000');
    expect(userId).toBe(123456);

    const lease = parseGenerationLease({
      sessionId,
      generation: 3,
      instanceEpoch: 7,
      holderUserId: userId,
      acquiredAt: '2026-12-16T00:00:00.000Z',
    });
    expect(lease.generation).toBe(3);
    expect(lease.instanceEpoch).toBe(7);

    const manifest = parseReviewInputManifest({
      manifestId: '550e8400-e29b-41d4-a716-446655440001',
      sessionId,
      githubHost: 'github.com',
      githubRepoId: 424242,
      sourceRef: 'refs/heads/feat/m-02',
      targetRef: 'refs/heads/main',
      baseSha: 'a'.repeat(40),
      headSha: 'b'.repeat(40),
      mergeBaseSha: 'e'.repeat(40),
      bundleSha256: 'c'.repeat(64),
      diffSha256: 'f'.repeat(64),
      changedFilesManifestSha256: '1'.repeat(64),
      changedFiles: ['src/shared/index.ts'],
      policyVersion: 'policy-v1',
      reviewerPromptVersions: {
        codeReviewer: 'code-reviewer-v1',
        securityReviewer: 'security-reviewer-v1',
      },
      requestedModels: {
        codeReviewer: 'claude-sonnet-5.5',
        securityReviewer: 'gpt-6.2-sol',
      },
      actorUserId: userId,
      generation: 3,
      createdAt: '2026-12-16T00:00:00.000Z',
      expiresAt: '2026-12-16T01:00:00.000Z',
    });
    expect(manifest.reviewerPromptVersions.codeReviewer).toBe('code-reviewer-v1');
    expect(manifest.githubHost).toBe('github.com');
    expect(manifest.githubRepoId).toBe(424242);
    expect(manifest.mergeBaseSha).toBe('e'.repeat(40));
    expect(manifest.requestedModels.securityReviewer).toBe('gpt-6.2-sol');

    const attestation = parseReviewerAttestation({
      manifestId: manifest.manifestId,
      role: 'security-reviewer',
      promptVersion: 'security-reviewer-v1',
      modelId: 'claude-sonnet-5',
      verdict: 'APPROVE',
      findings: [],
      completedAt: '2026-12-16T00:01:00.000Z',
    });
    expect(attestation.promptVersion).toBe('security-reviewer-v1');

    expect(parsePrReadinessState('no_checks_reported')).toBe('no_checks_reported');
    expect(parsePrReadinessState('github_reports_ready')).toBe('github_reports_ready');

    const patch = parsePatchEditRequest({
      path: 'src/shared/config.ts',
      expectedContentHash: 'd'.repeat(64),
      startLine: 1,
      endLine: 5,
      replacementText: 'export const x = 1;',
    });
    expect(patch.path).toBe('src/shared/config.ts');

    expect(parseEmbeddingState('skipped_unattributed')).toBe('skipped_unattributed');
    expect(parseSemanticStatus('indexing')).toBe('indexing');
  });

  it('rejects malformed boundary payloads including missing prompt_version on ReviewInputManifest/ReviewerAttestation', () => {
    expect(() => parseSessionId('not-a-uuid')).toThrow(ValidationError);
    expect(() => parseGithubUserId(0)).toThrow(ValidationError);
    expect(() => parseGithubUserId(-10)).toThrow(ValidationError);
    expect(() => parseEmbeddingState('unknown_state')).toThrow(ValidationError);
    expect(() => parseSemanticStatus('offline')).toThrow(ValidationError);
    expect(() => parsePrReadinessState('optimistic_ready')).toThrow(ValidationError);

    expect(() =>
      parseReviewInputManifest({
        manifestId: '550e8400-e29b-41d4-a716-446655440001',
        sessionId: '550e8400-e29b-41d4-a716-446655440000',
        githubHost: 'github.com',
        githubRepoId: 424242,
        sourceRef: 'refs/heads/feat/m-02',
        targetRef: 'refs/heads/main',
        baseSha: 'a'.repeat(40),
        headSha: 'b'.repeat(40),
        mergeBaseSha: 'e'.repeat(40),
        bundleSha256: 'c'.repeat(64),
        diffSha256: 'f'.repeat(64),
        changedFilesManifestSha256: '1'.repeat(64),
        changedFiles: ['src/shared/index.ts'],
        policyVersion: 'policy-v1',
        reviewerPromptVersions: {
          codeReviewer: '',
          securityReviewer: 'security-reviewer-v1',
        },
        requestedModels: {
          codeReviewer: 'claude-sonnet-5.5',
          securityReviewer: 'gpt-6.2-sol',
        },
        actorUserId: 123456,
        generation: 1,
        createdAt: '2026-12-16T00:00:00.000Z',
        expiresAt: '2026-12-16T01:00:00.000Z',
      }),
    ).toThrow(ValidationError);

    // Timezone-less timestamps, invalid calendar dates, and missing/invalid instanceEpoch MUST fail closed
    for (const badTimestamp of [
      '2026-12-16 00:15',
      '2026-12-16T00:15:00',
      '2026-02-30T00:00:00Z',
    ]) {
      expect(() =>
        parseGenerationLease({
          sessionId: '550e8400-e29b-41d4-a716-446655440000',
          generation: 1,
          instanceEpoch: 2,
          holderUserId: 123456,
          acquiredAt: badTimestamp,
        }),
      ).toThrow(ValidationError);
    }
    for (const badEpoch of [undefined, -1, 1.5, '2']) {
      expect(() =>
        parseGenerationLease({
          sessionId: '550e8400-e29b-41d4-a716-446655440000',
          generation: 1,
          instanceEpoch: badEpoch,
          holderUserId: 123456,
          acquiredAt: '2026-12-16T00:00:00.000Z',
        }),
      ).toThrow(ValidationError);
    }

    expect(() =>
      parseReviewerAttestation({
        manifestId: '550e8400-e29b-41d4-a716-446655440001',
        role: 'code-reviewer',
        promptVersion: '',
        modelId: 'gpt-5',
        verdict: 'APPROVE',
        findings: [],
        completedAt: '2026-12-16T00:01:00.000Z',
      }),
    ).toThrow(ValidationError);

    expect(() =>
      parsePatchEditRequest({
        path: '../escape.ts',
        expectedContentHash: 'd'.repeat(64),
        startLine: 5,
        endLine: 2,
        replacementText: 'bad',
      }),
    ).toThrow(ValidationError);
  });
});

describe('C-01: Deterministic redactSensitive()', () => {
  it('redacts GitHub ghu_/ghp_ tokens, Bearer headers, Postgres DSNs, OpenAI sk- keys, and PEM blocks deterministically with exact spans', () => {
    const sample = [
      'token=ghu_1234567890abcdefghijklmnopqrstuvwxyzABCD',
      'Authorization: Bearer ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890',
      'db=postgres://archon_app:SuperSecretPass!@127.0.0.1:5432/archon',
      'key=sk-proj-abcdefghijklmnopqrstuvwxyz0123456789',
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw\n-----END PRIVATE KEY-----',
    ].join('\n');

    const r1 = redactSensitive(sample);
    const r2 = redactSensitive(sample);

    expect(r1).toEqual(r2);
    expect(r1.redactionCount).toBeGreaterThanOrEqual(5);
    expect(r1.redacted).not.toContain('ghu_1234567890');
    expect(r1.redacted).not.toContain('ghp_ABCDEF');
    expect(r1.redacted).not.toContain('SuperSecretPass!');
    expect(r1.redacted).not.toContain('sk-proj-abcdef');
    expect(r1.redacted).not.toContain('MIIEvQIBADAN');
    expect(r1.redacted).toContain('[REDACTED]');
    for (const span of r1.redactedSpans) {
      expect(span.start).toBeGreaterThanOrEqual(0);
      expect(span.end).toBeGreaterThan(span.start);
      expect(r1.redacted.slice(span.start, span.end)).toBe('[REDACTED]');
    }
  });

  it('redacts quoted JSON secret fields (including spaces/punctuation/escaped quotes), Authorization headers, and single- or dual-component HTTP(S) URL userinfo', () => {
    const structured = JSON.stringify({
      headers: {
        Authorization: 'Bearer opaque token,with;special "chars"',
        'x-api-key': 'opaque-header-key-987654',
      },
      password: 'json "escaped" password with spaces',
      upstreamDual: 'https://svcuser:UrlSecretPass99@proxy.example.com/api',
      upstreamTokenOnly: 'https://opaqueTokenOnly998877@proxy.example.com/api',
    });
    const res = redactSensitive(structured);
    expect(res.redactionCount).toBeGreaterThanOrEqual(5);
    expect(res.redacted).not.toContain('opaque token');
    expect(res.redacted).not.toContain('special');
    expect(res.redacted).not.toContain('opaque-header-key-987654');
    expect(res.redacted).not.toContain('escaped');
    expect(res.redacted).not.toContain('with spaces');
    expect(res.redacted).not.toContain('UrlSecretPass99');
    expect(res.redacted).not.toContain('opaqueTokenOnly998877');
  });

  it('redacts auth tokens, >2048-char JSON secrets, short/long Authorization headers, and prefixed env assignments without tail leaks', () => {
    const longJsonSecret = `${'A'.repeat(2100)}_TAIL_LEAK_MARKER`;
    const longBearer = `${'B'.repeat(600)}_BEARER_TAIL`;
    const payload = [
      JSON.stringify({
        authToken: 'auth-secret-camel-123',
        auth_token: 'auth-secret-snake-456',
        secret: longJsonSecret,
      }),
      'Authorization: Basic dTpw',
      `Authorization: Bearer ${longBearer}`,
      'GITHUB_APP_CLIENT_SECRET=tiny',
      'ARCHON_AUTH_TOKEN="tok with spaces and \\"quotes\\""',
      "DB_PASSWORD='pw with spaces'",
    ].join('\n');

    const res = redactSensitive(payload);
    expect(res.redacted).not.toContain('auth-secret-camel-123');
    expect(res.redacted).not.toContain('auth-secret-snake-456');
    expect(res.redacted).not.toContain('TAIL_LEAK_MARKER');
    expect(res.redacted).not.toContain('dTpw');
    expect(res.redacted).not.toContain('BEARER_TAIL');
    expect(res.redacted).not.toContain('tiny');
    expect(res.redacted).not.toContain('tok with spaces');
    expect(res.redacted).not.toContain('pw with spaces');
  });

  it('leaves benign non-secret text untouched with zero redactions', () => {
    const clean = 'Hello world! Running git status on branch feat/m-02.';
    const res = redactSensitive(clean);
    expect(res.redacted).toBe(clean);
    expect(res.redactionCount).toBe(0);
    expect(res.redactedSpans).toEqual([]);
  });
});

describe('C-01: Minimal SDK-only environment', () => {
  const daemonEnv: Record<string, string | undefined> = {
    PATH: '/usr/local/bin:/usr/bin:/bin',
    LANG: 'C.UTF-8',
    TZ: 'UTC',
    NODE_ENV: 'production',
    CREDENTIALS_DIRECTORY: '/run/credentials/archon-lite.service',
    DOCKER_HOST: 'unix:///run/user/1000/docker.sock',
    DATABASE_URL: 'postgres://archon_app:secret@127.0.0.1:5432/archon',
    PGHOST: '/run/pg',
    PGSERVICEFILE: '/etc/pg',
    PGPASSWORD: 'secret',
    ARCHON_MASTER_KEY: 'deadbeef',
    ARCHON_ADMIN_PASSWORD: 'admin-secret',
    GITHUB_TOKEN: 'ghu_secret',
    EMBEDDING_FALLBACK_API_KEY: 'embed-secret',
    TOOLBOX_PG_SEARCH_RO_PASSWORD: 'should-not-inherit-from-source',
    TOOLBOX_PG_MEMORY_RW_PASSWORD: 'should-not-inherit-from-source',
  };

  it('strips all DB/secret env vars under sdk_cli profile and allows only COPILOT_HOME / COPILOT_CLI_PATH', () => {
    const childEnv = buildMinimalChildEnv(
      daemonEnv,
      { COPILOT_HOME: '/var/lib/archon-lite/copilot/1001' },
      { profile: 'sdk_cli' },
    );

    expect(childEnv.PATH).toBe('/usr/local/bin:/usr/bin:/bin');
    expect(childEnv.COPILOT_HOME).toBe('/var/lib/archon-lite/copilot/1001');
    expect(childEnv.CREDENTIALS_DIRECTORY).toBeUndefined();
    expect(childEnv.DOCKER_HOST).toBeUndefined();
    expect(childEnv.DATABASE_URL).toBeUndefined();
    expect(childEnv.PGHOST).toBeUndefined();
    expect(childEnv.PGSERVICEFILE).toBeUndefined();
    expect(childEnv.PGPASSWORD).toBeUndefined();
    expect(childEnv.ARCHON_MASTER_KEY).toBeUndefined();
    expect(childEnv.ARCHON_ADMIN_PASSWORD).toBeUndefined();
    expect(childEnv.GITHUB_TOKEN).toBeUndefined();
    expect(childEnv.EMBEDDING_FALLBACK_API_KEY).toBeUndefined();
    expect(childEnv.TOOLBOX_PG_SEARCH_RO_PASSWORD).toBeUndefined();
    expect(childEnv.TOOLBOX_PG_MEMORY_RW_PASSWORD).toBeUndefined();

    // TOOLBOX_PG_* keys MUST be rejected under sdk_cli
    expect(() =>
      buildMinimalChildEnv(
        daemonEnv,
        { TOOLBOX_PG_HOST: '127.0.0.1' },
        { profile: 'sdk_cli' },
      ),
    ).toThrow(ValidationError);
    expect(() =>
      buildMinimalChildEnv(
        daemonEnv,
        { TOOLBOX_PG_SEARCH_RO_PASSWORD: 'pw' },
        { profile: 'sdk_cli' },
      ),
    ).toThrow(ValidationError);
  });

  it('rejects obsolete profiles and non-allowlisted explicit overrides', () => {
    for (const profile of ['toolbox_ro', 'toolbox_rw']) {
      expect(() => Reflect.apply(buildMinimalChildEnv, null, [daemonEnv, {}, { profile }]))
        .toThrow(ValidationError);
    }
    for (const badExtra of [
      { CREDENTIALS_DIRECTORY: '/run/credentials' },
      { DOCKER_HOST: 'unix:///var/run/docker.sock' },
      { DATABASE_URL: 'postgres://x' },
      { ARCHON_APP_PASSWORD: 'pw' },
      { ARCHON_ADMIN_PASSWORD: 'pw' },
      { LD_PRELOAD: '/tmp/evil.so' },
      { NODE_OPTIONS: '--require /tmp/evil.js' },
      { PATH: '/tmp/evil-bin' },
      { EMBEDDING_FALLBACK_API_KEY: 'key' },
      { GITHUB_TOKEN: 'ghu_abc' },
    ] as ReadonlyArray<Record<string, string>>) {
      expect(() => buildMinimalChildEnv({ PATH: '/usr/bin' }, badExtra, { profile: 'sdk_cli' }))
        .toThrow(ValidationError);
    }
  });
});

describe('C-01: Native-fetch ETag-capable GitHubApiClient against local fake HTTP server', () => {
  it('rejects non-loopback plaintext http:// baseUrl and credential-bearing baseUrl', () => {
    expect(() => new GitHubApiClient({ baseUrl: 'http://api.github.com' })).toThrow(
      ValidationError,
    );
    expect(() => new GitHubApiClient({ baseUrl: 'https://user:pass@api.github.com' })).toThrow(
      ValidationError,
    );
  });
  it('supports GET with ETag caching (If-None-Match -> 304 Not Modified) and maps 401/403/404/500 errors cleanly', async () => {
    let seenIfNoneMatch: string | undefined;
    const server = http.createServer((req, res) => {
      if (req.url === '/repos/octo/demo') {
        seenIfNoneMatch = req.headers['if-none-match'];
        if (seenIfNoneMatch === '"etag-v1"') {
          res.writeHead(304, { etag: '"etag-v1"' });
          res.end();
          return;
        }
        res.writeHead(200, {
          'content-type': 'application/json',
          etag: '"etag-v1"',
        });
        res.end(JSON.stringify({ id: 424242, full_name: 'octo/demo' }));
        return;
      }
      if (req.url === '/unauthorized') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: 'Bad credentials' }));
        return;
      }
      if (req.url === '/forbidden') {
        res.writeHead(403, {
          'content-type': 'application/json',
        });
        res.end(JSON.stringify({ message: 'Resource not accessible' }));
        return;
      }
      if (req.url === '/rate-limited-403') {
        res.writeHead(403, {
          'content-type': 'application/json',
          'retry-after': '12',
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': '1800000000',
        });
        res.end(JSON.stringify({ message: 'API rate limit exceeded' }));
        return;
      }
      if (req.url === '/rate-limited-429') {
        res.writeHead(429, {
          'content-type': 'application/json',
          'retry-after': '30',
        });
        res.end(JSON.stringify({ message: 'Too many requests' }));
        return;
      }
      if (req.url === '/malformed-200') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{not-valid-json');
        return;
      }
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'Internal failure' }));
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind fake HTTP server');
    }

    try {
      const client = new GitHubApiClient({
        baseUrl: `http://127.0.0.1:${address.port}`,
        timeoutMs: 5_000,
      });

      const first = await client.requestJson<{ id: number; full_name: string }>({
        method: 'GET',
        path: '/repos/octo/demo',
        token: 'ghu_testtoken12345678901234567890123456',
      });
      expect(first.status).toBe(200);
      expect(first.notModified).toBe(false);
      expect(first.etag).toBe('"etag-v1"');
      expect(first.data?.id).toBe(424242);

      const second = await client.requestJson<{ id: number; full_name: string }>({
        method: 'GET',
        path: '/repos/octo/demo',
        token: 'ghu_testtoken12345678901234567890123456',
        etag: first.etag,
      });
      expect(seenIfNoneMatch).toBe('"etag-v1"');
      expect(second.status).toBe(304);
      expect(second.notModified).toBe(true);
      expect(second.data).toBeUndefined();

      await expect(
        client.requestJson({
          method: 'GET',
          path: '/unauthorized',
          token: 'ghu_testtoken12345678901234567890123456',
        }),
      ).rejects.toThrow(UnauthorizedError);

      await expect(
        client.requestJson({
          method: 'GET',
          path: '/forbidden',
          token: 'ghu_testtoken12345678901234567890123456',
        }),
      ).rejects.toThrow(RepoAccessDeniedError);

      await expect(
        client.requestJson({
          method: 'GET',
          path: '/rate-limited-403',
          token: 'ghu_testtoken12345678901234567890123456',
        }),
      ).rejects.toMatchObject({
        code: 'GITHUB_RATE_LIMITED',
        retryAfterSeconds: 12,
        rateLimitResetEpoch: 1800000000,
      });

      await expect(
        client.requestJson({
          method: 'GET',
          path: '/rate-limited-429',
          token: 'ghu_testtoken12345678901234567890123456',
        }),
      ).rejects.toThrow(GitHubRateLimitError);

      await expect(
        client.requestJson({
          method: 'GET',
          path: '/malformed-200',
          token: 'ghu_testtoken12345678901234567890123456',
        }),
      ).rejects.toMatchObject({ code: 'GITHUB_API_INVALID_JSON' });

      // Mid-body read failure MUST map to GITHUB_API_NETWORK_ERROR (ArchonError)
      const failingBodyClient = new GitHubApiClient({
        baseUrl: 'https://api.github.com',
        fetchImpl: async () =>
          ({
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () => {
              throw new TypeError('terminated');
            },
          }) as unknown as Response,
      });
      await expect(
        failingBodyClient.requestJson({
          method: 'GET',
          path: '/repos/octo/demo',
          token: 'ghu_testtoken12345678901234567890123456',
        }),
      ).rejects.toMatchObject({ code: 'GITHUB_API_NETWORK_ERROR' });

      await expect(
        client.requestJson({
          method: 'GET',
          path: '/server-error',
          token: 'ghu_testtoken12345678901234567890123456',
        }),
      ).rejects.toThrow(ArchonError);

      await expect(
        client.requestJson({
          method: 'GET',
          path: 'https://evil.example.com/steal',
          token: 'ghu_testtoken12345678901234567890123456',
        }),
      ).rejects.toThrow(ValidationError);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('C-01: Linux SecretKeyProvider (LoadCredential, 0600 keyfile & portable key escrow)', () => {
  it('loads only master and optional embedding keys, no DB credential getters', async () => {
    const credsDir = createTempDir('archon-creds-');
    fs.chmodSync(credsDir, 0o700);

    const masterKeyHex = crypto.randomBytes(32).toString('hex');
    const writeCred = (name: string, val: string): void => {
      const p = path.join(credsDir, name);
      fs.writeFileSync(p, val, { mode: 0o600 });
      fs.chmodSync(p, 0o600);
    };

    writeCred('master_key', masterKeyHex);
    writeCred('embedding_fallback_api_key', 'fallback-embed-key');

    const runtimeProvider = new LinuxSecretKeyProvider({
      credentialsDirectory: credsDir,
    });
    expect((await runtimeProvider.getMasterKey()).toString('hex')).toBe(masterKeyHex);
    expect(await runtimeProvider.getEmbeddingFallbackApiKey()).toBe('fallback-embed-key');
    expect(runtimeProvider).not.toHaveProperty('getRuntimeDbCredentials');
    expect(runtimeProvider).not.toHaveProperty('getAdminBootstrapCredential');

    // Missing embedding_fallback_api_key MUST fail closed when required (C-01 negative case 6)
    const noFallbackCredsDir = createTempDir('archon-creds-nofb-');
    fs.chmodSync(noFallbackCredsDir, 0o700);
    fs.writeFileSync(path.join(noFallbackCredsDir, 'master_key'), masterKeyHex, { mode: 0o600 });
    fs.chmodSync(path.join(noFallbackCredsDir, 'master_key'), 0o600);
    const noFallbackProvider = new LinuxSecretKeyProvider({
      credentialsDirectory: noFallbackCredsDir,
    });
    expect(await noFallbackProvider.getEmbeddingFallbackApiKey()).toBeUndefined();
    await expect(
      noFallbackProvider.getEmbeddingFallbackApiKey({ required: true }),
    ).rejects.toThrow(KeyProviderError);

  });

  it('rejects obsolete DB secrets in keyfiles and retains optional fallback key support', async () => {
    const dir = createTempDir();
    fs.chmodSync(dir, 0o700);
    const keyfilePath = path.join(dir, 'keys.json');
    const provider = new LinuxSecretKeyProvider({ keyfilePath });
    const keys = { masterKeyHex: crypto.randomBytes(32).toString('hex'), embeddingFallbackApiKey: ' mock ' };
    fs.writeFileSync(keyfilePath, JSON.stringify(keys), { mode: 0o600 });
    expect(await provider.getEmbeddingFallbackApiKey()).toEqual(' mock ');
    for (const key of ['adminDbPassword', 'runtimeDb', 'archon_admin']) {
      fs.writeFileSync(keyfilePath, JSON.stringify({ ...keys, [key]: 'obsolete' }));
      await expect(provider.getMasterKey()).rejects.toThrow(KeyProviderError);
    }
  });

  it('rejects database-prefixed credentials and dangling optional credential symlinks', async () => {
    const dir = createTempDir();
    fs.chmodSync(dir, 0o700);
    const provider = new LinuxSecretKeyProvider({ credentialsDirectory: dir });
    const unwanted = path.join(dir, 'database_password');
    fs.writeFileSync(unwanted, 'obsolete');
    await expect(provider.getEmbeddingFallbackApiKey()).rejects.toThrow(/Database credentials/);
    fs.unlinkSync(unwanted);
    await expect(provider.getEmbeddingFallbackApiKey()).resolves.toBeUndefined();
    fs.symlinkSync(path.join(dir, 'missing'), path.join(dir, 'embedding_fallback_api_key'));
    await expect(provider.getEmbeddingFallbackApiKey()).rejects.toThrow(/symlink/);
  });

  it('rejects DB credentials and supports root-owned ACL-masked LoadCredential modes', async () => {
    const masterKeyHex = crypto.randomBytes(32).toString('hex');

    // Runtime CREDENTIALS_DIRECTORY containing db_archon_admin_password MUST fail closed (A-05)
    const poisonedCredsDir = createTempDir('archon-creds-poison-');
    fs.chmodSync(poisonedCredsDir, 0o700);
    fs.writeFileSync(path.join(poisonedCredsDir, 'master_key'), `${masterKeyHex}\n`, {
      mode: 0o600,
    });
    fs.writeFileSync(path.join(poisonedCredsDir, 'db_archon_admin_password'), 'admin-secret', {
      mode: 0o600,
    });
    const poisonedRuntimeProvider = new LinuxSecretKeyProvider({
      credentialsDirectory: poisonedCredsDir,
    });
    await expect(poisonedRuntimeProvider.getMasterKey()).rejects.toThrow(KeyProviderError);

    fs.writeFileSync(path.join(poisonedCredsDir, 'db_archon_app_password'), 'obsolete');
    fs.unlinkSync(path.join(poisonedCredsDir, 'db_archon_admin_password'));
    await expect(poisonedRuntimeProvider.getMasterKey()).rejects.toThrow(KeyProviderError);

    // When running as root (simulating systemd root-owned LoadCredential mount), ACL mask 0o550/0o440 is accepted while 0o660/0o644 fails closed
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      const aclDir = createTempDir('archon-creds-acl-');
      fs.writeFileSync(path.join(aclDir, 'master_key'), `${masterKeyHex}\n`, { mode: 0o440 });
      fs.chmodSync(path.join(aclDir, 'master_key'), 0o440);
      fs.chmodSync(aclDir, 0o550);
      try {
        const aclProvider = new LinuxSecretKeyProvider({
          credentialsDirectory: aclDir,
        });
        expect((await aclProvider.getMasterKey()).toString('hex')).toBe(masterKeyHex);

        // Group-writable 0o660 MUST still fail closed
        fs.chmodSync(aclDir, 0o700);
        fs.chmodSync(path.join(aclDir, 'master_key'), 0o660);
        await expect(aclProvider.getMasterKey()).rejects.toThrow(KeyProviderError);
      } finally {
        fs.chmodSync(aclDir, 0o700);
      }
    }
  });

  it('fails closed with KeyProviderError on insecure 0644 keyfile or 0755 directory permissions', async () => {
    const dir = createTempDir('archon-keyfile-');
    fs.chmodSync(dir, 0o700);
    const keyFile = path.join(dir, 'keys.json');
    fs.writeFileSync(
      keyFile,
      JSON.stringify({
        masterKeyHex: crypto.randomBytes(32).toString('hex'),
      }),
      { mode: 0o644 },
    );
    fs.chmodSync(keyFile, 0o644);

    const provider = new LinuxSecretKeyProvider({
      keyfilePath: keyFile,
    });
    await expect(provider.getMasterKey()).rejects.toThrow(KeyProviderError);

    // Fix to 0600 -> succeeds
    fs.chmodSync(keyFile, 0o600);
    expect((await provider.getMasterKey()).length).toBe(32);

    // Make parent directory world-readable 0755 -> fails closed
    fs.chmodSync(dir, 0o755);
    await expect(provider.getMasterKey()).rejects.toThrow(KeyProviderError);
    fs.chmodSync(dir, 0o700);
  });

  it('round-trips portable passphrase-encrypted key escrow and fails closed on empty passphrase, wrong passphrase, or tampered ciphertext', async () => {
    const rawKey = crypto.randomBytes(32);
    const escrow = await exportKeyEscrow(rawKey, 'correct-horse-battery-staple-2026');
    const restored = await importKeyEscrow(escrow, 'correct-horse-battery-staple-2026');
    expect(restored.equals(rawKey)).toBe(true);

    await expect(exportKeyEscrow(rawKey, '')).rejects.toThrow(KeyProviderError);
    await expect(importKeyEscrow(escrow, 'wrong-passphrase')).rejects.toThrow(KeyProviderError);

    const tampered = {
      ...escrow,
      ciphertextBase64: Buffer.from('tampered-ciphertext').toString('base64'),
    };
    await expect(
      importKeyEscrow(tampered, 'correct-horse-battery-staple-2026'),
    ).rejects.toThrow(KeyProviderError);

    // Malformed non-string base64 fields MUST throw KeyProviderError, never raw TypeError
    const missingBase64 = {
      ...escrow,
      saltBase64: undefined as unknown as string,
    };
    await expect(
      importKeyEscrow(missingBase64, 'correct-horse-battery-staple-2026'),
    ).rejects.toThrow(KeyProviderError);

    // Oversized scrypt parameters exceeding maxmem MUST reject with KeyProviderError, never raw crypto Error
    const oversizedScrypt = {
      ...escrow,
      scryptParams: { N: 65536, r: 8, p: 1 },
    };
    await expect(
      importKeyEscrow(oversizedScrypt, 'correct-horse-battery-staple-2026'),
    ).rejects.toThrow(KeyProviderError);

    // Symlink keyfile MUST fail closed with KeyProviderError
    const symDir = createTempDir('archon-symlink-');
    fs.chmodSync(symDir, 0o700);
    const realFile = path.join(symDir, 'real.json');
    const linkFile = path.join(symDir, 'link.json');
    fs.writeFileSync(
      realFile,
      JSON.stringify({
        masterKeyHex: crypto.randomBytes(32).toString('hex'),
      }),
      { mode: 0o600 },
    );
    fs.symlinkSync(realFile, linkFile);
    const symlinkProvider = new LinuxSecretKeyProvider({
      keyfilePath: linkFile,
    });
    await expect(symlinkProvider.getMasterKey()).rejects.toThrow(KeyProviderError);
  });
});

describe('C-01 / C-02: public port contracts', () => {
  it('keeps store ports and peer command selection out of the shared barrel', () => {
    // Runtime module keys omit type-only exports, including the port interfaces.
    const file = 'src/shared/index.ts';
    const program = ts.createProgram([file], { module: ts.ModuleKind.NodeNext, types: [] });
    const checker = program.getTypeChecker();
    const source = program.getSourceFile(file);
    const barrel = source && checker.getSymbolAtLocation(source);
    if (!barrel) throw new Error(`Missing module: ${file}`);
    const names = checker.getExportsOfModule(barrel).map(symbol => symbol.name);
    expect(names.filter(name =>
      name.endsWith('StorePort') || name === 'postgresForCommand' || name === 'DatabaseCommand',
    )).toEqual([]);
  });

  it('preserves exact peer pairs and implements the storage ports through openStorage', () => {
    expectTypeOf<DatabaseCommand>().toEqualTypeOf<'daemon' | 'migrate' | 'bootstrap' | 'backup' | 'restore'>();
    expectTypeOf(postgresForCommand).toEqualTypeOf<(config: PostgresConfig, command: DatabaseCommand) => PostgresConfig>();
    expectTypeOf<Extract<PostgresConfig, { osUser: 'archon-lite' }>['user']>().toEqualTypeOf<'archon_app'>();
    expectTypeOf<Extract<PostgresConfig, { osUser: 'archon-migrator' }>['user']>().toEqualTypeOf<'archon_migrator'>();
    expectTypeOf<Extract<PostgresConfig, { osUser: 'archon-admin' }>['user']>().toEqualTypeOf<'archon_admin'>();
    type Storage = Awaited<ReturnType<typeof openStorage>>;
    expectTypeOf<Storage['sessions']>().toEqualTypeOf<SessionStorePort>();
    expectTypeOf<Storage['broker']>().toEqualTypeOf<BrokerStorePort>();
    expectTypeOf<Storage['clock']>().toEqualTypeOf<PrClockStorePort>();
    expectTypeOf<ReturnType<Storage['clockFor']>>().toEqualTypeOf<PrClockStorePort>();
    expectTypeOf<Storage['candidates']>().toEqualTypeOf<
      Pick<MemoryStorePort, 'saveCandidate' | 'updateCandidate' | 'archiveCandidate'>
    >();
  });

  it('exports AuthWebPort from shared and all five store ports from storage', () => {
    type AssertKeys<T, K extends keyof T> = K;
    const authMethods: AssertKeys<
      AuthWebPort,
      | 'startOAuthLogin'
      | 'completeOAuthCallback'
      | 'authenticateSessionCookie'
      | 'verifyCsrfToken'
      | 'invalidateBrowserSessions'
      | 'validateCliDevMode'
    >[] = [
      'startOAuthLogin',
      'completeOAuthCallback',
      'authenticateSessionCookie',
      'verifyCsrfToken',
      'invalidateBrowserSessions',
      'validateCliDevMode',
    ];
    const sessionStoreMethods: AssertKeys<
      SessionStorePort,
      | 'createSession'
      | 'listSessions'
      | 'listAgentSessions'
      | 'getAgentSessionEvents'
      | 'taintTurn'
      | 'finalizeCleanTurn'
      | 'listInstanceRepoIds'
      | 'appendSessionEvent'
      | 'readSessionEvents'
      | 'acquireGenerationLease'
      | 'checkGenerationLease'
      | 'bumpGenerationLease'
      | 'saveReviewInputManifest'
      | 'saveReviewerAttestation'
      | 'getRecoveryModeState'
      | 'exitRecoveryMode'
      | 'approvePublication'
      | 'appendAuditLog'
      | 'admitAutonomousTurnWithBudget'
    >[] = [
      'createSession',
      'listSessions',
      'listAgentSessions',
      'getAgentSessionEvents',
      'taintTurn',
      'finalizeCleanTurn',
      'listInstanceRepoIds',
      'appendSessionEvent',
      'readSessionEvents',
      'acquireGenerationLease',
      'checkGenerationLease',
      'bumpGenerationLease',
      'saveReviewInputManifest',
      'saveReviewerAttestation',
      'getRecoveryModeState',
      'exitRecoveryMode',
      'approvePublication',
      'appendAuditLog',
      'admitAutonomousTurnWithBudget',
    ];
    const brokerStoreMethods: AssertKeys<
      BrokerStorePort,
      | 'assertGenerationAndRecordDispatch'
      | 'serializeStopAgainstDispatch'
      | 'appendAuditLog'
    >[] = [
      'assertGenerationAndRecordDispatch',
      'serializeStopAgainstDispatch',
      'appendAuditLog',
    ];
    const searchStoreMethods = [
      'searchSearchableMessagesLexical', 'searchMemoriesLexical',
      'searchSearchableMessagesVector', 'searchMemoriesVector',
      'claimPendingEmbeddingRows', 'storeEmbeddingVector', 'markEmbeddingState',
      'getEmbeddingCoverageStats',
    ] as const satisfies readonly (keyof SearchStorePort)[];
    const memoryMethods = [
      'createMemory', 'getMemory', 'listMemories', 'editMemory', 'listMemoryRevisions',
      'approveMemory', 'archiveMemory', 'remediateSecretMemory', 'appendAuditLog',
      'saveCandidate', 'updateCandidate', 'archiveCandidate',
    ] as const satisfies readonly (keyof MemoryStorePort)[];
    const prClockStoreMethods: AssertKeys<
      PrClockStorePort,
      | 'upsertPrWatch'
      | 'listDuePrWatches'
      | 'recordPrObservation'
      | 'enqueueDelivery'
      | 'claimDueDeliveries'
      | 'markDeliveryResult'
      | 'scheduleWakeTimer'
      | 'claimDueWakeTimers'
      | 'getHttpCacheEntry'
      | 'putHttpCacheEntry'
      | 'readAutonomyBudget'
      | 'appendAuditLog'
    >[] = [
      'upsertPrWatch',
      'listDuePrWatches',
      'recordPrObservation',
      'enqueueDelivery',
      'claimDueDeliveries',
      'markDeliveryResult',
      'scheduleWakeTimer',
      'claimDueWakeTimers',
      'getHttpCacheEntry',
      'putHttpCacheEntry',
      'readAutonomyBudget',
      'appendAuditLog',
    ];
    expectTypeOf<keyof SessionStorePort>().toEqualTypeOf<typeof sessionStoreMethods[number]>();
    expectTypeOf<keyof BrokerStorePort>().toEqualTypeOf<typeof brokerStoreMethods[number]>();
    expectTypeOf<keyof SearchStorePort>().toEqualTypeOf<typeof searchStoreMethods[number]>();
    expectTypeOf<keyof MemoryStorePort>().toEqualTypeOf<typeof memoryMethods[number]>();
    expectTypeOf<keyof PrClockStorePort>().toEqualTypeOf<typeof prClockStoreMethods[number]>();
    expectTypeOf<Extract<keyof SearchStorePort, keyof MemoryStorePort>>().toBeNever();
    expectTypeOf<Parameters<SessionStorePort['exitRecoveryMode']>[2]>().toEqualTypeOf<{
      readonly browserSessionId: string; readonly authEpoch: number;
    }>();
    type AgentEvent = Awaited<ReturnType<SessionStorePort['getAgentSessionEvents']>>[number];
    expectTypeOf<Extract<keyof AgentEvent, 'metadata' | 'payload_jsonb'>>().toBeNever();
    expectTypeOf<Parameters<SessionStorePort['listAgentSessions']>[0]>()
      .toHaveProperty('allowedRepoIds');
    expectTypeOf<PendingEmbeddingRow>().toHaveProperty('sourceRepoIds');
    expectTypeOf<MemoryWriteAuthorization['source']>().toEqualTypeOf<'agent_sdk' | 'human_ui'>();
    expectTypeOf<Parameters<MemoryStorePort['updateCandidate']>[0]>().toHaveProperty('allowedRepoIds');
    expectTypeOf<Parameters<MemoryStorePort['saveCandidate']>[0]>().toHaveProperty('githubRepoId');
    const recoveryStateEpochKey: AssertKeys<RecoveryModeState, 'instanceEpoch'> = 'instanceEpoch';
    const appendEventSourceReposKey: AssertKeys<AppendSessionEventInput, 'sourceRepoIds'> =
      'sourceRepoIds';
    const eventRecordSourceReposKey: AssertKeys<SessionEventRecord, 'sourceRepoIds'> =
      'sourceRepoIds';
    const memoryApprovalFields: AssertKeys<MemoryRecord, 'approvalDigest' | 'revision'>[] = [
      'approvalDigest',
      'revision',
    ];
    const searchFilterFields: AssertKeys<
      SearchQueryFilter,
      'actor' | 'repo' | 'status' | 'since' | 'until'
    >[] = ['actor', 'repo', 'status', 'since', 'until'];
    const vectorFilterFields: AssertKeys<
      VectorQueryFilter,
      'actor' | 'repo' | 'status' | 'since' | 'until'
    >[] = ['actor', 'repo', 'status', 'since', 'until'];
    const approveMemoryParams: Parameters<MemoryStorePort['approveMemory']> = [
      'mem-1',
      parseGithubUserId(1001),
      'e'.repeat(64),
    ];
    const readSessionEventsParams: Parameters<SessionStorePort['readSessionEvents']> = [
      parseSessionId('550e8400-e29b-41d4-a716-446655440000'),
      0,
      50,
      { mode: 'repo_filtered', allowedRepoIds: [parseGithubRepoId(424242)] },
    ];

    const pendingRowKeys: AssertKeys<
      PendingEmbeddingRow,
      'corpus' | 'id' | 'githubRepoId' | 'content' | 'contentHash' | 'embeddingActorUserId' | 'embeddingProfile'
    >[] = [
      'corpus',
      'id',
      'githubRepoId',
      'content',
      'contentHash',
      'embeddingActorUserId',
      'embeddingProfile',
    ];
    const createMemoryAuthKey: AssertKeys<CreateMemoryInput, 'writeAuthorization'> =
      'writeAuthorization';
    const editMemoryAuthKey: AssertKeys<EditMemoryInput, 'writeAuthorization'> =
      'writeAuthorization';
    const sampleHumanAuth: MemoryWriteAuthorization = {
      actorUserId: parseGithubUserId(1001),
      source: 'human_ui',
    };
    const sampleAgentAuth: MemoryWriteAuthorization = {
      actorUserId: parseGithubUserId(1001),
      source: 'agent_sdk',
      sessionId: parseSessionId('550e8400-e29b-41d4-a716-446655440000'),
    };
    const save: Parameters<MemoryStorePort['saveCandidate']>[0] = {
      ...sampleAgentAuth, source: 'agent_sdk',
      sessionId: parseSessionId('550e8400-e29b-41d4-a716-446655440000'),
      githubRepoId: parseGithubRepoId(424242), expectedGeneration: 3, instanceEpoch: 7,
      title: 'title', content: 'body',
    };
    expect(save.instanceEpoch).toBe(7);

    expect(authMethods.length).toBe(6);
    expect(sessionStoreMethods.length).toBe(19);
    expect(brokerStoreMethods.length).toBe(3);
    expectTypeOf<Parameters<SessionStorePort['approvePublication']>[1]['expectedFeatureSha']>()
      .toEqualTypeOf<string | null>();
    expect(searchStoreMethods.length).toBe(8);
    expect(prClockStoreMethods.length).toBe(12);
    expect(memoryMethods.length).toBe(12);
    expect(recoveryStateEpochKey).toBe('instanceEpoch');
    expect(appendEventSourceReposKey).toBe('sourceRepoIds');
    expect(eventRecordSourceReposKey).toBe('sourceRepoIds');
    expect(memoryApprovalFields.length).toBe(2);
    expect(searchFilterFields.length).toBe(5);
    expect(vectorFilterFields.length).toBe(5);
    expect(approveMemoryParams.length).toBe(3);
    expect(readSessionEventsParams.length).toBe(4);
    expect(pendingRowKeys.length).toBe(7);
    expect(createMemoryAuthKey).toBe('writeAuthorization');
    expect(editMemoryAuthKey).toBe('writeAuthorization');
    expect(sampleHumanAuth.source).toBe('human_ui');
    expect(sampleAgentAuth.source).toBe('agent_sdk');
  });
});
