// C-05 file store: one JSON file per session, <folder>/<id>.json, and the users and browser
// sessions in <dataDir>/identity.json, each written (0600) to a temporary file in the same folder
// and renamed over the old one, so a crash leaves the old or the new file, never a mix (A-10).
// The only code that reads or writes these files (A-09); v0.2's access-tokens.json is ignored.
// Session files are format 2 (runs and an event sequence); format 1 files load without runs and
// become format 2 on their next save. A save of an older run epoch writes nothing (A-31).
// Failures reject with a StoreError carrying only the Node code (A-05).
import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, rm } from "node:fs/promises";
import { resolve as resolvePath, basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  DUPLICATE_REQUEST,
  LEGACY_SESSION_FORMAT_VERSION,
  MESSAGE_ROLES,
  RUNS_CHANGED,
  SESSION_FORMAT_VERSION,
  StoreError,
  assertBrowserSession,
  assertFence,
  assertSession,
  assertUser,
  isFenced,
  isGithubId,
  savedRunsProblem,
  sessionProblem,
} from "./store.ts";
import type { AppStore, BrowserSessionEntry, MessageRole, StoredMessage, StoredRun, StoredSession, StoredUser } from "./store.ts";

/** The identity file's name, next to the sessions folder in the data folder. */
export const IDENTITY_FILE = "identity.json";
const IDENTITY_FORMAT_VERSION = 1;

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SESSION_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/;
/** Windows can refuse a rename for a moment while another handle (a reader, a scanner) has the file open. */
const RENAME_RETRIES = 10;
const RETRYABLE_RENAME = new Set(["EPERM", "EACCES", "EBUSY"]);

export interface FileStoreOptions {
  /** The owner's GitHub ID: the author of session files saved before authors existed. */
  ownerId: number;
  /** Receives one line per skipped file: its name and reason only. */
  log?: (line: string) => void;
  /** The identity file. Default: identity.json next to the sessions folder. */
  identityFile?: string;
  /** Clock in milliseconds for browser-session expiry (tests move it). Default Date.now. */
  now?: () => number;
}

