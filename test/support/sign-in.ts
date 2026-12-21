// Sign-in helpers for tests: the owner and a stranger on the fake GitHub (C-11), and the whole
// device flow over plain HTTP or HTTPS, as a browser and the person at GitHub would follow it.
import type { Agent } from "../../src/agent/agent.ts";
import { openIdentity } from "../../src/identity/identity.ts";
import type { GitHubSettings, Identity, User } from "../../src/identity/identity.ts";
import { sessionsFolder, startServer } from "../../src/main.ts";
import type { RunningServer, ServerOptions, TlsPair } from "../../src/main.ts";
import { createFileStore } from "../../src/store/file-store.ts";
import { SESSION_COOKIE, SIGNIN_COOKIE } from "../../src/web/web.ts";
import { createFakeRunner } from "./fake-runner.ts";
import { startFakeGitHub } from "./fake-github.ts";
import type { FakeGitHub, FakeGitHubUser } from "./fake-github.ts";
import { inertWorkspaces } from "./git-fixture.ts";
import { onFreePort, request } from "./server-fixture.ts";
import type { HttpResult, RequestOptions } from "./server-fixture.ts";
import { OWNER_ID } from "./store-records.ts";

export const OWNER: FakeGitHubUser = { id: OWNER_ID, login: "owner-octo", avatar_url: "" };
export const STRANGER: FakeGitHubUser = { id: 777, login: "stranger", avatar_url: "" };
export const CLIENT_ID = "Iv1.test-client";
/** Identity's one line when the owner signs in through the fake GitHub, which grants the scopes asked for (T-06). */
export const SCOPES_LINE = "github scopes: read:org repo (sign-in)";

/** Polls tests' Identity at once instead of after GitHub's interval (identity.test.ts checks the interval itself). */
export const FAST_POLL = (_ms: number) => 10;

/** Starts the fake GitHub on a free port in range. */
export async function startGitHub(users: FakeGitHubUser[] = [OWNER, STRANGER], host = "127.0.0.1"): Promise<FakeGitHub> {
  const { value } = await onFreePort((port) => startFakeGitHub({ host, port, clientId: CLIENT_ID, users }));
  return value;
}

/** Where no GitHub answers (the discard port): for servers whose tests never sign in. */
export const NO_GITHUB = "http://127.0.0.1:9";

/** Identity's GitHub settings, pointing at the fake (or nowhere). */
export function gitHubSettings(github: FakeGitHub | undefined): GitHubSettings {
  const url = github?.url ?? NO_GITHUB;
  return { clientId: CLIENT_ID, oauthUrl: url, apiUrl: url };
}

export interface TestServerOptions {
  port: number;
  agent: Agent;
  dataDir: string;
  host?: string;
  /** Serve HTTPS with this pair (see tls.ts). */
  tls?: TlsPair;
  log?: (line: string) => void;
  checkpointMs?: number;
  /** What Main would otherwise measure (C-01's test seam). */
  capacity?: ServerOptions["capacity"];
  /** The fake GitHub to sign in with. */
  github?: FakeGitHub;
}

/** startServer over the file store and Identity in `dataDir`, as runCli wires them; frees the store if it fails. */
export async function startTestServer(options: TestServerOptions): Promise<RunningServer> {
  const host = options.host ?? "127.0.0.1";
  const log = options.log ?? (() => {});
  const folder = sessionsFolder(options.dataDir);
  const store = createFileStore(folder, { ownerId: OWNER_ID, log });
  let identity: Identity | undefined;
  try {
    identity = await openIdentity({ dataDir: options.dataDir, store, github: gitHubSettings(options.github), ownerId: OWNER_ID, log, schedule: FAST_POLL });
    return await startServer({ ...options, host, log, store, identity, git: inertWorkspaces(), container: createFakeRunner(), sessionsFolder: folder });
  } catch (error) {
    identity?.close();
    await store.close();
    throw error;
  }
}

/** The value of cookie `name` among a response's Set-Cookie headers, with its attributes. */
export function setCookieOf(result: HttpResult, name: string): { value: string; attributes: string } | undefined {
  for (const line of result.headers["set-cookie"] ?? []) {
    const [pair = "", ...rest] = line.split(";");
    const at = pair.indexOf("=");
    if (pair.slice(0, at).trim() === name) return { value: pair.slice(at + 1).trim(), attributes: rest.join(";").trim() };
  }
  return undefined;
}

/** The user code and verification link a device page shows. */
export function deviceCodeOf(page: string): { userCode: string; verificationUri: string } | undefined {
  const code = /<p class="user-code"><code>([^<]+)<\/code><\/p>/.exec(page)?.[1];
  const link = /<a class="verification" href="([^"]+)"/.exec(page)?.[1];
  if (code === undefined || link === undefined) return undefined;
  return { userCode: code, verificationUri: link.replaceAll("&amp;", "&") };
}

