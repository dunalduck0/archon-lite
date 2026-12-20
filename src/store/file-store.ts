// C-05 file store: one JSON file per session, <folder>/<id>.json, and the users and browser
// sessions in <dataDir>/identity.json, each written (0600) to a temporary file in the same folder
// and renamed over the old one, so a crash leaves the old or the new file, never a mix (A-10).
// The only code that reads or writes these files (A-09); v0.2's access-tokens.json is ignored.
// Failures reject with a StoreError carrying only the Node code (A-05).
import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { SESSION_FORMAT_VERSION, StoreError, assertBrowserSession, assertSession, assertUser, isGithubId, sessionProblem } from "./store.ts";
import type { AppStore, BrowserSessionEntry, StoredMessage, StoredSession, StoredUser } from "./store.ts";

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
const isRole = (value: unknown): value is StoredMessage["role"] => value === "user" || value === "assistant" || value === "notice" || value === "tool";

/** Copies the optional fields that are present, so absent ones stay absent (no `undefined` keys). */
function present<T extends object>(target: T, source: object, keys: readonly string[]): T {
  for (const key of keys) {
    const value: unknown = Reflect.get(source, key);
    if (value !== undefined) Reflect.set(target, key, value);
  }
  return target;
}

function parseMessages(value: unknown): StoredMessage[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const messages: StoredMessage[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) return undefined;
    const role: unknown = Reflect.get(item, "role");
    const text: unknown = Reflect.get(item, "text");
    if (!isRole(role) || typeof text !== "string") return undefined;
    // Shapes are checked by sessionProblem once the whole record is read.
    messages.push(present<StoredMessage>({ role, text }, item, ["kind", "toolName", "summary", "status"]));
  }
  return messages;
}

/** The record if `value` is a current-format session named `id` (authorless: the owner's); undefined otherwise. */
function parseSession(value: unknown, id: string, ownerId: number): StoredSession | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const get = (key: string): unknown => Reflect.get(value, key);
  const version = get("version");
  const title = get("title");
  const state = get("state");
  const partial = get("partial");
  const lastActivity = get("lastActivity");
  const sdkSessionId = get("sdkSessionId");
  const messages = parseMessages(get("messages"));
  const authorId = get("authorId") ?? ownerId;
  if (version !== SESSION_FORMAT_VERSION || get("id") !== id || typeof title !== "string" || !isState(state)) return undefined;
  if (partial !== null && typeof partial !== "string") return undefined;
  if (typeof lastActivity !== "string" || Number.isNaN(Date.parse(lastActivity))) return undefined;
  if (sdkSessionId !== null && typeof sdkSessionId !== "string") return undefined;
  if (!messages || !isGithubId(authorId)) return undefined;
  const session = present<StoredSession>(
    { version, id, title, state, messages, partial, lastActivity, sdkSessionId, authorId },
    value,
    ["repository", "branch", "worktree"],
  );
  const pending = get("pendingTool");
  if (pending !== undefined) {
    if (typeof pending !== "object" || pending === null) return undefined;
    session.pendingTool = { toolName: Reflect.get(pending, "toolName"), summary: Reflect.get(pending, "summary") };
  }
  return sessionProblem(session) === undefined ? session : undefined;
}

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

  return {
    async loadAll() {
      let names: string[];
      try {
        names = await readdir(folder);
      } catch (error) {
        if (codeOf(error) === "ENOENT") return [];
        throw storeError(error);
      }
      const sessions: StoredSession[] = [];
      for (const name of names.sort()) {
        const id = SESSION_FILE.exec(name)?.[1];
        if (id === undefined) continue;
        const skip = (reason: string) => log(`session file skipped: ${name} (${reason})`);
        let text: string;
        try {
          text = await readFile(join(folder, name), "utf8");
        } catch {
          skip("unreadable");
          continue;
        }
        let value: unknown;
        try {
          value = JSON.parse(text);
        } catch {
          skip("invalid JSON");
          continue;
        }
        const session = parseSession(value, id, ownerId);
        if (session) sessions.push(session);
        else skip("wrong shape");
      }
      return sessions;
    },

    async save(session) {
      if (!SESSION_ID.test(session.id)) throw new TypeError("not a session ID");
      if (!isGithubId(session.authorId)) throw new TypeError("not an author");
      assertSession(session);
      const body = JSON.stringify(session);
      try {
        await mkdir(folder, { recursive: true, mode: 0o700 });
        await writeAtomically(folder, join(folder, `${session.id}.json`), session.id, body);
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
