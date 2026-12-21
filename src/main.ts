// C-01 Main: configuration and wiring. `npm start` runs this file directly.
import { mkdir, readFile, readdir, rename, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { isIPv4 } from "node:net";
import { availableParallelism, freemem } from "node:os";
import { join, resolve } from "node:path";
import { createSecureContext } from "node:tls";
import { createCopilotAgent, userHome } from "./agent/copilot.ts";
import type { SdkClientFolders } from "./agent/copilot.ts";
import type { Agent } from "./agent/agent.ts";
import { DevContainerError, createDockerRunner, createUnavailableRunner } from "./devcontainer/devcontainer.ts";
import type { DevContainer } from "./devcontainer/devcontainer.ts";
import { IdentityProblem, openIdentity } from "./identity/identity.ts";
import type { GitHubSettings, Identity } from "./identity/identity.ts";
import { createSessions } from "./sessions/sessions.ts";
import type { Capacity } from "./sessions/sessions.ts";
import { createFileStore } from "./store/file-store.ts";
import { importFiles } from "./store/import.ts";
import { DatabaseOpenError, openPostgresStore } from "./store/postgres-store.ts";
import type { PostgresStore } from "./store/postgres-store.ts";
import type { AppStore } from "./store/store.ts";
import { createTools } from "./tools/tools.ts";
import { LOOPBACK_HOST, createWebHandler } from "./web/web.ts";
import { WorkspaceError, openWorkspaces, workspaceFolders } from "./workspaces/workspaces.ts";
import type { Workspaces } from "./workspaces/workspaces.ts";

export const DEFAULT_PORT = 4100;
/** ARCHON_HOST's default: loopback. */
export const DEFAULT_HOST = LOOPBACK_HOST;
export const DEFAULT_GITHUB_OAUTH_URL = "https://github.com";
export const DEFAULT_GITHUB_API_URL = "https://api.github.com";
/** ARCHON_GIT_BASE_URL's default: repositories clone from GitHub. */
export const DEFAULT_GIT_BASE_URL = "https://github.com";
/** ARCHON_DATA_DIR's default, relative to the working folder (git-ignored). */
export const DEFAULT_DATA_DIR = "data";

export interface TlsPair {
  /** The PEM certificate (chain). */
  cert: Buffer;
  /** The PEM private key. Never logged. */
  key: Buffer;
}

export interface ServerOptions {
  /** The IPv4 address to listen on (never 0.0.0.0). Default 127.0.0.1. */
  host?: string;
  port: number;
  /** Serve HTTPS with this pair; required on any host but 127.0.0.1 (A-20). */
  tls?: TlsPair;
  agent: Agent;
  /** The prepared data folder. */
  dataDir: string;
  /** The opened store (C-05), closed with the server. */
  store: AppStore;
  /** The opened Identity (C-10), over the same store. */
  identity: Identity;
  /** The opened Workspaces (C-12): repository sessions' working copies, prepared by their turns. */
  git: Workspaces;
  /** The command runner (C-14); its cleanup runs before the server listens. */
  container: DevContainer;
  /** Receives console lines (IDs, categories, codes and type names only). Default: stderr. */
  log?: (line: string) => void;
  /** Least time between saves of a running reply's partial text. Default 5000. */
  checkpointMs?: number;
  /** How often open streams recheck their browser session (tests shorten it). Default 60 seconds. */
  streamRecheckMs?: number;
  /** For the file store: its sessions folder, named if the saved sessions cannot be read. */
  sessionsFolder?: string;
  /** Test seam: these cores and available KiB instead of measuring them (C-01). There is no setting. */
  capacity?: { cores: number; memAvailableKiB: number };
}

export interface RunningServer {
  url: string;
  /** Stops accepting connections, saves running sessions, then closes connections, the adapter and the store. */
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

/** One run's memory share in KiB: a command's container may take 1 GB beside the Copilot CLI (C-01). */
const SLOT_MEMORY_KIB = 1.5 * 1024 * 1024;

/** Runs at a time: max(1, min(⌊cores / 2⌋, ⌊available / 1.5 GiB⌋)); a command's container may take 2 CPUs (C-01). */
export function slotsFor(cores: number, memAvailableKiB: number): number {
  return Math.max(1, Math.min(Math.floor(cores / 2), Math.floor(memAvailableKiB / SLOT_MEMORY_KIB)));
}

/** `MemAvailable` from /proc/meminfo's text, or `freeBytes` (os.freemem()) in whole KiB without that file or line. */
export function availableMemoryKiB(meminfo: string | undefined, freeBytes: number): number {
  const kib = meminfo === undefined ? undefined : /^MemAvailable:\s+(\d+) kB$/m.exec(meminfo)?.[1];
  return kib === undefined ? Math.floor(freeBytes / 1024) : Number(kib);
}

/** Cores (as nproc reports them) and available memory, measured once at start. */
async function measureCapacity(): Promise<{ cores: number; memAvailableKiB: number }> {
  let meminfo: string | undefined;
  try {
    meminfo = await readFile("/proc/meminfo", "utf8");
  } catch {
    meminfo = undefined;
  }
  return { cores: availableParallelism(), memAvailableKiB: availableMemoryKiB(meminfo, freemem()) };
}

/**
 * Measures capacity once (or takes the test seam's), logs it, removes leftover dev containers,
 * loads saved sessions, then listens on `host` only (A-01), every
 * page behind Identity (A-19): HTTPS with `tls`, plain HTTP only on 127.0.0.1 (A-20). Rejects with
 * a StartupProblem for a bad host, a missing or invalid TLS pair, an invalid injected capacity, a
 * failed container cleanup or unreadable saved sessions, else with the listen error, e.g.
 * EADDRINUSE or EADDRNOTAVAIL. The caller closes the store and the adapter when this rejects.
 */
export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const { host = DEFAULT_HOST, port, tls, agent, store, identity, git, container, log, checkpointMs, streamRecheckMs } = options;
  if (!validHost(host)) throw new StartupProblem(HOST_PROBLEM);
  if (!tls && host !== LOOPBACK_HOST) throw new StartupProblem(tlsRequired(host));
  const { cores, memAvailableKiB } = options.capacity ?? (await measureCapacity());
  if (!Number.isSafeInteger(cores) || cores < 1 || !Number.isSafeInteger(memAvailableKiB) || memAvailableKiB < 0) throw new StartupProblem(CAPACITY_PROBLEM);
  const capacity: Capacity = { cores, memAvailableKiB, slots: slotsFor(cores, memAvailableKiB) };
  const write = log ?? ((line: string) => console.error(line));
  let removed: number;
  try {
    removed = await container.cleanUp();
  } catch (error) {
    throw new StartupProblem(
      `archon-lite: could not remove leftover dev containers (${error instanceof DevContainerError ? error.code : safeCode(error)}). Check that rootless Docker is running, or unset ARCHON_DEVCONTAINER.`,
    );
  }
  if (removed > 0) write(`dev container: removed ${removed} leftover container${removed === 1 ? "" : "s"}`);
  const sessions = createSessions(agent, store, identity, { log, checkpointMs, capacity, workspaces: git, tools: createTools({ workspaces: git, container, log }) });
  try {
    await sessions.load();
  } catch (error) {
    throw new StartupProblem(
      options.sessionsFolder === undefined
        ? `archon-lite: could not read the saved sessions (${safeCode(error)}).`
        : `archon-lite: could not read the saved sessions in ${options.sessionsFolder} (${safeCode(error)}). Check that folder or set ARCHON_DATA_DIR.`,
    );
  }
  const handler = createWebHandler(sessions, { identity, log, host, streamRecheckMs, capacity });
  let server: ReturnType<typeof createServer> | ReturnType<typeof createSecureServer>;
  if (tls) {
    try {
      server = createSecureServer({ cert: tls.cert, key: tls.key }, handler);
    } catch {
      throw new StartupProblem(TLS_INVALID);
    }
  } else {
    server = createServer(handler);
  }
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ port, host, exclusive: true }, () => {
      server.off("error", reject);
      resolve();
    });
  });
  // Once serving, so a start that fails still says one line.
  write(`capacity: cores=${capacity.cores} memAvailableKiB=${capacity.memAvailableKiB} slots=${capacity.slots}`);
  const address = server.address();
  const bound = typeof address === "object" && address !== null ? address.port : port;
  let closing: Promise<void> | undefined;
  return {
    url: `${tls ? "https" : "http"}://${host}:${bound}`,
    close() {
      closing ??= (async () => {
        identity.close();
        const closed = new Promise<void>((resolve) => server.close(() => resolve()));
        await sessions.shutdown();
        server.closeAllConnections();
        await closed;
        await agent.close();
        await store.close();
      })();
      return closing;
    },
  };
}

