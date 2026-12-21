// C-10 Identity: GitHub's OAuth device flow (one server-side poller per sign-in, A-23), the GitHub
// API's /user, owner-only admission by numeric ID (A-19), browser sessions, the first-start
// secret-key and grant sealing (AES-256-GCM, v2 with the token's expiry, A-22). Tokens come only
// from this sign-in (A-29). Depends only on the C-05 store interface (A-09). Browser sessions and
// users are checked in memory, so a store outage signs nobody out (A-18). Never logs or returns a
// token, device code, cookie or the key (A-05): logs carry codes only, and from T-06 the scopes
// GitHub reports for a grant (`github scopes: …`), sealed with it.
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isGithubId } from "../store/store.ts";
import type { BrowserSessionEntry, IdentityStore, StoredUser } from "../store/store.ts";

export const SECRET_KEY_FILE = "secret-key";
/** Browser-session cookie lifetime: 30 days. */
export const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
/** A device code (and its sign-in cookie) lives as long as GitHub says, at most 15 minutes. */
export const SIGNIN_LIFETIME_MS = 15 * 60 * 1000;
/** GitHub calls give up after 10 seconds. */
export const GITHUB_TIMEOUT_MS = 10_000;
/** At most this many sign-ins wait for GitHub at once, server-wide (A-23). */
export const PENDING_LIMIT = 5;
/**
 * The scopes asked for: `repo` for clones and later pushes, `read:org` as the Copilot CLI's own
 * login asks. Kept until a `repo`-only grant is shown to work live (T-06); what GitHub actually
 * granted is recorded with the grant and logged (`github scopes: …`).
 */
export const SCOPES = "repo read:org";
export const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
/** GitHub's poll interval when it names none, in seconds. */
export const DEFAULT_INTERVAL_S = 5;
/** Added to the interval on each `slow_down`. */
export const SLOW_DOWN_MS = 5000;
/** Sign-ins kept in memory, finished or not, until their code expires; beyond this begin() is busy. */
const ENTRY_LIMIT = 50;
const SECRET_BYTES = 32;
/** Cookie values: 32 random bytes, base64url (43 characters). */
const RANDOM_TEXT = /^[A-Za-z0-9_-]{43}$/;
const USER_CODE = /^[A-Z0-9-]{4,16}$/;
/** Device codes and tokens: one printable line. */
const PRINTABLE = /^[\x21-\x7e]{1,1024}$/;
const SEALED = /^v2:([A-Za-z0-9_-]{16}):([A-Za-z0-9_-]*):([A-Za-z0-9_-]{22})$/;
const USER_AGENT = "archon-lite";
/** One OAuth scope as GitHub names it, e.g. `repo` or `read:org`. */
const SCOPE = /^[a-z][a-z0-9:_-]{0,39}$/;
const SCOPE_LIMIT = 50;

/** Where GitHub is, and this app's public registration with it (no client secret). */
export interface GitHubSettings {
  clientId: string;
  /** Base of /login/device/code and /login/oauth/access_token, e.g. https://github.com. */
  oauthUrl: string;
  /** Base of /user, e.g. https://api.github.com. */
  apiUrl: string;
}

/** A signed-in account as Web shows it. */
export interface User {
  githubId: number;
  login: string;
  avatarUrl: string;
}

/** A device sign-in under way: the browser's sign-in cookie and what the user enters on GitHub. */
export interface Begun {
  signinCookie: string;
  userCode: string;
  /** GitHub's verification page, on the OAuth URL's origin. */
  verificationUri: string;
  /** How long the code (and the sign-in cookie) lasts. */
  expiresInMs: number;
}

export type Polled =
  | { status: "pending"; userCode: string; verificationUri: string }
  | { status: "signed-in"; sessionCookie: string; user: User }
  | { status: "not-admitted" | "expired" | "denied" | "failed" };

