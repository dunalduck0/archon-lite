import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { databaseConfig } from '../server/database.js';
import { migrate } from './migrations.js';

export type Member = { githubId: number; login: string | null };

/** INV-7: the roster never exceeds ten accounts; it starts at two until the workspace owner approves more. */
export const rosterCeiling = 10;
export const initialRosterLimit = 2;
export const sessionDays = 30;

export class RosterFullError extends Error {}

export function rosterLimit(value: string | undefined): number {
  const limit = Number(value ?? initialRosterLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > rosterCeiling) {
    throw new Error(`ROSTER_LIMIT must be an integer from 1 to ${rosterCeiling}`);
  }
  return limit;
}

export function githubAccountId(value: unknown): number {
  const id = typeof value === 'string' && /^[1-9][0-9]{0,15}$/.test(value) ? Number(value) : value;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw new Error('GitHub account ID must be a positive integer');
  return id;
}

/** PostgreSQL settings for Identity. PGHOST may be an absolute Unix socket directory. */
export function identityDatabaseConfig(env: NodeJS.ProcessEnv): pg.ClientConfig {
  const socket = env.PGHOST?.startsWith('/') ? env.PGHOST : undefined;
  if (socket !== undefined && !/^\/[A-Za-z0-9_./-]+$/.test(socket)) throw new Error('PGHOST is invalid');
  const config = databaseConfig(socket === undefined ? env : { ...env, PGHOST: '127.0.0.1' });
  return socket === undefined ? config : { ...config, host: socket };
}

export function readConfigFile(path: string | undefined, name: string): string {
  if (!path) throw new Error(`${name} is required`);
  try {
    const value = readFileSync(path, 'utf8').trim();
    if (value) return value;
  } catch {
    // Report the setting name only; the path or content may be sensitive.
  }
  throw new Error(`${name} is unavailable`);
}

function hash(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

/** Identity → PostgreSQL. Stores account IDs, validated logins and session-token hashes only; never GitHub tokens. */
export class IdentityStore {
  private migrated: Promise<void> | undefined;

  constructor(private readonly pool: pg.Pool) {}

  static fromConfig(config: pg.ClientConfig): IdentityStore {
    const pool = new pg.Pool({ ...config, max: 5, connectionTimeoutMillis: 5000, query_timeout: 5000 });
    pool.on('error', () => undefined);
    return new IdentityStore(pool);
  }

  ready(): Promise<void> {
    this.migrated ??= migrate(this.pool).catch(error => {
      this.migrated = undefined;
      throw error;
    });
    return this.migrated;
  }

  async admit(githubId: number, limit: number): Promise<'admitted' | 'already-admitted'> {
    const id = githubAccountId(githubId);
    const max = rosterLimit(String(limit));
    await this.ready();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Serializes admissions so two requests cannot both take the last place.
      await client.query('LOCK TABLE identity_members IN SHARE ROW EXCLUSIVE MODE');
      const existing = await client.query('SELECT 1 FROM identity_members WHERE github_id = $1', [id]);
      if (existing.rowCount) {
        await client.query('COMMIT');
        return 'already-admitted';
      }
      const count = await client.query<{ count: number }>('SELECT count(*)::int AS count FROM identity_members');
      if ((count.rows[0]?.count ?? 0) >= max) throw new RosterFullError(`Roster is full (limit ${max})`);
      await client.query('INSERT INTO identity_members (github_id) VALUES ($1)', [id]);
      await client.query('COMMIT');
      return 'admitted';
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async members(): Promise<Member[]> {
    await this.ready();
    const result = await this.pool.query<{ github_id: string; login: string | null }>(
      'SELECT github_id::text, login FROM identity_members ORDER BY admitted_at, github_id'
    );
    return result.rows.map(row => ({ githubId: Number(row.github_id), login: row.login }));
  }

  /** Creates a session only if the account is admitted at this moment. It records the browser that signed in, if known. */
  async createSession(token: string, githubId: number, login: string, browserId: string | null = null): Promise<boolean> {
    await this.ready();
    await this.pool.query('DELETE FROM identity_sessions WHERE expires_at <= now()');
    const result = await this.pool.query(
      `WITH member AS (UPDATE identity_members SET login = $3 WHERE github_id = $2 RETURNING github_id)
       INSERT INTO identity_sessions (token_hash, github_id, expires_at, browser_hash)
       SELECT $1, github_id, now() + make_interval(days => $4), $5 FROM member`,
      [hash(token), githubId, login, sessionDays, browserId ? hash(browserId) : null]
    );
    return result.rowCount === 1;
  }

  /** Rechecks admission on every protected request: a session counts only while its member is on the roster. */
  async sessionMember(token: string): Promise<Member | null> {
    await this.ready();
    const result = await this.pool.query<{ github_id: string; login: string | null }>(
      `SELECT m.github_id::text, m.login FROM identity_sessions s
       JOIN identity_members m ON m.github_id = s.github_id
       WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [hash(token)]
    );
    const row = result.rows[0];
    return row ? { githubId: Number(row.github_id), login: row.login } : null;
  }

  /** Deletes this session and, given the browser that holds it, every other session that browser signed in. */
  async deleteSession(token: string, browserId: string | null = null): Promise<void> {
    await this.ready();
    await this.pool.query('DELETE FROM identity_sessions WHERE token_hash = $1 OR browser_hash = $2', [
      hash(token),
      browserId ? hash(browserId) : null
    ]);
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}