const HOST_PROBLEM = "archon-lite: ARCHON_HOST must be an IPv4 address of this machine other than 0.0.0.0, such as 127.0.0.1.";
const CAPACITY_PROBLEM = "archon-lite: capacity needs a whole number of cores from 1 and of available KiB from 0.";
const TLS_INVALID = "archon-lite: the TLS certificate and key are not a valid PEM pair. Check ARCHON_TLS_CERT_FILE and ARCHON_TLS_KEY_FILE.";
const TLS_HALF = "archon-lite: set both ARCHON_TLS_CERT_FILE and ARCHON_TLS_KEY_FILE, or neither for plain HTTP on 127.0.0.1.";

function tlsRequired(host: string): string {
  return `archon-lite: serving on ${host} needs HTTPS. Set ARCHON_TLS_CERT_FILE and ARCHON_TLS_KEY_FILE; plain HTTP is allowed only on 127.0.0.1.`;
}

/**
 * The TLS pair named by ARCHON_TLS_CERT_FILE and ARCHON_TLS_KEY_FILE, or undefined when neither is
 * set, which only 127.0.0.1 allows (A-20). Rejects with a StartupProblem naming the setting or
 * file, never its content.
 */
async function tlsSettings(env: CliIo["env"], host: string): Promise<TlsPair | undefined> {
  const certFile = env.ARCHON_TLS_CERT_FILE || undefined;
  const keyFile = env.ARCHON_TLS_KEY_FILE || undefined;
  if (certFile === undefined && keyFile === undefined) {
    if (host !== LOOPBACK_HOST) throw new StartupProblem(tlsRequired(host));
    return undefined;
  }
  if (certFile === undefined || keyFile === undefined) throw new StartupProblem(TLS_HALF);
  const read = async (file: string, what: string): Promise<Buffer> => {
    const path = resolve(file);
    try {
      return await readFile(path);
    } catch (error) {
      throw new StartupProblem(`archon-lite: could not read the TLS ${what} file ${path} (${safeCode(error)}).`);
    }
  };
  const pair = { cert: await read(certFile, "certificate"), key: await read(keyFile, "key") };
  try {
    createSecureContext(pair);
  } catch {
    throw new StartupProblem(TLS_INVALID);
  }
  return pair;
}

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

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (safeCode(error) === "ENOENT") return false;
    throw error;
  }
}

