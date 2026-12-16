import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AllowlistDeniedError,
  ApprovalRequiredError,
  ArchonError,
  AutonomyBudgetExhaustedError,
  BudgetExhaustedError,
  BundleValidationError,
  CapabilityRevokedError,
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
  assertSecureIpcSocketPath,
  assertSecureRuntimeDir,
  buildMinimalChildEnv,
  createIpcClient,
  decodeIpcFrame,
  decodeIpcRequest,
  decodeIpcResponse,
  encodeIpcFrame,
  exportKeyEscrow,
  importKeyEscrow,
  loadConfig,
  parseCapabilityTokenClaims,
  parseEmbeddingState,
  parseGenerationLease,
  parseGithubUserId,
  parsePatchEditRequest,
  parsePrReadinessState,
  parseReviewInputManifest,
  parseReviewerAttestation,
  parseSemanticStatus,
  parseSessionId,
  redactSensitive,
  resolveIpcSocketPath,
  type AuthWebPort,
  type BrokerStorePort,
  type CreateMemoryInput,
  type EditMemoryInput,
  type IpcRequest,
  type IpcResponse,
  type McpLauncherPort,
  type MemoryWriteAuthorization,
  type PendingEmbeddingRow,
  type PrClockStorePort,
  type SearchMemoryStorePort,
  type SessionStorePort,
} from '../../../src/shared/index.js';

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
  it('instantiates all 21 concrete ArchonError subclasses with distinct codes and Error inheritance', () => {
    const instances = [
      new ConfigError('bad config'),
      new ValidationError('bad input'),
      new KeyProviderError('key missing'),
      new UnauthorizedError('unauth'),
      new AllowlistDeniedError('denied'),
      new RepoAccessDeniedError('no repo access'),
      new CliAuthForbiddenError('cli forbidden'),
      new CapabilityRevokedError('revoked'),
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
    expect(codes.size).toBe(21);

    const leaky = new UnauthorizedError(
      'Failed auth with ghu_1234567890abcdefghijklmnopqrstuvwxyzABCD',
    );
    expect(leaky.message).not.toContain('ghu_1234567890');
    expect(leaky.message).toContain('[REDACTED]');
    expect(leaky.toSafeJSON().code).toBe('UNAUTHORIZED');
  });
});

