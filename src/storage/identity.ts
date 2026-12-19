import { Pool } from 'pg';
import {
  ConfigError,
  ValidationError,
  parseGithubUserId,
  type GithubUserId,
} from '../shared/index.js';

export interface IdentityStoreConfig {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password?: string;
  readonly database: string;
  readonly maxConnections?: number;
}

export interface RosterMemberRecord {
  readonly githubUserId: GithubUserId;
  readonly githubLogin: string | null;
  readonly admittedAt: string;
}

export interface CreateOAuthStateInput {
  readonly stateHash: string;
  readonly cookieHash: string;
  readonly codeVerifier: string;
  readonly returnTo: string;
  readonly expiresAt: Date;
}

export interface ConsumedOAuthState {
  readonly codeVerifier: string;
  readonly returnTo: string;
}

export interface CreateBrowserSessionInput {
  readonly sessionId: string;
  readonly githubUserId: GithubUserId;
  readonly githubLogin: string;
  readonly cookieHash: string;
  readonly expiresAt: Date;
}

export interface BrowserSessionRecord {
  readonly sessionId: string;
  readonly githubUserId: GithubUserId;
  readonly githubLogin: string;
  readonly expiresAt: string;
}

export interface IdentityStore {
  ensureSchema(): Promise<void>;
  seedInitialRoster(initialMemberIds: readonly [GithubUserId, GithubUserId]): Promise<void>;
  isMemberAdmitted(githubUserId: GithubUserId): Promise<boolean>;
  getRosterMember(githubUserId: GithubUserId): Promise<RosterMemberRecord | null>;
  createOAuthState(input: CreateOAuthStateInput): Promise<void>;
  consumeOAuthState(stateHash: string, cookieHash: string): Promise<ConsumedOAuthState | null>;
  createBrowserSession(input: CreateBrowserSessionInput): Promise<void>;
  findActiveBrowserSession(cookieHash: string): Promise<BrowserSessionRecord | null>;
  revokeBrowserSession(cookieHash: string): Promise<void>;
  close(): Promise<void>;
}

const IDENTITY_SCHEMA_SQL = `
CREATE SCHEMA IF NOT EXISTS identity;

CREATE TABLE IF NOT EXISTS identity.roster_members (
  github_user_id bigint PRIMARY KEY CHECK (github_user_id > 0),
  github_login text,
  admitted_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS identity.oauth_states (
  state_hash text PRIMARY KEY,
  cookie_hash text NOT NULL,
  code_verifier text NOT NULL,
  return_to text NOT NULL DEFAULT '/sessions',
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);

CREATE TABLE IF NOT EXISTS identity.browser_sessions (
  session_id text PRIMARY KEY,
  github_user_id bigint NOT NULL,
  github_login text NOT NULL,
  cookie_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
`;

export function createPgIdentityStore(config: IdentityStoreConfig): IdentityStore {
  if (!config.host || !config.database || !config.user) {
    throw new ConfigError('Identity PostgreSQL store requires host, user, and database.');
  }
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new ConfigError('Identity PostgreSQL store requires a valid port.');
  }

  const pool = new Pool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    max: config.maxConnections ?? 8,
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
    lock_timeout: 2000,
  });

  return {
    async ensureSchema(): Promise<void> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(IDENTITY_SCHEMA_SQL);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new ConfigError('Failed to initialize Identity PostgreSQL schema.', { cause: err });
      } finally {
        client.release();
      }
    },

    async seedInitialRoster(initialMemberIds: readonly [GithubUserId, GithubUserId]): Promise<void> {
      const [first, second] = initialMemberIds;
      const id1 = parseGithubUserId(first);
      const id2 = parseGithubUserId(second);
      if (id1 === id2) {
        throw new ValidationError('Initial two-ID roster must contain two distinct GitHub IDs.');
      }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO identity.roster_members (github_user_id)
           VALUES ($1), ($2)
           ON CONFLICT (github_user_id) DO NOTHING`,
          [id1, id2],
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new ConfigError('Failed to seed Identity initial roster.', { cause: err });
      } finally {
        client.release();
      }
    },

    async isMemberAdmitted(githubUserId: GithubUserId): Promise<boolean> {
      const id = parseGithubUserId(githubUserId);
      const { rows } = await pool.query<{ admitted: boolean }>(
        'SELECT EXISTS(SELECT 1 FROM identity.roster_members WHERE github_user_id = $1) AS admitted',
        [id],
      );
      return rows[0]?.admitted === true;
    },

    async getRosterMember(githubUserId: GithubUserId): Promise<RosterMemberRecord | null> {
      const id = parseGithubUserId(githubUserId);
      const { rows } = await pool.query<{
        github_user_id: string;
        github_login: string | null;
        admitted_at: Date;
      }>(
        `SELECT github_user_id::text AS github_user_id, github_login, admitted_at
         FROM identity.roster_members
         WHERE github_user_id = $1`,
        [id],
      );
      const row = rows[0];
      if (!row) return null;
      return {
        githubUserId: parseGithubUserId(Number(row.github_user_id)),
        githubLogin: row.github_login,
        admittedAt: row.admitted_at.toISOString(),
      };
    },

    async createOAuthState(input: CreateOAuthStateInput): Promise<void> {
      await pool.query(
        `INSERT INTO identity.oauth_states (state_hash, cookie_hash, code_verifier, return_to, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [input.stateHash, input.cookieHash, input.codeVerifier, input.returnTo, input.expiresAt],
      );
    },

    async consumeOAuthState(
      stateHash: string,
      cookieHash: string,
    ): Promise<ConsumedOAuthState | null> {
      const { rows } = await pool.query<{ code_verifier: string; return_to: string }>(
        `UPDATE identity.oauth_states
         SET consumed_at = now()
         WHERE state_hash = $1
           AND cookie_hash = $2
           AND consumed_at IS NULL
           AND expires_at > now()
         RETURNING code_verifier, return_to`,
        [stateHash, cookieHash],
      );
      const row = rows[0];
      if (!row) return null;
      return {
        codeVerifier: row.code_verifier,
        returnTo: row.return_to,
      };
    },

    async createBrowserSession(input: CreateBrowserSessionInput): Promise<void> {
      const id = parseGithubUserId(input.githubUserId);
      await pool.query(
        `INSERT INTO identity.browser_sessions
           (session_id, github_user_id, github_login, cookie_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [input.sessionId, id, input.githubLogin, input.cookieHash, input.expiresAt],
      );
    },

    async findActiveBrowserSession(cookieHash: string): Promise<BrowserSessionRecord | null> {
      const { rows } = await pool.query<{
        session_id: string;
        github_user_id: string;
        github_login: string;
        expires_at: Date;
      }>(
        `SELECT session_id, github_user_id::text AS github_user_id, github_login, expires_at
         FROM identity.browser_sessions
         WHERE cookie_hash = $1
           AND revoked_at IS NULL
           AND expires_at > now()`,
        [cookieHash],
      );
      const row = rows[0];
      if (!row) return null;
      return {
        sessionId: row.session_id,
        githubUserId: parseGithubUserId(Number(row.github_user_id)),
        githubLogin: row.github_login,
        expiresAt: row.expires_at.toISOString(),
      };
    },

    async revokeBrowserSession(cookieHash: string): Promise<void> {
      await pool.query(
        `UPDATE identity.browser_sessions
         SET revoked_at = now()
         WHERE cookie_hash = $1 AND revoked_at IS NULL`,
        [cookieHash],
      );
    },

    async close(): Promise<void> {
      await pool.end();
    },
  };
}