function codeOf(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

/** The error as a StoreError with only its Node code. */
function storeError(error: unknown): StoreError {
  if (error instanceof StoreError) return error;
  const code = codeOf(error);
  return new StoreError(typeof code === "string" && /^[A-Z0-9_]{1,32}$/.test(code) ? code : "EIO");
}

const isState = (value: unknown): value is StoredSession["state"] => value === "idle" || value === "running" || value === "failed";
const isRole = (value: unknown): value is MessageRole => MESSAGE_ROLES.includes(value as MessageRole);
const isRecord = (value: unknown): value is object => typeof value === "object" && value !== null && !Array.isArray(value);

/** Copies the optional fields that are present, so absent ones stay absent (no `undefined` keys). */
function present<T extends object>(target: T, source: object, keys: readonly string[]): T {
  for (const key of keys) {
    const value: unknown = Reflect.get(source, key);
    if (value !== undefined) Reflect.set(target, key, value);
  }
  return target;
}

function parseMessages(value: unknown, legacy: boolean): StoredMessage[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const messages: StoredMessage[] = [];
  for (const item of value) {
    if (!isRecord(item)) return undefined;
    const role: unknown = Reflect.get(item, "role");
    const text: unknown = Reflect.get(item, "text");
    if (!isRole(role) || typeof text !== "string") return undefined;
    // Format 1 predates runs: no run IDs, questions or answers.
    if (legacy && (role === "question" || role === "answer" || Reflect.get(item, "runId") !== undefined)) return undefined;
    // Shapes are checked by sessionProblem once the whole record is read.
    messages.push(present<StoredMessage>({ role, text }, item, ["kind", "toolName", "summary", "status", "runId"]));
  }
  return messages;
}

const RUN_FIELDS = ["id", "seq", "authorId", "requestId", "contentHash", "prompt", "state", "epoch", "recoveries", "createdAt"] as const;
const RUN_OPTIONAL = ["repository", "outcome", "blockedReason", "question", "startedAt", "endedAt"] as const;

/** The runs of a format 2 record, with only C-05's fields; sessionProblem checks them. */
function parseRuns(value: unknown): StoredRun[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const runs: StoredRun[] = [];
  for (const item of value) {
    if (!isRecord(item)) return undefined;
    const run = Object.fromEntries(RUN_FIELDS.map((key) => [key, Reflect.get(item, key)])) as unknown as StoredRun;
    runs.push(present(run, item, RUN_OPTIONAL));
  }
  return runs;
}

/**
 * The record if `value` is a session named `id` (authorless: the owner's); undefined otherwise.
 * Format 2 has runs and an event sequence; a format 1 file loads as format 2 without runs.
 */
function parseSession(value: unknown, id: string, ownerId: number): StoredSession | undefined {
  if (!isRecord(value)) return undefined;
  const get = (key: string): unknown => Reflect.get(value, key);
  const version = get("version");
  const title = get("title");
  const state = get("state");
  const partial = get("partial");
  const lastActivity = get("lastActivity");
  const sdkSessionId = get("sdkSessionId");
  const legacy = version === LEGACY_SESSION_FORMAT_VERSION;
  // Only format 1 files can predate authors; a format 2 file without one is damaged.
  const authorId = legacy ? (get("authorId") ?? ownerId) : get("authorId");
  if (!legacy && version !== SESSION_FORMAT_VERSION) return undefined;
  const messages = parseMessages(get("messages"), legacy);
  const runs = legacy ? (get("runs") === undefined ? [] : undefined) : parseRuns(get("runs"));
  const eventSeq = legacy ? (get("eventSeq") === undefined ? 0 : undefined) : get("eventSeq");
  if (get("id") !== id || typeof title !== "string" || !isState(state)) return undefined;
  if (partial !== null && typeof partial !== "string") return undefined;
  if (typeof lastActivity !== "string" || Number.isNaN(Date.parse(lastActivity))) return undefined;
  if (sdkSessionId !== null && typeof sdkSessionId !== "string") return undefined;
  if (!messages || !runs || typeof eventSeq !== "number" || !isGithubId(authorId)) return undefined;
  const session = present<StoredSession>(
    { version: SESSION_FORMAT_VERSION, id, title, state, messages, partial, lastActivity, sdkSessionId, authorId, runs, eventSeq },
    value,
    ["repository", "branch", "worktree"],
  );
  const pending = get("pendingTool");
  if (pending !== undefined) {
    if (!isRecord(pending)) return undefined;
    session.pendingTool = { toolName: Reflect.get(pending, "toolName"), summary: Reflect.get(pending, "summary") };
  }
  return sessionProblem(session) === undefined ? session : undefined;
}

/**
 * Saves to one folder go one at a time across every store over it in this process, so a fence
 * check and its write are never interleaved with another save (A-31). Another process writing the
 * same folder is not excluded: that is the Postgres store's job (C-08).
 */
interface FolderSaves {
  queue: Promise<unknown>;
  /** Built on the first save: `run:<id>` and `request:<authorId>:<requestId>` to the session that holds them. */
  index?: Map<string, string>;
}
const folderSaves = new Map<string, FolderSaves>();

const runKey = (run: StoredRun): string => `run:${run.id}`;
const requestKey = (run: StoredRun): string => `request:${run.authorId}:${run.requestId}`;

/** The identity file's contents (C-05): users and browser sessions; anything malformed is dropped entry by entry. */
interface IdentityFile {
  users: StoredUser[];
  browserSessions: BrowserSessionEntry[];
}

/** `{ version: 1, users, browserSessions }`, or undefined when the file is not that shape at all. */
function parseIdentity(text: string): IdentityFile | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Reflect.get(value, "version") !== IDENTITY_FORMAT_VERSION) return undefined;
  const users: unknown = Reflect.get(value, "users");
  const browserSessions: unknown = Reflect.get(value, "browserSessions");
  if (!Array.isArray(users) || !Array.isArray(browserSessions)) return undefined;
  const parsed: IdentityFile = { users: [], browserSessions: [] };
  for (const item of users) {
    if (typeof item !== "object" || item === null) continue;
    const user: StoredUser = {
      githubId: Reflect.get(item, "githubId"),
      login: Reflect.get(item, "login"),
      avatarUrl: Reflect.get(item, "avatarUrl"),
      sealedToken: Reflect.get(item, "sealedToken"),
      updatedAt: Reflect.get(item, "updatedAt"),
    };
    if (valid(() => assertUser(user))) parsed.users.push(user);
  }
  for (const item of browserSessions) {
    if (typeof item !== "object" || item === null) continue;
    const entry: BrowserSessionEntry = { hash: Reflect.get(item, "hash"), githubId: Reflect.get(item, "githubId"), expiresAt: Reflect.get(item, "expiresAt") };
    if (valid(() => assertBrowserSession(entry))) parsed.browserSessions.push(entry);
  }
  return parsed;
}

