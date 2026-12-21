import { Pool, type PoolClient } from "pg";
import {
  AdmissionLimitError,
  IdentityOwnerError,
  InvalidAdmissionCapError,
  NotAdmittedError,
} from "./errors.ts";
import {
  DEFAULT_ADMISSION_CAP,
  MAX_ADMISSION_CAP,
  type BrowserSessionRecord,
  type CredentialKind,
  type CredentialRecord,
  type GitHubProfile,
  type IdentitySeedPlan,
  type IdentityStorageBackend,
  type MemberRecord,
} from "./types.ts";

interface MemberRow {
  github_id: string;
  login: string;
  avatar_url: string;
  role: "owner" | "member";
  admitted_at: Date | string;
  revoked_at: Date | string | null;
}

interface SessionRow {
  id: string;
  github_id: string;
  csrf_token: string;
  created_at: Date | string;
  expires_at: Date | string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapMemberRow(row: MemberRow): MemberRecord {
  return {
    githubId: row.github_id,
    login: row.login,
    avatarUrl: row.avatar_url,
    role: row.role,
    admittedAt: toIso(row.admitted_at),
    revokedAt: row.revoked_at === null ? null : toIso(row.revoked_at),
  };
}

export function createPostgresIdentityBackend(
  databaseUrl: string,
  now: () => number = () => Date.now(),
): IdentityStorageBackend {
  const pool = new Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 10_000,
    max: 10,
  });

  async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Ignore rollback error when connection is already lost.
      }
      throw error;
    } finally {
      client.release();
    }
  }

  return {
    mode: "postgres",

    async migrate(seed: IdentitySeedPlan): Promise<void> {
      await withTransaction(async (client) => {
        await client.query(`
          CREATE TABLE IF NOT EXISTS identity_workspace (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            owner_github_id TEXT NOT NULL,
            admission_cap INTEGER NOT NULL CHECK (admission_cap >= 1 AND admission_cap <= 10),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
        `);

        await client.query(`
          CREATE TABLE IF NOT EXISTS identity_members (
            github_id TEXT PRIMARY KEY,
            login TEXT NOT NULL,
            avatar_url TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
            admitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            revoked_at TIMESTAMPTZ NULL
          );
        `);

        await client.query(`
          CREATE TABLE IF NOT EXISTS identity_browser_sessions (
            id TEXT PRIMARY KEY,
            github_id TEXT NOT NULL REFERENCES identity_members(github_id) ON DELETE CASCADE,
            csrf_token TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            expires_at TIMESTAMPTZ NOT NULL
          );
        `);

        await client.query(`
          CREATE TABLE IF NOT EXISTS identity_credentials (
            github_id TEXT PRIMARY KEY REFERENCES identity_members(github_id) ON DELETE CASCADE,
            copilot_token TEXT NULL,
            copilot_token_expires_at TIMESTAMPTZ NULL,
            copilot_refresh_token TEXT NULL,
            copilot_refresh_token_expires_at TIMESTAMPTZ NULL,
            github_token TEXT NULL,
            github_token_expires_at TIMESTAMPTZ NULL,
            github_refresh_token TEXT NULL,
            github_refresh_token_expires_at TIMESTAMPTZ NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
        `);

        await client.query(`
          ALTER TABLE identity_credentials
            ADD COLUMN IF NOT EXISTS copilot_token_expires_at TIMESTAMPTZ NULL;
        `);

        await client.query(`
          ALTER TABLE identity_credentials
            ADD COLUMN IF NOT EXISTS github_token_expires_at TIMESTAMPTZ NULL;
        `);

        await client.query(`
          ALTER TABLE identity_credentials
            ADD COLUMN IF NOT EXISTS copilot_refresh_token TEXT NULL;
        `);

        await client.query(`
          ALTER TABLE identity_credentials
            ADD COLUMN IF NOT EXISTS copilot_refresh_token_expires_at TIMESTAMPTZ NULL;
        `);

        await client.query(`
          ALTER TABLE identity_credentials
            ADD COLUMN IF NOT EXISTS github_refresh_token TEXT NULL;
        `);

        await client.query(`
          ALTER TABLE identity_credentials
            ADD COLUMN IF NOT EXISTS github_refresh_token_expires_at TIMESTAMPTZ NULL;
        `);

        // Seed workspace row only on initial bootstrap so owner and expanded cap persist across restarts.
        await client.query(
          `
          INSERT INTO identity_workspace (id, owner_github_id, admission_cap)
          VALUES (1, $1, $2)
          ON CONFLICT (id) DO NOTHING
          `,
          [seed.ownerGithubId, seed.initialCap],
        );

        const ws = await client.query<{ owner_github_id: string }>(
          "SELECT owner_github_id FROM identity_workspace WHERE id = 1 FOR UPDATE",
        );
        const persistedOwner = ws.rows[0]?.owner_github_id ?? seed.ownerGithubId;

        // Seed initial members with ON CONFLICT DO NOTHING so revocations persist across restarts.
        for (const profile of seed.initialMembers) {
          const role = profile.githubId === persistedOwner ? "owner" : "member";
          await client.query(
            `
            INSERT INTO identity_members (github_id, login, avatar_url, role)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (github_id) DO NOTHING
            `,
            [profile.githubId, profile.login, profile.avatarUrl, role],
          );
        }
      });
    },

    async dispose(): Promise<void> {
      await pool.end();
    },

    async getAdmissionCap(): Promise<number> {
      const res = await pool.query<{ admission_cap: number }>(
        "SELECT admission_cap FROM identity_workspace WHERE id = 1",
      );
      return res.rows[0]?.admission_cap ?? 2;
    },

    async getOwnerGithubId(): Promise<string | null> {
      const res = await pool.query<{ owner_github_id: string }>(
        "SELECT owner_github_id FROM identity_workspace WHERE id = 1",
      );
      return res.rows[0]?.owner_github_id ?? null;
    },

    async isAdmitted(githubId: string): Promise<boolean> {
      const res = await pool.query<{ admitted: boolean }>(
        "SELECT (revoked_at IS NULL) AS admitted FROM identity_members WHERE github_id = $1",
        [githubId],
      );
      return res.rows[0]?.admitted === true;
    },

    async getMember(githubId: string): Promise<MemberRecord | null> {
      const res = await pool.query<MemberRow>(
        "SELECT github_id, login, avatar_url, role, admitted_at, revoked_at FROM identity_members WHERE github_id = $1",
        [githubId],
      );
      const row = res.rows[0];
      return row !== undefined ? mapMemberRow(row) : null;
    },

    async listMembers(options?: { includeRevoked?: boolean }): Promise<MemberRecord[]> {
      const includeRevoked = options?.includeRevoked ?? false;
      const res = await pool.query<MemberRow>(
        includeRevoked
          ? "SELECT github_id, login, avatar_url, role, admitted_at, revoked_at FROM identity_members ORDER BY admitted_at ASC, github_id ASC"
          : "SELECT github_id, login, avatar_url, role, admitted_at, revoked_at FROM identity_members WHERE revoked_at IS NULL ORDER BY admitted_at ASC, github_id ASC",
      );
      return res.rows.map(mapMemberRow);
    },

    async upsertAdmittedProfile(profile: GitHubProfile): Promise<MemberRecord> {
      const res = await pool.query<MemberRow>(
        `
        UPDATE identity_members
        SET login = $2, avatar_url = $3
        WHERE github_id = $1 AND revoked_at IS NULL
        RETURNING github_id, login, avatar_url, role, admitted_at, revoked_at
        `,
        [profile.githubId, profile.login, profile.avatarUrl],
      );
      const row = res.rows[0];
      if (row === undefined) {
        throw new NotAdmittedError("not admitted", profile.githubId);
      }
      return mapMemberRow(row);
    },

    async admitMember(actorGithubId: string, profile: GitHubProfile): Promise<MemberRecord> {
      return withTransaction(async (client) => {
        const wsRes = await client.query<{ owner_github_id: string; admission_cap: number }>(
          "SELECT owner_github_id, admission_cap FROM identity_workspace WHERE id = 1 FOR UPDATE",
        );
        const ws = wsRes.rows[0];
        if (ws === undefined || actorGithubId !== ws.owner_github_id) {
          throw new IdentityOwnerError("Only the workspace owner may admit members.");
        }

        const existingRes = await client.query<MemberRow>(
          "SELECT github_id, login, avatar_url, role, admitted_at, revoked_at FROM identity_members WHERE github_id = $1 FOR UPDATE",
          [profile.githubId],
        );
        const existing = existingRes.rows[0];
        if (existing !== undefined && existing.revoked_at === null) {
          const updatedRes = await client.query<MemberRow>(
            `
            UPDATE identity_members
            SET login = $2, avatar_url = $3
            WHERE github_id = $1
            RETURNING github_id, login, avatar_url, role, admitted_at, revoked_at
            `,
            [profile.githubId, profile.login, profile.avatarUrl],
          );
          return mapMemberRow(updatedRes.rows[0]!);
        }

        const countRes = await client.query<{ active_count: number }>(
          "SELECT COUNT(*)::int AS active_count FROM identity_members WHERE revoked_at IS NULL",
        );
        const activeCount = countRes.rows[0]?.active_count ?? 0;
        if (activeCount >= ws.admission_cap) {
          throw new AdmissionLimitError(ws.admission_cap, activeCount);
        }

        const role = profile.githubId === ws.owner_github_id ? "owner" : "member";
        const upsertRes = await client.query<MemberRow>(
          `
          INSERT INTO identity_members (github_id, login, avatar_url, role, admitted_at, revoked_at)
          VALUES ($1, $2, $3, $4, NOW(), NULL)
          ON CONFLICT (github_id)
          DO UPDATE SET login = EXCLUDED.login, avatar_url = EXCLUDED.avatar_url, admitted_at = NOW(), revoked_at = NULL
          RETURNING github_id, login, avatar_url, role, admitted_at, revoked_at
          `,
          [profile.githubId, profile.login, profile.avatarUrl, role],
        );
        return mapMemberRow(upsertRes.rows[0]!);
      });
    },

    async setAdmissionCap(actorGithubId: string, newCap: number): Promise<number> {
      return withTransaction(async (client) => {
        const wsRes = await client.query<{ owner_github_id: string }>(
          "SELECT owner_github_id FROM identity_workspace WHERE id = 1 FOR UPDATE",
        );
        const ws = wsRes.rows[0];
        if (ws === undefined || actorGithubId !== ws.owner_github_id) {
          throw new IdentityOwnerError("Only the workspace owner may change the admission cap.");
        }
        if (!Number.isInteger(newCap) || newCap < DEFAULT_ADMISSION_CAP || newCap > MAX_ADMISSION_CAP) {
          throw new InvalidAdmissionCapError(
            `Admission cap must be an integer between ${DEFAULT_ADMISSION_CAP} and ${MAX_ADMISSION_CAP}.`,
          );
        }
        const countRes = await client.query<{ active_count: number }>(
          "SELECT COUNT(*)::int AS active_count FROM identity_members WHERE revoked_at IS NULL",
        );
        const activeCount = countRes.rows[0]?.active_count ?? 0;
        if (newCap < activeCount) {
          throw new InvalidAdmissionCapError(
            `Admission cap (${newCap}) cannot be smaller than active admitted members (${activeCount}).`,
          );
        }
        await client.query(
          "UPDATE identity_workspace SET admission_cap = $1, updated_at = NOW() WHERE id = 1",
          [newCap],
        );
        return newCap;
      });
    },

    async revokeAdmission(actorGithubId: string, targetGithubId: string): Promise<MemberRecord> {
      return withTransaction(async (client) => {
        const wsRes = await client.query<{ owner_github_id: string }>(
          "SELECT owner_github_id FROM identity_workspace WHERE id = 1 FOR UPDATE",
        );
        const ws = wsRes.rows[0];
        if (ws === undefined || actorGithubId !== ws.owner_github_id) {
          throw new IdentityOwnerError("Only the workspace owner may revoke admissions.");
        }
        if (targetGithubId === ws.owner_github_id) {
          throw new IdentityOwnerError("The workspace owner cannot revoke their own admission.");
        }
        const res = await client.query<MemberRow>(
          `
          UPDATE identity_members
          SET revoked_at = COALESCE(revoked_at, NOW())
          WHERE github_id = $1
          RETURNING github_id, login, avatar_url, role, admitted_at, revoked_at
          `,
          [targetGithubId],
        );
        const row = res.rows[0];
        if (row === undefined) {
          throw new NotAdmittedError("not admitted", targetGithubId);
        }
        return mapMemberRow(row);
      });
    },

    async createBrowserSession(record: BrowserSessionRecord): Promise<void> {
      await pool.query(
        `
        INSERT INTO identity_browser_sessions (id, github_id, csrf_token, created_at, expires_at)
        VALUES ($1, $2, $3, $4, $5)
        `,
        [record.id, record.githubId, record.csrfToken, record.createdAt, record.expiresAt],
      );
    },

    async getBrowserSession(sessionId: string): Promise<BrowserSessionRecord | null> {
      const res = await pool.query<SessionRow>(
        `
        SELECT id, github_id, csrf_token, created_at, expires_at
        FROM identity_browser_sessions
        WHERE id = $1
        `,
        [sessionId],
      );
      const row = res.rows[0];
      if (row === undefined) {
        return null;
      }
      const expiresAtIso = toIso(row.expires_at);
      if (Date.parse(expiresAtIso) <= now()) {
        await pool.query("DELETE FROM identity_browser_sessions WHERE id = $1", [sessionId]);
        return null;
      }
      return {
        id: row.id,
        githubId: row.github_id,
        csrfToken: row.csrf_token,
        createdAt: toIso(row.created_at),
        expiresAt: expiresAtIso,
      };
    },

    async deleteBrowserSession(sessionId: string): Promise<void> {
      await pool.query("DELETE FROM identity_browser_sessions WHERE id = $1", [sessionId]);
    },

    async setCredential(
      githubId: string,
      kind: CredentialKind,
      token: string,
      expiresAt?: string | null,
      refreshToken?: string | null,
      refreshTokenExpiresAt?: string | null,
    ): Promise<void> {
      const normalizedExpiresAt = expiresAt ?? null;
      const normalizedRefreshToken = refreshToken ?? null;
      const normalizedRefreshExpiresAt = refreshTokenExpiresAt ?? null;
      if (kind === "copilotToken") {
        await pool.query(
          `
          INSERT INTO identity_credentials (
            github_id, copilot_token, copilot_token_expires_at,
            copilot_refresh_token, copilot_refresh_token_expires_at, updated_at
          )
          VALUES ($1, $2, $3, $4, $5, NOW())
          ON CONFLICT (github_id)
          DO UPDATE SET
            copilot_token = EXCLUDED.copilot_token,
            copilot_token_expires_at = EXCLUDED.copilot_token_expires_at,
            copilot_refresh_token = EXCLUDED.copilot_refresh_token,
            copilot_refresh_token_expires_at = EXCLUDED.copilot_refresh_token_expires_at,
            updated_at = NOW()
          `,
          [
            githubId,
            token,
            normalizedExpiresAt,
            normalizedRefreshToken,
            normalizedRefreshExpiresAt,
          ],
        );
      } else {
        await pool.query(
          `
          INSERT INTO identity_credentials (
            github_id, github_token, github_token_expires_at,
            github_refresh_token, github_refresh_token_expires_at, updated_at
          )
          VALUES ($1, $2, $3, $4, $5, NOW())
          ON CONFLICT (github_id)
          DO UPDATE SET
            github_token = EXCLUDED.github_token,
            github_token_expires_at = EXCLUDED.github_token_expires_at,
            github_refresh_token = EXCLUDED.github_refresh_token,
            github_refresh_token_expires_at = EXCLUDED.github_refresh_token_expires_at,
            updated_at = NOW()
          `,
          [
            githubId,
            token,
            normalizedExpiresAt,
            normalizedRefreshToken,
            normalizedRefreshExpiresAt,
          ],
        );
      }
    },

    async revokeCredential(githubId: string, kind: CredentialKind): Promise<void> {
      if (kind === "copilotToken") {
        await pool.query(
          `UPDATE identity_credentials
           SET copilot_token = NULL,
               copilot_token_expires_at = NULL,
               copilot_refresh_token = NULL,
               copilot_refresh_token_expires_at = NULL,
               updated_at = NOW()
           WHERE github_id = $1`,
          [githubId],
        );
      } else {
        await pool.query(
          `UPDATE identity_credentials
           SET github_token = NULL,
               github_token_expires_at = NULL,
               github_refresh_token = NULL,
               github_refresh_token_expires_at = NULL,
               updated_at = NOW()
           WHERE github_id = $1`,
          [githubId],
        );
      }
    },

    async getCredentialRecord(
      githubId: string,
      kind: CredentialKind,
    ): Promise<CredentialRecord | null> {
      const tokenCol = kind === "copilotToken" ? "copilot_token" : "github_token";
      const expCol =
        kind === "copilotToken" ? "copilot_token_expires_at" : "github_token_expires_at";
      const refreshCol =
        kind === "copilotToken" ? "copilot_refresh_token" : "github_refresh_token";
      const refreshExpCol =
        kind === "copilotToken"
          ? "copilot_refresh_token_expires_at"
          : "github_refresh_token_expires_at";
      const res = await pool.query<Record<string, string | Date | null>>(
        `SELECT ${tokenCol}, ${expCol}, ${refreshCol}, ${refreshExpCol} FROM identity_credentials WHERE github_id = $1`,
        [githubId],
      );
      const row = res.rows[0];
      if (!row) {
        return null;
      }
      const token = row[tokenCol];
      if (typeof token !== "string" || token.length === 0) {
        return null;
      }
      const exp = row[expCol];
      const refreshToken = row[refreshCol];
      const refreshExp = row[refreshExpCol];
      return {
        token,
        expiresAt: exp !== null && exp !== undefined ? toIso(exp) : null,
        refreshToken:
          typeof refreshToken === "string" && refreshToken.length > 0 ? refreshToken : null,
        refreshTokenExpiresAt:
          refreshExp !== null && refreshExp !== undefined ? toIso(refreshExp) : null,
      };
    },

    async getCredential(githubId: string, kind: CredentialKind): Promise<string | null> {
      const tokenCol = kind === "copilotToken" ? "copilot_token" : "github_token";
      const expCol =
        kind === "copilotToken" ? "copilot_token_expires_at" : "github_token_expires_at";
      const res = await pool.query<Record<string, string | Date | null>>(
        `SELECT ${tokenCol}, ${expCol} FROM identity_credentials WHERE github_id = $1`,
        [githubId],
      );
      const row = res.rows[0];
      if (!row) {
        return null;
      }
      const token = row[tokenCol];
      if (typeof token !== "string" || token.length === 0) {
        return null;
      }
      const exp = row[expCol];
      if (exp !== null && exp !== undefined) {
        const expMs = exp instanceof Date ? exp.getTime() : Date.parse(String(exp));
        if (Number.isFinite(expMs) && expMs <= now()) {
          return null;
        }
      }
      return token;
    },
  };
}
