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
import {
  BLOCKED_REASONS,
  DUPLICATE_REQUEST,
  MESSAGE_ROLES,
  RUNS_CHANGED,
  RUN_STATES,
  SESSION_FORMAT_VERSION,
  StoreError,
  TOOL_STATUSES,
  assertBrowserSession,
  assertFence,
  assertSession,
  assertUser,
  isFenced,
  isGithubId,
  savedRunsProblem,
  sessionProblem,
} from "./store.ts";
import type { AppStore, BlockedReason, MessageRole, RunState, SaveResult, SavedRun, StoredMessage, StoredRun, StoredSession, StoredUser } from "./store.ts";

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
const isRole = (value: unknown): value is MessageRole => MESSAGE_ROLES.includes(value as MessageRole);
const isRunState = (value: unknown): value is RunState => RUN_STATES.includes(value as RunState);
const isBlockedReason = (value: unknown): value is BlockedReason => BLOCKED_REASONS.includes(value as BlockedReason);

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
  event_seq: number;
}

interface MessageRow {
  session_id: string;
  role: string;
  text: string;
  notice_kind: string | null;
  tool_name: string | null;
  tool_summary: string | null;
  tool_status: string | null;
  run_id: string | null;
}

const RUN_COLUMNS = `id, session_id, seq, author_github_id, repository, request_id, content_hash, prompt, state, outcome, blocked_reason,
  epoch, recoveries, question, created_at, started_at, ended_at`;

interface RunRow {
  id: string;
  session_id: string;
  seq: number;
  /** bigint arrives as a string. */
  author_github_id: string;
  repository: string | null;
  request_id: string;
  content_hash: string;
  prompt: string;
  state: string;
  outcome: string | null;
  blocked_reason: string | null;
  epoch: number;
  recoveries: number;
  question: string | null;
  created_at: Date;
  started_at: Date | null;
  ended_at: Date | null;
}

/** The run a row holds; undefined when its state or reason is not one C-05 knows (sessionProblem checks the rest). */
function runOf(row: RunRow): StoredRun | undefined {
  if (!isRunState(row.state) || (row.blocked_reason !== null && !isBlockedReason(row.blocked_reason))) return undefined;
  const run: StoredRun = {
    id: row.id,
    seq: row.seq,
    authorId: Number(row.author_github_id),
    requestId: row.request_id,
    contentHash: row.content_hash,
    prompt: row.prompt,
    state: row.state,
    epoch: row.epoch,
    recoveries: row.recoveries,
    createdAt: row.created_at.toISOString(),
  };
  if (row.repository !== null) run.repository = row.repository;
  if (row.outcome !== null) run.outcome = row.outcome;
  if (row.blocked_reason !== null) run.blockedReason = row.blocked_reason;
  if (row.question !== null) run.question = row.question;
  if (row.started_at !== null) run.startedAt = row.started_at.toISOString();
  if (row.ended_at !== null) run.endedAt = row.ended_at.toISOString();
  return run;
}

/** A unique violation on a run: the author's request ID is another run's (EREQUEST), else the runs would be rebound (ERUNS). */
function runConflict(error: unknown): unknown {
  if (typeof error !== "object" || error === null || Reflect.get(error, "code") !== "23505") return error;
  return new StoreError(Reflect.get(error, "constraint") === "runs_author_request" ? DUPLICATE_REQUEST : RUNS_CHANGED);
}

/** What a save compares against: a saved run's binding and epoch. */
function savedRun(row: RunRow): SavedRun {
  return {
    id: row.id,
    epoch: row.epoch,
    seq: row.seq,
    authorId: Number(row.author_github_id),
    repository: row.repository ?? undefined,
    requestId: row.request_id,
    contentHash: row.content_hash,
    prompt: row.prompt,
    createdAt: row.created_at.toISOString(),
  };
}

/**
 * Inserts the session's new runs and updates the others' changing fields; a run saved in
 * another session or with a newer epoch is left alone, and the save refused (ERUNS).
 */
