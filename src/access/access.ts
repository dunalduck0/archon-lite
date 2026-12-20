// C-06 Access: the interim access key for a server off loopback (A-12). Knows the key file,
// the token hashes and the attempt limit; nothing else. Never logs or returns the key, and
// stores only SHA-256 hashes of tokens, through the C-05 token operations of the store.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { TokenEntry, TokenStore } from "../store/store.ts";

/** The only address that counts as loopback (no key); every other address needs Access. */
export const LOOPBACK_HOST = "127.0.0.1";
export const KEY_FILE = "access-key";
/** Cookie lifetime and token expiry: 30 days. */
export const TOKEN_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
/** Wrong keys allowed in any rolling window, for the whole server. */
export const ATTEMPT_LIMIT = 10;
export const ATTEMPT_WINDOW_MS = 60_000;
/** Key and tokens: 32 random bytes, base64url (43 characters). */
const SECRET_BYTES = 32;
const TOKEN_TEXT = /^[A-Za-z0-9_-]{43}$/;

export type Redeemed = { token: string } | "wrong" | "limited";

export interface Access {
  /** Where the operator reads the key. */
  readonly keyFile: string;
  /** A new token for the right key; "wrong" (counted), or "limited" after too many wrong keys, even for the right one. */
  redeem(key: string): Promise<Redeemed>;
  /** True only for a token whose hash was loaded at startup or redeemed since, and has not expired. */
  check(token: string | undefined): Promise<boolean>;
}

export interface AccessOptions {
  /** Holds the key file. */
  dataDir: string;
  /** Where token hashes are kept: the store Main opened. */
  tokens: TokenStore;
  /** Clock in milliseconds (tests move it). Default Date.now. */
  now?: () => number;
  /** Receives one line, with a code only, when a token cannot be saved. Default: stderr. */
  log?: (line: string) => void;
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

/** Opens Access over `dataDir`, creating the key file on first use and loading the unexpired token hashes. */
export async function openAccess({ dataDir, tokens, now = Date.now, log = (line) => console.error(line) }: AccessOptions): Promise<Access> {
  const keyFile = join(dataDir, KEY_FILE);
  const keyHash = sha256(await keyOf(keyFile));
  /** The hashes checked in memory, so a database outage signs nobody out (A-18). */
  let known: TokenEntry[];
  try {
    known = await tokens.loadTokens();
  } catch (error) {
    throw new AccessProblem(`archon-lite: could not load the sign-in tokens (${codeOf(error)}).`);
  }
  /** Times of recent wrong keys, for the whole server. */
  let failures: number[] = [];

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
      const entry = { hash: sha256(token).toString("hex"), expiresAt: at + TOKEN_LIFETIME_MS };
      known = [...known.filter((e) => e.expiresAt > at), entry];
      try {
        await tokens.addToken(entry);
      } catch (error) {
        // This browser stays signed in until the next restart (C-06).
        log(`access token save failed: ${codeOf(error)}`);
      }
      return { token };
    },
    async check(token) {
      if (token === undefined || !TOKEN_TEXT.test(token)) return false;
      const hash = sha256(token);
      const at = now();
      let valid = false;
      for (const entry of known) {
        if (timingSafeEqual(Buffer.from(entry.hash, "hex"), hash) && entry.expiresAt > at) valid = true;
      }
      return valid;
    },
  };
}