/**
 * The one-time move of a pre-v0.4 SDK home (C-01): when `<dataDir>/copilot` holds entries besides
 * `users/` and the owner's folder is missing, they move into `users/<ownerId>/` (0700) through
 * `users/.moving-<ownerId>`, so a rerun after a failed move finishes it. Returns whether it moved.
 */
export async function moveCopilotHome(copilotHome: string, ownerId: number): Promise<boolean> {
  const owner = userHome(copilotHome, ownerId);
  if (await exists(owner)) return false;
  const staging = join(copilotHome, "users", `.moving-${ownerId}`);
  const legacy = (await readdir(copilotHome)).filter((name) => name !== "users");
  if (legacy.length === 0 && !(await exists(staging))) return false;
  await mkdir(staging, { recursive: true, mode: 0o700 });
  for (const name of legacy) await rename(join(copilotHome, name), join(staging, name));
  await rename(staging, owner);
  return true;
}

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
  /** The runner ARCHON_DEVCONTAINER=docker selects. Default: the real Docker runner over `env` (tests pass the fake). */
  createDockerRunner?(): DevContainer;
}

function listenFailure(error: unknown, host: string, port: number): string {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  if (code === "EADDRINUSE") return `archon-lite: port ${port} is already in use. Set ARCHON_PORT to another port.`;
  if (code === "EACCES") return `archon-lite: port ${port} is not allowed. Set ARCHON_PORT to another port.`;
  if (code === "EADDRNOTAVAIL") return `archon-lite: this machine has no address ${host}. Set ARCHON_HOST to one of its IPv4 addresses.`;
  return `archon-lite: could not listen on ${host} port ${port}.`;
}