function valid(check: () => void): boolean {
  try {
    check();
    return true;
  } catch {
    return false;
  }
}

async function replace(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (error) {
      const code = codeOf(error);
      if (attempt >= RENAME_RETRIES || typeof code !== "string" || !RETRYABLE_RENAME.has(code)) throw error;
      await sleep(10 * attempt);
    }
  }
}

/** Writes `text` to a new owner-only temporary file in `folder`, then renames it over `target`. */
async function writeAtomically(folder: string, target: string, prefix: string, text: string): Promise<void> {
  const temp = join(folder, `.${prefix}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    const handle = await open(temp, "wx", 0o600);
    try {
      await handle.writeFile(text, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await replace(temp, target);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * The store over `folder` (Main passes `<dataDir>/sessions`), created on first save, and the
 * identity file beside it. `close()` has nothing to release.
 */
export function createFileStore(folder: string, options: FileStoreOptions): AppStore {
  if (!isGithubId(options.ownerId)) throw new TypeError("ownerId must be a GitHub ID");
  const ownerId = options.ownerId;
  const log = options.log ?? ((line: string) => console.error(line));
  const identityFile = options.identityFile ?? join(dirname(folder), IDENTITY_FILE);
  const now = options.now ?? Date.now;
  /** Identity changes rewrite the file one at a time. */
  let identityWrites: Promise<unknown> = Promise.resolve();
  /** Logged once per store, so a damaged file does not flood the log. */
  let damageLogged = false;

  /**
   * Missing means empty. A damaged or unreadable file is logged once and reads as empty, and
   * writes refuse with EBADIDENTITY rather than replace it (A-10: never deleted); sign-ins then
   * last until restart.
   */
  async function readIdentity(): Promise<IdentityFile & { damaged: boolean }> {
    let text: string;
    try {
      text = await readFile(identityFile, "utf8");
    } catch (error) {
      if (codeOf(error) === "ENOENT") return { users: [], browserSessions: [], damaged: false };
      return damaged(storeError(error).code);
    }
    const parsed = parseIdentity(text);
    return parsed ? { ...parsed, damaged: false } : damaged("wrong shape");
  }

  function damaged(reason: string): IdentityFile & { damaged: true } {
    if (!damageLogged) log(`identity file skipped: ${basename(identityFile)} (${reason}); sign-ins are not saved until it is fixed or removed`);
    damageLogged = true;
    return { users: [], browserSessions: [], damaged: true };
  }

  /** Applies `change` to the current contents and replaces the file, one change at a time. */
  async function updateIdentity(change: (file: IdentityFile) => IdentityFile): Promise<void> {
    const write = identityWrites.then(async () => {
      const current = await readIdentity();
      if (current.damaged) throw new StoreError("EBADIDENTITY");
      const next = change(current);
      const body = JSON.stringify({ version: IDENTITY_FORMAT_VERSION, users: next.users, browserSessions: next.browserSessions });
      await mkdir(dirname(identityFile), { recursive: true, mode: 0o700 });
      await writeAtomically(dirname(identityFile), identityFile, "identity", body);
    });
    identityWrites = write.catch(() => {});
    try {
      await write;
    } catch (error) {
      throw storeError(error);
    }
  }

  /** The session in `<id>.json`, or why it cannot be read: a Node code for an unreadable file, else invalid JSON or wrong shape. */
  async function readSession(id: string): Promise<StoredSession | { code?: string; reason: string }> {
    let text: string;
    try {
      text = await readFile(join(folder, `${id}.json`), "utf8");
    } catch (error) {
      return { code: storeError(error).code, reason: "unreadable" };
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return { reason: "invalid JSON" };
    }
    return parseSession(value, id, ownerId) ?? { reason: "wrong shape" };
  }

  /** The saved copy a save replaces; none when there is no file. A damaged file is never replaced (A-10): EBADSESSION. */
  async function readSaved(id: string): Promise<StoredSession | undefined> {
    const read = await readSession(id);
    if ("version" in read) return read;
    if (read.code === "ENOENT") return undefined;
    throw new StoreError(read.code ?? "EBADSESSION");
  }

  async function sessionIds(): Promise<string[]> {
    try {
      return (await readdir(folder)).sort().flatMap((name) => SESSION_FILE.exec(name)?.[1] ?? []);
    } catch (error) {
      if (codeOf(error) === "ENOENT") return [];
      throw storeError(error);
    }
  }

  /**
   * Every readable session, in file-name order. A file whose run ID or author's request ID an
   * earlier file already holds is skipped too (C-05: both are unique across sessions).
   */
  async function readAll(skip: (id: string, reason: string) => void): Promise<StoredSession[]> {
    const sessions: StoredSession[] = [];
    const held = new Set<string>();
    for (const id of await sessionIds()) {
      const read = await readSession(id);
      if (!("version" in read)) {
        skip(id, read.reason);
        continue;
      }
      const keys = read.runs.flatMap((run) => [runKey(run), requestKey(run)]);
      if (keys.some((key) => held.has(key))) {
        skip(id, "a run of another session");
        continue;
      }
      for (const key of keys) held.add(key);
      sessions.push(read);
    }
    return sessions;
  }

  async function buildIndex(): Promise<Map<string, string>> {
    const index = new Map<string, string>();
    for (const session of await readAll(() => {})) {
      for (const run of session.runs) {
        index.set(runKey(run), session.id);
        index.set(requestKey(run), session.id);
      }
    }
    return index;
  }

  return {
    async loadAll() {
      return readAll((id, reason) => log(`session file skipped: ${id}.json (${reason})`));
    },

    async save(session, fence) {
      if (!SESSION_ID.test(session.id)) throw new TypeError("not a session ID");
      if (!isGithubId(session.authorId)) throw new TypeError("not an author");
      assertSession(session);
      assertFence(session, fence);
      const body = JSON.stringify(session);
      const key = resolvePath(folder);
      const saves = folderSaves.get(key) ?? { queue: Promise.resolve() };
      folderSaves.set(key, saves);
      const write = saves.queue.then(async () => {
        const saved = await readSaved(session.id);
        if (isFenced(saved?.runs ?? [], session, fence)) return "fenced" as const;
        if (saved && savedRunsProblem(saved.runs, session)) throw new StoreError(RUNS_CHANGED);
        saves.index ??= await buildIndex();
        for (const run of session.runs) {
          if ((saves.index.get(runKey(run)) ?? session.id) !== session.id) throw new StoreError(RUNS_CHANGED);
          if ((saves.index.get(requestKey(run)) ?? session.id) !== session.id) throw new StoreError(DUPLICATE_REQUEST);
        }
        await mkdir(folder, { recursive: true, mode: 0o700 });
        await writeAtomically(folder, join(folder, `${session.id}.json`), session.id, body);
        for (const run of session.runs) {
          saves.index.set(runKey(run), session.id);
          saves.index.set(requestKey(run), session.id);
        }
        return "saved" as const;
      });
      saves.queue = write.catch(() => {});
      try {
        return await write;
      } catch (error) {
        throw storeError(error);
      }
    },

    async loadUsers() {
      return (await readIdentity()).users.sort((a, b) => a.githubId - b.githubId);
    },

    async saveUser(user) {
      assertUser(user);
      const record: StoredUser = { githubId: user.githubId, login: user.login, avatarUrl: user.avatarUrl, sealedToken: user.sealedToken, updatedAt: user.updatedAt };
      await updateIdentity((file) => ({ ...file, users: [...file.users.filter((u) => u.githubId !== user.githubId), record] }));
    },

    async loadBrowserSessions() {
      const at = now();
      return (await readIdentity()).browserSessions
        .filter((entry) => entry.expiresAt > at)
        .sort((a, b) => a.expiresAt - b.expiresAt || (a.hash < b.hash ? -1 : 1));
    },

    async addBrowserSession(entry) {
      assertBrowserSession(entry);
      const record: BrowserSessionEntry = { hash: entry.hash, githubId: entry.githubId, expiresAt: entry.expiresAt };
      await updateIdentity((file) => {
        const at = now();
        return { ...file, browserSessions: [...file.browserSessions.filter((e) => e.expiresAt > at && e.hash !== entry.hash), record] };
      });
    },

    async deleteBrowserSession(hash) {
      if (typeof hash !== "string") throw new TypeError("not a browser-session hash");
      await updateIdentity((file) => ({ ...file, browserSessions: file.browserSessions.filter((e) => e.hash !== hash) }));
    },

    async close() {},
  };
}
