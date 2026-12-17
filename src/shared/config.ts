import net from 'node:net';
import { buildMinimalChildEnv } from './env-allowlist.js';
import { CliAuthForbiddenError, ConfigError } from './errors.js';
import type { GithubRepoId, GithubUserId } from './schemas.js';

export type NodeEnvMode = 'production' | 'development' | 'test';
export type AuthMode = 'oauth' | 'cli';
export type EmbeddingProviderKind = 'copilot' | 'openai_compatible';

export interface HttpConfig {
  readonly bindHost?: '127.0.0.1';
  readonly port: number;
  readonly bindSocket?: string;
  readonly publicOrigins: readonly string[];
  readonly trustProxy: readonly string[];
}

export interface AuthConfig {
  readonly mode: AuthMode;
  readonly cliDevPort?: number;
  readonly githubAppClientId?: string;
  readonly allowedGithubUserIds: readonly GithubUserId[];
}

const app = { osUser: 'archon-lite', user: 'archon_app' } as const;
const migrator = { osUser: 'archon-migrator', user: 'archon_migrator' } as const;
const admin = { osUser: 'archon-admin', user: 'archon_admin' } as const;
const peers = { daemon: app, migrate: migrator, bootstrap: admin, backup: admin, restore: admin };
export type DatabaseCommand = keyof typeof peers;

export type PostgresConfig = {
  readonly host: string;
  readonly port: 5432;
  readonly database: 'archon_lite';
} & (typeof peers)[DatabaseCommand];

/** The CLI selects the command, never a caller-provided role or OS user. */
export function postgresForCommand(config: PostgresConfig, command: DatabaseCommand): PostgresConfig {
  if (!Object.hasOwn(peers, command)) throw new ConfigError('Unknown database command.');
  return { host: config.host, port: 5432, database: 'archon_lite', ...peers[command] };
}

export interface WorkspaceImagesConfig {
  readonly defaultImage: string;
  readonly allowlist: readonly string[];
  readonly perRepoById: Readonly<Record<number, string>>;
}

export interface EmbeddingFallbackConfig {
  readonly url: string;
  readonly model: string;
}

export interface EmbeddingConfig {
  readonly provider: EmbeddingProviderKind;
  readonly activeProfile: string;
  readonly dimensions: 1024;
  readonly fallback?: EmbeddingFallbackConfig;
}

export interface ArchonConfig {
  readonly envMode: NodeEnvMode;
  readonly http: HttpConfig;
  readonly postgres: PostgresConfig;
  readonly sdkCliEnv: Readonly<Record<string, string>>;
  readonly runtimeDirectory: string;
  readonly credentialsDirectory?: string;
  readonly keyfilePath?: string;
  readonly auth: AuthConfig;
  readonly workspaceImages: WorkspaceImagesConfig;
  readonly embedding: EmbeddingConfig;
}

const POSITIVE_INT_REGEX = /^[1-9]\d*$/;
const SHA256_DIGEST_REGEX = /^sha256:[a-f0-9]{64}$/;
const OCI_NAME_REGEX =
  /^[a-zA-Z0-9][a-zA-Z0-9._:-]*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*(?::[A-Za-z0-9_][A-Za-z0-9._-]{0,127})?$/;
const EMBEDDING_PROFILE_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/;
const FORBIDDEN_FIXED_NON_1024_MODELS = new Set<string>([
  'text-embedding-ada-002',
  'text-embedding-ada-001',
]);

function socketConfig(env: Readonly<Record<string, string | undefined>>): PostgresConfig {
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || name === 'PGHOST' || name === 'PGDATABASE') continue;
    if (/^(?:PG|POSTGRES|DATABASE_|DB_|ARCHON_(?:PG|DB|DATABASE|APP_PASSWORD|MIGRATOR_PASSWORD|ADMIN_PASSWORD))/i.test(name)) {
      throw new ConfigError('Database overrides are forbidden; use only PGHOST and PGDATABASE.');
    }
  }
  const host = env.PGHOST;
  if (!host || !/^(?:\/(?!\.{1,2}(?:\/|$))[a-zA-Z0-9_.-]+)+$/.test(host) ||
      Buffer.byteLength(`${host}/.s.PGSQL.5432`) >= 108) {
    throw new ConfigError('PGHOST must be an explicit absolute Unix socket directory.');
  }
  if (env.PGDATABASE !== 'archon_lite') {
    throw new ConfigError('PGDATABASE must name the dedicated peer database.');
  }
  return { host, port: 5432, database: env.PGDATABASE, ...app };
}

