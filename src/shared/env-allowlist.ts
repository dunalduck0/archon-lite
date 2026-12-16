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

const FORBIDDEN_PRIVILEGED_ROLES = new Set<string>([
  'archon_app',
  'archon_migrator',
  'archon_admin',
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

function assertSafeToolboxRoleValue(
  profile: ChildEnvProfile,
  key: string,
  val: string,
): void {
  if (profile === 'toolbox_ro' && key === 'TOOLBOX_PG_SEARCH_RO_USER') {
    const normalized = val.trim().toLowerCase();
    if (
      normalized.length === 0 ||
      FORBIDDEN_PRIVILEGED_ROLES.has(normalized) ||
      normalized === 'archon_memory_mcp'
    ) {
      throw new ValidationError(
        `Refusing to pass privileged or cross-role DB username "${val}" in TOOLBOX_PG_SEARCH_RO_USER.`,
      );
    }
  } else if (profile === 'toolbox_rw' && key === 'TOOLBOX_PG_MEMORY_RW_USER') {
    const normalized = val.trim().toLowerCase();
    if (
      normalized.length === 0 ||
      FORBIDDEN_PRIVILEGED_ROLES.has(normalized) ||
      normalized === 'archon_search_mcp_ro'
    ) {
      throw new ValidationError(
        `Refusing to pass privileged or cross-role DB username "${val}" in TOOLBOX_PG_MEMORY_RW_USER.`,
      );
    }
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

  for (const [key, val] of Object.entries(extraEnv)) {
    if (isAlwaysForbiddenEnvKey(key) || !allowedExtraKeys.has(key)) {
      throw new ValidationError(
        `Refusing to pass non-allowlisted environment variable "${key}" under child env profile "${options.profile}".`,
      );
    }
    assertSafeToolboxRoleValue(options.profile, key, val);
    result[key] = val;
  }

  return result;
}
