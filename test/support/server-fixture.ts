// Reusable server fixture (ports 4100–4109 and 4120–4199), on loopback unless a host is given.
// Starts the real server with the real C-04 adapter over the scripted SDK in a disposable data
// folder, waits for GET /healthz, can restart it in place, and on close frees everything it
// owns, including the data folder.
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { mkdir } from "node:fs/promises";
import { IncomingMessage, request as httpRequest } from "node:http";
import type { IncomingHttpHeaders, Server, ServerResponse } from "node:http";
import { createServer as createNetServer } from "node:net";
import type { Socket } from "node:net";
import { createServer } from "node:http";
import { createCopilotAgent } from "../../src/agent/copilot.ts";
import type { Agent } from "../../src/agent/agent.ts";
import { agentFolders, startServer } from "../../src/main.ts";
import type { RunningServer } from "../../src/main.ts";
import { testDataDir } from "./isolation.ts";
import type { ScriptedAgentOptions } from "./scripted-agent.ts";
import { createScriptedSdk, sdkScript } from "./scripted-sdk.ts";
import type { ScriptedSdk, ScriptedSdkOptions } from "./scripted-sdk.ts";

export const PORT_MIN = 4100;
export const PORT_MAX = 4199;
/** Left free for a manually started server while tests run. */
const RESERVED = { min: 4110, max: 4119 };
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
  /** Form fields, sent url-encoded. */
  form?: Record<string, string>;
  /** Raw body (instead of form). */
  body?: string | Buffer;
  /** The IPv4 address to connect to. Default 127.0.0.1. */
  address?: string;
  /** The address the default Host and Origin name. Default: `address`. */
  authority?: string;
}

/** One request on a fresh connection, with Host (and Origin for posts) naming the server by default. */
export function request(port: number, options: RequestOptions = {}): Promise<HttpResult> {
  const method = options.method ?? (options.form || options.body !== undefined ? "POST" : "GET");
  const body = options.form ? new URLSearchParams(options.form).toString() : options.body;
  const address = options.address ?? "127.0.0.1";
  const authority = `${options.authority ?? address}:${port}`;
  const defaults: Record<string, string | undefined> = { Host: authority };
  if (method === "POST") {
    defaults.Origin = `http://${authority}`;
    defaults["Content-Type"] = "application/x-www-form-urlencoded";
  }
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries({ ...defaults, ...options.headers })) {
    if (value !== undefined) headers[name] = value;
  }
  if (body !== undefined) headers["Content-Length"] = String(Buffer.byteLength(body));
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: address, port, method, path: options.path ?? "/", headers, agent: false, timeout: REQUEST_TIMEOUT_MS },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error(`request timed out: ${method} ${options.path ?? "/"}`)));
    req.on("error", reject);
    req.end(body);
  });
}

function shuffledPorts(): number[] {
  const ports: number[] = [];
  for (let p = PORT_MIN; p <= PORT_MAX; p++) if (p < RESERVED.min || p > RESERVED.max) ports.push(p);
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
  throw new Error(`no free port in ${PORT_MIN}–${PORT_MAX} outside ${RESERVED.min}–${RESERVED.max}`);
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

/** Waits until GET /healthz answers 200 (C-02 readiness, open without a key). */
async function waitReady(port: number, address: string): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  for (;;) {
    try {
      const res = await request(port, { address, path: "/healthz" });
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
  agent: FixtureAgent;
  /** The scripted SDK under the real adapter. */
  sdk: ScriptedSdk;
  /** The disposable data folder (removed on close). */
  dataDir: string;
  /** Console lines from Sessions and Web. */
  logs: string[];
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
  /** The address to listen on; anything but 127.0.0.1 turns on the access key (C-06). */
  host?: string;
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
  const host = options.host ?? "127.0.0.1";
  let closed = false;
  let server: RunningServer;
  let port: number;
  const launch = (p: number): Promise<RunningServer> => {
    const adapter = createCopilotAgent({ ...folders, createClient: sdk.createClient });
    closed = false;
    const agent: Agent = {
      openConversation: (open) => adapter.openConversation(open),
      async close() {
        closed = true;
        await adapter.close();
      },
    };
    return startServer({ host, port: p, agent, dataDir: data.dir, log: (line) => logs.push(line), checkpointMs: options.checkpointMs });
  };
  try {
    await mkdir(folders.copilotHome);
    await mkdir(folders.workingDirectory);
    ({ port, value: server } = await onFreePort<RunningServer>(launch));
  } catch (error) {
    await data.remove();
    throw error;
  }
  const streams = watchEventStreams(port);
  try {
    if (server.url !== `http://${host}:${port}`) throw new Error(`unexpected server URL ${server.url}`);
    await waitReady(port, host);
  } catch (error) {
    streams.stop();
    await server.close();
    await data.remove();
    throw error;
  }
  return {
    url: server.url,
    host,
    port,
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
    request: (requestOptions) => request(port, { address: host, ...requestOptions }),
    dropEventStreams: () => streams.drop(),
    async restart() {
      await server.close();
      await assertPortReleased(port, host);
      server = await launch(port);
      await waitReady(port, host);
    },
    async close() {
      streams.stop();
      await server.close();
      await assertPortReleased(port, host);
      await data.remove();
    },
  };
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
