// C-10 Identity: GitHub OAuth (state, PKCE S256), the GitHub API's /user, owner-only admission
// by numeric ID (A-19), browser sessions, the first-start secret-key and token sealing
// (AES-256-GCM, A-22). Depends only on the C-05 store interface (A-09). Browser sessions and users
// are checked in memory, so a store outage signs nobody out (A-18). Never logs or returns a
// token, code, verifier, the client secret, a cookie or the key (A-05): logs carry codes only.
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isGithubId } from "../store/store.ts";
import type { BrowserSessionEntry, IdentityStore, StoredUser } from "../store/store.ts";

export const SECRET_KEY_FILE = "secret-key";
/** Browser-session cookie lifetime: 30 days. */
export const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
/** A pending sign-in (state and verifier) lives 10 minutes. */
export const SIGNIN_LIFETIME_MS = 10 * 60 * 1000;
/** GitHub calls give up after 10 seconds. */
export const GITHUB_TIMEOUT_MS = 10_000;
/** At most this many pending sign-ins are kept; the oldest give way, so anonymous posts cannot fill memory. */
export const PENDING_LIMIT = 1000;
const SECRET_BYTES = 32;
/** Cookie values, state and verifiers: 32 random bytes, base64url (43 characters). */
const RANDOM_TEXT = /^[A-Za-z0-9_-]{43}$/;
const SEALED = /^v1:([A-Za-z0-9_-]{16}):([A-Za-z0-9_-]*):([A-Za-z0-9_-]{22})$/;
const USER_AGENT = "archon-lite";

/** Where GitHub is, and this app's registration with it. */
export interface GitHubSettings {
  clientId: string;
  clientSecret: string;
  /** Base of /login/oauth/authorize and /login/oauth/access_token, e.g. https://github.com. */
  oauthUrl: string;
  /** Base of /user, e.g. https://api.github.com. */
  apiUrl: string;
  /** This server's callback, <scheme>://<host>:<port>/auth/github/callback. */
  redirectUri: string;
}

/** A signed-in account as Web shows it. */
export interface User {
  githubId: number;
  login: string;
  avatarUrl: string;
}

export type Finished = { sessionCookie: string; user: User } | "not-admitted" | "failed";

export interface Identity {
  /** A new pending sign-in: where to send the browser, and the value of its sign-in cookie. */
  begin(): { authorizeUrl: string; signinCookie: string };
  /** Completes the sign-in the browser's sign-in cookie names, once; see C-10. */
  finish(query: URLSearchParams, signinCookie: string | undefined): Promise<Finished>;
  /** The admitted user of an unexpired browser session, from memory; undefined otherwise. */
  check(sessionCookie: string | undefined): User | undefined;
  /** The anti-forgery token for this browser session's forms. */
  formToken(sessionCookie: string): string;
  /** Ends this browser session only, if the cookie is valid and the form token matches. */
  signOut(sessionCookie: string | undefined, formToken: string | undefined): Promise<boolean>;
  /** The user's GitHub token, opened from its sealed copy; undefined if none can be opened. */
  tokenFor(githubId: number): string | undefined;
}

export interface IdentityOptions {
  /** Holds secret-key. */
  dataDir: string;
  store: IdentityStore;
  github: GitHubSettings;
  /** The only admitted GitHub ID (A-19). */
  ownerId: number;
  /** Receives one line per failure, with a code only. Default: stderr. */
  log?: (line: string) => void;
  /** Clock in milliseconds (tests move it). Default Date.now. */
  now?: () => number;
  /** GitHub call timeout (tests shorten it). Default GITHUB_TIMEOUT_MS. */
  timeoutMs?: number;
}

/** Startup cannot continue; the message is one safe line without any secret. */
export class IdentityProblem extends Error {}

interface Pending {
  state: string;
  verifier: string;
  expiresAt: number;
}

interface KnownUser {
  login: string;
  avatarUrl: string;
  sealedToken: string;
}

/** A sign-in that did not finish; `code` is one of a fixed set and is all that is logged. */
class SignInFailure extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

function codeOf(error: unknown): string {
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "error";
  return /^[A-Z0-9_]{1,32}$/.test(code) ? code : "error";
}

const random = (): string => randomBytes(SECRET_BYTES).toString("base64url");
const sha256 = (text: string): Buffer => createHash("sha256").update(text, "utf8").digest();
const hashOf = (cookie: string): string => sha256(cookie).toString("hex");
/** Constant time whatever the lengths: compares SHA-256 digests. */
const same = (a: string, b: string): boolean => timingSafeEqual(sha256(a), sha256(b));