/** ARCHON_STORE, default `file`; undefined when it is neither `file` nor `postgres`. */
export function parseStore(value: string | undefined): "file" | "postgres" | undefined {
  if (value === undefined || value === "") return "file";
  return value === "file" || value === "postgres" ? value : undefined;
}

const OWNER_PROBLEM = "archon-lite: ARCHON_OWNER_GITHUB_ID must be the owner's numeric GitHub ID.";
const CLIENT_ID_PROBLEM = "archon-lite: ARCHON_GITHUB_CLIENT_ID must be set to the GitHub app's client ID.";

/** ARCHON_OWNER_GITHUB_ID: a positive whole number (GitHub IDs are numeric; logins never count, A-19). */
export function parseOwnerId(value: string | undefined): number | undefined {
  if (value === undefined || !/^[1-9]\d{0,15}$/.test(value)) return undefined;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : undefined;
}

/**
 * A GitHub base URL, or `fallback` when unset: https, or http only on 127.0.0.1 or the configured
 * host (test doubles such as the fake GitHub, C-01); never with credentials, a query or a fragment. Undefined otherwise.
 */
export function parseGitHubUrl(value: string | undefined, fallback: string, host: string): string | undefined {
  if (value === undefined || value === "") return fallback;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  const local = url.hostname === LOOPBACK_HOST || url.hostname === host;
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return undefined;
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "" || value.includes("?") || value.includes("#")) return undefined;
  return value.replace(/\/+$/, "");
}

/** A clone base: an https: or file: URL without credentials, a query, a fragment, spaces or commas. Undefined otherwise. */
function parseGitUrl(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "file:") return undefined;
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "" || /[?#\s,]/.test(value)) return undefined;
  return value.replace(/\/+$/, "");
}

/** ARCHON_GIT_BASE_URL, default https://github.com; undefined when it is not a valid clone base. */
export function parseGitBaseUrl(value: string | undefined): string | undefined {
  if (value === undefined || value === "") return DEFAULT_GIT_BASE_URL;
  return parseGitUrl(value);
}

/**
 * ARCHON_GIT_OWNER_URLS (tests only): comma-separated `owner=url` entries (owners as GitHub spells
 * them, each once in any letter case; `file:` URLs only, without credentials, a query or a
 * fragment). Empty when unset; undefined when malformed.
 */
export function parseOwnerUrls(value: string | undefined): Record<string, string> | undefined {
  const owners: Record<string, string> = {};
  if (value === undefined || value.trim() === "") return owners;
  for (const entry of value.split(",")) {
    const at = entry.indexOf("=");
    const owner = entry.slice(0, Math.max(at, 0)).trim();
    const url = parseGitUrl(entry.slice(at + 1).trim());
    if (at < 0 || !/^[A-Za-z0-9-]{1,39}$/.test(owner) || url === undefined || !url.startsWith("file:")) return undefined;
    if (Object.keys(owners).some((known) => known.toLowerCase() === owner.toLowerCase())) return undefined;
    owners[owner] = url;
  }
  return owners;
}

