// C-01 Main: configuration and wiring. `npm start` runs this file directly.
import { mkdir, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { isIPv4 } from "node:net";
import { join, resolve } from "node:path";
import { AccessProblem, LOOPBACK_HOST, needsAccess, openAccess } from "./access/access.ts";
import type { Access } from "./access/access.ts";
import { createCopilotAgent } from "./agent/copilot.ts";
import type { SdkClientFolders } from "./agent/copilot.ts";
import type { Agent } from "./agent/agent.ts";
import { createSessions } from "./sessions/sessions.ts";
import { createFileStore } from "./store/file-store.ts";
import { createWebHandler } from "./web/web.ts";

export const DEFAULT_PORT = 4100;
/** ARCHON_HOST's default: loopback, where no access key is needed. */
export const DEFAULT_HOST = LOOPBACK_HOST;
/** ARCHON_DATA_DIR's default, relative to the working folder (git-ignored). */
export const DEFAULT_DATA_DIR = "data";

export interface ServerOptions {
  /** The IPv4 address to listen on (never 0.0.0.0). Default 127.0.0.1; any other address turns on Access (C-06). */
  host?: string;
  port: number;
  agent: Agent;
  /** The prepared data folder; sessions are saved in its `sessions` folder. */
  dataDir: string;
  /** Receives console lines (IDs, categories, codes and type names only). Default: stderr. */
  log?: (line: string) => void;
  /** Least time between saves of a running reply's partial text. Default 5000. */
  checkpointMs?: number;
}

export interface RunningServer {
  url: string;
  /** Off loopback: the file holding the access key (never the key itself). */
  accessKeyFile?: string;
  /** Stops accepting connections, saves running sessions, then closes connections and the adapter. */
  close(): Promise<void>;
}

class StartupProblem extends Error {}

/** A Node error code such as ENOENT, or "error"; never the message. */
function safeCode(error: unknown): string {
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "error";
  return /^[A-Z0-9_]{1,32}$/.test(code) ? code : "error";
}

/** The folder the file store keeps session files in. */
export function sessionsFolder(dataDir: string): string {
  return join(dataDir, "sessions");
}

/**
 * Opens Access off loopback, loads saved sessions, then listens on `host` only (A-01, A-12).
 * Rejects with a StartupProblem for a bad host, an unusable key file or unreadable saved
 * sessions, else with the listen error, e.g. EADDRINUSE or EADDRNOTAVAIL.
 */
export async function startServer({ host = DEFAULT_HOST, port, agent, dataDir, log, checkpointMs }: ServerOptions): Promise<RunningServer> {
  if (!validHost(host)) throw new StartupProblem(HOST_PROBLEM);
  let access: Access | undefined;
  if (needsAccess(host)) {
    try {
      access = await openAccess({ dataDir });
    } catch (error) {
      throw error instanceof AccessProblem ? new StartupProblem(error.message) : error;
    }
  }
  const folder = sessionsFolder(dataDir);
  const sessions = createSessions(agent, createFileStore(folder, { log }), { log, checkpointMs });
  try {
    await sessions.load();
  } catch (error) {
    throw new StartupProblem(
      `archon-lite: could not read the saved sessions in ${folder} (${safeCode(error)}). Check that folder or set ARCHON_DATA_DIR.`,
    );
  }
  const server = createServer(createWebHandler(sessions, { log, host, access }));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ port, host, exclusive: true }, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  const bound = typeof address === "object" && address !== null ? address.port : port;
  let closing: Promise<void> | undefined;
  return {
    url: `http://${host}:${bound}`,
    accessKeyFile: access?.keyFile,
    close() {
      closing ??= (async () => {
        const closed = new Promise<void>((resolve) => server.close(() => resolve()));
        await sessions.stop();
        server.closeAllConnections();
        await closed;
        await agent.close();
      })();
      return closing;
    },
  };
}

const HOST_PROBLEM = "archon-lite: ARCHON_HOST must be an IPv4 address of this machine other than 0.0.0.0, such as 127.0.0.1.";

/** A dotted IPv4 address other than the 0.0.0.0 wildcard. */
function validHost(host: string): boolean {
  return isIPv4(host) && host !== "0.0.0.0";
}