describe('C-01: Boundary schemas & runtime validators', () => {
  it('validates SessionId, GithubUserId, GenerationLease, CapabilityTokenClaims, ReviewInputManifest, ReviewerAttestation, PrReadinessState, PatchEditRequest, EmbeddingState, and SemanticStatus', () => {
    const sessionId = parseSessionId('550e8400-e29b-41d4-a716-446655440000');
    const userId = parseGithubUserId(123456);
    expect(sessionId).toBe('550e8400-e29b-41d4-a716-446655440000');
    expect(userId).toBe(123456);

    const lease = parseGenerationLease({
      sessionId,
      generation: 3,
      holderUserId: userId,
      acquiredAt: '2026-12-16T00:00:00.000Z',
    });
    expect(lease.generation).toBe(3);

    const claims = parseCapabilityTokenClaims({
      actorUserId: userId,
      sessionId,
      generation: 3,
      audience: 'archon-memory-mcp',
      allowedOps: ['search_memories', 'propose_memory'],
      expiresAt: '2026-12-16T00:15:00.000Z',
    });
    expect(claims.audience).toBe('archon-memory-mcp');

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

    // Timezone-less timestamps and invalid calendar dates MUST fail closed
    for (const badTimestamp of [
      '2026-12-16 00:15',
      '2026-12-16T00:15:00',
      '2026-02-30T00:00:00Z',
    ]) {
      expect(() =>
        parseCapabilityTokenClaims({
          actorUserId: 123456,
          sessionId: '550e8400-e29b-41d4-a716-446655440000',
          generation: 1,
          audience: 'archon-memory-mcp',
          allowedOps: ['search_memories'],
          expiresAt: badTimestamp,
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

  it('redacts capability tokens, >2048-char JSON secrets, short/long Authorization headers, and prefixed env assignments without tail leaks', () => {
    const longJsonSecret = `${'A'.repeat(2100)}_TAIL_LEAK_MARKER`;
    const longBearer = `${'B'.repeat(600)}_BEARER_TAIL`;
    const payload = [
      JSON.stringify({
        capabilityToken: 'cap-secret-camel-123',
        capability_token: 'cap-secret-snake-456',
        secret: longJsonSecret,
      }),
      'Authorization: Basic dTpw',
      `Authorization: Bearer ${longBearer}`,
      'GITHUB_APP_CLIENT_SECRET=tiny',
      'ARCHON_CAPABILITY_TOKEN="tok with spaces and \\"quotes\\""',
      "DB_PASSWORD='pw with spaces'",
    ].join('\n');

    const res = redactSensitive(payload);
    expect(res.redacted).not.toContain('cap-secret-camel-123');
    expect(res.redacted).not.toContain('cap-secret-snake-456');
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

describe('C-01: Minimal-env allowlist & McpLauncherPort', () => {
  it('strips CREDENTIALS_DIRECTORY, DOCKER_HOST, DB passwords/URLs, and master keys while keeping explicit safe vars', () => {
    const daemonEnv: Record<string, string | undefined> = {
      PATH: '/usr/local/bin:/usr/bin:/bin',
      LANG: 'C.UTF-8',
      TZ: 'UTC',
      NODE_ENV: 'production',
      CREDENTIALS_DIRECTORY: '/run/credentials/archon-lite.service',
      DOCKER_HOST: 'unix:///run/user/1000/docker.sock',
      DATABASE_URL: 'postgres://archon_app:secret@127.0.0.1:5432/archon',
      PGPASSWORD: 'secret',
      ARCHON_MASTER_KEY: 'deadbeef',
      ARCHON_ADMIN_PASSWORD: 'admin-secret',
      GITHUB_TOKEN: 'ghu_secret',
    };

    const childEnv = buildMinimalChildEnv(daemonEnv, {
      ARCHON_IPC_SOCKET: '/run/archon-lite/ipc.sock',
    });

    expect(childEnv.PATH).toBe('/usr/local/bin:/usr/bin:/bin');
    expect(childEnv.ARCHON_IPC_SOCKET).toBe('/run/archon-lite/ipc.sock');
    expect(childEnv.CREDENTIALS_DIRECTORY).toBeUndefined();
    expect(childEnv.DOCKER_HOST).toBeUndefined();
    expect(childEnv.DATABASE_URL).toBeUndefined();
    expect(childEnv.PGPASSWORD).toBeUndefined();
    expect(childEnv.ARCHON_MASTER_KEY).toBeUndefined();
    expect(childEnv.ARCHON_ADMIN_PASSWORD).toBeUndefined();
    expect(childEnv.GITHUB_TOKEN).toBeUndefined();
  });

  it('throws ValidationError if a caller attempts to inject forbidden or non-allowlisted env vars into extraEnv', () => {
    for (const badExtra of [
      { CREDENTIALS_DIRECTORY: '/run/credentials' },
      { DOCKER_HOST: 'unix:///var/run/docker.sock' },
      { DATABASE_URL: 'postgres://x' },
      { LD_PRELOAD: '/tmp/evil.so' },
      { NODE_OPTIONS: '--require /tmp/evil.js' },
      { COPILOT_SDK_AUTH_TOKEN: 'secret-token' },
      { PATH: '/tmp/evil-bin' },
    ] as ReadonlyArray<Record<string, string>>) {
      expect(() => buildMinimalChildEnv({ PATH: '/usr/bin' }, badExtra)).toThrow(ValidationError);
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

describe('C-01: Protected Unix domain socket IPC codecs & permission checks', () => {
  it('encodes/decodes valid IPC frames and rejects malformed or wrong-direction frames', () => {
    const req: IpcRequest = {
      id: 'req-1',
      op: 'search_memories',
      capabilityToken: 'cap-token-abc',
      payload: { query: 'pgvector', limit: 10 },
    };
    const encoded = encodeIpcFrame(req);
    const decoded = decodeIpcRequest(encoded);
    expect(decoded).toEqual(req);
    expect(decodeIpcFrame<IpcRequest>(encoded, 'request')).toEqual(req);

    // Response-shaped frame MUST be rejected when decoding a request
    expect(() => decodeIpcRequest(Buffer.from('{"id":"a","ok":true}\n', 'utf8'))).toThrow(
      ValidationError,
    );
    expect(() =>
      decodeIpcFrame(Buffer.from('{"id":"a","ok":true}\n', 'utf8'), 'request'),
    ).toThrow(ValidationError);
    // Request-shaped frame MUST be rejected when decoding a response
    expect(() => decodeIpcResponse(encoded)).toThrow(ValidationError);

    expect(() => decodeIpcFrame(Buffer.from('not-json\n', 'utf8'))).toThrow(ValidationError);
    expect(() => decodeIpcFrame(Buffer.from('{"missing":"fields"}\n', 'utf8'))).toThrow(
      ValidationError,
    );
  });

  it('validates 0700 runtime dir + 0600 socket permissions, confines socket to runtime dir, and round-trips IpcClient calls', async () => {
    const runtimeDir = createTempDir('archon-ipc-');
    const otherRuntimeDir = createTempDir('archon-ipc-other-');
    fs.chmodSync(runtimeDir, 0o700);
    fs.chmodSync(otherRuntimeDir, 0o700);
    assertSecureRuntimeDir(runtimeDir);

    const sockPath = resolveIpcSocketPath(runtimeDir, 'ipc.sock');
    const server = net.createServer((socket) => {
      let buf = '';
      socket.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const nl = buf.indexOf('\n');
        if (nl !== -1) {
          const rawLine = buf.slice(0, nl + 1);
          const req = decodeIpcRequest(Buffer.from(rawLine, 'utf8'));
          const resp: IpcResponse = {
            id: req.id,
            ok: true,
            result: { echoedOp: req.op },
          };
          socket.write(encodeIpcFrame(resp));
          socket.end();
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(sockPath, () => resolve()));
    fs.chmodSync(sockPath, 0o600);

    try {
      assertSecureIpcSocketPath(sockPath, runtimeDir);
      // Socket outside configured runtimeDirectory MUST fail closed before connecting
      expect(() => assertSecureIpcSocketPath(sockPath, otherRuntimeDir)).toThrow(
        SandboxPolicyError,
      );
      const misdirectedClient = createIpcClient({
        runtimeDirectory: otherRuntimeDir,
        socketPath: sockPath,
        timeoutMs: 2_000,
      });
      await expect(
        misdirectedClient.call({
          op: 'get_memory',
          capabilityToken: 'cap-token-should-not-send',
          payload: { memoryId: 'm1' },
        }),
      ).rejects.toThrow(SandboxPolicyError);

      const client = createIpcClient({
        runtimeDirectory: runtimeDir,
        timeoutMs: 2_000,
      });
      const res = await client.call<{ echoedOp: string }>({
        op: 'get_memory',
        capabilityToken: 'cap-token-xyz',
        payload: { memoryId: 'm1' },
      });
      expect(res.echoedOp).toBe('get_memory');

      // Lax permissions on socket MUST fail closed
      fs.chmodSync(sockPath, 0o644);
      expect(() => assertSecureIpcSocketPath(sockPath)).toThrow(SandboxPolicyError);

      // Lax permissions on runtime dir MUST fail closed
      fs.chmodSync(runtimeDir, 0o755);
      expect(() => assertSecureRuntimeDir(runtimeDir)).toThrow(SandboxPolicyError);
    } finally {
      fs.chmodSync(runtimeDir, 0o700);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('C-01: Linux SecretKeyProvider (LoadCredential, 0600 keyfile, archon_admin scoping & portable key escrow)', () => {
  it('loads master key, 4 runtime DB credentials, optional fallback embedding API key, and scopes archon_admin strictly to maintenance mode', async () => {
    const credsDir = createTempDir('archon-creds-');
    fs.chmodSync(credsDir, 0o700);

    const masterKeyHex = crypto.randomBytes(32).toString('hex');
    const writeCred = (name: string, val: string): void => {
      const p = path.join(credsDir, name);
      fs.writeFileSync(p, val, { mode: 0o600 });
      fs.chmodSync(p, 0o600);
    };

    writeCred('master_key', masterKeyHex);
    writeCred('db_archon_migrator_password', 'migrator-pw');
    writeCred('db_archon_app_password', 'app-pw');
    writeCred('db_archon_search_mcp_ro_password', 'search-ro-pw');
    writeCred('db_archon_memory_mcp_password', 'memory-pw');
    writeCred('embedding_fallback_api_key', 'fallback-embed-key');

    // Runtime daemon provider MUST refuse archon_admin
    const runtimeProvider = new LinuxSecretKeyProvider({
      credentialsDirectory: credsDir,
      allowAdminBootstrap: false,
    });
    expect((await runtimeProvider.getMasterKey()).toString('hex')).toBe(masterKeyHex);
    const dbCreds = await runtimeProvider.getRuntimeDbCredentials();
    expect(dbCreds.archon_app.password).toBe('app-pw');
    expect(dbCreds.archon_migrator.password).toBe('migrator-pw');
    expect(dbCreds.archon_search_mcp_ro.password).toBe('search-ro-pw');
    expect(dbCreds.archon_memory_mcp.password).toBe('memory-pw');
    expect(await runtimeProvider.getEmbeddingFallbackApiKey()).toBe('fallback-embed-key');
    await expect(runtimeProvider.getAdminBootstrapCredential()).rejects.toThrow(KeyProviderError);

    // Missing embedding_fallback_api_key MUST fail closed when required (C-01 negative case 6)
    const noFallbackCredsDir = createTempDir('archon-creds-nofb-');
    fs.chmodSync(noFallbackCredsDir, 0o700);
    fs.writeFileSync(path.join(noFallbackCredsDir, 'master_key'), masterKeyHex, { mode: 0o600 });
    fs.chmodSync(path.join(noFallbackCredsDir, 'master_key'), 0o600);
    const noFallbackProvider = new LinuxSecretKeyProvider({
      credentialsDirectory: noFallbackCredsDir,
      allowAdminBootstrap: false,
    });
    expect(await noFallbackProvider.getEmbeddingFallbackApiKey()).toBeUndefined();
    await expect(
      noFallbackProvider.getEmbeddingFallbackApiKey({ required: true }),
    ).rejects.toThrow(KeyProviderError);

    // Maintenance provider MAY read archon_admin from separate maintenance credentials dir
    const maintCredsDir = createTempDir('archon-creds-maint-');
    fs.chmodSync(maintCredsDir, 0o700);
    fs.writeFileSync(path.join(maintCredsDir, 'db_archon_admin_password'), 'admin-only-pw', {
      mode: 0o600,
    });
    fs.chmodSync(path.join(maintCredsDir, 'db_archon_admin_password'), 0o600);
    const maintenanceProvider = new LinuxSecretKeyProvider({
      credentialsDirectory: maintCredsDir,
      allowAdminBootstrap: true,
    });
    const adminCred = await maintenanceProvider.getAdminBootstrapCredential();
    expect(adminCred.username).toBe('archon_admin');
    expect(adminCred.password).toBe('admin-only-pw');
  });

  it('rejects combined runtime keyfiles containing adminDbPassword and supports separate maintenance adminKeyfilePath', async () => {
    const dir = createTempDir('archon-combined-kf-');
    fs.chmodSync(dir, 0o700);
    const combinedFile = path.join(dir, 'combined.json');
    fs.writeFileSync(
      combinedFile,
      JSON.stringify({
        masterKeyHex: crypto.randomBytes(32).toString('hex'),
        runtimeDb: {
          archon_migrator: 'm',
          archon_app: 'a',
          archon_search_mcp_ro: 's',
          archon_memory_mcp: 'mem',
        },
        adminDbPassword: 'should-not-be-here',
      }),
      { mode: 0o600 },
    );
    fs.chmodSync(combinedFile, 0o600);

    const runtimeProvider = new LinuxSecretKeyProvider({
      keyfilePath: combinedFile,
      allowAdminBootstrap: false,
    });
    await expect(runtimeProvider.getMasterKey()).rejects.toThrow(KeyProviderError);

    const runtimeKeyfile = path.join(dir, 'runtime.json');
    const adminKeyfile = path.join(dir, 'admin.json');
    fs.writeFileSync(
      runtimeKeyfile,
      JSON.stringify({
        masterKeyHex: crypto.randomBytes(32).toString('hex'),
        runtimeDb: {
          archon_migrator: 'm',
          archon_app: 'a',
          archon_search_mcp_ro: 's',
          archon_memory_mcp: 'mem',
        },
      }),
      { mode: 0o600 },
    );
    fs.writeFileSync(adminKeyfile, JSON.stringify({ adminDbPassword: 'maint-pw' }), {
      mode: 0o600,
    });
    fs.chmodSync(runtimeKeyfile, 0o600);
    fs.chmodSync(adminKeyfile, 0o600);

    expect(
      () =>
        new LinuxSecretKeyProvider({
          keyfilePath: runtimeKeyfile,
          adminKeyfilePath: adminKeyfile,
          allowAdminBootstrap: false,
        }),
    ).toThrow(KeyProviderError);

    const maintProvider = new LinuxSecretKeyProvider({
      keyfilePath: runtimeKeyfile,
      adminKeyfilePath: adminKeyfile,
      allowAdminBootstrap: true,
    });
    expect((await maintProvider.getAdminBootstrapCredential()).password).toBe('maint-pw');

    // Admin-only maintenance configuration (no runtime keyfilePath required) MUST succeed
    const adminOnlyMaintProvider = new LinuxSecretKeyProvider({
      adminKeyfilePath: adminKeyfile,
      allowAdminBootstrap: true,
    });
    expect((await adminOnlyMaintProvider.getAdminBootstrapCredential()).password).toBe('maint-pw');
  });

  it('rejects runtime CREDENTIALS_DIRECTORY containing db_archon_admin_password, supports root-owned ACL-masked LoadCredential modes, and preserves exact password whitespace', async () => {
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
      allowAdminBootstrap: false,
    });
    await expect(poisonedRuntimeProvider.getMasterKey()).rejects.toThrow(KeyProviderError);

    // Preserve leading/trailing spaces in passwords while stripping at most one trailing newline in credential files
    const wsCredsDir = createTempDir('archon-creds-ws-');
    fs.chmodSync(wsCredsDir, 0o700);
    fs.writeFileSync(path.join(wsCredsDir, 'master_key'), `${masterKeyHex}\n`, { mode: 0o600 });
    fs.writeFileSync(path.join(wsCredsDir, 'db_archon_migrator_password'), ' mig-pw \n', {
      mode: 0o600,
    });
    fs.writeFileSync(path.join(wsCredsDir, 'db_archon_app_password'), ' app-pw \r\n', {
      mode: 0o600,
    });
    fs.writeFileSync(path.join(wsCredsDir, 'db_archon_search_mcp_ro_password'), ' ro-pw ', {
      mode: 0o600,
    });
    fs.writeFileSync(path.join(wsCredsDir, 'db_archon_memory_mcp_password'), ' mem-pw ', {
      mode: 0o600,
    });
    const wsProvider = new LinuxSecretKeyProvider({
      credentialsDirectory: wsCredsDir,
      allowAdminBootstrap: false,
    });
    const wsCreds = await wsProvider.getRuntimeDbCredentials();
    expect(wsCreds.archon_migrator.password).toBe(' mig-pw ');
    expect(wsCreds.archon_app.password).toBe(' app-pw ');
    expect(wsCreds.archon_search_mcp_ro.password).toBe(' ro-pw ');
    expect(wsCreds.archon_memory_mcp.password).toBe(' mem-pw ');

    // Preserve exact JSON keyfile passwords (no trimming)
    const wsKeyDir = createTempDir('archon-kf-ws-');
    fs.chmodSync(wsKeyDir, 0o700);
    const wsKeyFile = path.join(wsKeyDir, 'runtime.json');
    fs.writeFileSync(
      wsKeyFile,
      JSON.stringify({
        masterKeyHex,
        runtimeDb: {
          archon_migrator: ' m ',
          archon_app: ' secret ',
          archon_search_mcp_ro: ' r ',
          archon_memory_mcp: ' mem ',
        },
      }),
      { mode: 0o600 },
    );
    const wsKfProvider = new LinuxSecretKeyProvider({
      keyfilePath: wsKeyFile,
      allowAdminBootstrap: false,
    });
    expect((await wsKfProvider.getRuntimeDbCredentials()).archon_app.password).toBe(' secret ');

    // When running as root (simulating systemd root-owned LoadCredential mount), ACL mask 0o550/0o440 is accepted while 0o660/0o644 fails closed
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      const aclDir = createTempDir('archon-creds-acl-');
      fs.writeFileSync(path.join(aclDir, 'master_key'), `${masterKeyHex}\n`, { mode: 0o440 });
      fs.chmodSync(path.join(aclDir, 'master_key'), 0o440);
      fs.chmodSync(aclDir, 0o550);
      try {
        const aclProvider = new LinuxSecretKeyProvider({
          credentialsDirectory: aclDir,
          allowAdminBootstrap: false,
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
        runtimeDb: {
          archon_migrator: 'm1',
          archon_app: 'a1',
          archon_search_mcp_ro: 's1',
          archon_memory_mcp: 'mem1',
        },
      }),
      { mode: 0o644 },
    );
    fs.chmodSync(keyFile, 0o644);

    const provider = new LinuxSecretKeyProvider({
      keyfilePath: keyFile,
      allowAdminBootstrap: false,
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
        runtimeDb: {
          archon_migrator: 'm',
          archon_app: 'a',
          archon_search_mcp_ro: 's',
          archon_memory_mcp: 'mem',
        },
      }),
      { mode: 0o600 },
    );
    fs.symlinkSync(realFile, linkFile);
    const symlinkProvider = new LinuxSecretKeyProvider({
      keyfilePath: linkFile,
      allowAdminBootstrap: false,
    });
    await expect(symlinkProvider.getMasterKey()).rejects.toThrow(KeyProviderError);
  });
});

describe('C-01: All 5 cross-layer runtime port interfaces & McpLauncherPort compile-time contract shape', () => {
  it('re-exports AuthWebPort, SessionStorePort, BrokerStorePort, SearchMemoryStorePort, PrClockStorePort, and McpLauncherPort from src/shared/index.ts', () => {
    // Compile-time structural check ensuring all 5 port interfaces and McpLauncherPort are exported with required methods
    type AssertKeys<T, K extends keyof T> = K;
    const authMethods: AssertKeys<
      AuthWebPort,
      | 'startOAuthLogin'
      | 'completeOAuthCallback'
      | 'authenticateSessionCookie'
      | 'verifyCsrfToken'
      | 'invalidateSessionsAndCapabilities'
      | 'validateCliDevMode'
    >[] = [
      'startOAuthLogin',
      'completeOAuthCallback',
      'authenticateSessionCookie',
      'verifyCsrfToken',
      'invalidateSessionsAndCapabilities',
      'validateCliDevMode',
    ];
    const sessionStoreMethods: AssertKeys<
      SessionStorePort,
      | 'createSession'
      | 'listSessions'
      | 'appendSessionEvent'
      | 'readSessionEvents'
      | 'acquireGenerationLease'
      | 'checkGenerationLease'
      | 'bumpGenerationLease'
      | 'saveReviewInputManifest'
      | 'saveReviewerAttestation'
      | 'getRecoveryModeState'
      | 'exitRecoveryMode'
      | 'journalPublishOperation'
      | 'readPublishOperation'
      | 'appendAuditLog'
      | 'admitAutonomousTurnWithBudget'
    >[] = [
      'createSession',
      'listSessions',
      'appendSessionEvent',
      'readSessionEvents',
      'acquireGenerationLease',
      'checkGenerationLease',
      'bumpGenerationLease',
      'saveReviewInputManifest',
      'saveReviewerAttestation',
      'getRecoveryModeState',
      'exitRecoveryMode',
      'journalPublishOperation',
      'readPublishOperation',
      'appendAuditLog',
      'admitAutonomousTurnWithBudget',
    ];
    const brokerStoreMethods: AssertKeys<
      BrokerStorePort,
      | 'recordBrokerOperation'
      | 'transitionBrokerOperation'
      | 'listPendingBrokerOperations'
      | 'assertGenerationAndRecordDispatch'
      | 'serializeStopAgainstDispatch'
      | 'appendAuditLog'
    >[] = [
      'recordBrokerOperation',
      'transitionBrokerOperation',
      'listPendingBrokerOperations',
      'assertGenerationAndRecordDispatch',
      'serializeStopAgainstDispatch',
      'appendAuditLog',
    ];
    const searchStoreMethods: AssertKeys<
      SearchMemoryStorePort,
      | 'searchSearchableMessagesLexical'
      | 'searchMemoriesLexical'
      | 'searchSearchableMessagesVector'
      | 'searchMemoriesVector'
      | 'readSearchableSessionEvents'
      | 'createMemory'
      | 'getMemory'
      | 'editMemory'
      | 'listMemoryRevisions'
      | 'approveMemory'
      | 'archiveMemory'
      | 'remediateSecretMemory'
      | 'claimPendingEmbeddingRows'
      | 'storeEmbeddingVector'
      | 'markEmbeddingState'
      | 'getEmbeddingCoverageStats'
      | 'appendAuditLog'
    >[] = [
      'searchSearchableMessagesLexical',
      'searchMemoriesLexical',
      'searchSearchableMessagesVector',
      'searchMemoriesVector',
      'readSearchableSessionEvents',
      'createMemory',
      'getMemory',
      'editMemory',
      'listMemoryRevisions',
      'approveMemory',
      'archiveMemory',
      'remediateSecretMemory',
      'claimPendingEmbeddingRows',
      'storeEmbeddingVector',
      'markEmbeddingState',
      'getEmbeddingCoverageStats',
      'appendAuditLog',
    ];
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
    const launcherMethods: AssertKeys<McpLauncherPort, 'spawnMcpServer'>[] = ['spawnMcpServer'];

    // Compile-time assertions for SearchMemoryStorePort staleness, repo-scope, and write-authorization contracts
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
      kind: 'human_ui',
      actorUserId: parseGithubUserId(1001),
    };
    const sampleAgentAuth: MemoryWriteAuthorization = {
      kind: 'agent_capability',
      sessionId: parseSessionId('550e8400-e29b-41d4-a716-446655440000'),
      expectedGeneration: 2,
      expiresAt: '2026-12-16T01:00:00.000Z',
    };

    expect(authMethods.length).toBe(6);
    expect(sessionStoreMethods.length).toBe(15);
    expect(brokerStoreMethods.length).toBe(6);
    expect(searchStoreMethods.length).toBe(17);
    expect(prClockStoreMethods.length).toBe(12);
    expect(launcherMethods.length).toBe(1);
    expect(pendingRowKeys.length).toBe(7);
    expect(createMemoryAuthKey).toBe('writeAuthorization');
    expect(editMemoryAuthKey).toBe('writeAuthorization');
    expect(sampleHumanAuth.kind).toBe('human_ui');
    expect(sampleAgentAuth.kind).toBe('agent_capability');
  });
});