export interface Identity {
  /** Asks GitHub for a device code and starts its poller; "busy" beyond PENDING_LIMIT pending sign-ins. */
  begin(): Promise<Begun | "busy" | "failed">;
  /** The sign-in this cookie names: still pending, or its result, handed out once (a new browser session at most once). */
  poll(signinCookie: string | undefined): Promise<Polled>;
  /** The status route's view of a sign-in, without using it up. */
  peek(signinCookie: string | undefined): "pending" | "ready" | "failed";
  /** The admitted user of an unexpired browser session, from memory; undefined otherwise. */
  check(sessionCookie: string | undefined): User | undefined;
  /** The anti-forgery token for this browser session's forms. */
  formToken(sessionCookie: string): string;
  /** Ends this browser session only, if the cookie is valid and the form token matches. */
  signOut(sessionCookie: string | undefined, formToken: string | undefined): Promise<boolean>;
  /** The user's GitHub token from its sealed v2 grant; "expired" past the grant's expiry; undefined if none opens. */
  tokenFor(githubId: number): string | "expired" | undefined;
  /** The user's login as last signed in, for commit authors (C-12); undefined for an unknown user. */
  profileFor(githubId: number): { login: string } | undefined;
  /** Stops every poller and GitHub call (shutdown); pending sign-ins are dropped. */
  close(): void;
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
  /** Turns a wait GitHub asked for (ms) into the real wait; tests record and shorten it. Default: unchanged. */
  schedule?: (ms: number) => number;
}

/** Startup cannot continue; the message is one safe line without any secret. */
export class IdentityProblem extends Error {}

/** A sealed grant's contents. */
export interface Grant {
  token: string;
  /** When GitHub said the token expires (ms since the epoch), or null for no expiry. */
  expiresAt: number | null;
  /**
   * The scopes GitHub reported for the token, sorted; null when GitHub named none. Absent on a
   * grant sealed before scopes were recorded, which Identity checks once when it opens.
   */
  scopes?: string[] | null;
}

/**
 * GitHub's scope list, `X-OAuth-Scopes: repo, read:org` or a token answer's `scope: "repo,read:org"`,
 * sorted and without repeats ([] for a token without scopes); null when missing or malformed.
 */
export function scopesOf(text: unknown): string[] | null {
  if (typeof text !== "string" || text.length > 2048) return null;
  const scopes = text.split(/[\s,]+/).filter((scope) => scope !== "");
  if (scopes.length > SCOPE_LIMIT || !scopes.every((scope) => SCOPE.test(scope))) return null;
  return [...new Set(scopes)].sort();
}

/** The one log line naming a grant's scopes: `github scopes: read:org repo (sign-in)`. */
export function scopesLine(scopes: string[] | null, when: "sign-in" | "stored grant"): string {
  return `github scopes: ${scopes === null ? "unknown" : scopes.length === 0 ? "none" : scopes.join(" ")} (${when})`;
}

type Outcome = "pending" | "ready" | "not-admitted" | "expired" | "denied" | "failed";

interface Pending {
  /** Server-only (A-23). */
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  intervalMs: number;
  outcome: Outcome;
  /** The admitted account, once ready. */
  githubId: number | undefined;
  timer: NodeJS.Timeout | undefined;
}

interface KnownUser {
  login: string;
  avatarUrl: string;
  sealedToken: string;
}

/** A GitHub call that did not give an answer; `code` is one of a fixed set and is all that is logged. */
class SignInFailure extends Error {
  readonly code: string;
  /** Worth asking again at the next interval: GitHub was slow, unreachable or failing (5xx). */
  readonly retry: boolean;
  constructor(code: string, retry = false) {
    super(code);
    this.code = code;
    this.retry = retry;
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
const positiveInteger = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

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

/** `v2:<iv>:<ciphertext>:<tag>` (base64url): AES-256-GCM over the token and its expiry, with the GitHub ID as associated data (A-22). */
export function sealGrant(key: Buffer, githubId: number, grant: Grant): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(String(githubId), "utf8"));
  const plain = JSON.stringify({ token: grant.token, expiresAt: grant.expiresAt, ...(grant.scopes === undefined ? {} : { scopes: grant.scopes }) });
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `v2:${iv.toString("base64url")}:${ciphertext.toString("base64url")}:${cipher.getAuthTag().toString("base64url")}`;
}