/** Creates secret-key (0600) if missing, else reads it; anything but 32 base64url bytes stops startup. */
async function secretOf(file: string): Promise<Buffer> {
  try {
    const handle = await open(file, "wx", 0o600);
    try {
      const key = randomBytes(SECRET_BYTES);
      await handle.writeFile(`${key.toString("base64url")}\n`, "utf8");
      await handle.sync();
      return key;
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (codeOf(error) !== "EEXIST") throw new IdentityProblem(`archon-lite: could not create the secret key file ${file} (${codeOf(error)}). Check ARCHON_DATA_DIR.`);
  }
  let text: string;
  try {
    text = (await readFile(file, "utf8")).trim();
  } catch (error) {
    throw new IdentityProblem(`archon-lite: could not read the secret key file ${file} (${codeOf(error)}).`);
  }
  if (!RANDOM_TEXT.test(text)) {
    throw new IdentityProblem(`archon-lite: the secret key file ${file} is damaged. Restore it; deleting it signs everyone out and loses the saved GitHub tokens.`);
  }
  return Buffer.from(text, "base64url");
}

const derive = (secret: Buffer, purpose: string): Buffer => Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), `archon-lite ${purpose} v1`, 32));

/** `v1:<iv>:<ciphertext>:<tag>` (base64url): AES-256-GCM with the GitHub ID as associated data (A-22). */
export function sealToken(key: Buffer, githubId: number, token: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(String(githubId), "utf8"));
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return `v1:${iv.toString("base64url")}:${ciphertext.toString("base64url")}:${cipher.getAuthTag().toString("base64url")}`;
}

/** The token, or undefined if the sealed text was changed, or sealed for another ID or under another key. */
export function openToken(key: Buffer, githubId: number, sealed: string): string | undefined {
  const parts = SEALED.exec(sealed);
  if (!parts) return undefined;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(parts[1] ?? "", "base64url"));
    decipher.setAAD(Buffer.from(String(githubId), "utf8"));
    decipher.setAuthTag(Buffer.from(parts[3] ?? "", "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(parts[2] ?? "", "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return undefined;
  }
}

const base = (url: string) => url.replace(/\/+$/, "");

