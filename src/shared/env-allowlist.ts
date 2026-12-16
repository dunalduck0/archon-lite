import { ValidationError } from './errors.js';
import type { CapabilityAudience, SessionId } from './schemas.js';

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

const FORBIDDEN_CHILD_ENV_KEYS = new Set<string>([
  'CREDENTIALS_DIRECTORY',
  'DOCKER_HOST',
  'DOCKER_TLS_VERIFY',
  'DOCKER_CERT_PATH',
  'DATABASE_URL',
  'PGPASSWORD',
  'PGPASSFILE',
  'PGUSER',
  'PGHOST',
  'ARCHON_MASTER_KEY',
  'ARCHON_KEYFILE_PATH',
  'ARCHON_ADMIN_PASSWORD',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'GITHUB_APP_CLIENT_SECRET',
  'EMBEDDING_FALLBACK_API_KEY',
]);

const FORBIDDEN_CHILD_ENV_PATTERNS: readonly RegExp[] = [
  /(?:^|_)(?:PASSWORD|PASSWD|SECRET|MASTER_KEY|PRIVATE_KEY|API_KEY|ACCESS_TOKEN|REFRESH_TOKEN)(?:$|_)/i,
  /^ARCHON_DB_/i,
  /^POSTGRES_/i,
];

function isForbiddenChildEnvKey(key: string): boolean {
  if (FORBIDDEN_CHILD_ENV_KEYS.has(key)) {
    return true;
  }
  return FORBIDDEN_CHILD_ENV_PATTERNS.some((pattern) => pattern.test(key));
}

const ALLOWED_EXTRA_CHILD_ENV_KEYS = new Set<string>([
  'ARCHON_IPC_SOCKET',
  'ARCHON_MCP_SERVER',
  'ARCHON_SESSION_ID',
  'ARCHON_GENERATION',
  'ARCHON_CAPABILITY_TOKEN',
  'COPILOT_HOME',
  'COPILOT_CLI_PATH',
]);

/**
 * Builds a minimal child-process environment allowlist for MCP servers and SDK CLI
 * stdio children, explicitly stripping CREDENTIALS_DIRECTORY, DOCKER_HOST, DB creds,
 * and master encryption keys. Both inherited keys and explicit child-specific extraEnv
 * keys are strictly allowlisted (never denylist-based).
 */
export function buildMinimalChildEnv(
  sourceEnv: Readonly<Record<string, string | undefined>>,
  extraEnv: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const result: Record<string, string> = {};

  for (const key of SAFE_INHERITED_ENV_KEYS) {
    const val = sourceEnv[key];
    if (typeof val === 'string' && val.length > 0 && !isForbiddenChildEnvKey(key)) {
      result[key] = val;
    }
  }

  for (const [key, val] of Object.entries(extraEnv)) {
    if (isForbiddenChildEnvKey(key) || !ALLOWED_EXTRA_CHILD_ENV_KEYS.has(key)) {
      throw new ValidationError(
        `Refusing to pass non-allowlisted environment variable "${key}" to child process.`,
      );
    }
    result[key] = val;
  }

  return result;
}

export interface SpawnMcpServerRequest {
  readonly server: CapabilityAudience;
  readonly sessionId: SessionId;
  readonly generation: number;
  readonly ipcSocketPath: string;
  readonly capabilityToken: string;
  readonly extraEnv?: Readonly<Record<string, string>>;
}

export interface McpChildProcessHandle {
  readonly pid: number;
  readonly server: CapabilityAudience;
  readonly sessionId: SessionId;
  readonly generation: number;
  updateCapabilityToken?(newToken: string, newGeneration: number): Promise<void>;
  stop(): Promise<void>;
}

export interface McpLauncherPort {
  spawnMcpServer(request: SpawnMcpServerRequest): Promise<McpChildProcessHandle>;
}