function assertAbsoluteSafePath(raw: string, envName: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    !trimmed.startsWith('/') ||
    trimmed.includes('\0') ||
    trimmed.split('/').includes('..')
  ) {
    throw new ConfigError(`${envName} must be a normalized absolute POSIX path.`);
  }
  return trimmed;
}

function parsePort(raw: string, envName: string, useCliError = false): number {
  if (!POSITIVE_INT_REGEX.test(raw.trim())) {
    const msg = `${envName} must be an integer TCP port between 1 and 65535.`;
    throw useCliError ? new CliAuthForbiddenError(msg) : new ConfigError(msg);
  }
  const num = Number(raw.trim());
  if (!Number.isSafeInteger(num) || num < 1 || num > 65535) {
    const msg = `${envName} must be an integer TCP port between 1 and 65535.`;
    throw useCliError ? new CliAuthForbiddenError(msg) : new ConfigError(msg);
  }
  return num;
}

function validateOrigin(raw: string, envMode: NodeEnvMode): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new ConfigError('PUBLIC_ORIGINS must not contain empty entries.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ConfigError('Malformed PUBLIC_ORIGINS entry; expected exact origin URL.');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new ConfigError('PUBLIC_ORIGINS entries must not embed credentials.');
  }
  if (parsed.origin !== trimmed) {
    throw new ConfigError(
      'PUBLIC_ORIGINS entries must be exact origins with no path, query, fragment, or trailing slash.',
    );
  }
  if (envMode === 'production') {
    if (parsed.protocol !== 'https:') {
      throw new ConfigError(
        `PUBLIC_ORIGINS entry "${parsed.origin}" must use https:// in production.`,
      );
    }
  } else if (parsed.protocol !== 'https:') {
    const isLoopbackHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' ||
        parsed.hostname === 'localhost' ||
        parsed.hostname === '[::1]');
    if (!isLoopbackHttp) {
      throw new ConfigError(
        `PUBLIC_ORIGINS entry "${parsed.origin}" must use https:// (or loopback http:// in dev/test).`,
      );
    }
  }
  return parsed.origin;
}

function validateTrustProxyEntry(entry: string): string {
  const trimmed = entry.trim();
  if (trimmed === 'loopback' || trimmed === 'none' || trimmed === 'unix') {
    return trimmed;
  }
  const slashIdx = trimmed.indexOf('/');
  const ipPart = slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx);
  const prefixPart = slashIdx === -1 ? undefined : trimmed.slice(slashIdx + 1);

  if (net.isIPv4(ipPart)) {
    if (prefixPart !== undefined) {
      if (!/^(?:[1-9]\d?)$/.test(prefixPart)) {
        throw new ConfigError(`Invalid IPv4 CIDR prefix in TRUST_PROXY: "${trimmed}".`);
      }
      const prefix = Number(prefixPart);
      if (prefix < 1 || prefix > 32) {
        throw new ConfigError(`IPv4 CIDR prefix out of range (1..32) in TRUST_PROXY: "${trimmed}".`);
      }
    }
    return trimmed;
  }

  if (net.isIPv6(ipPart)) {
    if (prefixPart !== undefined) {
      if (!/^(?:[1-9]\d{0,2})$/.test(prefixPart)) {
        throw new ConfigError(`Invalid IPv6 CIDR prefix in TRUST_PROXY: "${trimmed}".`);
      }
      const prefix = Number(prefixPart);
      if (prefix < 1 || prefix > 128) {
        throw new ConfigError(`IPv6 CIDR prefix out of range (1..128) in TRUST_PROXY: "${trimmed}".`);
      }
    }
    return trimmed;
  }

  throw new ConfigError(
    `Malformed TRUST_PROXY entry "${trimmed}"; expected "loopback", "none", "unix", or valid IP/CIDR.`,
  );
}