/** One line for each way opening Workspaces can fail (C-01). */
function workspacesProblem(error: unknown, dataDir: string): string {
  const folders = workspaceFolders(dataDir);
  switch (error instanceof WorkspaceError ? error.code : "") {
    case "git-missing":
      return "archon-lite: git was not found on PATH. Install git 2.31 or later.";
    case "git-too-old":
      return "archon-lite: git is older than 2.31. Install git 2.31 or later.";
    case "hooks-not-empty":
      return `archon-lite: ${folders.hooks} must be empty; host git uses it as its only hooks folder.`;
    case "config-not-empty":
      return `archon-lite: ${folders.config} must be empty; host git uses it as its only global config.`;
    default:
      return `archon-lite: could not prepare the git folders in ${dataDir}. Set ARCHON_DATA_DIR to a writable folder.`;
  }
}

/** The owner and GitHub settings (the public client ID; there is no client secret). Rejects with a StartupProblem naming the setting. */
function gitHubSettings(env: CliIo["env"], host: string): { ownerId: number; github: GitHubSettings } {
  const ownerId = parseOwnerId(env.ARCHON_OWNER_GITHUB_ID);
  if (ownerId === undefined) throw new StartupProblem(OWNER_PROBLEM);
  const clientId = env.ARCHON_GITHUB_CLIENT_ID;
  if (clientId === undefined || !/^[\x21-\x7e]{1,256}$/.test(clientId)) throw new StartupProblem(CLIENT_ID_PROBLEM);
  const urls: Array<[string, string]> = [
    ["ARCHON_GITHUB_OAUTH_URL", DEFAULT_GITHUB_OAUTH_URL],
    ["ARCHON_GITHUB_API_URL", DEFAULT_GITHUB_API_URL],
  ];
  const [oauthUrl, apiUrl] = urls.map(([name, fallback]) => {
    const url = parseGitHubUrl(env[name], fallback, host);
    if (url === undefined) {
      throw new StartupProblem(`archon-lite: ${name} must be an https URL (http only on 127.0.0.1 or ARCHON_HOST) without credentials, query or fragment.`);
    }
    return url;
  });
  return { ownerId, github: { clientId, oauthUrl: oauthUrl ?? DEFAULT_GITHUB_OAUTH_URL, apiUrl: apiUrl ?? DEFAULT_GITHUB_API_URL } };
}

/**
 * Opens the Postgres store from the database settings and runs the one-time import of the v0.2
 * files (C-09). Rejects with a StartupProblem.
 */
