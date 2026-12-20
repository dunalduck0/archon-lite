// Sign-in helpers for tests: the owner and a stranger on the fake GitHub (C-11), a client secret
// file, and the whole OAuth round trip over plain HTTP, as a browser would follow it.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Agent } from "../../src/agent/agent.ts";
import { openIdentity } from "../../src/identity/identity.ts";
import type { GitHubSettings, Identity, User } from "../../src/identity/identity.ts";
import { sessionsFolder, startServer } from "../../src/main.ts";
import type { RunningServer, TlsPair } from "../../src/main.ts";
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
export const CLIENT_SECRET = "test-client-secret-1234567890";
export const SECRET_FILE = "github-client-secret";

/** Writes the client secret file into `folder` and returns its path. */
export async function writeClientSecret(folder: string, secret = CLIENT_SECRET): Promise<string> {
  const file = join(folder, SECRET_FILE);
  await writeFile(file, `${secret}\n`, "utf8");
  return file;
}

/** Starts the fake GitHub on a free port in range; set `redirectUri` once the server's port is known. */
export async function startGitHub(users: FakeGitHubUser[] = [OWNER, STRANGER], host = "127.0.0.1"): Promise<FakeGitHub> {
  const { value } = await onFreePort((port) =>
    startFakeGitHub({ host, port, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirectUri: "http://127.0.0.1/unset", users }),
  );
  return value;
}

/** Where no GitHub answers (the discard port): for servers whose tests never sign in. */
export const NO_GITHUB = "http://127.0.0.1:9";

/** Identity's GitHub settings for a server on host:port, pointing at the fake (or nowhere). */
export function gitHubSettings(github: FakeGitHub | undefined, host: string, port: number, scheme: "http" | "https" = "http"): GitHubSettings {
  const url = github?.url ?? NO_GITHUB;
  return { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, oauthUrl: url, apiUrl: url, redirectUri: `${scheme}://${host}:${port}/auth/github/callback` };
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
  /** The fake GitHub to sign in with; its redirect URI is pointed at this server. */
  github?: FakeGitHub;
}

/** startServer over the file store and Identity in `dataDir`, as runCli wires them; frees the store if it fails. */
export async function startTestServer(options: TestServerOptions): Promise<RunningServer> {
  const host = options.host ?? "127.0.0.1";
  const log = options.log ?? (() => {});
  const scheme = options.tls ? "https" : "http";
  if (options.github) options.github.redirectUri = `${scheme}://${host}:${options.port}/auth/github/callback`;
  const folder = sessionsFolder(options.dataDir);
  const store = createFileStore(folder, { ownerId: OWNER_ID, log });
  try {
    const identity = await openIdentity({ dataDir: options.dataDir, store, github: gitHubSettings(options.github, host, options.port, scheme), ownerId: OWNER_ID, log });
    return await startServer({ ...options, host, log, store, identity, git: inertWorkspaces(), container: createFakeRunner(), sessionsFolder: folder });
  } catch (error) {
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

export interface SignInResult {
  /** The server's answer to the callback. */
  callback: HttpResult;
  /** The new session cookie's value, when the callback set one. */
  cookie?: string;
  /** The sign-in cookie the server handed out at the start. */
  signinCookie: string;
  /** The authorize URL the server redirected to. */
  authorizeUrl: URL;
}

export interface SignInOptions {
  /** Cancel at GitHub instead of authorizing. */
  deny?: boolean;
  /** Rewrites the callback query before it is sent back (e.g. a changed state). */
  alter?: (query: URLSearchParams) => void;
  /** Sends this sign-in cookie on the callback instead of the one handed out. */
  signinCookie?: string | null;
}

/** POST /auth/github, authorize at the fake GitHub, and follow its redirect back, as a browser would. */
export async function signInFlow(
  port: number,
  github: FakeGitHub,
  options: SignInOptions = {},
  at: Pick<RequestOptions, "address" | "authority" | "ca"> = {},
): Promise<SignInResult> {
  const start = await request(port, { ...at, method: "POST", path: "/auth/github", form: {} });
  if (start.status !== 303 || typeof start.headers.location !== "string") throw new Error(`sign-in did not start: ${start.status}`);
  const handed = setCookieOf(start, SIGNIN_COOKIE)?.value;
  if (!handed) throw new Error("no sign-in cookie");
  const authorizeUrl = new URL(start.headers.location);
  const fields = Object.fromEntries(authorizeUrl.searchParams);
  if (options.deny) fields.deny = "1";
  const github302 = await request(github.port, { address: new URL(github.url).hostname, path: "/login/oauth/authorize", form: fields });
  if (github302.status !== 302 || typeof github302.headers.location !== "string") throw new Error(`fake GitHub refused: ${github302.status} ${github302.body}`);
  const back = new URL(github302.headers.location);
  options.alter?.(back.searchParams);
  const sent = options.signinCookie === undefined ? handed : options.signinCookie;
  const callback = await request(port, {
    ...at,
    path: `${back.pathname}?${back.searchParams.toString()}`,
    headers: sent === null ? {} : { Cookie: `${SIGNIN_COOKIE}=${sent}` },
  });
  return { callback, cookie: setCookieOf(callback, SESSION_COOKIE)?.value || undefined, signinCookie: handed, authorizeUrl };
}

/** The Cookie header for a browser session. */
export const sessionCookieHeader = (cookie: string) => `${SESSION_COOKIE}=${cookie}`;

/** A stand-in Identity for handler-level tests: one fixed browser session, always the owner's. */
export function stubIdentity(user: User = { githubId: OWNER_ID, login: OWNER.login, avatarUrl: "" }): { identity: Identity; cookie: string } {
  const cookie = "S".repeat(43);
  let signedIn = true;
  const identity: Identity = {
    begin: () => ({ authorizeUrl: `${NO_GITHUB}/login/oauth/authorize`, signinCookie: "P".repeat(43) }),
    finish: async () => "failed",
    check: (value) => (signedIn && value === cookie ? user : undefined),
    formToken: () => "F".repeat(43),
    async signOut(value, formToken) {
      if (!signedIn || value !== cookie || formToken !== "F".repeat(43)) return false;
      signedIn = false;
      return true;
    },
    tokenFor: (githubId) => (githubId === user.githubId ? STUB_TOKEN : undefined),
  };
  return { identity, cookie };
}

/** The GitHub token the stand-in Identity holds for its user (fake). */
export const STUB_TOKEN = "gho_stub_test_token_0000000000";
