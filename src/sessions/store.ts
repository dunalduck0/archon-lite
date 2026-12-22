import pg from 'pg';
import { verifyMigrations } from './migrations.js';

export type Person = { githubId: number; login: string | null };
export type RunState = 'queued' | 'running' | 'waiting' | 'stopped' | 'blocked' | 'finished';
export type SessionState = 'queued' | 'idle';
export type SortField = 'activity' | 'created' | 'title';
export type SortOrder = 'asc' | 'desc';
export type ListQuery = { sort: SortField; order: SortOrder; creator?: number | undefined; participant?: number | undefined };

export type SessionSummary = {
  id: string;
  title: string;
  repository: string;
  creator: Person;
  participants: Person[];
  state: SessionState;
  createdAt: Date;
  lastActivityAt: Date;
};

export type Message = {
  id: string;
  author: Person;
  body: string;
  createdAt: Date;
  run: { id: string; state: RunState; queuePosition: number | null } | null;
};

export type SessionDetail = SessionSummary & { turnHolder: Person; messages: Message[] };

/** What a submission returns: the run it created, or the original run for an identical retry. */
export type Submission = { sessionId: string; runId: string; replayed: boolean };

/** A validated, redacted task ready to commit. */
export type Task = { author: Person; requestId: string; requestHash: Buffer; body: string; runId: string };

export class ConflictError extends Error {}
export class NotFoundError extends Error {}
export class TurnError extends Error {}

/** Sorting is chosen from fixed SQL, never from request text. */
const orderBy: Record<SortField, Record<SortOrder, string>> = {
  activity: { asc: 's.last_activity_at ASC, s.id ASC', desc: 's.last_activity_at DESC, s.id DESC' },
  created: { asc: 's.created_at ASC, s.id ASC', desc: 's.created_at DESC, s.id DESC' },
  title: { asc: 'lower(s.title) ASC, s.title ASC, s.id ASC', desc: 'lower(s.title) DESC, s.title DESC, s.id DESC' }
};

export const listLimit = 500;

type SessionRow = {
  id: string; title: string; repository: string; creator_id: string; creator_login: string | null;
  created_at: Date; last_activity_at: Date; queued: boolean; participants: Array<{ id: string; login: string | null }>;
};

const summaryColumns = `s.id, s.title, s.repository, s.creator_id::text, s.creator_login, s.created_at, s.last_activity_at,
  EXISTS (SELECT 1 FROM sessions_runs q WHERE q.session_id = s.id AND q.state = 'queued') AS queued,
  (SELECT coalesce(json_agg(json_build_object('id', p.author_id::text, 'login', p.login) ORDER BY p.first), '[]'::json)
     FROM (SELECT author_id, (array_agg(author_login ORDER BY position DESC))[1] AS login, min(position) AS first
           FROM sessions_runs r WHERE r.session_id = s.id GROUP BY author_id) p) AS participants`;

function summary(row: SessionRow): SessionSummary {
  const creatorId = Number(row.creator_id);
  const people = row.participants.map(person => ({ githubId: Number(person.id), login: person.login }));
  // The creator wrote the first task, so their entry carries their latest login like everyone else's.
  const creator = people.find(person => person.githubId === creatorId) ?? { githubId: creatorId, login: row.creator_login };
  return {
    id: row.id, title: row.title, repository: row.repository, creator,
    participants: [creator, ...people.filter(person => person.githubId !== creatorId)],
    state: row.queued ? 'queued' : 'idle', createdAt: row.created_at, lastActivityAt: row.last_activity_at
  };
}

function uniqueViolation(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === '23505' &&
    'constraint' in error && error.constraint === 'sessions_runs_author_id_request_id_key';
}

/** Sessions → PostgreSQL through the runtime role and only Sessions' own tables. */
export class SessionsStore {
  private migrated: Promise<void> | undefined;

  constructor(private readonly pool: pg.Pool) {}

  static fromConfig(config: pg.ClientConfig): SessionsStore {
    const pool = new pg.Pool({ ...config, max: 5, connectionTimeoutMillis: 5000, query_timeout: 5000 });
    pool.on('error', () => undefined);
    return new SessionsStore(pool);
  }

  ready(): Promise<void> {
    this.migrated ??= verifyMigrations(this.pool).catch(error => {
      this.migrated = undefined;
      throw error;
    });
    return this.migrated;
  }

  /** Creates the session with its first message and queued run in one transaction. */
  createSession(input: { sessionId: string; title: string; repository: string; task: Task }): Promise<Submission> {
    const { task } = input;
    return this.transaction(task, async client => {
      await client.query(
        `INSERT INTO sessions_sessions (id, title, repository, creator_id, creator_login, turn_holder_id)
         VALUES ($1, $2, $3, $4, $5, $4)`,
        [input.sessionId, input.title, input.repository, task.author.githubId, task.author.login]
      );
      await this.insertTask(client, input.sessionId, input.repository, task);
      return { sessionId: input.sessionId, runId: task.runId, replayed: false };
    });
  }

