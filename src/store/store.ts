// C-05 Session store interface. Sessions and Identity depend only on this module (A-09); the
// file store in file-store.ts is the only code that knows session and identity files, the
// Postgres store (postgres-store.ts, C-08) the only code that knows the database.

/** Session records are written in format 2 (with runs); format 1 files (v0.5 and before) still load, without runs. */
export const SESSION_FORMAT_VERSION = 2;
export const LEGACY_SESSION_FORMAT_VERSION = 1;

/** How a tool call ended (C-05): `interrupted` when a restart cut it off. */
export type ToolStatus = "ok" | "failed" | "refused" | "interrupted";
export const TOOL_STATUSES: readonly ToolStatus[] = ["ok", "failed", "refused", "interrupted"];
/** A tool entry's text is its output cut to 4 KB (UTF-8 bytes). */
export const TOOL_TEXT_BYTES = 4096;

export type MessageRole = "user" | "assistant" | "notice" | "tool" | "question" | "answer";
export const MESSAGE_ROLES: readonly MessageRole[] = ["user", "assistant", "notice", "tool", "question", "answer"];

export interface StoredMessage {
  role: MessageRole;
  text: string;
  /** For notices: `restart`, `resume` or the failure category (C-03). Absent when unknown. */
  kind?: string;
  /** For tool entries only: the tool's name, a short summary of its arguments and how it ended. */
  toolName?: string;
  summary?: string;
  status?: ToolStatus;
  /** The run this entry belongs to (C-05); absent for history from before runs. Questions and answers always have one. */
  runId?: string;
}

/** C-05 run states: queued, running, waiting (for the author's answer), stopped, blocked and finished. */
export type RunState = "queued" | "running" | "waiting" | "stopped" | "blocked" | "finished";
export const RUN_STATES: readonly RunState[] = ["queued", "running", "waiting", "stopped", "blocked", "finished"];
/** Why a run is blocked (C-03). */
export type BlockedReason = "context-lost" | "no-progress";
export const BLOCKED_REASONS: readonly BlockedReason[] = ["context-lost", "no-progress"];

/** One accepted prompt (C-05), bound for life to its author, session and the session's repository (A-25, A-30). */
export interface StoredRun {
  /** A lowercase UUID, unique across sessions. */
  id: string;
  /** Submission order within the session, unique there. */
  seq: number;
  /** The numeric GitHub ID of whoever sent the prompt. */
  authorId: number;
  /** The session's repository (absent: chat-only). */
  repository?: string;
  /** The send's request ID, unique per author across sessions. */
  requestId: string;
  /** SHA-256 hex of session, repository and prompt, to tell a repeat from a reused ID. */
  contentHash: string;
  prompt: string;
  state: RunState;
  /** Finished runs only: `done` or the failure's notice kind. */
  outcome?: string;
  /** Blocked runs only. */
  blockedReason?: BlockedReason;
  /** Raised and saved before every execution acts (A-31); never negative. */
  epoch: number;
  /** Recoveries in a row without progress. */
  recoveries: number;
  /** The outstanding question; a waiting run always has one. */
  question?: string;
  /** ISO 8601 times (as `Date.prototype.toISOString` writes them). */
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
}

/** A save made on behalf of one execution: it writes nothing once the run's saved epoch is newer (C-05, A-31). */
export interface RunFence {
  runId: string;
  epoch: number;
}

/** `fenced`: nothing was written because a newer execution's epoch is already saved. */
export type SaveResult = "saved" | "fenced";

/** A run's fields that never change once saved (A-25, A-30). */
const RUN_BINDING = ["seq", "authorId", "repository", "requestId", "contentHash", "prompt", "createdAt"] as const;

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
  /**
   * The legacy turn state. With runs it is written from them (`sessionStateOf`); without, a session
   * saved as running was a v0.5 turn cut off, which Sessions loads as failed.
   */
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
  /** The session's runs in submission order (`seq`); none for format 1 files and v0.5 rows. */
  runs: StoredRun[];
  /** The sequence of the session's last committed update (C-03); 0 before any. */
  eventSeq: number;
}