function validateDigestPinnedImage(raw: string, label: string): string {
  const trimmed = raw.trim();
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 0 || trimmed.indexOf('@', atIndex + 1) !== -1) {
    throw new ConfigError(
      `${label} ("${trimmed}") must be pinned by immutable @sha256:<64-hex> digest.`,
    );
  }
  const namePart = trimmed.slice(0, atIndex);
  const digestPart = trimmed.slice(atIndex + 1);
  if (!SHA256_DIGEST_REGEX.test(digestPart)) {
    throw new ConfigError(
      `${label} ("${trimmed}") has an invalid digest; expected @sha256:<64-lowercase-hex>.`,
    );
  }
  if (!OCI_NAME_REGEX.test(namePart)) {
    throw new ConfigError(
      `${label} ("${trimmed}") has an invalid container image repository name.`,
    );
  }
  return trimmed;
}

function parseWorkspaceAllowlist(
  raw: string | undefined,
  defaultImage: string,
): readonly string[] {
  const items = new Set<string>([defaultImage]);
  if (!raw || raw.trim().length === 0) {
    return [...items];
  }
  const trimmed = raw.trim();
  let entries: string[];
  if (trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new ConfigError('WORKSPACE_IMAGE_ALLOWLIST must be valid JSON array or comma list.');
    }
    if (!Array.isArray(parsed) || parsed.some((x) => typeof x !== 'string')) {
      throw new ConfigError('WORKSPACE_IMAGE_ALLOWLIST JSON value must be an array of strings.');
    }
    entries = parsed as string[];
  } else {
    entries = trimmed.split(',');
  }

  for (const entry of entries) {
    const validated = validateDigestPinnedImage(entry, 'WORKSPACE_IMAGE_ALLOWLIST');
    items.add(validated);
  }
  return [...items];
}

function parseRepoWorkspaceImages(
  raw: string | undefined,
  allowlist: ReadonlySet<string>,
): Readonly<Record<number, string>> {
  const result: Record<number, string> = {};
  if (!raw || raw.trim().length === 0) {
    return result;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ConfigError('REPO_WORKSPACE_IMAGES must be a valid JSON object.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ConfigError(
      'REPO_WORKSPACE_IMAGES must be a JSON object keyed by immutable numeric github_repo_id.',
    );
  }

  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!POSITIVE_INT_REGEX.test(key)) {
      throw new ConfigError(
        `REPO_WORKSPACE_IMAGES key "${key}" must be an immutable numeric github_repo_id (never mutable owner/name).`,
      );
    }
    const repoId = Number(key) as GithubRepoId;
    if (!Number.isSafeInteger(repoId) || repoId < 1) {
      throw new ConfigError(`REPO_WORKSPACE_IMAGES key "${key}" is out of safe integer range.`);
    }
    if (typeof value !== 'string') {
      throw new ConfigError(
        `REPO_WORKSPACE_IMAGES["${key}"] must be a digest-pinned image string.`,
      );
    }
    const validatedImage = validateDigestPinnedImage(
      value,
      `REPO_WORKSPACE_IMAGES["${key}"]`,
    );
    if (!allowlist.has(validatedImage)) {
      throw new ConfigError(
        `REPO_WORKSPACE_IMAGES["${key}"] selects image "${validatedImage}" which is not in WORKSPACE_IMAGE_ALLOWLIST.`,
      );
    }
    result[repoId] = validatedImage;
  }

  return result;
}

function validateFallbackUrl(raw: string, envMode: NodeEnvMode): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ConfigError('EMBEDDING_FALLBACK_URL is not a valid URL.');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new ConfigError('EMBEDDING_FALLBACK_URL must not embed credentials.');
  }
  if (envMode === 'production') {
    if (parsed.protocol !== 'https:') {
      throw new ConfigError('EMBEDDING_FALLBACK_URL must use https:// in production.');
    }
  } else if (parsed.protocol !== 'https:') {
    const isLoopbackHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' ||
        parsed.hostname === 'localhost' ||
        parsed.hostname === '[::1]');
    if (!isLoopbackHttp) {
      throw new ConfigError(
        'EMBEDDING_FALLBACK_URL must use https:// (or loopback http:// in dev/test).',
      );
    }
  }
  return parsed.toString();
}

