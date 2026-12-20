// C-05 file store: one JSON file per session, <folder>/<id>.json, written to a temporary
// file in the same folder and renamed over the old one, so a crash leaves the old or the
// new file, never a mix (A-10). The only code that reads or writes session files (A-09).
import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { SESSION_FORMAT_VERSION } from "./store.ts";
import type { SessionStore, StoredMessage, StoredSession } from "./store.ts";

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SESSION_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/;
/** Windows can refuse a rename for a moment while another handle (a reader, a scanner) has the file open. */
const RENAME_RETRIES = 10;
const RETRYABLE_RENAME = new Set(["EPERM", "EACCES", "EBUSY"]);

export interface FileStoreOptions {
  /** Receives one line per skipped file: its name and reason only. */
  log?: (line: string) => void;
}

function codeOf(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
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
    messages.push({ role, text });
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

/** The session store over `folder` (Main passes `<dataDir>/sessions`); the folder is created on first save. */
export function createFileStore(folder: string, options: FileStoreOptions = {}): SessionStore {
  const log = options.log ?? ((line: string) => console.error(line));

  return {
    async loadAll() {
      let names: string[];
      try {
        names = await readdir(folder);
      } catch (error) {
        if (codeOf(error) === "ENOENT") return [];
        throw error;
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
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const temp = join(folder, `.${session.id}.${randomBytes(6).toString("hex")}.tmp`);
      try {
        const handle = await open(temp, "wx", 0o600);
        try {
          await handle.writeFile(body, "utf8");
          await handle.sync();
        } finally {
          await handle.close();
        }
        await replace(temp, join(folder, `${session.id}.json`));
      } catch (error) {
        await rm(temp, { force: true }).catch(() => {});
        throw error;
      }
    },
  };
}
