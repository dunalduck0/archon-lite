import { Pool } from 'pg';
import {
  safeRedact,
  ValidationError,
  type RedactorFn,
} from '../shared/index.js';

export interface IdentityDatabaseConfig {
  readonly host: string;
  readonly port?: number;
  readonly database: string;
  readonly user: string;
  readonly password?: string;
}

export interface IdentityRosterMember {
  readonly githubUserId: number;
  readonly githubLogin: string;
  readonly admittedAt: string;
}

export interface IdentitySuspensionState {
  readonly suspended: boolean;
  readonly reason: string | null;
  readonly suspendedAt: string | null;
}

export interface IdentityOAuthStateInput {
  readonly stateHash: string;
  readonly cookieHash: string;
  readonly codeVerifier: string;
  readonly expiresAt: string;
}

export interface IdentityBrowserSessionInput {
  readonly sessionId: string;
  readonly githubUserId: number;
  readonly githubLogin: string;
  readonly cookieHash: string;
  readonly csrfTokenHash: string;
  readonly expiresAt: string;
}

export interface IdentityBrowserSessionRecord {
  readonly sessionId: string;
  readonly githubUserId: number;
  readonly githubLogin: string;
  readonly expiresAt: string;
}

export interface IdentityAuditRecord {
  readonly auditId: number;
  readonly githubUserId: number | null;
  readonly eventType: string;
  readonly redactedMessage: string;
  readonly createdAt: string;
}

export type InitialAdmissionResult =
  | { readonly admitted: true; readonly member: IdentityRosterMember }
  | {
      readonly admitted: false;
      readonly reason: 'suspended' | 'not_in_initial_roster' | 'roster_limit_reached';
    };

export type VerifySessionResult =
  | { readonly admitted: true; readonly session: IdentityBrowserSessionRecord }
  | {
      readonly admitted: false;
      readonly reason: 'suspended' | 'unauthenticated' | 'not_admitted';
    };

export interface IdentityStore {
  initializeSchema(): Promise<void>;
  getSuspensionState(): Promise<IdentitySuspensionState>;
  suspendAdmissions(reason: string): Promise<IdentitySuspensionState>;
  admitInitialAccount(input: {
    readonly githubUserId: number;
    readonly githubLogin: string;
    readonly initialRosterIds: readonly [number, number];
  }): Promise<InitialAdmissionResult>;
  listRoster(): Promise<readonly IdentityRosterMember[]>;
  createOAuthState(input: IdentityOAuthStateInput): Promise<void>;
  consumeOAuthState(
    stateHash: string,
    cookieHash: string,
  ): Promise<{ readonly codeVerifier: string } | null>;
  createBrowserSession(input: IdentityBrowserSessionInput): Promise<void>;
  verifyBrowserSession(
    cookieHash: string,
    initialRosterIds: readonly [number, number],
  ): Promise<VerifySessionResult>;
  revokeBrowserSession(cookieHash: string): Promise<void>;
  appendAuditEvent(input: {
    readonly githubUserId?: number | null;
    readonly eventType: string;
    readonly message: string;
  }): Promise<IdentityAuditRecord>;
  listAuditEvents(limit?: number): Promise<readonly IdentityAuditRecord[]>;
  close(): Promise<void>;
}

export interface CreateIdentityStoreOptions {
  readonly redactor?: RedactorFn;
}

const IDENTITY_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS public.identity_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  admissions_suspended boolean NOT NULL DEFAULT false,
  suspension_reason text,
  suspended_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.identity_control (singleton)