  /** Adds a message and its queued run behind earlier submissions, if the author holds the turn. */
  submitTask(sessionId: string, task: Task): Promise<Submission> {
    return this.transaction(task, async client => {
      // Locking the session serializes its submissions, so queue order follows acknowledgement order.
      const session = await client.query<{ turn_holder_id: string; repository: string }>(
        'SELECT turn_holder_id::text, repository FROM sessions_sessions WHERE id = $1 FOR UPDATE', [sessionId]
      );
      const row = session.rows[0];
      if (!row) throw new NotFoundError('session not found');
      const replay = await this.replay(client, task);
      if (replay) return replay;
      if (Number(row.turn_holder_id) !== task.author.githubId) throw new TurnError('author does not hold the turn');
      await this.insertTask(client, sessionId, row.repository, task);
      // clock_timestamp(), not now(): now() is fixed when this transaction began, possibly before a
      // submission that held the lock first, which would move the session's activity backwards.
      await client.query('UPDATE sessions_sessions SET last_activity_at = clock_timestamp() WHERE id = $1', [sessionId]);
      return { sessionId, runId: task.runId, replayed: false };
    }, false);
  }

  async list(query: ListQuery): Promise<SessionSummary[]> {
    await this.ready();
    const result = await this.pool.query<SessionRow>(
      `SELECT ${summaryColumns} FROM sessions_sessions s
       WHERE ($1::bigint IS NULL OR s.creator_id = $1)
         AND ($2::bigint IS NULL OR s.creator_id = $2
              OR EXISTS (SELECT 1 FROM sessions_runs r WHERE r.session_id = s.id AND r.author_id = $2))
       ORDER BY ${orderBy[query.sort][query.order]} LIMIT ${listLimit}`,
      [query.creator ?? null, query.participant ?? null]
    );
    return result.rows.map(summary);
  }

  async session(id: string): Promise<SessionDetail | null> {
    await this.ready();
    const client = await this.pool.connect();
    try {
      // One snapshot, so the history and the summary agree.
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const found = await client.query<SessionRow & { turn_holder_id: string }>(
        `SELECT ${summaryColumns}, s.turn_holder_id::text FROM sessions_sessions s WHERE s.id = $1`, [id]
      );
      const row = found.rows[0];
      if (!row) {
        await client.query('COMMIT');
        return null;
      }
      const messages = await client.query<{
        id: string; author_id: string; author_login: string | null; body: string; created_at: Date;
        run_id: string | null; state: RunState | null;
      }>(
        `SELECT m.id::text, m.author_id::text, m.author_login, m.body, m.created_at, r.id AS run_id, r.state
         FROM sessions_messages m LEFT JOIN sessions_runs r ON r.message_id = m.id
         WHERE m.session_id = $1 ORDER BY m.id`, [id]
      );
      await client.query('COMMIT');
      const base = summary(row);
      const holder = Number(row.turn_holder_id);
      let queued = 0;
      return {
        ...base,
        turnHolder: base.participants.find(person => person.githubId === holder) ?? { githubId: holder, login: null },
        messages: messages.rows.map(message => ({
          id: message.id,
          author: { githubId: Number(message.author_id), login: message.author_login },
          body: message.body,
          createdAt: message.created_at,
          run: message.run_id && message.state
            ? { id: message.run_id, state: message.state, queuePosition: message.state === 'queued' ? (queued += 1) : null }
            : null
        }))
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** Everyone who created a session or submitted a task, with the login they used most recently. */
  async people(): Promise<Person[]> {
    await this.ready();
    const result = await this.pool.query<{ id: string; login: string | null }>(
      `SELECT DISTINCT ON (id) id::text, login FROM (
         SELECT creator_id AS id, creator_login AS login, created_at AS at FROM sessions_sessions
         UNION ALL SELECT author_id, author_login, created_at FROM sessions_runs) people
       ORDER BY id, at DESC`
    );
    return result.rows
      .map(row => ({ githubId: Number(row.id), login: row.login }))
      .sort((a, b) => (a.login ?? '').localeCompare(b.login ?? '') || a.githubId - b.githubId);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async insertTask(client: pg.PoolClient, sessionId: string, repository: string, task: Task): Promise<void> {
    const message = await client.query<{ id: string }>(
      'INSERT INTO sessions_messages (session_id, author_id, author_login, body) VALUES ($1, $2, $3, $4) RETURNING id::text',
      [sessionId, task.author.githubId, task.author.login, task.body]
    );
    await client.query(
      `INSERT INTO sessions_runs (id, session_id, message_id, author_id, author_login, repository, request_id, request_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [task.runId, sessionId, message.rows[0]?.id, task.author.githubId, task.author.login, repository, task.requestId, task.requestHash]
    );
  }

  /** The original run for this author's request: the same one for identical content, otherwise a conflict. */
  private async replay(client: pg.PoolClient, task: Task): Promise<Submission | null> {
    const existing = await client.query<{ id: string; session_id: string; request_hash: Buffer }>(
      'SELECT id, session_id, request_hash FROM sessions_runs WHERE author_id = $1 AND request_id = $2',
      [task.author.githubId, task.requestId]
    );
    const row = existing.rows[0];
    if (!row) return null;
    if (!row.request_hash.equals(task.requestHash)) throw new ConflictError('request reused with different content');
    return { sessionId: row.session_id, runId: row.id, replayed: true };
  }

  /**
   * Commits `work` atomically: nothing is acknowledged unless the message and its run both commit.
   * A concurrent duplicate of the same request loses the unique race and is answered by replaying it.
   */
  private async transaction(task: Task, work: (client: pg.PoolClient) => Promise<Submission>, replayFirst = true): Promise<Submission> {
    await this.ready();
    for (let attempt = 0; ; attempt += 1) {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const result = (replayFirst ? await this.replay(client, task) : null) ?? await work(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        if (attempt === 0 && uniqueViolation(error)) continue;
        throw error;
      } finally {
        client.release();
      }
    }
  }
}
