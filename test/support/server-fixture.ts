// Reusable server fixture (ports 4100–4109 and 4120–4199), on loopback unless a host is given.
// Starts the fake GitHub (C-11) and the real server with the real C-04 adapter over the scripted
// SDK, the file store and Identity in a disposable data folder, waits for GET /healthz, signs the
// owner in (unless told not to), can restart it in place, and on close frees everything it owns,
// including the data folder.
import { randomUUID } from "node:crypto";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { IncomingMessage, request as httpRequest } from "node:http";
import type { IncomingHttpHeaders, Server, ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { createServer as createNetServer } from "node:net";
import type { Socket } from "node:net";
import { checkServerIdentity } from "node:tls";
import type { PeerCertificate } from "node:tls";
import { createServer } from "node:http";
import { createCopilotAgent } from "../../src/agent/copilot.ts";
import type { Agent } from "../../src/agent/agent.ts";
import { openIdentity } from "../../src/identity/identity.ts";
import { agentFolders, sessionsFolder, startServer } from "../../src/main.ts";
import type { RunningServer } from "../../src/main.ts";
import { createFileStore } from "../../src/store/file-store.ts";
import type { AppStore } from "../../src/store/store.ts";
import { openWorkspaces } from "../../src/workspaces/workspaces.ts";
import { createFakeRunner } from "./fake-runner.ts";
import type { FakeRunner } from "./fake-runner.ts";
import type { FakeGitHub, FakeGitHubUser } from "./fake-github.ts";
import { hostileError } from "./hostile.ts";
import { fileUrl, inertWorkspaces } from "./git-fixture.ts";
import { testDataDir } from "./isolation.ts";
import { FAST_POLL, OWNER, STRANGER, gitHubSettings, sessionCookieHeader, signInFlow, startGitHub } from "./sign-in.ts";
import type { ScriptedAgentOptions } from "./scripted-agent.ts";
import { createScriptedSdk, sdkScript } from "./scripted-sdk.ts";
import type { ScriptedSdk, ScriptedSdkOptions } from "./scripted-sdk.ts";
import { createTestCertificate } from "./tls.ts";
import type { TestCertificate } from "./tls.ts";

export const PORT_MIN = 4100;
export const PORT_MAX = 4199;
/** Left free for a manually started server while tests run. */
const RESERVED = { min: 4110, max: 4119 };
/** On the Fetch standard's bad-port list (sieve): fetch() and browsers refuse it, so no test server may use it. */
export const FETCH_BAD_PORT = 4190;
const READY_TIMEOUT_MS = 5000;
const REQUEST_TIMEOUT_MS = 5000;

export interface HttpResult {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface RequestOptions {
  method?: string;
  path?: string;
  /** Header overrides; undefined removes a default header. */
  headers?: Record<string, string | undefined>;
  /**
   * Form fields, sent url-encoded; undefined leaves a field out. A form with a prompt carries a
   * fresh request ID, as the pages' send forms do (C-02), unless it names `requestId` itself.
   */
  form?: Record<string, string | undefined>;
  /** Raw body (instead of form). */
  body?: string | Buffer;
  /** The IPv4 address to connect to. Default 127.0.0.1. */
  address?: string;
  /** The address the default Host and Origin name. Default: `address`. */
  authority?: string;
  /** HTTPS, trusting only this certificate (the server's own test certificate). Default: plain HTTP. */
  ca?: Buffer;
}

function formBody(form: Record<string, string | undefined>): string {
  const fields = "prompt" in form && !("requestId" in form) ? { ...form, requestId: randomUUID() } : form;
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(fields)) if (value !== undefined) params.append(name, value);
  return params.toString();
}

/** One request on a fresh connection, with Host (and Origin for posts) naming the server by default. */
export function request(port: number, options: RequestOptions = {}): Promise<HttpResult> {
  const method = options.method ?? (options.form || options.body !== undefined ? "POST" : "GET");
  const body = options.form ? formBody(options.form) : options.body;
  const address = options.address ?? "127.0.0.1";
  const authority = `${options.authority ?? address}:${port}`;
  const defaults: Record<string, string | undefined> = { Host: authority };
  if (method === "POST") {
    defaults.Origin = `${options.ca ? "https" : "http"}://${authority}`;
    defaults["Content-Type"] = "application/x-www-form-urlencoded";
  }
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries({ ...defaults, ...options.headers })) {
    if (value !== undefined) headers[name] = value;
  }
  if (body !== undefined) headers["Content-Length"] = String(Buffer.byteLength(body));
  return new Promise((resolve, reject) => {
    const target = { host: address, port, method, path: options.path ?? "/", headers, agent: false, timeout: REQUEST_TIMEOUT_MS };
    const onResponse = (res: IncomingMessage) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    };
    // The certificate is checked against the address connected to, whatever Host the test sends.
    const secure = { ca: options.ca, checkServerIdentity: (_host: string, cert: PeerCertificate) => checkServerIdentity(address, cert) };
    const req = options.ca ? httpsRequest({ ...target, ...secure }, onResponse) : httpRequest(target, onResponse);
    req.on("timeout", () => req.destroy(new Error(`request timed out: ${method} ${options.path ?? "/"}`)));
    req.on("error", reject);
    req.end(body);
  });
}