VALUES (true)
ON CONFLICT (singleton) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.identity_roster (
  github_user_id bigint PRIMARY KEY CHECK (github_user_id > 0),
  github_login text NOT NULL,
  admitted_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.identity_oauth_states (
  state_hash text PRIMARY KEY,
  cookie_hash text NOT NULL,
  code_verifier text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.identity_browser_sessions (
  session_id text PRIMARY KEY,
  github_user_id bigint NOT NULL REFERENCES public.identity_roster(github_user_id),
  github_login text NOT NULL,
  cookie_hash text NOT NULL UNIQUE,
  csrf_token_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.identity_audit_log (
  audit_id bigserial PRIMARY KEY,
  github_user_id bigint,
  event_type text NOT NULL,
  redacted_message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
`;

function parseStrictPositiveId(value: unknown, label: string): number {
  const num = typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : value;
  if (typeof num !== 'number' || !Number.isSafeInteger(num) || num <= 0) {
    throw new ValidationError(`${label} must be a positive safe integer.`);
  }
  return num;
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

export function createIdentityStore(
  config: IdentityDatabaseConfig,
  options?: CreateIdentityStoreOptions,
): IdentityStore {
  const pool = new Pool({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    max: 6,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
  });

  const redactOpts = options?.redactor ? { redactor: options.redactor } : undefined;
  const redactText = (text: string): string => safeRedact(text, redactOpts).text;

  return {
    async initializeSchema(): Promise<void> {
      await pool.query(IDENTITY_SCHEMA_SQL);
    },

    async getSuspensionState(): Promise<IdentitySuspensionState> {
      const { rows } = await pool.query<{
        admissions_suspended: boolean;
        suspension_reason: string | null;
        suspended_at: Date | string | null;
      }>(
        `SELECT admissions_suspended, suspension_reason, suspended_at
         FROM public.identity_control
         WHERE singleton = true`,
      );
      const row = rows[0];
      if (!row) {
        // Fail closed if control row is missing
        return { suspended: true, reason: 'Identity control state missing.', suspendedAt: null };
      }
      return {
        suspended: row.admissions_suspended,
        reason: row.suspension_reason,
        suspendedAt: row.suspended_at ? toIsoString(row.suspended_at) : null,
      };
    },

    async suspendAdmissions(reason: string): Promise<IdentitySuspensionState> {
      const safeReason = redactText(reason);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query<{
          admissions_suspended: boolean;
          suspension_reason: string | null;
          suspended_at: Date | string | null;
        }>(
          `UPDATE public.identity_control
           SET admissions_suspended = true,
               suspension_reason = $1,
               suspended_at = COALESCE(suspended_at, now()),
               updated_at = now()
           WHERE singleton = true
           RETURNING admissions_suspended, suspension_reason, suspended_at`,
          [safeReason],
        );
        await client.query(
          `INSERT INTO public.identity_audit_log (github_user_id, event_type, redacted_message)
           VALUES (NULL, 'admissions_suspended', $1)`,
          [safeReason],
        );
        await client.query('COMMIT');
        const row = rows[0]!;
        return {
          suspended: row.admissions_suspended,
          reason: row.suspension_reason,
          suspendedAt: row.suspended_at ? toIsoString(row.suspended_at) : null,
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },

    async admitInitialAccount(input): Promise<InitialAdmissionResult> {
      const githubUserId = parseStrictPositiveId(input.githubUserId, 'githubUserId');
      const allowedSet = new Set<number>([
        parseStrictPositiveId(input.initialRosterIds[0], 'initialRosterIds[0]'),
        parseStrictPositiveId(input.initialRosterIds[1], 'initialRosterIds[1]'),
      ]);
      const safeLogin = redactText(input.githubLogin);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const ctrl = await client.query<{ admissions_suspended: boolean }>(
          `SELECT admissions_suspended
           FROM public.identity_control
           WHERE singleton = true
           FOR UPDATE`,
        );
        if (!ctrl.rows[0] || ctrl.rows[0].admissions_suspended) {
          await client.query('ROLLBACK');
          return { admitted: false, reason: 'suspended' };
        }

        if (!allowedSet.has(githubUserId)) {
          await client.query('ROLLBACK');
          return { admitted: false, reason: 'not_in_initial_roster' };
        }

        const existing = await client.query<{
          github_user_id: string;
          github_login: string;
          admitted_at: Date | string;
        }>(
          `SELECT github_user_id, github_login, admitted_at
           FROM public.identity_roster
           WHERE github_user_id = $1`,
          [githubUserId],
        );

        if (existing.rows.length === 0) {
          const countRes = await client.query<{ count: string }>(
            'SELECT count(*)::text AS count FROM public.identity_roster',
          );
          const currentCount = Number(countRes.rows[0]?.count ?? '0');
          if (currentCount >= 2) {
            await client.query('ROLLBACK');
            return { admitted: false, reason: 'roster_limit_reached' };
          }
        }

        const upserted = await client.query<{
          github_user_id: string;
          github_login: string;
          admitted_at: Date | string;
        }>(
          `INSERT INTO public.identity_roster (github_user_id, github_login)
           VALUES ($1, $2)
           ON CONFLICT (github_user_id)
           DO UPDATE SET github_login = EXCLUDED.github_login
           RETURNING github_user_id, github_login, admitted_at`,
          [githubUserId, safeLogin],
        );

        await client.query('COMMIT');
        const row = upserted.rows[0]!;
        return {
          admitted: true,
          member: {
            githubUserId: Number(row.github_user_id),
            githubLogin: row.github_login,
            admittedAt: toIsoString(row.admitted_at),
          },
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },

    async listRoster(): Promise<readonly IdentityRosterMember[]> {
      const { rows } = await pool.query<{
        github_user_id: string;
        github_login: string;
        admitted_at: Date | string;
      }>(
        `SELECT github_user_id, github_login, admitted_at
         FROM public.identity_roster
         ORDER BY github_user_id ASC`,
      );
      return rows.map((row) => ({
        githubUserId: Number(row.github_user_id),
        githubLogin: row.github_login,
        admittedAt: toIsoString(row.admitted_at),
      }));
    },

    async createOAuthState(input): Promise<void> {
      await pool.query(
        `INSERT INTO public.identity_oauth_states (state_hash, cookie_hash, code_verifier, expires_at)
         VALUES ($1, $2, $3, $4)`,
        [input.stateHash, input.cookieHash, input.codeVerifier, input.expiresAt],
      );
    },

    async consumeOAuthState(stateHash, cookieHash) {
      const { rows } = await pool.query<{ code_verifier: string }>(
        `UPDATE public.identity_oauth_states
         SET consumed_at = now()
         WHERE state_hash = $1
           AND cookie_hash = $2
           AND consumed_at IS NULL
           AND expires_at > now()
         RETURNING code_verifier`,
        [stateHash, cookieHash],
      );
      const row = rows[0];
      if (!row) {
        return null;
      }
      return { codeVerifier: row.code_verifier };
    },

    async createBrowserSession(input): Promise<void> {
      const githubUserId = parseStrictPositiveId(input.githubUserId, 'githubUserId');
      const safeLogin = redactText(input.githubLogin);
      await pool.query(
        `INSERT INTO public.identity_browser_sessions
           (session_id, github_user_id, github_login, cookie_hash, csrf_token_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          input.sessionId,
          githubUserId,
          safeLogin,
          input.cookieHash,
          input.csrfTokenHash,
          input.expiresAt,
        ],
      );
    },

    async verifyBrowserSession(cookieHash, initialRosterIds): Promise<VerifySessionResult> {
      const ctrl = await pool.query<{ admissions_suspended: boolean }>(
        `SELECT admissions_suspended
         FROM public.identity_control
         WHERE singleton = true`,
      );
      if (!ctrl.rows[0] || ctrl.rows[0].admissions_suspended) {
        return { admitted: false, reason: 'suspended' };
      }

      const { rows } = await pool.query<{
        session_id: string;
        github_user_id: string;
        github_login: string;
        expires_at: Date | string;
      }>(
        `SELECT s.session_id, s.github_user_id, s.github_login, s.expires_at
         FROM public.identity_browser_sessions s
         JOIN public.identity_roster r ON r.github_user_id = s.github_user_id
         WHERE s.cookie_hash = $1
           AND s.revoked_at IS NULL
           AND s.expires_at > now()`,
        [cookieHash],
      );

      const row = rows[0];
      if (!row) {
        return { admitted: false, reason: 'unauthenticated' };
      }

      const userId = Number(row.github_user_id);
      if (userId !== initialRosterIds[0] && userId !== initialRosterIds[1]) {
        return { admitted: false, reason: 'not_admitted' };
      }

      return {
        admitted: true,
        session: {
          sessionId: row.session_id,
          githubUserId: userId,
          githubLogin: row.github_login,
          expiresAt: toIsoString(row.expires_at),
        },
      };
    },

    async revokeBrowserSession(cookieHash): Promise<void> {
      await pool.query(
        `UPDATE public.identity_browser_sessions
         SET revoked_at = now()
         WHERE cookie_hash = $1 AND revoked_at IS NULL`,
        [cookieHash],
      );
    },

    async appendAuditEvent(input): Promise<IdentityAuditRecord> {
      const safeEventType = redactText(input.eventType);
      const safeMessage = redactText(input.message);
      const userId =
        input.githubUserId === undefined || input.githubUserId === null
          ? null
          : parseStrictPositiveId(input.githubUserId, 'githubUserId');
      const { rows } = await pool.query<{
        audit_id: string;
        github_user_id: string | null;
        event_type: string;
        redacted_message: string;
        created_at: Date | string;
      }>(
        `INSERT INTO public.identity_audit_log (github_user_id, event_type, redacted_message)
         VALUES ($1, $2, $3)
         RETURNING audit_id, github_user_id, event_type, redacted_message, created_at`,
        [userId, safeEventType, safeMessage],
      );
      const row = rows[0]!;
      return {
        auditId: Number(row.audit_id),
        githubUserId: row.github_user_id === null ? null : Number(row.github_user_id),
        eventType: row.event_type,
        redactedMessage: row.redacted_message,
        createdAt: toIsoString(row.created_at),
      };
    },

    async listAuditEvents(limit = 50): Promise<readonly IdentityAuditRecord[]> {
      const bounded = Math.max(1, Math.min(200, Math.floor(limit)));
      const { rows } = await pool.query<{
        audit_id: string;
        github_user_id: string | null;
        event_type: string;
        redacted_message: string;
        created_at: Date | string;
      }>(
        `SELECT audit_id, github_user_id, event_type, redacted_message, created_at
         FROM public.identity_audit_log
         ORDER BY audit_id DESC
         LIMIT $1`,
        [bounded],
      );
      return rows.map((row) => ({
        auditId: Number(row.audit_id),
        githubUserId: row.github_user_id === null ? null : Number(row.github_user_id),
        eventType: row.event_type,
        redactedMessage: row.redacted_message,
        createdAt: toIsoString(row.created_at),
      }));
    },

    async close(): Promise<void> {
      await pool.end();
    },
  };
}
