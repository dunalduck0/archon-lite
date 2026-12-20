// C-08 Postgres store: the C-05 session, user and browser-session operations over PostgreSQL, the only code
// that imports the pg driver (A-14) or knows the SQL, the schema, migrations and the
// password. Opening reads the password file, connects and applies the numbered migrations in
// src/store/migrations/ under an advisory lock (A-15), or rejects with one safe line. Every
// save is one transaction (A-10); errors carry only a SQLSTATE or Node code (A-05); a dropped
// idle connection is logged by code and replaced on the next use (A-18).
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Pool } from "pg";
import type { PoolClient } from "pg";
import { SESSION_FORMAT_VERSION, StoreError, TOOL_STATUSES, assertBrowserSession, assertSession, assertUser, isGithubId, sessionProblem } from "./store.ts";
import type { AppStore, StoredMessage, StoredSession, StoredUser } from "./store.ts";

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SQLSTATE = /^[0-9A-Z]{5}$/;
const NODE_CODE = /^E[A-Z0-9_]{1,40}$/;
const MIGRATION_FILE = /^(\d{3})-[a-z0-9-]+\.sql$/;
/** pg_advisory_xact_lock key that serializes migrations across servers (A-15). */
const MIGRATION_LOCK = 41_320_001;
/** pg_advisory_xact_lock key that serializes the one-time import across servers (A-17). */
const IMPORT_LOCK = 41_320_003;
const DEFAULT_MIGRATIONS = join(import.meta.dirname, "migrations");

/** C-08 bounds. */
export const POOL_SETTINGS = { max: 5, connectionTimeoutMillis: 5000, statement_timeout: 5000, idleTimeoutMillis: 30_000 } as const;
export const APPLICATION_NAME = "archon-lite";

export interface PostgresStoreOptions {
  /** `postgres://user@host:port/database`, never with a password (A-16). */
  url: string;
  /** The file holding the password (ARCHON_DATABASE_PASSWORD_FILE). */
  passwordFile: string;
  /** The owner's GitHub ID: migration 002 makes it the author of every existing session. */
  ownerId: number;
  /** Receives safe one-line diagnostics: codes and counts only. */
  log?: (line: string) => void;
  /** Where the numbered migrations are (tests); defaults to src/store/migrations/. */
  migrationsDir?: string;
}

/** Rows written by a one-time import. */
export interface ImportCounts {
  sessions: number;
  messages: number;
}

export interface PostgresStore extends AppStore {
  /**
   * The one-time v0.2 import (C-09, A-17): in one transaction, and only while the database has
   * no sessions, inserts these sessions with their authors and messages (created at the
   * session's last activity), skipping any already there. Undefined when the database already
   * had sessions; rejects with a StoreError and writes nothing when any insert fails.
   */
  importSessions(sessions: StoredSession[]): Promise<ImportCounts | undefined>;
  /** Ends every connection; later calls reject. Safe to call twice. */
  close(): Promise<void>;
}

/** A refusal to open, whose message is one safe line for Main to print. */
export class DatabaseOpenError extends Error {
  constructor(line: string) {
    super(line);
    this.name = "DatabaseOpenError";
  }
}

/** Only a SQLSTATE or a Node error code ever leaves this module (A-05). */
export function errorCode(error: unknown): string {
  const code: unknown = typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
  if (typeof code === "string" && (SQLSTATE.test(code) || NODE_CODE.test(code))) return code;
  const message = error instanceof Error ? error.message : "";
  if (/timeout/i.test(message)) return "ETIMEDOUT";
  if (/terminated|ended/i.test(message)) return "ECONNRESET";
  return "EDATABASE";
}

interface Target {
  host: string;
  port: number;
  database: string;
  user: string;
}