function shuffledPorts(): number[] {
  const ports: number[] = [];
  for (let p = PORT_MIN; p <= PORT_MAX; p++) if ((p < RESERVED.min || p > RESERVED.max) && p !== FETCH_BAD_PORT) ports.push(p);
  const start = Math.floor(Math.random() * ports.length);
  return [...ports.slice(start), ...ports.slice(0, start)];
}

function inUse(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  return code === "EADDRINUSE" || code === "EACCES";
}

/** Tries start(port) on ports in range until one is free. */
export async function onFreePort<T>(start: (port: number) => Promise<T>): Promise<{ port: number; value: T }> {
  for (const port of shuffledPorts()) {
    try {
      return { port, value: await start(port) };
    } catch (error) {
      if (!inUse(error)) throw error;
    }
  }
  throw new Error(`no free port in ${PORT_MIN}–${PORT_MAX} outside ${RESERVED.min}–${RESERVED.max} and ${FETCH_BAD_PORT}`);
}

/** Resolves when nothing listens on host:port any more (bounded). */
export async function assertPortReleased(port: number, host = "127.0.0.1"): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  for (;;) {
    try {
      await new Promise<void>((resolve, reject) => {
        const probe = createNetServer();
        probe.once("error", reject);
        probe.listen({ port, host, exclusive: true }, () => probe.close(() => resolve()));
      });
      return;
    } catch (error) {
      if (!inUse(error) || Date.now() > deadline) throw new Error(`port ${port} was not released`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}

/** Waits until GET /healthz answers 200 (C-02 readiness, open without a session), over HTTPS when `ca` is given. */
export async function waitReady(port: number, address: string, ca?: Buffer): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  for (;;) {
    try {
      const res = await request(port, { address, path: "/healthz", ca });
      if (res.status === 200) return;
    } catch {
      // not ready yet
    }
    if (Date.now() > deadline) throw new Error(`server on port ${port} did not become ready`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** What tests observe of the adapter: the prompts the SDK received and whether the adapter closed. */
export interface FixtureAgent {
  /** Prompts received, with the SDK session (in open order, from 1) that received each. */
  readonly sent: Array<{ conversation: number; prompt: string }>;
  readonly closed: boolean;
}

export interface Fixture {
  url: string;
  /** The address the server listens on (127.0.0.1 unless FixtureOptions.host). */
  host: string;
  port: number;
  /** The server's test certificate when it serves HTTPS; `request` trusts it. */
  ca: Buffer | undefined;
  agent: FixtureAgent;
  /** The scripted SDK under the real adapter. */
  sdk: ScriptedSdk;
  /** The disposable data folder (removed on close). */
  dataDir: string;
  /** Console lines from Sessions, Web, the store and Identity. */
  logs: string[];
  /** Main's `capacity: …` line from each start (C-01), kept apart from `logs`. */
  capacity: string[];
  /** While true, every session save fails with ECONNREFUSED, as a store whose database is down (Flow 5). */
  storeDown: boolean;
  /** The fake GitHub this server signs in with. */
  github: FakeGitHub;
  /** The signed-in owner's session cookie value, sent by `request` (undefined once signed out). */
  cookie: string | undefined;
  /** Signs the owner in again (or `approver`), keeping the new cookie for `request`. */
  signIn(): Promise<string>;
  /** A request to this server, carrying the session cookie unless `headers.Cookie` overrides it. */
  request(options?: RequestOptions): Promise<HttpResult>;
  /** Drops every open event-stream connection from the server side, as a network failure would. */
  dropEventStreams(): number;
  /**
   * Stops the server as Ctrl+C would, then starts a new server and adapter on the same port,
   * data folder and scripted SDK (whose sessions survive, as the runtime's do on disk).
   */
  restart(): Promise<void>;
  close(): Promise<void>;
}

export interface FixtureOptions extends ScriptedAgentOptions {
  /** Passed to the server: least time between partial-reply saves. */
  checkpointMs?: number;
  /** Passed to the scripted SDK: called on each resume; throw to fail it. */
  resumeSession?: ScriptedSdkOptions["resumeSession"];
  /** The address to listen on. Default 127.0.0.1. */
  host?: string;
  /** Serve HTTPS with a throwaway certificate. Default: only on a host other than 127.0.0.1 (A-20). */
  tls?: boolean;
  /** Sign the owner in at start. Default true. */
  signIn?: boolean;
  /** The fake GitHub's accounts; the first is the owner. Default: OWNER and STRANGER. */
  users?: FakeGitHubUser[];
  /** Passed to the server: how often open streams recheck their browser session. */
  streamRecheckMs?: number;
  /**
   * Real Workspaces (C-12) whose owners clone from these local `file:` URLs (A-08); any other
   * owner points at a missing local folder, so its clone fails. Default: inert Workspaces.
   */
  gitOwnerUrls?: Record<string, string>;
  /** The command runner (C-14). Default: a fresh fake runner. */
  runner?: FakeRunner;
  /** Passed to the server instead of measuring (C-01): the slots follow from it. */
  capacity?: { cores: number; memAvailableKiB: number };
}

/** Collects the sockets of event-stream requests to this port (Node's built-in HTTP diagnostics). */
function watchEventStreams(port: number): { drop(): number; stop(): void } {
  const sockets = new Set<Socket>();
  const onRequest = (message: unknown) => {
    const req = typeof message === "object" && message !== null && "request" in message ? message.request : undefined;
    if (!(req instanceof IncomingMessage) || req.socket.localPort !== port) return;
    if (!new URL(req.url ?? "/", "http://127.0.0.1").pathname.endsWith("/events")) return;
    sockets.add(req.socket);
    req.socket.once("close", () => sockets.delete(req.socket));
  };
  subscribe("http.server.request.start", onRequest);
  return {
    drop() {
      const count = sockets.size;
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      return count;
    },
    stop: () => unsubscribe("http.server.request.start", onRequest),
  };
}

/** Starts the real server (C-01) and adapter (C-04) over a scripted SDK on a free port in range. */
export async function startFixture(options: FixtureOptions = {}): Promise<Fixture> {
  const data = await testDataDir();
  const folders = agentFolders(data.dir);
  const sdk = createScriptedSdk({ ...sdkScript(options), resumeSession: options.resumeSession });
  const logs: string[] = [];
  const capacity: string[] = [];
  const host = options.host ?? "127.0.0.1";
  const certificate: TestCertificate | undefined = (options.tls ?? host !== "127.0.0.1") ? createTestCertificate([host]) : undefined;
  const ca = certificate?.cert;
  const scheme = certificate ? "https" : "http";
  const users = options.users ?? [OWNER, STRANGER];
  const ownerId = users[0]?.id ?? OWNER.id;
  const github = await startGitHub(users, host);
  let closed = false;
  let storeDown = false;
  let server: RunningServer;
  let port: number;
  const launch = async (p: number): Promise<RunningServer> => {
    const log = (line: string) => void (line.startsWith("capacity: ") ? capacity : logs).push(line);
    const files = createFileStore(sessionsFolder(data.dir), { ownerId, log });
    const store: AppStore = {
      ...files,
      save: (session, fence) => (storeDown ? Promise.reject(hostileError({ code: "ECONNREFUSED" })) : files.save(session, fence)),
    };
    const identity = await openIdentity({ dataDir: data.dir, store, github: gitHubSettings(github), ownerId, log, schedule: FAST_POLL });
    const adapter = createCopilotAgent({ ...folders, createClient: sdk.createClient });
    closed = false;
    const agent: Agent = {
      openConversation: (open) => adapter.openConversation(open),
      async close() {
        closed = true;
        await adapter.close();
      },
    };
    try {
      const git = options.gitOwnerUrls
        ? await openWorkspaces({ dataDir: data.dir, baseUrl: fileUrl(join(data.dir, "no-github")), ownerUrls: options.gitOwnerUrls, log })
        : inertWorkspaces();
      const container = options.runner ?? createFakeRunner();
      return await startServer({ host, port: p, tls: certificate, agent, dataDir: data.dir, store, identity, git, container, log, checkpointMs: options.checkpointMs, streamRecheckMs: options.streamRecheckMs, capacity: options.capacity });
    } catch (error) {
      identity.close();
      await adapter.close();
      await store.close();
      throw error;
    }
  };
  try {
    await mkdir(folders.copilotHome);
    await mkdir(folders.workingDirectory);
    ({ port, value: server } = await onFreePort<RunningServer>(launch));
  } catch (error) {
    await github.close();
    await data.remove();
    throw error;
  }
  const streams = watchEventStreams(port);
  const signIn = async (): Promise<string> => {
    const result = await signInFlow(port, github, {}, { address: host, ca });
    if (!result.cookie) throw new Error(`sign-in failed: ${result.final.status}`);
    fixture.cookie = result.cookie;
    return result.cookie;
  };
  const fixture: Fixture = {
    url: server.url,
    host,
    port,
    ca,
    agent: {
      get sent() {
        return sdk.sent;
      },
      get closed() {
        return closed;
      },
    },
    sdk,
    dataDir: data.dir,
    logs,
    capacity,
    get storeDown() {
      return storeDown;
    },
    set storeDown(down: boolean) {
      storeDown = down;
    },
    github,
    cookie: undefined,
    signIn,
    request: (requestOptions = {}) =>
      request(port, {
        address: host,
        ca,
        ...requestOptions,
        headers: { ...(fixture.cookie ? { Cookie: sessionCookieHeader(fixture.cookie) } : {}), ...requestOptions.headers },
      }),
    dropEventStreams: () => streams.drop(),
    async restart() {
      await server.close();
      await assertPortReleased(port, host);
      server = await launch(port);
      await waitReady(port, host, ca);
    },
    async close() {
      streams.stop();
      await server.close();
      await github.close();
      await assertPortReleased(port, host);
      await data.remove();
    },
  };
  try {
    if (server.url !== `${scheme}://${host}:${port}`) throw new Error(`unexpected server URL ${server.url}`);
    await waitReady(port, host, ca);
    if (options.signIn !== false) await signIn();
  } catch (error) {
    streams.stop();
    await server.close();
    await github.close();
    await data.remove();
    throw error;
  }
  return fixture;
}

/** Serves a bare request handler on a free port in range (for handler-level checks). */
export async function serveHandler(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ port: number; close(): Promise<void> }> {
  const { port, value: server } = await onFreePort<Server>(
    (p) =>
      new Promise((resolve, reject) => {
        const s = createServer(handler);
        s.once("error", reject);
        s.listen({ port: p, host: "127.0.0.1", exclusive: true }, () => resolve(s));
      }),
  );
  return {
    port,
    async close() {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
      await assertPortReleased(port);
    },
  };
}