async function openDatabase(env: CliIo["env"], dataDir: string, ownerId: number, log: (line: string) => void): Promise<AppStore> {
  const url = env.ARCHON_DATABASE_URL;
  const passwordFile = env.ARCHON_DATABASE_PASSWORD_FILE;
  if (!url || !passwordFile) throw new StartupProblem("archon-lite: ARCHON_STORE=postgres needs ARCHON_DATABASE_URL and ARCHON_DATABASE_PASSWORD_FILE.");
  let database: PostgresStore;
  try {
    database = await openPostgresStore({ url, passwordFile: resolve(passwordFile), ownerId, log });
  } catch (error) {
    throw new StartupProblem(error instanceof DatabaseOpenError ? `archon-lite: ${error.message}` : `archon-lite: could not open the database (${safeCode(error)}).`);
  }
  try {
    await importFiles({ dataDir, ownerId, database, log });
  } catch (error) {
    await database.close();
    throw new StartupProblem(`archon-lite: the import of the v0.2 files in ${dataDir} failed (${safeCode(error)}); they were left as they were.`);
  }
  return database;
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
  const storeKind = parseStore(io.env.ARCHON_STORE);
  if (storeKind === undefined) {
    io.fail("archon-lite: ARCHON_STORE must be file or postgres.");
    return io.exit(1);
  }
  const gitBaseUrl = parseGitBaseUrl(io.env.ARCHON_GIT_BASE_URL);
  if (gitBaseUrl === undefined) {
    io.fail("archon-lite: ARCHON_GIT_BASE_URL must be an https: or file: URL without credentials, query or fragment.");
    return io.exit(1);
  }
  const ownerUrls = parseOwnerUrls(io.env.ARCHON_GIT_OWNER_URLS);
  if (ownerUrls === undefined) {
    io.fail("archon-lite: ARCHON_GIT_OWNER_URLS must be comma-separated owner=URL entries, each owner once, each URL file: without credentials, query or fragment.");
    return io.exit(1);
  }
  let tls: TlsPair | undefined;
  let settings: { ownerId: number; github: GitHubSettings };
  try {
    tls = await tlsSettings(io.env, host);
    settings = gitHubSettings(io.env, host);
  } catch (error) {
    io.fail(error instanceof StartupProblem ? error.message : "archon-lite: could not read the TLS or GitHub settings.");
    return io.exit(1);
  }
  const { ownerId, github } = settings;
  const dataDir = dataDirOf(io.env.ARCHON_DATA_DIR);
  let folders: SdkClientFolders;
  try {
    folders = await prepareDataDir(dataDir);
  } catch (error) {
    io.fail(error instanceof DataDirProblem ? error.message : "archon-lite: could not prepare the data folder.");
    return io.exit(1);
  }
  try {
    if (await moveCopilotHome(folders.copilotHome, ownerId)) io.fail(`copilot home: moved ${folders.copilotHome} into users/${ownerId}`);
  } catch (error) {
    io.fail(`archon-lite: could not move the Copilot home ${folders.copilotHome} into users/${ownerId} (${safeCode(error)}). Start again to finish the move.`);
    return io.exit(1);
  }
  // Workspaces makes worktrees/, gitdirs/ and git/, and checks git and its empty hooks and config (C-12).
  let git: Workspaces;
  try {
    git = await openWorkspaces({ dataDir, baseUrl: gitBaseUrl, ownerUrls, log: io.fail, env: io.env });
  } catch (error) {
    io.fail(workspacesProblem(error, dataDir));
    return io.exit(1);
  }
  const container = io.env.ARCHON_DEVCONTAINER === "docker" ? (io.createDockerRunner?.() ?? createDockerRunner({ env: io.env })) : createUnavailableRunner();
  // The store and Identity are ready (the database has also imported) before the adapter starts.
  const folder = sessionsFolder(dataDir);
  let store: AppStore;
  try {
    store = storeKind === "postgres" ? await openDatabase(io.env, dataDir, ownerId, io.fail) : createFileStore(folder, { ownerId, log: io.fail });
  } catch (error) {
    io.fail(error instanceof StartupProblem ? error.message : "archon-lite: could not open the store.");
    return io.exit(1);
  }
  let identity: Identity;
  try {
    identity = await openIdentity({ dataDir, store, github, ownerId, log: io.fail });
  } catch (error) {
    await store.close().catch(() => {});
    io.fail(error instanceof IdentityProblem ? error.message : "archon-lite: could not open the sign-in state.");
    return io.exit(1);
  }
  const agent = io.createAgent(folders);
  let server: RunningServer;
  try {
    server = await startServer({ host, port, tls, agent, dataDir, store, identity, git, container, log: io.fail, sessionsFolder: storeKind === "file" ? folder : undefined });
  } catch (error) {
    identity.close();
    await agent.close().catch(() => {});
    await store.close().catch(() => {});
    io.fail(error instanceof StartupProblem ? error.message : listenFailure(error, host, port));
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