/** Opens Identity: the secret key, then the saved users and unexpired browser sessions into memory. */
export async function openIdentity(options: IdentityOptions): Promise<Identity> {
  const { store, github, ownerId } = options;
  if (!isGithubId(ownerId)) throw new TypeError("ownerId must be a GitHub ID");
  const log = options.log ?? ((line: string) => console.error(line));
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? GITHUB_TIMEOUT_MS;
  const secret = await secretOf(join(options.dataDir, SECRET_KEY_FILE));
  const sealKey = derive(secret, "token sealing");
  const formKey = derive(secret, "form token");

  const users = new Map<number, KnownUser>();
  let sessions: BrowserSessionEntry[];
  try {
    for (const user of await store.loadUsers()) users.set(user.githubId, { login: user.login, avatarUrl: user.avatarUrl, sealedToken: user.sealedToken });
    sessions = await store.loadBrowserSessions();
  } catch (error) {
    throw new IdentityProblem(`archon-lite: could not load the saved sign-ins (${codeOf(error)}).`);
  }
  /** Pending sign-ins by the hash of their sign-in cookie, oldest first. */
  const pending = new Map<string, Pending>();

  /** The unexpired browser session with this cookie, comparing every hash in constant time. */
  function sessionOf(cookie: string | undefined): BrowserSessionEntry | undefined {
    if (cookie === undefined || !RANDOM_TEXT.test(cookie)) return undefined;
    const hash = sha256(cookie);
    const at = now();
    let found: BrowserSessionEntry | undefined;
    for (const entry of sessions) {
      if (timingSafeEqual(Buffer.from(entry.hash, "hex"), hash) && entry.expiresAt > at) found = entry;
    }
    return found;
  }

  /** Admission compares numeric IDs only (A-19). */
  function admitted(githubId: number): User | undefined {
    const known = users.get(githubId);
    return githubId === ownerId && known ? { githubId, login: known.login, avatarUrl: known.avatarUrl } : undefined;
  }

  const formTokenOf = (hash: string) => createHmac("sha256", formKey).update(hash, "utf8").digest("base64url");

  async function call(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      const name = typeof error === "object" && error !== null && "name" in error ? error.name : "";
      throw new SignInFailure(name === "TimeoutError" || name === "AbortError" ? "timeout" : "unreachable");
    }
  }

  async function json(response: Response, what: string): Promise<object> {
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new SignInFailure(`${what}-http-${response.status}`);
    }
    let value: unknown;
    try {
      value = await response.json();
    } catch (error) {
      const name = typeof error === "object" && error !== null && "name" in error ? error.name : "";
      throw new SignInFailure(name === "TimeoutError" || name === "AbortError" ? "timeout" : `${what}-not-json`);
    }
    if (typeof value !== "object" || value === null) throw new SignInFailure(`${what}-not-json`);
    return value;
  }

  /** Exchanges the code, with the secret and verifier, for a token; then asks GitHub whose it is. */
  async function exchange(code: string, verifier: string): Promise<{ token: string } & User> {
    const tokenReply = await json(
      await call(`${base(github.oauthUrl)}/login/oauth/access_token`, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", "User-Agent": USER_AGENT },
        body: new URLSearchParams({
          client_id: github.clientId,
          client_secret: github.clientSecret,
          code,
          redirect_uri: github.redirectUri,
          code_verifier: verifier,
        }).toString(),
      }),
      "token",
    );
    const token: unknown = Reflect.get(tokenReply, "access_token");
    if (typeof token !== "string" || token === "" || token.length > 1024) throw new SignInFailure("token-refused");
    const profile = await json(
      await call(`${base(github.apiUrl)}/user`, {
        headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "User-Agent": USER_AGENT },
      }),
      "user",
    );
    const githubId: unknown = Reflect.get(profile, "id");
    const login: unknown = Reflect.get(profile, "login");
    const avatar: unknown = Reflect.get(profile, "avatar_url");
    if (!isGithubId(githubId) || typeof login !== "string" || login === "" || login.length > 100) throw new SignInFailure("user-wrong-shape");
    return { token, githubId, login, avatarUrl: typeof avatar === "string" && avatar.length <= 2048 ? avatar : "" };
  }

  async function finish(query: URLSearchParams, signinCookie: string | undefined): Promise<Finished> {
    const key = signinCookie !== undefined && RANDOM_TEXT.test(signinCookie) ? hashOf(signinCookie) : undefined;
    const started = key === undefined ? undefined : pending.get(key);
    if (key !== undefined) pending.delete(key); // single use, whatever happens next (A-23)
    if (!started) throw new SignInFailure("no-pending-sign-in");
    if (started.expiresAt <= now()) throw new SignInFailure("expired");
    if (query.has("error")) throw new SignInFailure("denied");
    if (!same(query.get("state") ?? "", started.state)) throw new SignInFailure("state-mismatch");
    const code = query.get("code") ?? "";
    if (code === "" || code.length > 1024) throw new SignInFailure("no-code");

    const account = await exchange(code, started.verifier);
    if (account.githubId !== ownerId) {
      log("sign-in not admitted");
      return "not-admitted"; // its token is dropped here, unstored (A-23)
    }
    const at = now();
    const user: User = { githubId: account.githubId, login: account.login, avatarUrl: account.avatarUrl };
    const sealedToken = sealToken(sealKey, user.githubId, account.token);
    const stored: StoredUser = { ...user, sealedToken, updatedAt: new Date(at).toISOString() };
    users.set(user.githubId, { login: user.login, avatarUrl: user.avatarUrl, sealedToken });
    const sessionCookie = random();
    const entry: BrowserSessionEntry = { hash: hashOf(sessionCookie), githubId: user.githubId, expiresAt: at + SESSION_LIFETIME_MS };
    sessions = [...sessions.filter((e) => e.expiresAt > at), entry];
    try {
      await store.saveUser(stored);
      await store.addBrowserSession(entry);
    } catch (error) {
      // This browser stays signed in until the next restart (C-10, A-18).
      log(`sign-in save failed: ${codeOf(error)}`);
    }
    return { sessionCookie, user };
  }

  return {
    begin() {
      const at = now();
      for (const [key, entry] of pending) if (entry.expiresAt <= at) pending.delete(key);
      for (const key of pending.keys()) {
        if (pending.size < PENDING_LIMIT) break;
        pending.delete(key);
      }
      const signinCookie = random();
      const state = random();
      const verifier = random();
      pending.set(hashOf(signinCookie), { state, verifier, expiresAt: at + SIGNIN_LIFETIME_MS });
      const query = new URLSearchParams({
        client_id: github.clientId,
        redirect_uri: github.redirectUri,
        state,
        code_challenge: createHash("sha256").update(verifier, "ascii").digest("base64url"),
        code_challenge_method: "S256",
        allow_signup: "false",
      });
      return { authorizeUrl: `${base(github.oauthUrl)}/login/oauth/authorize?${query.toString()}`, signinCookie };
    },

    async finish(query, signinCookie) {
      try {
        return await finish(query, signinCookie);
      } catch (error) {
        log(`sign-in failed: ${error instanceof SignInFailure ? error.code : "error"}`);
        return "failed";
      }
    },

    check(cookie) {
      const entry = sessionOf(cookie);
      return entry ? admitted(entry.githubId) : undefined;
    },

    formToken(cookie) {
      return formTokenOf(hashOf(cookie));
    },

    async signOut(cookie, formToken) {
      const entry = sessionOf(cookie);
      if (!entry || !admitted(entry.githubId) || formToken === undefined || !same(formToken, formTokenOf(entry.hash))) return false;
      sessions = sessions.filter((e) => e.hash !== entry.hash);
      try {
        await store.deleteBrowserSession(entry.hash);
      } catch (error) {
        log(`sign-out save failed: ${codeOf(error)}`);
      }
      return true;
    },

    tokenFor(githubId) {
      const known = users.get(githubId);
      return known ? openToken(sealKey, githubId, known.sealedToken) : undefined;
    },
  };
}