/** The grant, or undefined if the text is not v2, was changed, or was sealed for another ID or under another key. */
export function openGrant(key: Buffer, githubId: number, sealed: string): Grant | undefined {
  const parts = SEALED.exec(sealed);
  if (!parts) return undefined;
  let plain: string;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(parts[1] ?? "", "base64url"));
    decipher.setAAD(Buffer.from(String(githubId), "utf8"));
    decipher.setAuthTag(Buffer.from(parts[3] ?? "", "base64url"));
    plain = Buffer.concat([decipher.update(Buffer.from(parts[2] ?? "", "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(plain);
    if (typeof value !== "object" || value === null) return undefined;
    const token: unknown = Reflect.get(value, "token");
    const expiresAt: unknown = Reflect.get(value, "expiresAt");
    if (typeof token !== "string" || !PRINTABLE.test(token)) return undefined;
    if (expiresAt !== null && !(typeof expiresAt === "number" && Number.isFinite(expiresAt))) return undefined;
    const scopes: unknown = Reflect.get(value, "scopes");
    if (scopes === undefined) return { token, expiresAt };
    if (scopes === null) return { token, expiresAt, scopes };
    if (!Array.isArray(scopes) || scopes.length > SCOPE_LIMIT || !scopes.every((s) => typeof s === "string" && SCOPE.test(s))) return undefined;
    return { token, expiresAt, scopes: scopes.map(String) };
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
  const schedule = options.schedule ?? ((ms: number) => ms);
  const secret = await secretOf(join(options.dataDir, SECRET_KEY_FILE));
  const sealKey = derive(secret, "token sealing");
  const formKey = derive(secret, "form token");
  const oauthOrigin = new URL(github.oauthUrl).origin;

  const users = new Map<number, KnownUser>();
  let sessions: BrowserSessionEntry[];
  try {
    for (const user of await store.loadUsers()) users.set(user.githubId, { login: user.login, avatarUrl: user.avatarUrl, sealedToken: user.sealedToken });
    sessions = await store.loadBrowserSessions();
  } catch (error) {
    throw new IdentityProblem(`archon-lite: could not load the saved sign-ins (${codeOf(error)}).`);
  }
  /** Sign-ins by the hash of their sign-in cookie. */
  const pending = new Map<string, Pending>();
  /** Device-code requests on their way to GitHub, counted against PENDING_LIMIT. */
  let starting = 0;
  let closed = false;
  const shutdown = new AbortController();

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
  const keyOf = (cookie: string | undefined) => (cookie !== undefined && RANDOM_TEXT.test(cookie) ? hashOf(cookie) : undefined);

  async function call(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, { ...init, redirect: "error", signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), shutdown.signal]) });
    } catch (error) {
      const name = typeof error === "object" && error !== null && "name" in error ? error.name : "";
      throw new SignInFailure(name === "TimeoutError" || name === "AbortError" ? "timeout" : "unreachable", true);
    }
  }

  async function json(response: Response, what: string): Promise<object> {
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new SignInFailure(`${what}-http-${response.status}`, response.status >= 500);
    }
    let value: unknown;
    try {
      value = await response.json();
    } catch (error) {
      const name = typeof error === "object" && error !== null && "name" in error ? error.name : "";
      if (name === "TimeoutError" || name === "AbortError") throw new SignInFailure("timeout", true);
      throw new SignInFailure(`${what}-not-json`);
    }
    if (typeof value !== "object" || value === null) throw new SignInFailure(`${what}-not-json`);
    return value;
  }

  const form = (fields: Record<string, string>): RequestInit => ({
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", "User-Agent": USER_AGENT },
    body: new URLSearchParams(fields).toString(),
  });

  /** GitHub's verification link, only on the OAuth URL's own origin and without credentials. */
  function verificationLink(value: unknown): string | undefined {
    if (typeof value !== "string" || value.length > 2048) return undefined;
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return undefined;
    }
    if (url.origin !== oauthOrigin || url.username !== "" || url.password !== "") return undefined;
    return url.href;
  }

  /** The device-code answer, checked (C-10); undefined if any part is unsafe. */
  function deviceAnswer(reply: object): (Omit<Pending, "outcome" | "githubId" | "timer" | "expiresAt"> & { lifetimeMs: number }) | undefined {
    const deviceCode: unknown = Reflect.get(reply, "device_code");
    const userCode: unknown = Reflect.get(reply, "user_code");
    const verificationUri = verificationLink(Reflect.get(reply, "verification_uri"));
    const expiresIn: unknown = Reflect.get(reply, "expires_in");
    const interval: unknown = Reflect.get(reply, "interval") ?? DEFAULT_INTERVAL_S;
    if (typeof deviceCode !== "string" || !PRINTABLE.test(deviceCode)) return undefined;
    if (typeof userCode !== "string" || !USER_CODE.test(userCode)) return undefined;
    if (verificationUri === undefined || !positiveInteger(expiresIn)) return undefined;
    if (!positiveInteger(interval) || interval > 60) return undefined;
    return { deviceCode, userCode, verificationUri, lifetimeMs: Math.min(expiresIn * 1000, SIGNIN_LIFETIME_MS), intervalMs: interval * 1000 };
  }

  /** Whose token this is, and the scopes GitHub grants it (`X-OAuth-Scopes`), from GitHub's /user. */
  async function accountOf(token: string): Promise<{ account: User; scopes: string[] | null }> {
    const response = await call(`${base(github.apiUrl)}/user`, {
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "User-Agent": USER_AGENT },
    });
    const profile = await json(response, "user");
    const githubId: unknown = Reflect.get(profile, "id");
    const login: unknown = Reflect.get(profile, "login");
    const avatar: unknown = Reflect.get(profile, "avatar_url");
    if (!isGithubId(githubId) || typeof login !== "string" || login === "" || login.length > 100) throw new SignInFailure("user-wrong-shape");
    return {
      account: { githubId, login, avatarUrl: typeof avatar === "string" && avatar.length <= 2048 ? avatar : "" },
      scopes: scopesOf(response.headers.get("x-oauth-scopes")),
    };
  }

  /** Ends a sign-in's poller with its outcome, logging a fixed code for anything but success. */
  function end(entry: Pending, outcome: Exclude<Outcome, "pending" | "ready">, code: string = outcome): void {
    clearTimeout(entry.timer);
    entry.timer = undefined;
    entry.outcome = outcome;
    log(outcome === "not-admitted" ? "sign-in not admitted" : `sign-in failed: ${code}`);
  }

  /** Waits GitHub's interval, then asks once; never two requests of one sign-in at a time (A-23). */
  function wait(entry: Pending): void {
    if (closed || entry.outcome !== "pending") return;
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      void ask(entry);
    }, schedule(entry.intervalMs));
    entry.timer.unref();
  }

  async function ask(entry: Pending): Promise<void> {
    if (closed || entry.outcome !== "pending") return;
    if (now() >= entry.expiresAt) return end(entry, "expired");
    let reply: object;
    try {
      reply = await json(
        await call(`${base(github.oauthUrl)}/login/oauth/access_token`, form({ client_id: github.clientId, device_code: entry.deviceCode, grant_type: DEVICE_GRANT_TYPE })),
        "token",
      );
    } catch (error) {
      if (closed || entry.outcome !== "pending") return;
      if (error instanceof SignInFailure && error.retry) return wait(entry);
      return end(entry, "failed", error instanceof SignInFailure ? error.code : "error");
    }
    if (closed || entry.outcome !== "pending") return;
    const problem: unknown = Reflect.get(reply, "error");
    if (problem !== undefined) {
      if (problem === "authorization_pending") return wait(entry);
      if (problem === "slow_down") {
        entry.intervalMs += SLOW_DOWN_MS;
        return wait(entry);
      }
      if (problem === "expired_token") return end(entry, "expired");
      if (problem === "access_denied") return end(entry, "denied");
      return end(entry, "failed", typeof problem === "string" && /^[a-z_]{1,40}$/.test(problem) ? `token-${problem}` : "token-error");
    }
    const token: unknown = Reflect.get(reply, "access_token");
    if (typeof token !== "string" || !PRINTABLE.test(token)) return end(entry, "failed", "token-refused");
    const expiresIn: unknown = Reflect.get(reply, "expires_in");
    const expiresAt = positiveInteger(expiresIn) ? now() + expiresIn * 1000 : null;
    let account: User;
    let scopes: string[] | null;
    try {
      ({ account, scopes } = await accountOf(token));
    } catch (error) {
      if (closed || entry.outcome !== "pending") return;
      return end(entry, "failed", error instanceof SignInFailure ? error.code : "error");
    }
    if (closed || entry.outcome !== "pending") return;
    if (account.githubId !== ownerId) return end(entry, "not-admitted"); // its token is dropped here, unstored (A-23)
    // What the API grants the token; else what the token answer said was granted (T-06).
    scopes ??= scopesOf(Reflect.get(reply, "scope"));
    // The grant is stored at once; the browser session waits for the browser (C-10).
    const sealedToken = sealGrant(sealKey, account.githubId, { token, expiresAt, scopes });
    users.set(account.githubId, { login: account.login, avatarUrl: account.avatarUrl, sealedToken });
    entry.githubId = account.githubId;
    entry.outcome = "ready";
    log(scopesLine(scopes, "sign-in"));
    const stored: StoredUser = { ...account, sealedToken, updatedAt: new Date(now()).toISOString() };
    try {
      await saveGrant(stored);
    } catch (error) {
      // The grant holds until the next restart (C-10, A-18).
      log(`sign-in save failed: ${codeOf(error)}`);
    }
  }

  /**
   * Grant writes reach the store one at a time, in order, and a write whose grant a newer one has
   * replaced in memory is skipped, so the newest grant is the one a restart finds (T-06).
   */
  let grantWrites: Promise<unknown> = Promise.resolve();
  function saveGrant(user: StoredUser): Promise<void> {
    const write = grantWrites.then(() => (users.get(user.githubId)?.sealedToken === user.sealedToken ? store.saveUser(user) : undefined));
    grantWrites = write.catch(() => {});
    return write;
  }

  /** Forgets sign-ins whose code has expired, stopping their pollers. */
  function prune(): void {
    const at = now();
    for (const [key, entry] of pending) {
      if (entry.expiresAt > at) continue;
      clearTimeout(entry.timer);
      if (entry.outcome === "pending") end(entry, "expired");
      pending.delete(key);
    }
  }

  /** A new browser session for the admitted account, stored by hash only. */
  async function newSession(githubId: number): Promise<Polled> {
    const user = admitted(githubId);
    if (!user) return { status: "failed" };
    const at = now();
    const sessionCookie = random();
    const entry: BrowserSessionEntry = { hash: hashOf(sessionCookie), githubId, expiresAt: at + SESSION_LIFETIME_MS };
    sessions = [...sessions.filter((e) => e.expiresAt > at), entry];
    try {
      await store.addBrowserSession(entry);
    } catch (error) {
      // This browser stays signed in until the next restart (C-10, A-18).
      log(`sign-in save failed: ${codeOf(error)}`);
    }
    return { status: "signed-in", sessionCookie, user };
  }

  /**
   * A grant sealed before scopes were recorded is checked once, in the background, with the GET
   * /user that sign-in makes (T-06): the scopes GitHub reports are sealed with it and logged. The
   * token, expiry and profile stay as they are; a failure logs a code and the next start asks again.
   */
  async function checkScopes(githubId: number, sealed: string, grant: Grant): Promise<void> {
    let found: { account: User; scopes: string[] | null };
    try {
      found = await accountOf(grant.token);
    } catch (error) {
      if (!closed) log(`github scopes check failed: ${error instanceof SignInFailure ? error.code : "error"}`);
      return;
    }
    if (closed) return;
    if (found.account.githubId !== githubId) return log("github scopes check failed: user-mismatch");
    const known = users.get(githubId);
    if (known?.sealedToken !== sealed) return; // a new sign-in replaced the grant meanwhile
    const sealedToken = sealGrant(sealKey, githubId, { ...grant, scopes: found.scopes });
    users.set(githubId, { ...known, sealedToken });
    log(scopesLine(found.scopes, "stored grant"));
    try {
      await saveGrant({ githubId, login: known.login, avatarUrl: known.avatarUrl, sealedToken, updatedAt: new Date(now()).toISOString() });
    } catch (error) {
      log(`github scopes save failed: ${codeOf(error)}`);
    }
  }

  // Only the owner's grant is ever checked; another account's stored token is never sent (A-19).
  const owner = users.get(ownerId);
  if (owner !== undefined) {
    const grant = openGrant(sealKey, ownerId, owner.sealedToken);
    if (grant !== undefined && grant.scopes === undefined && (grant.expiresAt === null || grant.expiresAt > now())) void checkScopes(ownerId, owner.sealedToken, grant);
  }

  return {
    async begin() {
      if (closed) return "failed";
      prune();
      const waiting = [...pending.values()].filter((e) => e.outcome === "pending").length + starting;
      if (waiting >= PENDING_LIMIT || pending.size + starting >= ENTRY_LIMIT) return "busy";
      starting++;
      let answer: ReturnType<typeof deviceAnswer>;
      try {
        answer = deviceAnswer(await json(await call(`${base(github.oauthUrl)}/login/device/code`, form({ client_id: github.clientId, scope: SCOPES })), "device-code"));
      } catch (error) {
        if (!closed) log(`sign-in failed: ${error instanceof SignInFailure ? error.code : "error"}`);
        return "failed";
      } finally {
        starting--;
      }
      if (closed) return "failed";
      if (answer === undefined) {
        log("sign-in failed: device-code-unsafe");
        return "failed";
      }
      const signinCookie = random();
      const { lifetimeMs, ...rest } = answer;
      const entry: Pending = { ...rest, expiresAt: now() + lifetimeMs, outcome: "pending", githubId: undefined, timer: undefined };
      pending.set(hashOf(signinCookie), entry);
      wait(entry);
      return { signinCookie, userCode: entry.userCode, verificationUri: entry.verificationUri, expiresInMs: lifetimeMs };
    },

    async poll(signinCookie) {
      const key = keyOf(signinCookie);
      const entry = key === undefined ? undefined : pending.get(key);
      if (key === undefined || entry === undefined) {
        log("sign-in failed: no-pending-sign-in");
        return { status: "failed" };
      }
      if (entry.outcome === "pending") {
        if (now() < entry.expiresAt) return { status: "pending", userCode: entry.userCode, verificationUri: entry.verificationUri };
        end(entry, "expired");
      }
      pending.delete(key); // a result is handed out once (A-23)
      if (entry.outcome === "ready" && entry.githubId !== undefined) return newSession(entry.githubId);
      return { status: entry.outcome === "ready" || entry.outcome === "pending" ? "failed" : entry.outcome };
    },

    peek(signinCookie) {
      const key = keyOf(signinCookie);
      const entry = key === undefined ? undefined : pending.get(key);
      if (entry?.outcome === "pending" && now() < entry.expiresAt) return "pending";
      return entry?.outcome === "ready" ? "ready" : "failed";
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
      const grant = known ? openGrant(sealKey, githubId, known.sealedToken) : undefined;
      if (grant === undefined) return undefined;
      return grant.expiresAt !== null && grant.expiresAt <= now() ? "expired" : grant.token;
    },

    profileFor(githubId) {
      const known = users.get(githubId);
      return known ? { login: known.login } : undefined;
    },

    close() {
      closed = true;
      shutdown.abort();
      for (const entry of pending.values()) clearTimeout(entry.timer);
      pending.clear();
    },
  };
}
