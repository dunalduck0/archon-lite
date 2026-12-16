import { ValidationError } from './errors.js';

export type ChildEnvProfile = 'sdk_cli' | 'toolbox_ro' | 'toolbox_rw';

export interface BuildMinimalChildEnvOptions {
  readonly profile: ChildEnvProfile;
}

const SAFE_INHERITED_ENV_KEYS = new Set<string>([
  'PATH',
  'HOME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'TERM',
  'TMPDIR',
  'NODE_ENV',
]);

const ALWAYS_FORBIDDEN_ENV_KEYS = new Set<string>([
  'CREDENTIALS_DIRECTORY',
  'DOCKER_HOST',
  'DOCKER_TLS_VERIFY',
  'DOCKER_CERT_PATH',
  'DATABASE_URL',
  'PGPASSWORD',
  'PGPASSFILE',
  'PGUSER',
  'PGHOST',
  'PGPORT',
  'PGDATABASE',
  'PGSSLMODE',
  'PGSSLROOTCERT',
  'ARCHON_MASTER_KEY',
  'ARCHON_KEYFILE_PATH',
  'ARCHON_ADMIN_PASSWORD',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'GITHUB_APP_CLIENT_SECRET',
  'EMBEDDING_FALLBACK_API_KEY',
]);

const ALWAYS_FORBIDDEN_ENV_PATTERNS: readonly RegExp[] = [
  /archon_(?:app|migrator|admin)/i,
  /^ARCHON_DB_/i,
  /^POSTGRES_/i,
];

const SDK_CLI_ALLOWED_EXTRA_KEYS = new Set<string>(['COPILOT_HOME', 'COPILOT_CLI_PATH']);

const TOOLBOX_COMMON_PG_KEYS = [
  'TOOLBOX_PG_HOST',
  'TOOLBOX_PG_PORT',
  'TOOLBOX_PG_DATABASE',
  'TOOLBOX_PG_SSLMODE',
  'TOOLBOX_PG_SSLROOTCERT',
] as const;

const TOOLBOX_RO_ALLOWED_EXTRA_KEYS = new Set<string>([
  ...TOOLBOX_COMMON_PG_KEYS,
  'TOOLBOX_PG_SEARCH_RO_USER',
  'TOOLBOX_PG_SEARCH_RO_PASSWORD',
]);

const TOOLBOX_RW_ALLOWED_EXTRA_KEYS = new Set<string>([
  ...TOOLBOX_COMMON_PG_KEYS,
  'TOOLBOX_PG_MEMORY_RW_USER',
  'TOOLBOX_PG_MEMORY_RW_PASSWORD',
]);

function getAllowedExtraKeys(profile: ChildEnvProfile): ReadonlySet<string> {
  switch (profile) {
    case 'sdk_cli':
      return SDK_CLI_ALLOWED_EXTRA_KEYS;
    case 'toolbox_ro':
      return TOOLBOX_RO_ALLOWED_EXTRA_KEYS;
    case 'toolbox_rw':
      return TOOLBOX_RW_ALLOWED_EXTRA_KEYS;
    default: {
      const exhaustive: never = profile;
      throw new ValidationError(
        `Invalid child env profile "${String(exhaustive)}"; expected "sdk_cli", "toolbox_ro", or "toolbox_rw".`,
      );
    }
  }
}

function isAlwaysForbiddenEnvKey(key: string): boolean {
  if (ALWAYS_FORBIDDEN_ENV_KEYS.has(key)) {
    return true;
  }
  return ALWAYS_FORBIDDEN_ENV_PATTERNS.some((pattern) => pattern.test(key));
}

const EXPECTED_TOOLBOX_ROLE_USER: Readonly<Record<'toolbox_ro' | 'toolbox_rw', string>> = {
  toolbox_ro: 'archon_search_mcp_ro',
  toolbox_rw: 'archon_memory_mcp',
};

function isNormalizedAbsolutePosixPath(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed.startsWith('/') &&
    !trimmed.includes('\0') &&
    !trimmed.split('/').includes('..')
  );
}

function assertSafeToolboxRoleValue(
  profile: ChildEnvProfile,
  key: string,
  val: string,
): void {
  if (profile === 'toolbox_ro' && key === 'TOOLBOX_PG_SEARCH_RO_USER') {
    if (val.trim() !== EXPECTED_TOOLBOX_ROLE_USER.toolbox_ro) {
      throw new ValidationError(
        `TOOLBOX_PG_SEARCH_RO_USER must be pinned strictly to "${EXPECTED_TOOLBOX_ROLE_USER.toolbox_ro}".`,
      );
    }
  } else if (profile === 'toolbox_rw' && key === 'TOOLBOX_PG_MEMORY_RW_USER') {
    if (val.trim() !== EXPECTED_TOOLBOX_ROLE_USER.toolbox_rw) {
      throw new ValidationError(
        `TOOLBOX_PG_MEMORY_RW_USER must be pinned strictly to "${EXPECTED_TOOLBOX_ROLE_USER.toolbox_rw}".`,
      );
    }
  }
}

