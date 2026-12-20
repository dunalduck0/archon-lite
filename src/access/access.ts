// C-06 Access: the interim access key for a server off loopback (A-12). Knows the key file,
// the token hashes and the attempt limit; nothing else. Never logs or returns the key, and
// keeps only SHA-256 hashes of tokens on disk.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** The only address that counts as loopback (no key); every other address needs Access. */
export const LOOPBACK_HOST = "127.0.0.1";
export const KEY_FILE = "access-key";
export const TOKENS_FILE = "access-tokens.json";
/** Cookie lifetime and token expiry: 30 days. */
export const TOKEN_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
/** Wrong keys allowed in any rolling window, for the whole server. */
export const ATTEMPT_LIMIT = 10;
export const ATTEMPT_WINDOW_MS = 60_000;
/** Key and tokens: 32 random bytes, base64url (43 characters). */
const SECRET_BYTES = 32;
const TOKEN_TEXT = /^[A-Za-z0-9_-]{43}$/;
const HASH_TEXT = /^[0-9a-f]{64}$/;
const TOKENS_FORMAT_VERSION = 1;
/** Windows can refuse a rename for a moment while a reader has the file open. */
const RENAME_RETRIES = 10;
const RETRYABLE_RENAME = new Set(["EPERM", "EACCES", "EBUSY"]);

export type Redeemed = { token: string } | "wrong" | "limited";

export interface Access {
  /** Where the operator reads the key. */
  readonly keyFile: string;
  /** A new token for the right key; "wrong" (counted), or "limited" after too many wrong keys, even for the right one. */
  redeem(key: string): Promise<Redeemed>;
  /** True only for a token whose hash is in the tokens file and has not expired. */
  check(token: string | undefined): Promise<boolean>;
}

export interface AccessOptions {
  dataDir: string;
  /** Clock in milliseconds (tests move it). Default Date.now. */
  now?: () => number;
}

/** Startup cannot continue; the message is one safe line without the key. */
export class AccessProblem extends Error {}

/** Whether a server on `host` must use Access. */
export function needsAccess(host: string): boolean {
  return host !== LOOPBACK_HOST;
}

function codeOf(error: unknown): string {
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "error";
  return /^[A-Z0-9_]{1,32}$/.test(code) ? code : "error";
}

const sha256 = (text: string): Buffer => createHash("sha256").update(text, "utf8").digest();

interface TokenEntry {
  hash: string;
  /** Expiry in milliseconds since the epoch. */
  expires: number;
}

/** Writes `text` to a new owner-only file; rejects with EEXIST if it exists. */
async function writeNew(path: string, text: string): Promise<void> {
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(text, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Creates the key file if missing, else reads it; an empty or unreadable one stops startup. */
async function keyOf(keyFile: string): Promise<string> {
  const created = randomBytes(SECRET_BYTES).toString("base64url");
  try {
    await writeNew(keyFile, `${created}\n`);
    return created;
  } catch (error) {
    if (codeOf(error) !== "EEXIST") {
      throw new AccessProblem(`archon-lite: could not create the access key file ${keyFile} (${codeOf(error)}). Check ARCHON_DATA_DIR.`);
    }
  }
  let text: string;
  try {
    text = await readFile(keyFile, "utf8");
  } catch (error) {
    throw new AccessProblem(`archon-lite: could not read the access key file ${keyFile} (${codeOf(error)}). Fix it or delete it to create a new key.`);
  }
  const key = text.trim();
  if (key === "") throw new AccessProblem(`archon-lite: the access key file ${keyFile} is empty. Delete it to create a new key.`);
  return key;
}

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
    if (typeof hash === "string" && HASH_TEXT.test(hash) && typeof expires === "number" && Number.isFinite(expires)) {
      entries.push({ hash, expires });
    }
  }
  return entries;
}

/** Opens Access over `dataDir`, creating the key file on first use. */
export async function openAccess({ dataDir, now = Date.now }: AccessOptions): Promise<Access> {
  const keyFile = join(dataDir, KEY_FILE);
  const tokensFile = join(dataDir, TOKENS_FILE);
  const keyHash = sha256(await keyOf(keyFile));
  /** Times of recent wrong keys, for the whole server. */
  let failures: number[] = [];
  let writes: Promise<unknown> = Promise.resolve();

  /** Missing, unreadable or damaged means no tokens: every browser signs in again (fails closed). */
  async function readTokens(): Promise<TokenEntry[]> {
    try {
      return parseTokens(await readFile(tokensFile, "utf8"));
    } catch {
      return [];
    }
  }

  /** Temp file in the same folder, then a rename, so a reader sees the old or the new list. */
  async function writeTokens(entries: TokenEntry[]): Promise<void> {
    const temp = join(dataDir, `.${TOKENS_FILE}.${randomBytes(6).toString("hex")}.tmp`);
    try {
      await writeNew(temp, JSON.stringify({ version: TOKENS_FORMAT_VERSION, tokens: entries }));
      for (let attempt = 1; ; attempt++) {
        try {
          return await rename(temp, tokensFile);
        } catch (error) {
          if (attempt >= RENAME_RETRIES || !RETRYABLE_RENAME.has(codeOf(error))) throw error;
          await sleep(10 * attempt);
        }
      }
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  }

  /** Constant time: both sides are SHA-256 digests of equal length. */
  const rightKey = (key: string) => timingSafeEqual(sha256(key), keyHash);

  return {
    keyFile,
    async redeem(key) {
      const at = now();
      failures = failures.filter((time) => time > at - ATTEMPT_WINDOW_MS);
      if (failures.length >= ATTEMPT_LIMIT) return "limited";
      if (!rightKey(key)) {
        failures.push(at);
        return "wrong";
      }
      const token = randomBytes(SECRET_BYTES).toString("base64url");
      const entry = { hash: sha256(token).toString("hex"), expires: at + TOKEN_LIFETIME_MS };
      // Sign-ins rewrite the file one at a time, dropping expired hashes.
      const write = writes.then(async () => writeTokens([...(await readTokens()).filter((e) => e.expires > at), entry]));
      writes = write.catch(() => {});
      await write;
      return { token };
    },
    async check(token) {
      if (token === undefined || !TOKEN_TEXT.test(token)) return false;
      const hash = sha256(token);
      const at = now();
      let valid = false;
      for (const entry of await readTokens()) {
        if (timingSafeEqual(Buffer.from(entry.hash, "hex"), hash) && entry.expires > at) valid = true;
      }
      return valid;
    },
  };
}