export function loadConfig(
  env: Readonly<Record<string, string | undefined>>,
): ArchonConfig {
  const rawNodeEnv = (env.NODE_ENV ?? 'production').trim().toLowerCase();
  if (rawNodeEnv !== 'production' && rawNodeEnv !== 'development' && rawNodeEnv !== 'test') {
    throw new ConfigError(
      `Invalid NODE_ENV "${rawNodeEnv}"; expected production, development, or test.`,
    );
  }
  const envMode: NodeEnvMode = rawNodeEnv;

  const rawAuthMode = (env.AUTH_MODE ?? 'oauth').trim().toLowerCase();
  if (rawAuthMode !== 'oauth' && rawAuthMode !== 'cli') {
    throw new ConfigError(`Invalid AUTH_MODE "${rawAuthMode}"; expected oauth or cli.`);
  }
  const authMode: AuthMode = rawAuthMode;

  if (authMode === 'cli' && envMode === 'production') {
    throw new ConfigError(
      'AUTH_MODE=cli is forbidden when NODE_ENV=production; production deployments must use GitHub App OAuth.',
    );
  }

  const rawBindSocket = env.HTTP_BIND_SOCKET?.trim();
  const rawBindHost = env.HTTP_BIND_HOST?.trim();
  const httpPort =
    env.HTTP_PORT !== undefined && env.HTTP_PORT.trim().length > 0
      ? parsePort(env.HTTP_PORT, 'HTTP_PORT')
      : 3000;

  let bindHost: '127.0.0.1' | undefined;
  let bindSocket: string | undefined;

  if (rawBindSocket && rawBindSocket.length > 0) {
    if (rawBindHost && rawBindHost.length > 0) {
      throw new ConfigError('Set either HTTP_BIND_HOST or HTTP_BIND_SOCKET, not both.');
    }
    if (authMode === 'cli') {
      throw new CliAuthForbiddenError(
        'AUTH_MODE=cli requires strict 127.0.0.1 TCP bind with dedicated CLI_DEV_PORT (Unix socket bind is forbidden).',
      );
    }
    bindSocket = assertAbsoluteSafePath(rawBindSocket, 'HTTP_BIND_SOCKET');
  } else {
    const resolvedHost = rawBindHost && rawBindHost.length > 0 ? rawBindHost : '127.0.0.1';
    if (resolvedHost !== '127.0.0.1') {
      if (authMode === 'cli') {
        throw new CliAuthForbiddenError(
          `AUTH_MODE=cli is forbidden on non-loopback HTTP_BIND_HOST "${resolvedHost}"; bind strictly to 127.0.0.1.`,
        );
      }
      throw new ConfigError(
        `Non-loopback HTTP_BIND_HOST "${resolvedHost}" is forbidden; daemon HTTP must bind strictly to 127.0.0.1 or HTTP_BIND_SOCKET.`,
      );
    }
    bindHost = '127.0.0.1';
  }

  let cliDevPort: number | undefined;
  if (authMode === 'cli') {
    if (!env.CLI_DEV_PORT || env.CLI_DEV_PORT.trim().length === 0) {
      throw new CliAuthForbiddenError(
        'AUTH_MODE=cli requires an explicit dedicated CLI_DEV_PORT distinct from HTTP_PORT.',
      );
    }
    cliDevPort = parsePort(env.CLI_DEV_PORT, 'CLI_DEV_PORT', true);
    if (cliDevPort === httpPort) {
      throw new CliAuthForbiddenError(
        `CLI_DEV_PORT (${cliDevPort}) must be strictly distinct from reverse-proxy upstream HTTP_PORT (${httpPort}).`,
      );
    }
  }

  const rawPublicOrigins = env.PUBLIC_ORIGINS?.trim() ?? '';
  if (rawPublicOrigins.length === 0) {
    throw new ConfigError('PUBLIC_ORIGINS is required and must contain at least one origin.');
  }
  const publicOrigins = rawPublicOrigins
    .split(',')
    .map((entry) => validateOrigin(entry, envMode));

  const rawTrustProxy = env.TRUST_PROXY?.trim() ?? 'loopback';
  if (rawTrustProxy.length === 0) {
    throw new ConfigError('TRUST_PROXY must not be empty.');
  }
  const trustProxy = rawTrustProxy.split(',').map((entry) => validateTrustProxyEntry(entry));

  // Honor $RUNTIME_DIRECTORY; fallback to ARCHON_DEV_RUNTIME_DIR ONLY in dev/test (never hard-code /run/archon-lite)
  let runtimeDirectory: string;
  if (env.RUNTIME_DIRECTORY && env.RUNTIME_DIRECTORY.trim().length > 0) {
    runtimeDirectory = assertAbsoluteSafePath(env.RUNTIME_DIRECTORY, 'RUNTIME_DIRECTORY');
  } else if (
    envMode !== 'production' &&
    env.ARCHON_DEV_RUNTIME_DIR &&
    env.ARCHON_DEV_RUNTIME_DIR.trim().length > 0
  ) {
    runtimeDirectory = assertAbsoluteSafePath(
      env.ARCHON_DEV_RUNTIME_DIR,
      'ARCHON_DEV_RUNTIME_DIR',
    );
  } else {
    throw new ConfigError(
      'RUNTIME_DIRECTORY is required (injected by systemd RuntimeDirectory=archon-lite); dev fallback ARCHON_DEV_RUNTIME_DIR is permitted only in development/test.',
    );
  }

  const rawCredsDir = env.CREDENTIALS_DIRECTORY?.trim();
  const rawKeyfile = env.ARCHON_KEYFILE_PATH?.trim();
  const credentialsDirectory =
    rawCredsDir && rawCredsDir.length > 0
      ? assertAbsoluteSafePath(rawCredsDir, 'CREDENTIALS_DIRECTORY')
      : undefined;
  const keyfilePath =
    rawKeyfile && rawKeyfile.length > 0
      ? assertAbsoluteSafePath(rawKeyfile, 'ARCHON_KEYFILE_PATH')
      : undefined;

  if (!credentialsDirectory && !keyfilePath) {
    throw new ConfigError(
      'Either CREDENTIALS_DIRECTORY (systemd LoadCredential) or ARCHON_KEYFILE_PATH (0600 keyfile) must be configured.',
    );
  }

  const rawAllowlist = env.ALLOWED_GITHUB_USER_IDS?.trim() ?? '';
  if (rawAllowlist.length === 0) {
    throw new ConfigError(
      'ALLOWED_GITHUB_USER_IDS is required and must list 1..10 numeric GitHub user IDs.',
    );
  }
  const rawIdTokens = rawAllowlist.split(',').map((t) => t.trim());
  if (rawIdTokens.length > 10) {
    throw new ConfigError(
      `ALLOWED_GITHUB_USER_IDS exceeds the maximum of 10 users (got ${rawIdTokens.length}).`,
    );
  }
  const seenIds = new Set<number>();
  const allowedGithubUserIds: GithubUserId[] = [];
  for (const token of rawIdTokens) {
    if (!POSITIVE_INT_REGEX.test(token)) {
      throw new ConfigError(
        `Invalid ALLOWED_GITHUB_USER_IDS entry "${token}"; must be an immutable positive numeric github_user_id.`,
      );
    }
    const parsedId = Number(token);
    if (!Number.isSafeInteger(parsedId) || parsedId < 1) {
      throw new ConfigError(`ALLOWED_GITHUB_USER_IDS entry "${token}" is out of range.`);
    }
    if (!seenIds.has(parsedId)) {
      seenIds.add(parsedId);
      allowedGithubUserIds.push(parsedId as GithubUserId);
    }
  }

  const githubAppClientId = env.GITHUB_APP_CLIENT_ID?.trim() || undefined;
  if (authMode === 'oauth' && !githubAppClientId) {
    throw new ConfigError('GITHUB_APP_CLIENT_ID is required when AUTH_MODE=oauth.');
  }

  const rawDefaultImage = env.DEFAULT_WORKSPACE_IMAGE?.trim() ?? '';
  if (rawDefaultImage.length === 0) {
    throw new ConfigError(
      'DEFAULT_WORKSPACE_IMAGE is required and must be pinned by @sha256:<64-hex> digest.',
    );
  }
  const defaultImage = validateDigestPinnedImage(rawDefaultImage, 'DEFAULT_WORKSPACE_IMAGE');
  const workspaceAllowlist = parseWorkspaceAllowlist(
    env.WORKSPACE_IMAGE_ALLOWLIST,
    defaultImage,
  );
  const perRepoById = parseRepoWorkspaceImages(
    env.REPO_WORKSPACE_IMAGES,
    new Set(workspaceAllowlist),
  );

  // Strictly one active embedding_profile per deployment & dimensions = 1024 enforcement
  const rawProvider = (env.EMBEDDING_PROVIDER ?? 'copilot').trim().toLowerCase();
  if (rawProvider !== 'copilot' && rawProvider !== 'openai_compatible') {
    throw new ConfigError(
      `Invalid EMBEDDING_PROVIDER "${rawProvider}"; expected "copilot" or "openai_compatible".`,
    );
  }
  const embeddingProvider: EmbeddingProviderKind = rawProvider;

  const rawDimensions = env.EMBEDDING_DIMENSIONS?.trim();
  if (rawDimensions !== undefined && rawDimensions.length > 0) {
    if (rawDimensions !== '1024') {
      throw new ConfigError(
        `EMBEDDING_DIMENSIONS must be 1024 (got "${rawDimensions}"); Archon-Lite v1 vector schema is fixed to vector(1024).`,
      );
    }
  }

  let fallbackConfig: EmbeddingFallbackConfig | undefined;
  const hasFallbackUrl =
    env.EMBEDDING_FALLBACK_URL !== undefined && env.EMBEDDING_FALLBACK_URL.trim().length > 0;
  if (embeddingProvider === 'openai_compatible' || hasFallbackUrl) {
    if (!hasFallbackUrl) {
      throw new ConfigError(
        'EMBEDDING_FALLBACK_URL is required when EMBEDDING_PROVIDER=openai_compatible.',
      );
    }
    const url = validateFallbackUrl(env.EMBEDDING_FALLBACK_URL!, envMode);
    const model = env.EMBEDDING_FALLBACK_MODEL?.trim() ?? '';
    if (model.length === 0) {
      throw new ConfigError(
        'EMBEDDING_FALLBACK_MODEL is required when configuring an OpenAI-compatible embedding override.',
      );
    }
    if (FORBIDDEN_FIXED_NON_1024_MODELS.has(model.toLowerCase())) {
      throw new ConfigError(
        `EMBEDDING_FALLBACK_MODEL "${model}" has fixed non-1024 dimensions and is forbidden; configure a model supporting dimensions=1024.`,
      );
    }
    fallbackConfig = { url, model };
  }

  const canonicalProfileBase =
    embeddingProvider === 'copilot'
      ? 'copilot:metis-1024-I16-Binary:1024'
      : `openai_compatible:${fallbackConfig!.model}:1024`;
  const activeProfile = (env.EMBEDDING_PROFILE ?? canonicalProfileBase).trim();
  if (
    activeProfile.length === 0 ||
    activeProfile.includes(',') ||
    /\s/.test(activeProfile) ||
    !EMBEDDING_PROFILE_REGEX.test(activeProfile)
  ) {
    throw new ConfigError(
      `EMBEDDING_PROFILE ("${activeProfile}") must identify strictly ONE active embedding profile per deployment.`,
    );
  }
  if (
    activeProfile !== canonicalProfileBase &&
    !activeProfile.startsWith(`${canonicalProfileBase}:`)
  ) {
    throw new ConfigError(
      `EMBEDDING_PROFILE ("${activeProfile}") is incompatible with active embedding configuration; expected "${canonicalProfileBase}" (or "${canonicalProfileBase}:<revision>") so incompatible vector spaces are never mixed.`,
    );
  }

  return {
    envMode,
    http: {
      ...(bindHost !== undefined ? { bindHost } : {}),
      port: httpPort,
      ...(bindSocket !== undefined ? { bindSocket } : {}),
      publicOrigins,
      trustProxy,
    },
    postgres: socketConfig(env),
    sdkCliEnv: buildMinimalChildEnv(env, {}, { profile: 'sdk_cli' }),
    runtimeDirectory,
    ...(credentialsDirectory !== undefined ? { credentialsDirectory } : {}),
    ...(keyfilePath !== undefined ? { keyfilePath } : {}),
    auth: {
      mode: authMode,
      ...(cliDevPort !== undefined ? { cliDevPort } : {}),
      ...(githubAppClientId !== undefined ? { githubAppClientId } : {}),
      allowedGithubUserIds,
    },
    workspaceImages: {
      defaultImage,
      allowlist: workspaceAllowlist,
      perRepoById,
    },
    embedding: {
      provider: embeddingProvider,
      activeProfile,
      dimensions: 1024,
      ...(fallbackConfig !== undefined ? { fallback: fallbackConfig } : {}),
    },
  };
}