/** The largest sequence, epoch or count either store keeps (PostgreSQL integer). */
export const MAX_COUNT = 2_147_483_647;
const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_COUNT;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const REQUEST_ID = /^[\x21-\x7e]{1,128}$/;
const OUTCOME = /^[a-z][a-z-]{0,39}$/;
/** An ISO 8601 time exactly as `toISOString` writes it, so both stores give it back unchanged. */
const isTime = (value: unknown): value is string => typeof value === "string" && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;

/**
 * The legacy `state` of a session with runs (C-08: `sessions.state` is written from the runs):
 * `running` while a run executes; `failed` when the newest run that left the queue finished
 * with a failure or is blocked; `idle` otherwise. Sessions without runs keep their own state.
 */
export function sessionStateOf(runs: readonly StoredRun[]): StoredSession["state"] {
  if (runs.some((run) => run.state === "running")) return "running";
  const last = runs.filter((run) => run.state !== "queued").at(-1);
  if (last && ((last.state === "finished" && last.outcome !== "done") || last.state === "blocked")) return "failed";
  return "idle";
}

/** The parts of a session that must agree (C-05, C-08); both stores refuse to save and skip loading anything else. */
export function sessionProblem(session: StoredSession): string | undefined {
  const { repository, branch, worktree, pendingTool, runs } = session;
  if (session.version !== SESSION_FORMAT_VERSION) return "a session record is format 2";
  if ((repository === undefined) !== (branch === undefined)) return "repository and branch go together";
  if (repository !== undefined && (typeof repository !== "string" || repository === "" || typeof branch !== "string" || branch === "")) {
    return "repository and branch are text";
  }
  if (worktree !== undefined && (typeof worktree !== "string" || worktree === "" || repository === undefined)) return "a worktree needs a repository";
  if (!isCount(session.eventSeq)) return "the event sequence is a count";
  if (!Array.isArray(runs)) return "a session has a list of runs";
  const runProblem = runsProblem(session);
  if (runProblem) return runProblem;
  if (runs.length > 0 && session.state !== sessionStateOf(runs)) return "the session state follows its runs";
  if (pendingTool !== undefined) {
    if (session.state !== "running" || repository === undefined) return "a pending tool needs a running repository session";
    if (typeof pendingTool.toolName !== "string" || pendingTool.toolName === "" || typeof pendingTool.summary !== "string") return "a pending tool has a name and summary";
  }
  const runIds = new Set(runs.map((run) => run.id));
  for (const message of session.messages) {
    const problem = messageProblem(message, runIds);
    if (problem) return problem;
  }
  return undefined;
}

function runsProblem(session: StoredSession): string | undefined {
  const ids = new Set<string>();
  const requests = new Set<string>();
  let previous = -1;
  for (const run of session.runs) {
    if (typeof run !== "object" || run === null) return "a run is a record";
    if (typeof run.id !== "string" || !UUID.test(run.id)) return "a run ID is a lowercase UUID";
    if (!isCount(run.seq) || run.seq <= previous) return "runs are in increasing sequence, each once";
    previous = run.seq;
    if (ids.has(run.id)) return "a run appears once";
    ids.add(run.id);
    if (!isGithubId(run.authorId)) return "a run has an author";
    if (run.repository !== session.repository) return "a run is bound to its session's repository";
    if (typeof run.requestId !== "string" || !REQUEST_ID.test(run.requestId)) return "a run has a request ID";
    const request = `${run.authorId}:${run.requestId}`;
    if (requests.has(request)) return "a request ID is used once per author";
    requests.add(request);
    if (typeof run.contentHash !== "string" || !SHA256_HEX.test(run.contentHash)) return "a run's content hash is SHA-256 hex";
    if (typeof run.prompt !== "string") return "a run has a prompt";
    if (!RUN_STATES.includes(run.state)) return "a run state is one of the six";
    if (!isCount(run.epoch)) return "a run's epoch is a count, never negative";
    if (!isCount(run.recoveries)) return "a run's recoveries are a count";
    if ((run.state === "finished") !== (run.outcome !== undefined)) return "only finished runs have an outcome";
    if (run.outcome !== undefined && (typeof run.outcome !== "string" || !OUTCOME.test(run.outcome))) return "an outcome is done or a notice kind";
    if ((run.state === "blocked") !== (run.blockedReason !== undefined)) return "only blocked runs have a reason";
    if (run.blockedReason !== undefined && !BLOCKED_REASONS.includes(run.blockedReason)) return "a blocked reason is context-lost or no-progress";
    if (run.question !== undefined && typeof run.question !== "string") return "a question is text";
    if (run.state === "waiting" && run.question === undefined) return "a waiting run has its question";
    if (!isTime(run.createdAt)) return "a run has its creation time";
    if ((run.startedAt !== undefined && !isTime(run.startedAt)) || (run.endedAt !== undefined && !isTime(run.endedAt))) return "run times are ISO 8601";
  }
  return undefined;
}

