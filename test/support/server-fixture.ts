// Reusable loopback server fixture (ports 4100–4199 only). Starts the real server
// with the C-04 stand-in, waits for GET /, and on close frees everything it owns.
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { IncomingMessage, request as httpRequest } from "node:http";
import type { IncomingHttpHeaders, Server, ServerResponse } from "node:http";
import { createServer as createNetServer } from "node:net";
import type { Socket } from "node:net";
import { createServer } from "node:http";
import { startServer } from "../../src/main.ts";
import type { RunningServer } from "../../src/main.ts";
import { createScriptedAgent } from "./scripted-agent.ts";
import type { ScriptedAgent, ScriptedAgentOptions } from "./scripted-agent.ts";

export const PORT_MIN = 4100;
export const PORT_MAX = 4199;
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
}

/** One request on a fresh connection, with Host (and Origin for posts) naming the server by default. */
export function request(port: number, options: RequestOptions = {}): Promise<HttpResult> {
  const method = options.method ?? (options.form || options.body !== undefined ? "POST" : "GET");
  const body = options.form ? new URLSearchParams(options.form).toString() : options.body;
  const defaults: Record<string, string | undefined> = { Host: `127.0.0.1:${port}` };
  if (method === "POST") {
    defaults.Origin = `http://127.0.0.1:${port}`;
    defaults["Content-Type"] = "application/x-www-form-urlencoded";
  }
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries({ ...defaults, ...options.headers })) {
    if (value !== undefined) headers[name] = value;
  }
  if (body !== undefined) headers["Content-Length"] = String(Buffer.byteLength(body));
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, method, path: options.path ?? "/", headers, agent: false, timeout: REQUEST_TIMEOUT_MS },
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
  for (let p = PORT_MIN; p <= PORT_MAX; p++) ports.push(p);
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
  throw new Error(`no free port in ${PORT_MIN}–${PORT_MAX}`);
}

/** Resolves when nothing listens on 127.0.0.1:port any more (bounded). */
export async function assertPortReleased(port: number): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  for (;;) {
    try {
      await new Promise<void>((resolve, reject) => {
        const probe = createNetServer();
        probe.once("error", reject);
        probe.listen({ port, host: "127.0.0.1", exclusive: true }, () => probe.close(() => resolve()));
      });
      return;
    } catch (error) {
      if (!inUse(error) || Date.now() > deadline) throw new Error(`port ${port} was not released`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}

async function waitReady(port: number): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  for (;;) {
    try {
      const res = await request(port);
      if (res.status === 200) return;
    } catch {
      // not ready yet
    }
    if (Date.now() > deadline) throw new Error(`server on port ${port} did not become ready`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export interface Fixture {
  url: string;
  port: number;
  agent: ScriptedAgent;
  /** Console lines from Sessions and Web. */
  logs: string[];
  request(options?: RequestOptions): Promise<HttpResult>;
  /** Drops every open event-stream connection from the server side, as a network failure would. */
  dropEventStreams(): number;
  close(): Promise<void>;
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

/** Starts the real server (C-01) with a scripted agent on a free port in range. */
export async function startFixture(options: ScriptedAgentOptions = {}): Promise<Fixture> {
  const agent = createScriptedAgent(options);
  const logs: string[] = [];
  const { port, value: server } = await onFreePort<RunningServer>((p) =>
    startServer({ port: p, agent, log: (line) => logs.push(line) }),
  );
  const streams = watchEventStreams(port);
  try {
    if (server.url !== `http://127.0.0.1:${port}`) throw new Error(`unexpected server URL ${server.url}`);
    await waitReady(port);
  } catch (error) {
    streams.stop();
    await server.close();
    throw error;
  }
  return {
    url: server.url,
    port,
    agent,
    logs,
    request: (requestOptions) => request(port, requestOptions),
    dropEventStreams: () => streams.drop(),
    async close() {
      streams.stop();
      await server.close();
      await assertPortReleased(port);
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