/** The connection target of a password-free postgres:// URL; refuses anything else with one line. */
export function parseDatabaseUrl(url: string): Target {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new DatabaseOpenError("ARCHON_DATABASE_URL must look like postgres://user@host:port/database.");
  }
  if (parsed.password !== "") {
    throw new DatabaseOpenError("ARCHON_DATABASE_URL must not contain a password; put it in the file named by ARCHON_DATABASE_PASSWORD_FILE.");
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  const user = decodeURIComponent(parsed.username);
  const port = parsed.port === "" ? 5432 : Number(parsed.port);
  if (
    (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") ||
    parsed.hostname === "" ||
    user === "" ||
    !/^[A-Za-z0-9_]+$/.test(database) ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new DatabaseOpenError("ARCHON_DATABASE_URL must look like postgres://user@host:port/database.");
  }
  return { host: parsed.hostname, port, database, user };
}

async function readPassword(file: string): Promise<string> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    throw new DatabaseOpenError(`could not read the database password file ${file} (${errorCode(error)}).`);
  }
  const password = text.replace(/\r?\n$/, "");
  if (password === "" || /[\r\n]/.test(password)) throw new DatabaseOpenError(`the database password file ${file} must hold one line.`);
  return password;
}

interface Migration {
  version: number;
  name: string;
  sql: string;
  checksum: string;
}

/** The numbered .sql files in order; line endings do not count towards the checksum. */
async function loadMigrations(dir: string): Promise<Migration[]> {
  const names = (await readdir(dir)).filter((name) => MIGRATION_FILE.test(name)).sort();
  const migrations: Migration[] = [];
  for (const [index, name] of names.entries()) {
    const version = Number(MIGRATION_FILE.exec(name)?.[1]);
    if (version !== index + 1) throw new DatabaseOpenError(`the migrations are not numbered 001, 002, … without gaps (${name}).`);
    const sql = (await readFile(join(dir, name), "utf8")).replace(/\r\n/g, "\n");
    migrations.push({ version, name, sql, checksum: createHash("sha256").update(sql, "utf8").digest("hex") });
  }
  return migrations;
}

/**
 * Applies the pending migrations in one transaction under the advisory lock (A-15), with the
 * owner's ID in the transaction-local setting archon.owner_github_id (read by 002).
 */
async function migrate(client: PoolClient, migrations: Migration[], ownerId: number, log: (line: string) => void): Promise<void> {
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK]);
    await client.query("SELECT set_config('archon.owner_github_id', $1, true)", [String(ownerId)]);
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         version integer PRIMARY KEY,
         name text NOT NULL,
         checksum text NOT NULL,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    const applied = (await client.query<{ version: number; checksum: string }>("SELECT version, checksum FROM schema_migrations ORDER BY version")).rows;
    const known = migrations.length;
    const newest = applied.at(-1)?.version ?? 0;
    if (newest > known) {
      throw new DatabaseOpenError(`the database schema is at version ${newest}, newer than this release knows (${known}). Deploy a newer release.`);
    }
    for (const row of applied) {
      const migration = migrations[row.version - 1];
      if (migration && migration.checksum !== row.checksum) {
        throw new DatabaseOpenError(`migration ${migration.name} was changed after it was applied; restore it and add a new numbered migration instead.`);
      }
    }
    const done = new Set(applied.map((row) => row.version));
    const pending = migrations.filter((m) => !done.has(m.version));
    for (const migration of pending) {
      await client.query(migration.sql);
      await client.query("INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)", [migration.version, migration.name, migration.checksum]);
    }
    await client.query("COMMIT");
    if (pending.length > 0) {
      log(`database schema migrated to version ${known} (applied ${pending.map((m) => m.name.slice(0, 3)).join(", ")})`);
    }
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

function openRefusal(error: unknown, target: Target): DatabaseOpenError {
  if (error instanceof DatabaseOpenError) return error;
  const code = errorCode(error);
  const where = `${target.host}:${target.port}`;
  if (code === "28P01" || code === "28000") {
    return new DatabaseOpenError(`the database at ${where} refused the sign-in as ${target.user} (${code}). Check ARCHON_DATABASE_PASSWORD_FILE.`);
  }
  if (code === "3D000") return new DatabaseOpenError(`the database ${target.database} does not exist at ${where} (${code}). Run npm run remote -- db up.`);
  if (SQLSTATE.test(code) && !code.startsWith("08") && !code.startsWith("57")) {
    return new DatabaseOpenError(`the database at ${where} could not be prepared (${code}).`);
  }
  return new DatabaseOpenError(`could not reach the database at ${where} (${code}). Run npm run remote -- db up.`);
}