function assertSafeToolboxTlsEnv(
  profile: ChildEnvProfile,
  extraEnv: Readonly<Record<string, string>>,
): void {
  if (profile === 'sdk_cli') {
    return;
  }
  const hasHost = 'TOOLBOX_PG_HOST' in extraEnv;
  const hasSslMode = 'TOOLBOX_PG_SSLMODE' in extraEnv;
  const hasSslRootCert = 'TOOLBOX_PG_SSLROOTCERT' in extraEnv;

  const host = extraEnv.TOOLBOX_PG_HOST?.trim();
  const sslMode = extraEnv.TOOLBOX_PG_SSLMODE?.trim().toLowerCase();
  const sslRootCert = extraEnv.TOOLBOX_PG_SSLROOTCERT?.trim();

  if (hasHost && (!host || host.length === 0)) {
    throw new ValidationError('TOOLBOX_PG_HOST must be a non-empty hostname or IP address.');
  }

  if (hasSslMode && sslMode !== 'verify-full' && sslMode !== 'disable') {
    throw new ValidationError(
      'TOOLBOX_PG_SSLMODE must be "verify-full" (or "disable" strictly when TOOLBOX_PG_HOST is 127.0.0.1).',
    );
  }

  if (hasHost && host !== '127.0.0.1') {
    if (sslMode !== 'verify-full') {
      throw new ValidationError(
        `Non-loopback TOOLBOX_PG_HOST under profile "${profile}" requires TOOLBOX_PG_SSLMODE=verify-full.`,
      );
    }
    if (!sslRootCert || !isNormalizedAbsolutePosixPath(sslRootCert)) {
      throw new ValidationError(
        `Non-loopback TOOLBOX_PG_HOST under profile "${profile}" requires a normalized absolute TOOLBOX_PG_SSLROOTCERT path.`,
      );
    }
  } else if (sslMode === 'verify-full') {
    if (!sslRootCert || !isNormalizedAbsolutePosixPath(sslRootCert)) {
      throw new ValidationError(
        `TOOLBOX_PG_SSLMODE=verify-full under profile "${profile}" requires a normalized absolute TOOLBOX_PG_SSLROOTCERT path.`,
      );
    }
  } else if (hasSslRootCert && sslRootCert && !isNormalizedAbsolutePosixPath(sslRootCert)) {
    throw new ValidationError(
      'TOOLBOX_PG_SSLROOTCERT must be a normalized absolute POSIX path when specified.',
    );
  }
}

/**
 * Builds a profile-scoped minimal child-process environment allowlist for:
 * - `sdk_cli`: strips ALL DB credentials (including TOOLBOX_PG_*), CREDENTIALS_DIRECTORY,
 *   DOCKER_HOST, master encryption keys, GitHub tokens, and fallback embedding API keys.
 * - `toolbox_ro`: allows ONLY pg_search_ro connection/role env vars (rejecting cross-role
 *   pg_memory_rw credentials and privileged roles).
 * - `toolbox_rw`: allows ONLY pg_memory_rw connection/role env vars (rejecting cross-role
 *   pg_search_ro credentials and privileged roles).
 */
export function buildMinimalChildEnv(
  sourceEnv: Readonly<Record<string, string | undefined>>,
  extraEnv: Readonly<Record<string, string>> = {},
  options: BuildMinimalChildEnvOptions,
): Record<string, string> {
  if (!options || typeof options !== 'object') {
    throw new ValidationError(
      'buildMinimalChildEnv requires an explicit options object with profile ("sdk_cli" | "toolbox_ro" | "toolbox_rw").',
    );
  }
  const allowedExtraKeys = getAllowedExtraKeys(options.profile);
  const result: Record<string, string> = {};

  for (const key of SAFE_INHERITED_ENV_KEYS) {
    const val = sourceEnv[key];
    if (typeof val === 'string' && val.length > 0 && !isAlwaysForbiddenEnvKey(key)) {
      result[key] = val;
    }
  }

  assertSafeToolboxTlsEnv(options.profile, extraEnv);

  const NORMALIZED_TRIM_KEYS = new Set<string>([
    'TOOLBOX_PG_HOST',
    'TOOLBOX_PG_PORT',
    'TOOLBOX_PG_DATABASE',
    'TOOLBOX_PG_SSLMODE',
    'TOOLBOX_PG_SSLROOTCERT',
    'TOOLBOX_PG_SEARCH_RO_USER',
    'TOOLBOX_PG_MEMORY_RW_USER',
  ]);

  for (const [key, val] of Object.entries(extraEnv)) {
    if (isAlwaysForbiddenEnvKey(key) || !allowedExtraKeys.has(key)) {
      throw new ValidationError(
        `Refusing to pass non-allowlisted environment variable "${key}" under child env profile "${options.profile}".`,
      );
    }
    assertSafeToolboxRoleValue(options.profile, key, val);
    if (key === 'TOOLBOX_PG_SSLMODE') {
      result[key] = val.trim().toLowerCase();
    } else if (NORMALIZED_TRIM_KEYS.has(key)) {
      result[key] = val.trim();
    } else {
      result[key] = val;
    }
  }

  return result;
}
