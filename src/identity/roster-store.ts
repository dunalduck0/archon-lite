import crypto from 'node:crypto';
import { Pool, type PoolConfig } from 'pg';
import {
  decryptUserToken,
  encryptUserToken,
  hashOpaqueToken,
} from './credential-crypto.js';
import { ensureIdentitySchema } from './schema.js';

export const DEFAULT_ROSTER_CAP = 2;
export const MAX_ROSTER_CAP = 10;

export class IdentityError extends Error {
  readonly code: string;
  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'IdentityError';
    this.code = code;
  }
}

export class RosterCapReachedError extends IdentityError {
  readonly cap: number;
  constructor(cap: number) {
    super('ROSTER_CAP_REACHED', `Roster cap (${cap}) has been reached.`);
    this.name = 'RosterCapReachedError';
    this.cap = cap;
  }
}

export class RosterCapPolicyError extends IdentityError {
  constructor(message: string) {
    super('ROSTER_CAP_POLICY_VIOLATION', message);
    this.name = 'RosterCapPolicyError';
  }
}

export class MemberAlreadyAdmittedError extends IdentityError {
  constructor(githubAccountId: string) {
    super(
      'MEMBER_ALREADY_ADMITTED',
      `GitHub account ID ${githubAccountId} is already admitted.`,
    );
    this.name = 'MemberAlreadyAdmittedError';
  }
}

export interface RosterMember {
  readonly githubAccountId: string;
  readonly githubLogin: string;
  readonly admittedAt: Date;
  readonly admittedBy: string;
}

export interface RosterStatus {
  readonly maxMembers: number;
  readonly ownerApprovalRef: string | null;
  readonly members: readonly RosterMember[];
}

export interface StoredUserCredential {
  readonly githubAccountId: string;
  readonly accessToken: string;
  readonly scope: string;
  readonly updatedAt: Date;
}

export type SessionResolution =
  | { readonly status: 'missing_or_expired' }
  | { readonly status: 'not_admitted'; readonly githubAccountId: string }
  | {
      readonly status: 'admitted';
      readonly githubAccountId: string;
      readonly githubLogin: string;
      readonly expiresAt: Date;
    };

export interface IdentityStoreOptions {
  readonly poolConfig: PoolConfig;
  readonly encryptionKey: Buffer;
  readonly sessionTtlMs?: number;
  readonly oauthStateTtlMs?: number;
}

const GITHUB_ID_REGEX = /^[1-9][0-9]{0,18}$/;

export function assertValidGitHubAccountId(githubAccountId: string): string {
  const trimmed = githubAccountId.trim();
  if (!GITHUB_ID_REGEX.test(trimmed)) {
    throw new IdentityError(
      'INVALID_GITHUB_ACCOUNT_ID',
      'GitHub account ID must be a positive integer string.',
    );
  }
  return trimmed;
}

export class IdentityStore {
  private readonly pool: Pool;
  private readonly encryptionKey: Buffer;
  private readonly sessionTtlMs: number;
  private readonly oauthStateTtlMs: number;

  constructor(options: IdentityStoreOptions) {
    if (options.encryptionKey.length !== 32) {
      throw new IdentityError(
        'INVALID_ENCRYPTION_KEY',
        'Identity encryption key must be 32 bytes.',
      );
    }
    this.pool = new Pool(options.poolConfig);
    this.encryptionKey = Buffer.from(options.encryptionKey);
    this.sessionTtlMs = options.sessionTtlMs ?? 12 * 60 * 60 * 1000;
    this.oauthStateTtlMs = options.oauthStateTtlMs ?? 10 * 60 * 1000;
  }