function messageProblem(message: StoredMessage, runIds: ReadonlySet<string>): string | undefined {
  const { role, kind, toolName, summary, status, runId } = message;
  if (!MESSAGE_ROLES.includes(role) || typeof message.text !== "string") return "a message has a known role and text";
  if (runId !== undefined && (typeof runId !== "string" || !runIds.has(runId))) return "a message's run is one of the session's runs";
  if ((role === "question" || role === "answer") && runId === undefined) return "questions and answers belong to a run";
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

/** Throws a TypeError unless `fence` names one of the session's runs and a valid epoch. */
export function assertFence(session: StoredSession, fence: RunFence | undefined): void {
  if (fence === undefined) return;
  if (typeof fence !== "object" || fence === null || !isCount(fence.epoch) || !session.runs.some((run) => run.id === fence.runId)) {
    throw new TypeError("not a fence of one of the session's runs");
  }
}

/** The saved copy of a run as far as a save must know it: its binding and its epoch. */
export type SavedRun = Pick<StoredRun, "id" | "epoch" | (typeof RUN_BINDING)[number]>;

/**
 * Why `session` may not replace the saved runs (StoreError code `ERUNS`): a saved run is missing
 * or its binding (sequence, author, repository, request, content, prompt, creation) changed.
 */
export function savedRunsProblem(saved: readonly SavedRun[], session: StoredSession): string | undefined {
  const next = new Map(session.runs.map((run) => [run.id, run]));
  for (const run of saved) {
    const kept = next.get(run.id);
    if (!kept) return "a saved run is kept";
    if (RUN_BINDING.some((key) => kept[key] !== run[key])) return "a run's binding never changes";
  }
  return undefined;
}

/**
 * True when a newer execution already saved (A-31): the fence's run, or any run in the record,
 * has a newer saved epoch. A fenced save writes nothing.
 */
export function isFenced(saved: readonly SavedRun[], session: StoredSession, fence: RunFence | undefined): boolean {
  const epochs = new Map(saved.map((run) => [run.id, run.epoch]));
  if (fence !== undefined && (epochs.get(fence.runId) ?? -1) > fence.epoch) return true;
  return session.runs.some((run) => (epochs.get(run.id) ?? -1) > run.epoch);
}

/** Storage codes for refused saves: a request ID another session's run already uses, or runs that would be lost or rebound. */
export const DUPLICATE_REQUEST = "EREQUEST";
export const RUNS_CHANGED = "ERUNS";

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
  /**
   * Replaces the saved copy of this session as a whole, or writes nothing and returns `fenced`
   * when a newer execution's epoch is saved: the fence's run's, or any run's in the record (A-31).
   * Rejects with the storage error (`EREQUEST`, `ERUNS` or the store's code); nothing is retried here.
   */
  save(session: StoredSession, fence?: RunFence): Promise<SaveResult>;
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
