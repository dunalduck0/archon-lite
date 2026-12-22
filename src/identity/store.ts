import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { databaseConfig } from '../server/database.js';
import { operatorRole, runtimeRole, verifyMigrations } from './migrations.js';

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
  if (env.PGUSER && env.PGUSER !== runtimeRole) throw new Error('Identity requires the runtime database role');
  return databaseConfig({ ...env, PGUSER: runtimeRole });
}

export function operatorDatabaseConfig(env: NodeJS.ProcessEnv): pg.ClientConfig {
  if (env.PGUSER && env.PGUSER !== operatorRole) throw new Error('Roster commands require the operator database role');
  return databaseConfig({ ...env, PGUSER: operatorRole });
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

  constructor(private readonly pool: pg.Pool, private readonly role: string, private readonly operatorPool?: pg.Pool) {}

  static fromConfig(config: pg.ClientConfig & { operator?: pg.ClientConfig }): IdentityStore {
    if (config.user !== runtimeRole && config.user !== operatorRole) throw new Error('Identity requires the runtime database role or operator database role');
    const { operator, ...database } = config;
    if (operator && operator.user !== operatorRole) throw new Error('Roster commands require the operator database role');
    const pool = (settings: pg.ClientConfig) => {
      const result = new pg.Pool({ ...settings, max: 5, connectionTimeoutMillis: 5000, query_timeout: 5000 });
      result.on('error', () => undefined);
      return result;
    };
    return new IdentityStore(pool(database), config.user, operator ? pool(operator) : undefined);
  }

  ready(): Promise<void> {
    this.migrated ??= verifyMigrations(this.pool).catch(error => {
      this.migrated = undefined;
      throw error;
    });
    return this.migrated;
  }

  async admit(githubId: number, limit: number): Promise<'admitted' | 'already-admitted'> {
    const id = githubAccountId(githubId);
    const max = rosterLimit(String(limit));
    await this.ready();
    if (this.role !== operatorRole && !this.operatorPool) throw new Error('Roster admission requires the operator database role');
    const client = await (this.operatorPool ?? this.pool).connect();
    try {
      await client.query('BEGIN');
      // Serializes admissions so two requests cannot both take the last place.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('archon-lite roster admissions'))");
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

  /** Creates a session only if the account is admitted at this moment. */
  async createSession(token: string, githubId: number, login: string): Promise<boolean> {
    await this.ready();
    await this.pool.query('DELETE FROM identity_sessions WHERE expires_at <= now()');
    const result = await this.pool.query(
      `WITH member AS (UPDATE identity_members SET login = $3 WHERE github_id = $2 RETURNING github_id)
       INSERT INTO identity_sessions (token_hash, github_id, expires_at)
       SELECT $1, github_id, now() + make_interval(days => $4) FROM member`,
      [hash(token), githubId, login, sessionDays]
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

  async deleteSession(token: string): Promise<void> {
    await this.ready();
    await this.pool.query('DELETE FROM identity_sessions WHERE token_hash = $1', [hash(token)]);
  }

  async close(): Promise<void> {
    await Promise.all([this.pool.end(), this.operatorPool?.end()]);
  }
}