async function saveRuns(client: PoolClient, session: StoredSession): Promise<void> {
  const runs = session.runs;
  const column = (key: keyof StoredRun) => runs.map((run) => run[key] ?? null);
  let result;
  try {
    result = await client.query(
      `INSERT INTO runs (${RUN_COLUMNS})
       SELECT r.id, $1, r.seq, r.author_github_id, r.repository, r.request_id, r.content_hash, r.prompt, r.state, r.outcome, r.blocked_reason,
              r.epoch, r.recoveries, r.question, r.created_at, r.started_at, r.ended_at
         FROM unnest($2::uuid[], $3::int[], $4::bigint[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[],
                     $11::text[], $12::int[], $13::int[], $14::text[], $15::timestamptz[], $16::timestamptz[], $17::timestamptz[])
           AS r(id, seq, author_github_id, repository, request_id, content_hash, prompt, state, outcome, blocked_reason,
                epoch, recoveries, question, created_at, started_at, ended_at)
       ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, outcome = EXCLUDED.outcome, blocked_reason = EXCLUDED.blocked_reason,
         epoch = EXCLUDED.epoch, recoveries = EXCLUDED.recoveries, question = EXCLUDED.question,
         started_at = EXCLUDED.started_at, ended_at = EXCLUDED.ended_at
         WHERE runs.session_id = EXCLUDED.session_id AND runs.epoch <= EXCLUDED.epoch`,
      [
        session.id,
        column("id"),
        column("seq"),
        column("authorId"),
        column("repository"),
        column("requestId"),
        column("contentHash"),
        column("prompt"),
        column("state"),
        column("outcome"),
        column("blockedReason"),
        column("epoch"),
        column("recoveries"),
        column("question"),
        column("createdAt"),
        column("startedAt"),
        column("endedAt"),
      ],
    );
  } catch (error) {
    throw runConflict(error);
  }
  if (result.rowCount !== runs.length) throw new StoreError(RUNS_CHANGED);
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
                    pending_tool_name, pending_tool_summary, event_seq
               FROM sessions ORDER BY updated_at, id`,
          )
        ).rows;
        const messages = (
          await client.query<MessageRow>(
            "SELECT session_id, role, text, notice_kind, tool_name, tool_summary, tool_status, run_id FROM messages ORDER BY session_id, seq",
          )
        ).rows;
        const runRows = (await client.query<RunRow>(`SELECT ${RUN_COLUMNS} FROM runs ORDER BY session_id, seq`)).rows;
        const runsBySession = new Map<string, Array<StoredRun | undefined>>();
        for (const row of runRows) {
          const list = runsBySession.get(row.session_id) ?? [];
          list.push(runOf(row));
          runsBySession.set(row.session_id, list);
        }
        const bySession = new Map<string, StoredMessage[]>();
        for (const row of messages) {
          if (!isRole(row.role)) continue;
          const message: StoredMessage = { role: row.role, text: row.text };
          if (row.notice_kind !== null) message.kind = row.notice_kind;
          if (row.tool_name !== null) message.toolName = row.tool_name;
          if (row.tool_summary !== null) message.summary = row.tool_summary;
          const status = TOOL_STATUSES.find((s) => s === row.tool_status);
          if (status !== undefined) message.status = status;
          if (row.run_id !== null) message.runId = row.run_id;
          const list = bySession.get(row.session_id) ?? [];
          list.push(message);
          bySession.set(row.session_id, list);
        }
        const records: StoredSession[] = [];
        for (const row of sessions) {
          const authorId = Number(row.author_github_id);
          const runs = runsBySession.get(row.id) ?? [];
          if (!isState(row.state) || !isGithubId(authorId) || runs.includes(undefined)) {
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
            runs: runs.filter((run) => run !== undefined),
            eventSeq: row.event_seq,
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

    async save(session, fence) {
      if (!SESSION_ID.test(session.id)) throw new TypeError("not a session ID");
      if (Number.isNaN(Date.parse(session.lastActivity))) throw new TypeError("not a time");
      if (!isGithubId(session.authorId)) throw new TypeError("not an author");
      assertSession(session);
      assertFence(session, fence);
      const values = [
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
        session.eventSeq,
      ];
      return transaction(async (client): Promise<SaveResult> => {
        // A new session is inserted whole, and its row lock holds off any other save of it. An
        // existing one is locked, then its runs (and any of this record's runs saved elsewhere),
        // before anything is written: a newer saved epoch means a newer execution, so nothing
        // is written at all (C-08, A-31).
        const inserted = await client.query(
          `INSERT INTO sessions (id, title, state, partial_text, sdk_session_id, created_at, updated_at, author_github_id,
                                 repository, branch, worktree, pending_tool_name, pending_tool_summary, event_seq)
           VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, $9, $10, $11, $12, $13)
           ON CONFLICT (id) DO NOTHING`,
          values,
        );
        let takeover = false;
        if (inserted.rowCount !== 1) {
          await client.query("SELECT 1 FROM sessions WHERE id = $1 FOR UPDATE", [session.id]);
          const saved = (
            await client.query<RunRow>(`SELECT ${RUN_COLUMNS} FROM runs WHERE session_id = $1 OR id = ANY($2::uuid[]) ORDER BY id FOR UPDATE`, [
              session.id,
              session.runs.map((run) => run.id),
            ])
          ).rows;
          const own = saved.filter((row) => row.session_id === session.id).map(savedRun);
          if (isFenced(own, session, fence)) return "fenced";
          if (own.length !== saved.length || savedRunsProblem(own, session)) throw new StoreError(RUNS_CHANGED);
          const epochs = new Map(session.runs.map((run) => [run.id, run.epoch]));
          takeover = own.some((run) => (epochs.get(run.id) ?? 0) > run.epoch);
          await client.query(
            `UPDATE sessions SET title = $2, state = $3, partial_text = $4, sdk_session_id = $5, updated_at = $6, author_github_id = $7,
               repository = $8, branch = $9, worktree = $10, pending_tool_name = $11, pending_tool_summary = $12, event_seq = $13
             WHERE id = $1`,
            values,
          );
        }
        if (session.runs.length > 0) await saveRuns(client, session);
        // A save that raises a saved run's epoch is a new execution taking over: its record
        // replaces the history whole, dropping anything the older one appended after this record
        // was loaded (A-10). Otherwise Sessions only appends, so only messages past the saved ones are new.
        if (takeover) await client.query("DELETE FROM messages WHERE session_id = $1", [session.id]);
        const count = (await client.query<{ n: number }>("SELECT count(*)::int AS n FROM messages WHERE session_id = $1", [session.id])).rows[0]?.n ?? 0;
        const added = session.messages.slice(count);
        if (added.length === 0) return "saved";
        await client.query(
          `INSERT INTO messages (session_id, seq, role, text, notice_kind, tool_name, tool_summary, tool_status, run_id)
           SELECT $1, $2::int + m.ord - 1, m.role, m.text, m.kind, m.tool_name, m.tool_summary, m.tool_status, m.run_id
             FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::uuid[])
                  WITH ORDINALITY AS m(role, text, kind, tool_name, tool_summary, tool_status, run_id, ord)`,
          [
            session.id,
            count,
            added.map((m) => m.role),
            added.map((m) => m.text),
            added.map((m) => (m.role === "notice" ? (m.kind ?? null) : null)),
            added.map((m) => (m.role === "tool" ? (m.toolName ?? null) : null)),
            added.map((m) => (m.role === "tool" ? (m.summary ?? null) : null)),
            added.map((m) => (m.role === "tool" ? (m.status ?? null) : null)),
            added.map((m) => m.runId ?? null),
          ],
        );
        return "saved";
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
        if (session.repository !== undefined || session.runs.length > 0 || session.messages.some((m) => m.role !== "user" && m.role !== "assistant" && m.role !== "notice")) {
          throw new StoreError("ENOTCHAT");
        }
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
