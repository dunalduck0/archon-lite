// C-05 file store: one JSON file per session, <folder>/<id>.json, and the sign-in token
// hashes in <dataDir>/access-tokens.json (v0.2's format), each written to a temporary file in
// the same folder and renamed over the old one, so a crash leaves the old or the new file,
// never a mix (A-10). The only code that reads or writes these files (A-09). Failures reject
// with a StoreError carrying only the Node code (A-05).
import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { SESSION_FORMAT_VERSION, StoreError } from "./store.ts";
import type { AppStore, StoredMessage, StoredSession, TokenEntry } from "./store.ts";

/** The tokens file's name, next to the sessions folder in the data folder. */
export const TOKENS_FILE = "access-tokens.json";
const TOKENS_FORMAT_VERSION = 1;
const TOKEN_HASH = /^[0-9a-f]{64}$/;

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SESSION_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/;
/** Windows can refuse a rename for a moment while another handle (a reader, a scanner) has the file open. */
const RENAME_RETRIES = 10;
const RETRYABLE_RENAME = new Set(["EPERM", "EACCES", "EBUSY"]);

export interface FileStoreOptions {
  /** Receives one line per skipped file: its name and reason only. */
  log?: (line: string) => void;
  /** The tokens file. Default: access-tokens.json next to the sessions folder. */
  tokensFile?: string;
  /** Clock in milliseconds for token expiry (tests move it). Default Date.now. */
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
const isRole = (value: unknown): value is StoredMessage["role"] => value === "user" || value === "assistant" || value === "notice";

function parseMessages(value: unknown): StoredMessage[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const messages: StoredMessage[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) return undefined;
    const role: unknown = Reflect.get(item, "role");
    const text: unknown = Reflect.get(item, "text");
    if (!isRole(role) || typeof text !== "string") return undefined;
    const kind: unknown = Reflect.get(item, "kind");
    if (kind !== undefined && (typeof kind !== "string" || role !== "notice")) return undefined;
    messages.push(kind === undefined ? { role, text } : { role, text, kind });
  }
  return messages;
}

/** The record if `value` is a current-format session named `id`; undefined otherwise. */
function parseSession(value: unknown, id: string): StoredSession | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const get = (key: string): unknown => Reflect.get(value, key);
  const version = get("version");
  const title = get("title");
  const state = get("state");
  const partial = get("partial");
  const lastActivity = get("lastActivity");
  const sdkSessionId = get("sdkSessionId");
  const messages = parseMessages(get("messages"));
  if (version !== SESSION_FORMAT_VERSION || get("id") !== id || typeof title !== "string" || !isState(state)) return undefined;
  if (partial !== null && typeof partial !== "string") return undefined;
  if (typeof lastActivity !== "string" || Number.isNaN(Date.parse(lastActivity))) return undefined;
  if (sdkSessionId !== null && typeof sdkSessionId !== "string") return undefined;
  if (!messages) return undefined;
  return { version, id, title, state, messages, partial, lastActivity, sdkSessionId };
}

/** Tokens in the v0.2 format `{ version: 1, tokens: [{ hash, expires }] }`; anything else means none. */
function parseTokens(text: string): TokenEntry[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  if (typeof value !== "object" || value === null || Reflect.get(value, "version") !== TOKENS_FORMAT_VERSION) return [];
  const tokens: unknown = Reflect.get(value, "tokens");
  if (!Array.isArray(tokens)) return [];
  const entries: TokenEntry[] = [];
  for (const item of tokens) {
    if (typeof item !== "object" || item === null) continue;
    const hash: unknown = Reflect.get(item, "hash");
    const expires: unknown = Reflect.get(item, "expires");
    if (typeof hash === "string" && TOKEN_HASH.test(hash) && typeof expires === "number" && Number.isFinite(expires)) {
      entries.push({ hash, expiresAt: expires });
    }
  }
  return entries;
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
 * tokens file beside it. `close()` has nothing to release.
 */
export function createFileStore(folder: string, options: FileStoreOptions = {}): AppStore {
  const log = options.log ?? ((line: string) => console.error(line));
  const tokensFile = options.tokensFile ?? join(dirname(folder), TOKENS_FILE);
  const now = options.now ?? Date.now;
  /** Sign-ins rewrite the tokens file one at a time. */
  let tokenWrites: Promise<unknown> = Promise.resolve();

  /** Missing, unreadable or damaged means no tokens: every browser signs in again (fails closed). */
  async function readTokens(): Promise<TokenEntry[]> {
    try {
      return parseTokens(await readFile(tokensFile, "utf8"));
    } catch {
      return [];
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
        const session = parseSession(value, id);
        if (session) sessions.push(session);
        else skip("wrong shape");
      }
      return sessions;
    },

    async save(session) {
      if (!SESSION_ID.test(session.id)) throw new TypeError("not a session ID");
      const body = JSON.stringify(session);
      try {
        await mkdir(folder, { recursive: true, mode: 0o700 });
        await writeAtomically(folder, join(folder, `${session.id}.json`), session.id, body);
      } catch (error) {
        throw storeError(error);
      }
    },

    async loadTokens() {
      const at = now();
      return (await readTokens()).filter((entry) => entry.expiresAt > at).sort((a, b) => a.expiresAt - b.expiresAt || (a.hash < b.hash ? -1 : 1));
    },

    async addToken(entry) {
      if (!TOKEN_HASH.test(entry.hash) || !Number.isFinite(entry.expiresAt)) throw new TypeError("not a token entry");
      const write = tokenWrites.then(async () => {
        const at = now();
        const kept = (await readTokens()).filter((e) => e.expiresAt > at && e.hash !== entry.hash);
        const tokens = [...kept, entry].map((e) => ({ hash: e.hash, expires: e.expiresAt }));
        await writeAtomically(dirname(tokensFile), tokensFile, TOKENS_FILE, JSON.stringify({ version: TOKENS_FORMAT_VERSION, tokens }));
      });
      tokenWrites = write.catch(() => {});
      try {
        await write;
      } catch (error) {
        throw storeError(error);
      }
    },

    async close() {},
  };
}