  async initialize(): Promise<void> {
    await ensureIdentitySchema(this.pool);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  /**
   * Admits a verified GitHub account ID under a row-level lock on the singleton
   * roster config row so concurrent admissions racing for the last slot serialize
   * cleanly and never exceed the configured cap.
   */
  async admitMember(input: {
    readonly githubAccountId: string;
    readonly githubLogin: string;
    readonly admittedBy: string;
  }): Promise<RosterMember> {
    const accountId = assertValidGitHubAccountId(input.githubAccountId);
    const login = input.githubLogin.trim();
    const admittedBy = input.admittedBy.trim();
    if (login.length === 0) {
      throw new IdentityError('INVALID_GITHUB_LOGIN', 'GitHub login must be non-empty.');
    }
    if (admittedBy.length === 0) {
      throw new IdentityError('INVALID_OPERATOR', 'Operator identifier must be non-empty.');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const configRes = await client.query<{ max_members: number }>(
        'SELECT max_members FROM identity_roster_config WHERE singleton_id = 1 FOR UPDATE',
      );
      const maxMembers = configRes.rows[0]?.max_members ?? DEFAULT_ROSTER_CAP;

      const existing = await client.query<{ github_account_id: string }>(
        'SELECT github_account_id::text FROM identity_roster_members WHERE github_account_id = $1::bigint',
        [accountId],
      );
      if (existing.rows.length > 0) {
        throw new MemberAlreadyAdmittedError(accountId);
      }

      const countRes = await client.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM identity_roster_members',
      );
      const currentCount = Number(countRes.rows[0]?.count ?? '0');
      if (currentCount >= maxMembers) {
        throw new RosterCapReachedError(maxMembers);
      }

      const insertRes = await client.query<{
        github_account_id: string;
        github_login: string;
        admitted_at: Date;
        admitted_by: string;
      }>(
        `INSERT INTO identity_roster_members (github_account_id, github_login, admitted_by)
         VALUES ($1::bigint, $2, $3)
         RETURNING github_account_id::text, github_login, admitted_at, admitted_by`,
        [accountId, login, admittedBy],
      );

      await client.query('COMMIT');
      const row = insertRes.rows[0]!;
      return {
        githubAccountId: row.github_account_id,
        githubLogin: row.github_login,
        admittedAt: row.admitted_at,
        admittedBy: row.admitted_by,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Raises or adjusts the roster cap. Enforces INV-7:
   * - Starts at 2.
   * - Raising above 2 requires an explicit workspace owner approval reference.
   * - Never exceeds 10.
   * - Cannot be lowered below the current member count.
   */
  async setRosterCap(input: {
    readonly maxMembers: number;
    readonly ownerApprovalRef?: string;
  }): Promise<{ readonly maxMembers: number; readonly ownerApprovalRef: string | null }> {
    if (!Number.isInteger(input.maxMembers)) {
      throw new RosterCapPolicyError('Roster cap must be an integer.');
    }
    if (input.maxMembers < DEFAULT_ROSTER_CAP) {
      throw new RosterCapPolicyError(
        `Roster cap cannot be less than ${DEFAULT_ROSTER_CAP}.`,
      );
    }
    if (input.maxMembers > MAX_ROSTER_CAP) {
      throw new RosterCapPolicyError(
        `Roster cap (${input.maxMembers}) exceeds the hard maximum of ${MAX_ROSTER_CAP} (INV-7).`,
      );
    }

    const approvalRef = input.ownerApprovalRef?.trim() || null;
    if (input.maxMembers > DEFAULT_ROSTER_CAP && approvalRef === null) {
      throw new RosterCapPolicyError(
        'Expanding the roster cap above 2 requires workspace owner approval (INV-7).',
      );
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      await client.query(
        'SELECT singleton_id FROM identity_roster_config WHERE singleton_id = 1 FOR UPDATE',
      );

      const countRes = await client.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM identity_roster_members',
      );
      const currentCount = Number(countRes.rows[0]?.count ?? '0');
      if (input.maxMembers < currentCount) {
        throw new RosterCapPolicyError(
          `Roster cap (${input.maxMembers}) cannot be below current admitted count (${currentCount}).`,
        );
      }

      await client.query(
        `UPDATE identity_roster_config
         SET max_members = $1, owner_approval_ref = $2, updated_at = NOW()
         WHERE singleton_id = 1`,
        [input.maxMembers, approvalRef],
      );

      await client.query('COMMIT');
      return { maxMembers: input.maxMembers, ownerApprovalRef: approvalRef };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async getRosterStatus(): Promise<RosterStatus> {
    const configRes = await this.pool.query<{
      max_members: number;
      owner_approval_ref: string | null;
    }>(
      'SELECT max_members, owner_approval_ref FROM identity_roster_config WHERE singleton_id = 1',
    );
    const membersRes = await this.pool.query<{
      github_account_id: string;
      github_login: string;
      admitted_at: Date;
      admitted_by: string;
    }>(
      `SELECT github_account_id::text, github_login, admitted_at, admitted_by
       FROM identity_roster_members
       ORDER BY admitted_at ASC, github_account_id ASC`,
    );

    const cfg = configRes.rows[0];
    return {
      maxMembers: cfg?.max_members ?? DEFAULT_ROSTER_CAP,
      ownerApprovalRef: cfg?.owner_approval_ref ?? null,
      members: membersRes.rows.map((r) => ({
        githubAccountId: r.github_account_id,
        githubLogin: r.github_login,
        admittedAt: r.admitted_at,
        admittedBy: r.admitted_by,
      })),
    };
  }

  /**
   * Checks admission strictly by verified GitHub account ID (never by login name).
   */
  async isAdmitted(githubAccountId: string): Promise<boolean> {
    const accountId = assertValidGitHubAccountId(githubAccountId);
    const res = await this.pool.query<{ ok: number }>(
      'SELECT 1 AS ok FROM identity_roster_members WHERE github_account_id = $1::bigint',
      [accountId],
    );
    return res.rows.length > 0;
  }

  async storeUserCredential(input: {
    readonly githubAccountId: string;
    readonly accessToken: string;
    readonly scope: string;
  }): Promise<void> {
    const accountId = assertValidGitHubAccountId(input.githubAccountId);
    const encrypted = encryptUserToken(input.accessToken, accountId, this.encryptionKey);
    await this.pool.query(
      `INSERT INTO identity_user_credentials (github_account_id, encrypted_token, token_scope, updated_at)
       VALUES ($1::bigint, $2, $3, NOW())
       ON CONFLICT (github_account_id)
       DO UPDATE SET encrypted_token = EXCLUDED.encrypted_token,
                     token_scope = EXCLUDED.token_scope,
                     updated_at = NOW()`,
      [accountId, encrypted, input.scope],
    );
  }

  async getUserCredential(githubAccountId: string): Promise<StoredUserCredential | null> {
    const accountId = assertValidGitHubAccountId(githubAccountId);
    const res = await this.pool.query<{
      github_account_id: string;
      encrypted_token: string;
      token_scope: string;
      updated_at: Date;
    }>(
      `SELECT github_account_id::text, encrypted_token, token_scope, updated_at
       FROM identity_user_credentials
       WHERE github_account_id = $1::bigint`,
      [accountId],
    );
    const row = res.rows[0];
    if (!row) {
      return null;
    }
    return {
      githubAccountId: row.github_account_id,
      accessToken: decryptUserToken(row.encrypted_token, accountId, this.encryptionKey),
      scope: row.token_scope,
      updatedAt: row.updated_at,
    };
  }

  async createOAuthState(): Promise<string> {
    const rawState = crypto.randomBytes(32).toString('base64url');
    const stateHash = hashOpaqueToken(rawState);
    const expiresAt = new Date(Date.now() + this.oauthStateTtlMs);
    await this.pool.query(
      'INSERT INTO identity_oauth_states (state_hash, expires_at) VALUES ($1, $2)',
      [stateHash, expiresAt],
    );
    return rawState;
  }

  async consumeOAuthState(rawState: string): Promise<boolean> {
    if (!rawState || rawState.length > 256) {
      return false;
    }
    const stateHash = hashOpaqueToken(rawState);
    const res = await this.pool.query<{ state_hash: string }>(
      `DELETE FROM identity_oauth_states
       WHERE state_hash = $1 AND expires_at > NOW()
       RETURNING state_hash`,
      [stateHash],
    );
    return res.rows.length > 0;
  }

  async createBrowserSession(input: {
    readonly githubAccountId: string;
    readonly githubLogin: string;
  }): Promise<{ readonly sessionToken: string; readonly expiresAt: Date }> {
    const accountId = assertValidGitHubAccountId(input.githubAccountId);
    const sessionToken = crypto.randomBytes(32).toString('base64url');
    const sessionHash = hashOpaqueToken(sessionToken);
    const expiresAt = new Date(Date.now() + this.sessionTtlMs);
    await this.pool.query(
      `INSERT INTO identity_browser_sessions (session_id_hash, github_account_id, github_login, expires_at)
       VALUES ($1, $2::bigint, $3, $4)`,
      [sessionHash, accountId, input.githubLogin, expiresAt],
    );
    return { sessionToken, expiresAt };
  }

  /**
   * Resolves a browser session token and re-checks live roster admission on every call.
   */
  async resolveAdmittedSession(sessionToken: string): Promise<SessionResolution> {
    if (!sessionToken || sessionToken.length > 256) {
      return { status: 'missing_or_expired' };
    }
    const sessionHash = hashOpaqueToken(sessionToken);
    const res = await this.pool.query<{
      github_account_id: string;
      github_login: string;
      expires_at: Date;
      admitted_id: string | null;
    }>(
      `SELECT s.github_account_id::text,
              s.github_login,
              s.expires_at,
              m.github_account_id::text AS admitted_id
       FROM identity_browser_sessions s
       LEFT JOIN identity_roster_members m
         ON m.github_account_id = s.github_account_id
       WHERE s.session_id_hash = $1 AND s.expires_at > NOW()`,
      [sessionHash],
    );

    const row = res.rows[0];
    if (!row) {
      return { status: 'missing_or_expired' };
    }
    if (row.admitted_id === null) {
      return {
        status: 'not_admitted',
        githubAccountId: row.github_account_id,
      };
    }
    return {
      status: 'admitted',
      githubAccountId: row.github_account_id,
      githubLogin: row.github_login,
      expiresAt: row.expires_at,
    };
  }

  async deleteBrowserSession(sessionToken: string): Promise<void> {
    if (!sessionToken || sessionToken.length > 256) {
      return;
    }
    const sessionHash = hashOpaqueToken(sessionToken);
    await this.pool.query(
      'DELETE FROM identity_browser_sessions WHERE session_id_hash = $1',
      [sessionHash],
    );
  }
}