const isState = (value: unknown): value is StoredSession["state"] => value === "idle" || value === "running" || value === "failed";
const isRole = (value: unknown): value is StoredMessage["role"] => value === "user" || value === "assistant" || value === "notice" || value === "tool";

interface SessionRow {
  id: string;
  title: string;
  state: string;
  partial_text: string | null;
  sdk_session_id: string | null;
  updated_at: Date;
  /** bigint arrives as a string. */
  author_github_id: string;
  repository: string | null;
  branch: string | null;
  worktree: string | null;
  pending_tool_name: string | null;
  pending_tool_summary: string | null;
}

interface MessageRow {
  session_id: string;
  role: string;
  text: string;
  notice_kind: string | null;
  tool_name: string | null;
  tool_summary: string | null;
  tool_status: string | null;
}

/** Opens the store: password file, connection and migrations, or one safe line (C-08). */
export async function openPostgresStore(options: PostgresStoreOptions): Promise<PostgresStore> {
  const log = options.log ?? ((line: string) => console.error(line));
  if (!isGithubId(options.ownerId)) throw new TypeError("ownerId must be a GitHub ID");
  const ownerId = options.ownerId;
  const target = parseDatabaseUrl(options.url);
  const password = await readPassword(options.passwordFile);
  const migrations = await loadMigrations(options.migrationsDir ?? DEFAULT_MIGRATIONS);
  const pool = new Pool({ ...target, password, application_name: APPLICATION_NAME, ...POOL_SETTINGS });
  // An idle connection that drops (database restart, network) must not crash the server.
  pool.on("error", (error) => log(`database connection lost (${errorCode(error)})`));

  try {
    const client = await pool.connect();
    client.on("error", () => {});
    try {
      await migrate(client, migrations, ownerId, log);
    } finally {
      client.release(true);
    }
  } catch (error) {
    await pool.end().catch(() => {});
    throw openRefusal(error, target);
  }

  let closed: Promise<void> | undefined;

  /** One transaction on one connection; any failure rolls back and rejects with only a code. */
  async function transaction<T>(body: (client: PoolClient) => Promise<T>): Promise<T> {
    if (closed) throw new StoreError("ECLOSED");
    let client: PoolClient;
    try {
      client = await pool.connect();
    } catch (error) {
      throw new StoreError(errorCode(error));
    }
    // A checked-out connection that drops emits "error"; the failed query reports it.
    const ignore = () => {};
    client.on("error", ignore);
    let failed = false;
    try {
      await client.query("BEGIN");
      const result = await body(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      failed = true;
      await client.query("ROLLBACK").catch(() => {});
      throw new StoreError(errorCode(error));
    } finally {
      client.off("error", ignore);
      client.release(failed);
    }
  }

  return {
    async loadAll() {
      return transaction(async (client) => {
        await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
        const sessions = (
          await client.query<SessionRow>(
            `SELECT id, title, state, partial_text, sdk_session_id, updated_at, author_github_id, repository, branch, worktree,
                    pending_tool_name, pending_tool_summary
               FROM sessions ORDER BY updated_at, id`,
          )
        ).rows;
        const messages = (
          await client.query<MessageRow>("SELECT session_id, role, text, notice_kind, tool_name, tool_summary, tool_status FROM messages ORDER BY session_id, seq")
        ).rows;
        const bySession = new Map<string, StoredMessage[]>();
        for (const row of messages) {
          if (!isRole(row.role)) continue;
          const message: StoredMessage = { role: row.role, text: row.text };
          if (row.notice_kind !== null) message.kind = row.notice_kind;
          if (row.tool_name !== null) message.toolName = row.tool_name;
          if (row.tool_summary !== null) message.summary = row.tool_summary;
          const status = TOOL_STATUSES.find((s) => s === row.tool_status);
          if (status !== undefined) message.status = status;
          const list = bySession.get(row.session_id) ?? [];
          list.push(message);
          bySession.set(row.session_id, list);
        }
        const records: StoredSession[] = [];
        for (const row of sessions) {
          const authorId = Number(row.author_github_id);
          if (!isState(row.state) || !isGithubId(authorId)) {
            log(`session row skipped: ${row.id} (wrong shape)`);
            continue;
          }
          const record: StoredSession = {
            version: SESSION_FORMAT_VERSION,
            id: row.id,
            title: row.title,
            state: row.state,
            messages: bySession.get(row.id) ?? [],
            partial: row.partial_text,
            lastActivity: row.updated_at.toISOString(),
            sdkSessionId: row.sdk_session_id,
            authorId,
          };
          if (row.repository !== null) record.repository = row.repository;
          if (row.branch !== null) record.branch = row.branch;
          if (row.worktree !== null) record.worktree = row.worktree;
          if (row.pending_tool_name !== null) record.pendingTool = { toolName: row.pending_tool_name, summary: row.pending_tool_summary ?? "" };
          if (sessionProblem(record) !== undefined) {
            log(`session row skipped: ${row.id} (wrong shape)`);
            continue;
          }
          records.push(record);
        }
        return records;
      });
    },

    async save(session) {
      if (!SESSION_ID.test(session.id)) throw new TypeError("not a session ID");
      if (Number.isNaN(Date.parse(session.lastActivity))) throw new TypeError("not a time");
      if (!isGithubId(session.authorId)) throw new TypeError("not an author");
      assertSession(session);
      await transaction(async (client) => {
        await client.query(
          `INSERT INTO sessions (id, title, state, partial_text, sdk_session_id, created_at, updated_at, author_github_id,
                                 repository, branch, worktree, pending_tool_name, pending_tool_summary)
           VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, state = EXCLUDED.state, partial_text = EXCLUDED.partial_text,
             sdk_session_id = EXCLUDED.sdk_session_id, updated_at = EXCLUDED.updated_at, author_github_id = EXCLUDED.author_github_id,
             repository = EXCLUDED.repository, branch = EXCLUDED.branch, worktree = EXCLUDED.worktree,
             pending_tool_name = EXCLUDED.pending_tool_name, pending_tool_summary = EXCLUDED.pending_tool_summary`,
          [
            session.id,
            session.title,
            session.state,
            session.partial,
            session.sdkSessionId,
            session.lastActivity,
            session.authorId,
            session.repository ?? null,
            session.branch ?? null,
            session.worktree ?? null,
            session.pendingTool?.toolName ?? null,
            session.pendingTool?.summary ?? null,
          ],
        );
        // Sessions only appends messages, so only those past the saved ones are new.
        const saved = (await client.query<{ n: number }>("SELECT count(*)::int AS n FROM messages WHERE session_id = $1", [session.id])).rows[0]?.n ?? 0;
        const added = session.messages.slice(saved);
        if (added.length === 0) return;
        await client.query(
          `INSERT INTO messages (session_id, seq, role, text, notice_kind, tool_name, tool_summary, tool_status)
           SELECT $1, $2::int + m.ord - 1, m.role, m.text, m.kind, m.tool_name, m.tool_summary, m.tool_status
             FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[])
                  WITH ORDINALITY AS m(role, text, kind, tool_name, tool_summary, tool_status, ord)`,
          [
            session.id,
            saved,
            added.map((m) => m.role),
            added.map((m) => m.text),
            added.map((m) => (m.role === "notice" ? (m.kind ?? null) : null)),
            added.map((m) => (m.role === "tool" ? (m.toolName ?? null) : null)),
            added.map((m) => (m.role === "tool" ? (m.summary ?? null) : null)),
            added.map((m) => (m.role === "tool" ? (m.status ?? null) : null)),
          ],
        );
      });
    },

    async loadUsers() {
      return transaction(async (client) => {
        const rows = (
          await client.query<{ github_id: string; login: string; avatar_url: string; sealed_token: string; updated_at: Date }>(
            "SELECT github_id, login, avatar_url, sealed_token, updated_at FROM users ORDER BY github_id",
          )
        ).rows;
        const users: StoredUser[] = [];
        for (const row of rows) {
          const githubId = Number(row.github_id);
          if (!isGithubId(githubId)) continue;
          users.push({ githubId, login: row.login, avatarUrl: row.avatar_url, sealedToken: row.sealed_token, updatedAt: row.updated_at.toISOString() });
        }
        return users;
      });
    },

    async saveUser(user) {
      assertUser(user);
      await transaction(async (client) => {
        await client.query(
          `INSERT INTO users (github_id, login, avatar_url, sealed_token, updated_at) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (github_id) DO UPDATE SET login = EXCLUDED.login, avatar_url = EXCLUDED.avatar_url,
             sealed_token = EXCLUDED.sealed_token, updated_at = EXCLUDED.updated_at`,
          [user.githubId, user.login, user.avatarUrl, user.sealedToken, user.updatedAt],
        );
      });
    },

    async loadBrowserSessions() {
      return transaction(async (client) => {
        const rows = (
          await client.query<{ hash: string; github_id: string; expires_at: Date }>(
            "SELECT hash, github_id, expires_at FROM browser_sessions WHERE expires_at > $1 ORDER BY expires_at, hash",
            [new Date()],
          )
        ).rows;
        return rows.map((row) => ({ hash: row.hash, githubId: Number(row.github_id), expiresAt: row.expires_at.getTime() })).filter((e) => isGithubId(e.githubId));
      });
    },

    async addBrowserSession(entry) {
      assertBrowserSession(entry);
      await transaction(async (client) => {
        await client.query("DELETE FROM browser_sessions WHERE expires_at <= $1", [new Date()]);
        await client.query(
          `INSERT INTO browser_sessions (hash, github_id, expires_at) VALUES ($1, $2, $3)
           ON CONFLICT (hash) DO UPDATE SET github_id = EXCLUDED.github_id, expires_at = EXCLUDED.expires_at`,
          [entry.hash, entry.githubId, new Date(entry.expiresAt)],
        );
      });
    },

    async deleteBrowserSession(hash) {
      if (typeof hash !== "string") throw new TypeError("not a browser-session hash");
      await transaction(async (client) => {
        await client.query("DELETE FROM browser_sessions WHERE hash = $1", [hash]);
      });
    },

    async importSessions(sessions) {
      for (const session of sessions) {
        if (!SESSION_ID.test(session.id)) throw new TypeError("not a session ID");
        if (Number.isNaN(Date.parse(session.lastActivity))) throw new TypeError("not a time");
        if (!isGithubId(session.authorId)) throw new TypeError("not an author");
        // C-09 imports v0.2's chat-only sessions; anything newer stays in its file.
        if (session.repository !== undefined || session.messages.some((m) => m.role === "tool")) throw new StoreError("ENOTCHAT");
      }
      return transaction(async (client) => {
        await client.query("SELECT pg_advisory_xact_lock($1)", [IMPORT_LOCK]);
        if ((await client.query("SELECT 1 FROM sessions LIMIT 1")).rowCount !== 0) return undefined;
        const counts: ImportCounts = { sessions: 0, messages: 0 };
        for (const session of sessions) {
          const inserted = await client.query(
            `INSERT INTO sessions (id, title, state, partial_text, sdk_session_id, created_at, updated_at, author_github_id)
             VALUES ($1, $2, $3, $4, $5, $6, $6, $7) ON CONFLICT (id) DO NOTHING`,
            [session.id, session.title, session.state, session.partial, session.sdkSessionId, session.lastActivity, session.authorId],
          );
          if (inserted.rowCount !== 1) continue;
          counts.sessions += 1;
          if (session.messages.length === 0) continue;
          const messages = await client.query(
            `INSERT INTO messages (session_id, seq, role, text, notice_kind, created_at)
             SELECT $1, m.ord - 1, m.role, m.text, m.kind, $2
               FROM unnest($3::text[], $4::text[], $5::text[]) WITH ORDINALITY AS m(role, text, kind, ord)
             ON CONFLICT DO NOTHING`,
            [
              session.id,
              session.lastActivity,
              session.messages.map((m) => m.role),
              session.messages.map((m) => m.text),
              session.messages.map((m) => (m.role === "notice" ? (m.kind ?? null) : null)),
            ],
          );
          counts.messages += messages.rowCount ?? 0;
        }
        return counts;
      });
    },

    close() {
      closed ??= pool.end().catch(() => {});
      return closed;
    },
  };
}