/** ARCHON_HOST, default 127.0.0.1; undefined when it is not an IPv4 address or is the wildcard. */
export function parseHost(value: string | undefined): string | undefined {
  if (value === undefined || value === "") return DEFAULT_HOST;
  return validHost(value) ? value : undefined;
}

/** ARCHON_PORT, default 4100; undefined when it is not a port number. */
export function parsePort(value: string | undefined): number | undefined {
  if (value === undefined || value === "") return DEFAULT_PORT;
  if (!/^\d{1,5}$/.test(value)) return undefined;
  const port = Number(value);
  return port >= 1 && port <= 65535 ? port : undefined;
}

/** ARCHON_DATA_DIR as an absolute path, default `./data`. */
export function dataDirOf(value: string | undefined): string {
  return resolve(value === undefined || value === "" ? DEFAULT_DATA_DIR : value);
}

/** The data folder layout the SDK adapter gets: its own home and the agent's empty working folder. */
export function agentFolders(dataDir: string): SdkClientFolders {
  return { copilotHome: join(dataDir, "copilot"), workingDirectory: join(dataDir, "workspace") };
}

class DataDirProblem extends Error {}

/** Creates the data folder, the SDK home (owner only) and the workspace, which must be empty (A-02). */
export async function prepareDataDir(dataDir: string): Promise<SdkClientFolders> {
  const folders = agentFolders(dataDir);
  try {
    await mkdir(dataDir, { recursive: true });
    await mkdir(folders.copilotHome, { recursive: true, mode: 0o700 });
    await mkdir(folders.workingDirectory, { recursive: true });
    if ((await readdir(folders.workingDirectory)).length > 0) {
      throw new DataDirProblem(`archon-lite: ${folders.workingDirectory} must be empty; it is the agent's working folder.`);
    }
  } catch (error) {
    if (error instanceof DataDirProblem) throw error;
    throw new DataDirProblem(
      `archon-lite: could not prepare the data folder ${dataDir} (${safeCode(error)}). Set ARCHON_DATA_DIR to a writable folder.`,
    );
  }
  return folders;
}

export interface CliIo {
  env: Record<string, string | undefined>;
  /** Creates the adapter for the prepared SDK home and workspace. */
  createAgent(folders: SdkClientFolders): Agent;
  print(line: string): void;
  fail(line: string): void;
  /** Registers the Ctrl+C / termination handler. */
  onStop(handler: () => void): void;
  exit(code: number): void;
}

function listenFailure(error: unknown, host: string, port: number): string {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  if (code === "EADDRINUSE") return `archon-lite: port ${port} is already in use. Set ARCHON_PORT to another port.`;
  if (code === "EACCES") return `archon-lite: port ${port} is not allowed. Set ARCHON_PORT to another port.`;
  if (code === "EADDRNOTAVAIL") return `archon-lite: this machine has no address ${host}. Set ARCHON_HOST to one of its IPv4 addresses.`;
  return `archon-lite: could not listen on ${host} port ${port}.`;
}

/** Runs the server until stopped; reports start failures as one line and exit code 1. */
export async function runCli(io: CliIo): Promise<void> {
  const host = parseHost(io.env.ARCHON_HOST);
  if (host === undefined) {
    io.fail(HOST_PROBLEM);
    return io.exit(1);
  }
  const port = parsePort(io.env.ARCHON_PORT);
  if (port === undefined) {
    io.fail("archon-lite: ARCHON_PORT must be a whole number from 1 to 65535.");
    return io.exit(1);
  }
  const dataDir = dataDirOf(io.env.ARCHON_DATA_DIR);
  let folders: SdkClientFolders;
  try {
    folders = await prepareDataDir(dataDir);
  } catch (error) {
    io.fail(error instanceof DataDirProblem ? error.message : "archon-lite: could not prepare the data folder.");
    return io.exit(1);
  }
  const agent = io.createAgent(folders);
  let server: RunningServer;
  try {
    server = await startServer({ host, port, agent, dataDir, log: io.fail });
  } catch (error) {
    await agent.close().catch(() => {});
    io.fail(error instanceof StartupProblem ? error.message : listenFailure(error, host, port));
    return io.exit(1);
  }
  io.print(`Archon-Lite is running at ${server.url} (Ctrl+C to stop)`);
  if (server.accessKeyFile) io.print(`Access key required; it is in ${server.accessKeyFile}`);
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
    createAgent: (folders) => createCopilotAgent(folders),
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
