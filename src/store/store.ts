// C-05 Session store interface. Sessions and Identity depend only on this module (A-09); the
// file store in file-store.ts is the only code that knows session and identity files, the
// Postgres store (postgres-store.ts, C-08) the only code that knows the database.

export const SESSION_FORMAT_VERSION = 1;

/** How a tool call ended (C-05): `interrupted` when a restart cut it off. */
export type ToolStatus = "ok" | "failed" | "refused" | "interrupted";
export const TOOL_STATUSES: readonly ToolStatus[] = ["ok", "failed", "refused", "interrupted"];
/** A tool entry's text is its output cut to 4 KB (UTF-8 bytes). */
export const TOOL_TEXT_BYTES = 4096;

export interface StoredMessage {
  role: "user" | "assistant" | "notice" | "tool";
  text: string;
  /** For notices: `restart`, `resume` or the failure category (C-03). Absent when unknown. */
  kind?: string;
  /** For tool entries only: the tool's name, a short summary of its arguments and how it ended. */
  toolName?: string;
  summary?: string;
  status?: ToolStatus;
}

/** A tool call in progress while the session was saved; a restart turns it into an `interrupted` entry (C-03). */
export interface PendingTool {
  toolName: string;
  summary: string;
}

/** One saved session. Holds no credentials (A-05). */
export interface StoredSession {
  version: typeof SESSION_FORMAT_VERSION;
  id: string;
  title: string;
  /** A session saved as running was cut off; Sessions loads it as failed. */
  state: "idle" | "running" | "failed";
  messages: StoredMessage[];
  /** The reply so far while running; null otherwise. */
  partial: string | null;
  /** ISO 8601 time of the last activity. */
  lastActivity: string;
  /** The SDK session to resume, once a conversation has opened. */
  sdkSessionId: string | null;
  /** The numeric GitHub ID of the session's author (C-03). */
  authorId: number;
  /** Repository sessions only (absent: chat-only): `owner/name` and its branch, always together (A-25). */
  repository?: string;
  branch?: string;
  /** The prepared working copy, once the first clone finished (C-12). */
  worktree?: string;
  /** Only while running: the tool call in progress (C-03). */
  pendingTool?: PendingTool;
}

/** The parts of a session that must agree (C-05, C-08); both stores refuse to save and skip loading anything else. */
export function sessionProblem(session: StoredSession): string | undefined {
  const { repository, branch, worktree, pendingTool } = session;
  if ((repository === undefined) !== (branch === undefined)) return "repository and branch go together";
  if (repository !== undefined && (typeof repository !== "string" || repository === "" || typeof branch !== "string" || branch === "")) {
    return "repository and branch are text";
  }
  if (worktree !== undefined && (typeof worktree !== "string" || worktree === "" || repository === undefined)) return "a worktree needs a repository";
  if (pendingTool !== undefined) {
    if (session.state !== "running" || repository === undefined) return "a pending tool needs a running repository session";
    if (typeof pendingTool.toolName !== "string" || pendingTool.toolName === "" || typeof pendingTool.summary !== "string") return "a pending tool has a name and summary";
  }
  for (const message of session.messages) {
    const problem = messageProblem(message);
    if (problem) return problem;
  }
  return undefined;
}

function messageProblem(message: StoredMessage): string | undefined {
  const { role, kind, toolName, summary, status } = message;
  if (kind !== undefined && (typeof kind !== "string" || role !== "notice")) return "only notices have a kind";
  if (role !== "tool") return toolName === undefined && summary === undefined && status === undefined ? undefined : "only tool entries have tool fields";
  if (blank(toolName) || typeof summary !== "string" || !TOOL_STATUSES.includes(status as ToolStatus)) return "a tool entry has a name, summary and status";
  if (Buffer.byteLength(message.text, "utf8") > TOOL_TEXT_BYTES) return "a tool entry's text is at most 4 KB";
  return undefined;
}

const blank = (value: unknown): boolean => typeof value !== "string" || value === "";

/** Throws a TypeError unless the session's parts agree (both stores check before writing). */
export function assertSession(session: StoredSession): void {
  const problem = sessionProblem(session);
  if (problem) throw new TypeError(`not a consistent session: ${problem}`);
}

/** Tool output cut to TOOL_TEXT_BYTES of UTF-8 without splitting a character. */
export function cutToolText(text: string): string {
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    bytes += Buffer.byteLength(char, "utf8");
    if (bytes > TOOL_TEXT_BYTES) break;
    end += char.length;
  }
  return text.slice(0, end);
}

export interface SessionStore {
  /** Every readable saved session. Unusable entries are skipped with one log line; rejects only if the store cannot be read at all. */
  loadAll(): Promise<StoredSession[]>;
  /** Replaces the saved copy of this session as a whole. Rejects with the storage error; nothing is retried here. */
  save(session: StoredSession): Promise<void>;
}

/** One admitted GitHub account. `sealedToken` is ciphertext only (A-22); Identity seals and opens it. */
export interface StoredUser {
  /** The numeric GitHub ID: a positive safe integer. */
  githubId: number;
  login: string;
  avatarUrl: string;
  sealedToken: string;
  /** ISO 8601 time of the last sign-in. */
  updatedAt: string;
}

/** One browser session: the SHA-256 hex hash of the cookie value, its account and its expiry (ms since the epoch). */
export interface BrowserSessionEntry {
  hash: string;
  githubId: number;
  expiresAt: number;
}

/** C-05 user and browser-session operations, implemented by both stores. Errors carry a code only. */
export interface IdentityStore {
  loadUsers(): Promise<StoredUser[]>;
  /** Adds the user or replaces the saved copy with the same GitHub ID. */
  saveUser(user: StoredUser): Promise<void>;
  /** The unexpired browser sessions. */
  loadBrowserSessions(): Promise<BrowserSessionEntry[]>;
  /** Adds one browser session (its user is saved first) and drops the expired ones. */
  addBrowserSession(entry: BrowserSessionEntry): Promise<void>;
  /** Removes one browser session; removing a missing one is not an error. */
  deleteBrowserSession(hash: string): Promise<void>;
}

/** What Main opens from ARCHON_STORE and hands to Sessions and Identity: either store, closed at shutdown. */
export interface AppStore extends SessionStore, IdentityStore {
  /** Releases the store's resources (the database connections). Safe to call twice. */
  close(): Promise<void>;
}

/** A storage failure that carries only a code (a SQLSTATE or a Node error code), never SQL or content (A-05). */
export class StoreError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`storage error ${code}`);
    this.name = "StoreError";
    this.code = code;
  }
}

/** A numeric GitHub ID: a positive safe integer (A-19 compares these, never logins). */
export function isGithubId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** A browser-session hash: SHA-256 as lowercase hex. */
export const SESSION_HASH = /^[0-9a-f]{64}$/;

/** Throws a TypeError unless `user` is a well-formed user record (both stores check before writing). */
export function assertUser(user: StoredUser): void {
  if (
    !isGithubId(user.githubId) ||
    typeof user.login !== "string" ||
    typeof user.avatarUrl !== "string" ||
    typeof user.sealedToken !== "string" ||
    Number.isNaN(Date.parse(user.updatedAt))
  ) {
    throw new TypeError("not a user record");
  }
}

/** Throws a TypeError unless `entry` is a well-formed browser session. */
export function assertBrowserSession(entry: BrowserSessionEntry): void {
  if (!SESSION_HASH.test(entry.hash) || !isGithubId(entry.githubId) || !Number.isFinite(entry.expiresAt)) {
    throw new TypeError("not a browser session");
  }
}