export interface SignInResult {
  /** The server's last answer on GET /signin/device. */
  final: HttpResult;
  /** The new session cookie's value, when the server set one. */
  cookie?: string;
  /** The sign-in cookie the server handed out at the start. */
  signinCookie: string;
  /** The code the device page showed. */
  userCode: string;
  /** The answer to POST /auth/github. */
  start: HttpResult;
}

export interface SignInOptions {
  /** Cancel at GitHub instead of authorizing. */
  deny?: boolean;
  /** Approve as this GitHub user instead of the fake's approver. */
  as?: number;
  /** Don't decide at GitHub at all (the code then expires or a test decides). */
  undecided?: boolean;
  /** Sends this sign-in cookie on GET /signin/device instead of the one handed out (null: none). */
  signinCookie?: string | null;
}

const STATUS_DEADLINE_MS = 5000;

/** Waits until /signin/device/status stops answering "pending" for this sign-in cookie (bounded). */
export async function waitSettled(port: number, signinCookie: string, at: Pick<RequestOptions, "address" | "authority" | "ca"> = {}): Promise<string> {
  const deadline = Date.now() + STATUS_DEADLINE_MS;
  for (;;) {
    const res = await request(port, { ...at, path: "/signin/device/status", headers: { Cookie: `${SIGNIN_COOKIE}=${signinCookie}` } });
    const status: unknown = res.status === 200 ? Reflect.get(JSON.parse(res.body) as object, "status") : undefined;
    if (status !== "pending") return String(status);
    if (Date.now() > deadline) throw new Error("sign-in still pending");
    await new Promise((r) => setTimeout(r, 15));
  }
}

/**
 * POST /auth/github, read the code off GET /signin/device, approve (or cancel) it at the fake
 * GitHub, wait for the status endpoint, then GET /signin/device as the page's script would.
 */
export async function signInFlow(
  port: number,
  github: FakeGitHub,
  options: SignInOptions = {},
  at: Pick<RequestOptions, "address" | "authority" | "ca"> = {},
): Promise<SignInResult> {
  const start = await request(port, { ...at, method: "POST", path: "/auth/github", form: {} });
  if (start.status !== 303 || start.headers.location !== "/signin/device") throw new Error(`sign-in did not start: ${start.status}`);
  const handed = setCookieOf(start, SIGNIN_COOKIE)?.value;
  if (!handed) throw new Error("no sign-in cookie");
  const page = await request(port, { ...at, path: "/signin/device", headers: { Cookie: `${SIGNIN_COOKIE}=${handed}` } });
  const shown = deviceCodeOf(page.body);
  if (page.status !== 200 || !shown) throw new Error(`no device page: ${page.status}`);
  if (!options.undecided && !github.approve(shown.userCode, { deny: options.deny, as: options.as })) throw new Error("fake GitHub refused the code");
  if (!options.undecided) await waitSettled(port, handed, at);
  const sent = options.signinCookie === undefined ? handed : options.signinCookie;
  const final = await request(port, { ...at, path: "/signin/device", headers: sent === null ? {} : { Cookie: `${SIGNIN_COOKIE}=${sent}` } });
  return { final, cookie: setCookieOf(final, SESSION_COOKIE)?.value || undefined, signinCookie: handed, userCode: shown.userCode, start };
}

/** The Cookie header for a browser session. */
export const sessionCookieHeader = (cookie: string) => `${SESSION_COOKIE}=${cookie}`;

/** A stand-in Identity for handler-level tests: one fixed browser session, always the owner's. */
export function stubIdentity(user: User = { githubId: OWNER_ID, login: OWNER.login, avatarUrl: "" }): { identity: Identity; cookie: string } {
  const cookie = "S".repeat(43);
  let signedIn = true;
  const identity: Identity = {
    begin: async () => "failed",
    poll: async () => ({ status: "failed" }),
    peek: () => "failed",
    check: (value) => (signedIn && value === cookie ? user : undefined),
    formToken: () => "F".repeat(43),
    async signOut(value, formToken) {
      if (!signedIn || value !== cookie || formToken !== "F".repeat(43)) return false;
      signedIn = false;
      return true;
    },
    tokenFor: (githubId) => (githubId === user.githubId ? STUB_TOKEN : undefined),
    profileFor: (githubId) => (githubId === user.githubId ? { login: user.login } : undefined),
    close: () => {},
  };
  return { identity, cookie };
}

/** The GitHub token the stub Identity holds for its user (fake). */
export const STUB_TOKEN = "gho_stub_test_token_0000000000";
