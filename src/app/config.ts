import {
  ConfigError,
  parseGithubUserId,
  type GithubUserId,
} from '../shared/index.js';
import type { GitHubSignInConfig } from '../auth/index.js';
import type { IdentityStoreConfig } from '../storage/index.js';

export interface OperatorServerConfig {
  readonly bindHost: string;
  readonly bindPort: number;
  readonly signIn: GitHubSignInConfig;
  readonly postgres: IdentityStoreConfig;
}

export function parseInitialMemberIds(
  raw: string | undefined,
): readonly [GithubUserId, GithubUserId] {
  if (!raw || raw.trim().length === 0) {
    throw new ConfigError(
      'ARCHON_INITIAL_MEMBER_IDS is required and must list exactly two distinct numeric GitHub user IDs.',
    );
  }
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (parts.length !== 2) {
    throw new ConfigError(
      'ARCHON_INITIAL_MEMBER_IDS must contain exactly two distinct numeric GitHub user IDs.',
    );
  }

  const parsed: GithubUserId[] = [];
  for (const part of parts) {
    if (!/^[1-9]\d*$/.test(part)) {
      throw new ConfigError(
        `ARCHON_INITIAL_MEMBER_IDS must contain positive numeric GitHub IDs only (invalid entry: "${part}").`,
      );
    }
    parsed.push(parseGithubUserId(Number(part)));
  }

  const [first, second] = parsed;
  if (first === undefined || second === undefined || first === second) {
    throw new ConfigError('ARCHON_INITIAL_MEMBER_IDS must contain two distinct numeric GitHub user IDs.');
  }

  return [first, second];
}

export function parseSignInEnv(
  env: Readonly<Record<string, string | undefined>>,
): OperatorServerConfig {
  const clientId = env.ARCHON_GITHUB_CLIENT_ID?.trim();
  const clientSecret = env.ARCHON_GITHUB_CLIENT_SECRET?.trim();
  const callbackUrl = env.ARCHON_GITHUB_CALLBACK_URL?.trim();

  if (!clientId) {
    throw new ConfigError('ARCHON_GITHUB_CLIENT_ID is required.');
  }
  if (!clientSecret) {
    throw new ConfigError('ARCHON_GITHUB_CLIENT_SECRET is required.');
  }
  if (!callbackUrl) {
    throw new ConfigError('ARCHON_GITHUB_CALLBACK_URL is required.');
  }

  let parsedCallback: URL;
  try {
    parsedCallback = new URL(callbackUrl);
  } catch {
    throw new ConfigError('ARCHON_GITHUB_CALLBACK_URL must be a valid URL.');
  }

  const isProduction = env.NODE_ENV === 'production';
  if (isProduction && parsedCallback.protocol !== 'https:') {
    throw new ConfigError('ARCHON_GITHUB_CALLBACK_URL must use https:// in production.');
  }
  if (parsedCallback.protocol !== 'https:' && parsedCallback.protocol !== 'http:') {
    throw new ConfigError('ARCHON_GITHUB_CALLBACK_URL must use https:// or http://.');
  }

  const initialMemberIds = parseInitialMemberIds(env.ARCHON_INITIAL_MEMBER_IDS);

  const pgHost = env.ARCHON_PG_HOST?.trim();
  const pgPortRaw = env.ARCHON_PG_PORT?.trim() ?? '5432';
  const pgUser = env.ARCHON_PG_USER?.trim();
  const pgDatabase = env.ARCHON_PG_DATABASE?.trim();
  const pgPassword = env.ARCHON_PG_PASSWORD;

  if (!pgHost || !pgUser || !pgDatabase) {
    throw new ConfigError('ARCHON_PG_HOST, ARCHON_PG_USER, and ARCHON_PG_DATABASE are required.');
  }
  const pgPort = Number(pgPortRaw);
  if (!Number.isInteger(pgPort) || pgPort < 1 || pgPort > 65535) {
    throw new ConfigError('ARCHON_PG_PORT must be a valid TCP port.');
  }

  const bindHost = env.ARCHON_BIND_HOST?.trim() || '127.0.0.1';
  const bindPortRaw = env.ARCHON_BIND_PORT?.trim() ?? '3000';
  const bindPort = Number(bindPortRaw);
  if (!Number.isInteger(bindPort) || bindPort < 0 || bindPort > 65535) {
    throw new ConfigError('ARCHON_BIND_PORT must be a valid TCP port.');
  }

  return {
    bindHost,
    bindPort,
    signIn: {
      clientId,
      clientSecret,
      callbackUrl: parsedCallback.toString(),
      initialMemberIds,
      cookieSecure: parsedCallback.protocol === 'https:',
    },
    postgres: {
      host: pgHost,
      port: pgPort,
      user: pgUser,
      password: pgPassword,
      database: pgDatabase,
    },
  };
}
