import { Pool, type PoolClient } from "pg";
import { DuplicateMemoryRequestConflictError } from "./errors.ts";
import type {
  MemoryBackend,
  MemoryEntry,
  NormalizedMemoryQueryFilters,
  PreparedMemoryWrite,
  WriteMemoryResult,
} from "./types.ts";

interface MemoryEntryRow {
  id: string;
  title: string;
  content: string;
  author_id: string;
  author_login: string;
  source_session_id: string | null;
  source_run_id: string | null;
  request_id: string | null;
  request_fingerprint: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toPublicEntry(row: MemoryEntryRow): MemoryEntry {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    authorId: row.author_id,
    authorLogin: row.author_login,
    ...(row.source_session_id !== null ? { sourceSessionId: row.source_session_id } : {}),
    ...(row.source_run_id !== null ? { sourceRunId: row.source_run_id } : {}),
    ...(row.request_id !== null ? { requestId: row.request_id } : {}),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function escapeIlikePattern(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function createPostgresMemoryBackend(databaseUrl: string): MemoryBackend {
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
        // Ignore rollback error if connection is already closed.
      }
      throw error;
    } finally {
      client.release();
    }
  }

  return {
    mode: "postgres",

    async migrate(): Promise<void> {
      await withTransaction(async (client) => {
        await client.query(`
          CREATE TABLE IF NOT EXISTS memory_entries (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL DEFAULT '',
            content TEXT NOT NULL,
            author_id TEXT NOT NULL,
            author_login TEXT NOT NULL,
            source_session_id TEXT NULL,
            source_run_id TEXT NULL,
            request_id TEXT NULL,
            request_fingerprint TEXT NULL,
            created_at TIMESTAMPTZ NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL,
            sort_order BIGSERIAL
          );
        `);

        await client.query(`
          CREATE UNIQUE INDEX IF NOT EXISTS memory_entries_run_request_uidx
            ON memory_entries (source_run_id, request_id)
            WHERE source_run_id IS NOT NULL AND request_id IS NOT NULL;
        `);

        await client.query(`
          CREATE INDEX IF NOT EXISTS memory_entries_author_created_idx
            ON memory_entries (author_id, created_at DESC);
        `);

        await client.query(`
          CREATE INDEX IF NOT EXISTS memory_entries_session_created_idx
            ON memory_entries (source_session_id, created_at DESC);
        `);

        await client.query(`
          CREATE INDEX IF NOT EXISTS memory_entries_fts_idx
            ON memory_entries
            USING GIN (to_tsvector('english', coalesce(title, '') || ' ' || content));
        `);
      });
    },

    async search(query: string, limit: number): Promise<MemoryEntry[]> {
      const ilike = `%${escapeIlikePattern(query)}%`;
      const res = await pool.query<MemoryEntryRow>(
        `SELECT id, title, content, author_id, author_login,
                source_session_id, source_run_id, request_id, request_fingerprint,
                created_at, updated_at
         FROM memory_entries
         WHERE to_tsvector('english', coalesce(title, '') || ' ' || content) @@ plainto_tsquery('english', $1)
            OR title ILIKE $2 ESCAPE '\\'
            OR content ILIKE $2 ESCAPE '\\'
         ORDER BY
           ts_rank(
             to_tsvector('english', coalesce(title, '') || ' ' || content),
             plainto_tsquery('english', $1)
           ) DESC,
           created_at DESC,
           sort_order DESC
         LIMIT $3`,
        [query, ilike, limit],
      );
      return res.rows.map(toPublicEntry);
    },

    async query(filters: NormalizedMemoryQueryFilters, limit: number): Promise<MemoryEntry[]> {
      const conditions: string[] = [];
      const params: unknown[] = [];

      if (filters.authorId !== undefined) {
        const cleanAuthor = filters.authorId.replace(/^@+/, "");
        params.push(cleanAuthor);
        conditions.push(
          `(author_id = $${params.length} OR LOWER(author_login) = LOWER($${params.length}))`,
        );
      }
      if (filters.sourceSessionId !== undefined) {
        params.push(filters.sourceSessionId);
        conditions.push(`source_session_id = $${params.length}`);
      }
      if (filters.createdAfter !== undefined) {
        params.push(filters.createdAfter);
        conditions.push(`created_at >= $${params.length}::timestamptz`);
      }
      if (filters.createdBefore !== undefined) {
        params.push(filters.createdBefore);
        conditions.push(`created_at <= $${params.length}::timestamptz`);
      }

      params.push(limit);
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
      const res = await pool.query<MemoryEntryRow>(
        `SELECT id, title, content, author_id, author_login,
                source_session_id, source_run_id, request_id, request_fingerprint,
                created_at, updated_at
         FROM memory_entries
         ${whereClause}
         ORDER BY created_at DESC, sort_order DESC
         LIMIT $${params.length}`,
        params,
      );
      return res.rows.map(toPublicEntry);
    },

    async read(id: string): Promise<MemoryEntry | null> {
      const res = await pool.query<MemoryEntryRow>(
        `SELECT id, title, content, author_id, author_login,
                source_session_id, source_run_id, request_id, request_fingerprint,
                created_at, updated_at
         FROM memory_entries
         WHERE id = $1`,
        [id],
      );
      const row = res.rows[0];
      return row !== undefined ? toPublicEntry(row) : null;
    },

    async write(
      record: PreparedMemoryWrite,
      beforeCommit?: () => Promise<void> | void,
    ): Promise<WriteMemoryResult> {
      return withTransaction(async (client) => {
        if (record.sourceRunId !== null && record.requestId !== null) {
          const inserted = await client.query<MemoryEntryRow>(
            `INSERT INTO memory_entries (
               id, title, content, author_id, author_login,
               source_session_id, source_run_id, request_id, request_fingerprint,
               created_at, updated_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
             ON CONFLICT (source_run_id, request_id)
               WHERE source_run_id IS NOT NULL AND request_id IS NOT NULL
             DO NOTHING
             RETURNING id, title, content, author_id, author_login,
                       source_session_id, source_run_id, request_id, request_fingerprint,
                       created_at, updated_at`,
            [
              record.id,
              record.title,
              record.content,
              record.authorId,
              record.authorLogin,
              record.sourceSessionId,
              record.sourceRunId,
              record.requestId,
              record.requestFingerprint,
              record.now,
              record.now,
            ],
          );

          if (beforeCommit !== undefined) {
            await beforeCommit();
          }

          if (inserted.rows[0] !== undefined) {
            return { entry: toPublicEntry(inserted.rows[0]), deduplicated: false };
          }

          const existingRes = await client.query<MemoryEntryRow>(
            `SELECT id, title, content, author_id, author_login,
                    source_session_id, source_run_id, request_id, request_fingerprint,
                    created_at, updated_at
             FROM memory_entries
             WHERE source_run_id = $1 AND request_id = $2`,
            [record.sourceRunId, record.requestId],
          );
          const existing = existingRes.rows[0];
          if (existing === undefined) {
            throw new Error("Concurrent memory entry disappeared during deduplication lookup.");
          }
          if (existing.request_fingerprint !== record.requestFingerprint) {
            throw new DuplicateMemoryRequestConflictError(
              record.sourceRunId,
              record.requestId,
              existing.id,
            );
          }
          return { entry: toPublicEntry(existing), deduplicated: true };
        }

        const inserted = await client.query<MemoryEntryRow>(
          `INSERT INTO memory_entries (
             id, title, content, author_id, author_login,
             source_session_id, source_run_id, request_id, request_fingerprint,
             created_at, updated_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           RETURNING id, title, content, author_id, author_login,
                     source_session_id, source_run_id, request_id, request_fingerprint,
                     created_at, updated_at`,
          [
            record.id,
            record.title,
            record.content,
            record.authorId,
            record.authorLogin,
            record.sourceSessionId,
            record.sourceRunId,
            record.requestId,
            record.requestFingerprint,
            record.now,
            record.now,
          ],
        );

        if (beforeCommit !== undefined) {
          await beforeCommit();
        }

        return { entry: toPublicEntry(inserted.rows[0]!), deduplicated: false };
      });
    },

    async dispose(): Promise<void> {
      await pool.end();
    },
  };
}
