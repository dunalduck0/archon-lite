// C-01 Main: configuration and wiring. `npm start` runs this file directly.
import { createServer } from "node:http";
import { createCopilotAgent } from "./agent/copilot.ts";
import type { Agent } from "./agent/agent.ts";
import { createSessions } from "./sessions/sessions.ts";
import { createWebHandler } from "./web/web.ts";

export const DEFAULT_PORT = 4100;
const HOST = "127.0.0.1";

export interface ServerOptions {
  port: number;
  agent: Agent;
  /** Receives console lines (IDs, categories and type names only). Default: stderr. */
  log?: (line: string) => void;
}

export interface RunningServer {
  url: string;
  /** Closes connections, the server and the adapter. */
  close(): Promise<void>;
}

/** Starts the loopback-only server (A-01). Rejects with the listen error, e.g. EADDRINUSE. */
export async function startServer({ port, agent, log }: ServerOptions): Promise<RunningServer> {
  const sessions = createSessions(agent, { log });
  const server = createServer(createWebHandler(sessions, { log }));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ port, host: HOST, exclusive: true }, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  const bound = typeof address === "object" && address !== null ? address.port : port;
  let closing: Promise<void> | undefined;
  return {
    url: `http://${HOST}:${bound}`,
    close() {
      closing ??= (async () => {
        const closed = new Promise<void>((resolve) => server.close(() => resolve()));
        server.closeAllConnections();
        await closed;
        await agent.close();
      })();
      return closing;
    },
  };
}

/** ARCHON_PORT, default 4100; undefined when it is not a port number. */
export function parsePort(value: string | undefined): number | undefined {
  if (value === undefined || value === "") return DEFAULT_PORT;
  if (!/^\d{1,5}$/.test(value)) return undefined;
  const port = Number(value);
  return port >= 1 && port <= 65535 ? port : undefined;
}

export interface CliIo {
  env: Record<string, string | undefined>;
  createAgent(): Agent;
  print(line: string): void;
  fail(line: string): void;
  /** Registers the Ctrl+C / termination handler. */
  onStop(handler: () => void): void;
  exit(code: number): void;
}

function listenFailure(error: unknown, port: number): string {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  if (code === "EADDRINUSE") return `archon-lite: port ${port} is already in use. Set ARCHON_PORT to another port.`;
  if (code === "EACCES") return `archon-lite: port ${port} is not allowed. Set ARCHON_PORT to another port.`;
  return `archon-lite: could not listen on port ${port}.`;
}

/** Runs the server until stopped; reports start failures as one line and exit code 1. */
export async function runCli(io: CliIo): Promise<void> {
  const port = parsePort(io.env.ARCHON_PORT);
  if (port === undefined) {
    io.fail("archon-lite: ARCHON_PORT must be a whole number from 1 to 65535.");
    return io.exit(1);
  }
  const agent = io.createAgent();
  let server: RunningServer;
  try {
    server = await startServer({ port, agent, log: io.fail });
  } catch (error) {
    await agent.close().catch(() => {});
    io.fail(listenFailure(error, port));
    return io.exit(1);
  }
  io.print(`Archon-Lite is running at ${server.url} (Ctrl+C to stop)`);
  io.onStop(() => {
    server.close().then(
      () => io.exit(0),
      () => io.exit(1),
    );
  });
}

if (import.meta.main) {
  await runCli({
    env: process.env,
    createAgent: () => createCopilotAgent(),
    print: (line) => console.log(line),
    fail: (line) => console.error(line),
    onStop(handler) {
      process.once("SIGINT", handler);
      process.once("SIGTERM", handler);
    },
    exit(code) {
      process.exitCode = code;
      // Leave once cleanup is done even if a stray handle lingers.
      setTimeout(() => process.exit(code), 3000).unref();
    },
  });
}
