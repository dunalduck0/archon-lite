// The Ubuntu host as seen from Windows (C-07, A-13): arena and service constants, the SSH
// transport shared by deploy and remote control, and the HTTPS and TCP probes of the service. Independent of src/: node: built-ins only.
import { spawn } from "node:child_process";
import { request as httpsRequest } from "node:https";
import { connect } from "node:net";
import type { Readable } from "node:stream";

export const SSH_HOST = "homeserver-dev";
/** Non-interactive, and never any port forwarding (the host disables it; no tunnels). */
export const SSH_OPTIONS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "ClearAllForwardings=yes"];
/** Everything this contestant writes on the host lives under `$HOME/<ARENA>`. */
export const ARENA = "arena/c1";
/** Archon-Lite itself: HTTPS only from v0.4 (A-20). */
export const UNIT = "c1-archon";
/**
 * The withdrawn OAuth stand-in (v0.4): nothing starts it any more, but deploy, restart and stop
 * still stop it if it is running and require its port closed, so an old unit cannot linger.
 */
export const STANDIN_UNIT = "c1-oauth-standin";
/** The units deploy and remote control may stop or inspect; only UNIT is ever started. */
export const UNITS = [UNIT, STANDIN_UNIT] as const;
export type UnitName = (typeof UNITS)[number];
export const SERVICE_HOST = "192.168.1.55";
export const SERVICE_PORT = 4143;
export const SERVICE_URL = `https://${SERVICE_HOST}:${SERVICE_PORT}`;
/** The withdrawn stand-in's port: nothing of ours may listen there any more. */
export const STANDIN_PORT = 4144;
/** v0.2–v0.3's plain-HTTP port: nothing of ours may listen there any more (A-20). */
export const LEGACY_PORT = 4110;
/**
 * The owner's numeric GitHub ID (C-07, A-19), confirmed on the operator's Windows machine with
 * `gh api user --jq .id`. Pinned here, never taken from the deployment host.
 */
export const OWNER_GITHUB_ID = "51274745";
/**
 * The GitHub OAuth app's public client ID (device flow, no client secret, A-29). The unit leaves
 * the GitHub URLs at their defaults (https://github.com and https://api.github.com).
 */
export const GITHUB_CLIENT_ID = "Ov23lir7EqEd0valI9UY";
/**
 * The withdrawn stand-in's files, relative to the arena: every deploy removes them if present
 * (C-07). Nothing else under data/ is ever removed by deploy.
 */
export const STANDIN_LEFTOVERS = ["data/standin-token", "data/github-client-secret", "data/git-standin"] as const;
/**
 * Relative to the arena: the 0600 data archives and c1-pg dumps made, under a 0700 folder, before a
 * schema migration first applies (T-04's pre-003, T-08's pre-004). Older ones are never touched.
 */
export const BACKUPS_DIR = "backups";
/** The schema version whose first activation needs the backups above: the newest migration (checked offline). */
export const BACKUP_BEFORE_SCHEMA = 4;
/** The backups' name prefix: `<prefix>-data-<UTC time>.tgz` and `<prefix>-archon-<UTC time>.sql`. */
export const BACKUP_PREFIX = `pre-${String(BACKUP_BEFORE_SCHEMA).padStart(3, "0")}`;
/** The oldest host git the service accepts (C-01, C-12). */
export const MIN_GIT = { major: 2, minor: 31 } as const;
/**
 * C-14's shared node:24-alpine image, only inspected and run by this digest (A-13), and its
 * container prefix and fixed limits, for deploy's read-only check and Flow 4's verification
 * container. The same values as src/devcontainer/devcontainer.ts (checked offline).
 */
export const DEV_IMAGE = "node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f";
export const DEV_PREFIX = "c1-dc-";
export const DEV_LIMITS: readonly string[] = [
  "--network", "none", "--memory", "1g", "--memory-swap", "1g", "--cpus", "2", "--pids-limit", "256",
  "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "0:0",
];
/** A dev container name as C-14 makes them (`c1-dc-<short-id>-<n>`) or Flow 4's `-verify` one. */
export const DEV_CONTAINER_NAME = /^c1-dc-[0-9a-f]{8}-(?:[0-9]{1,20}|verify)$/;
/**
 * c1's own test-data repository (public, the owner's; set up by scripts/setup-test-repo.ts, see
 * docs/design-docs/test-repository.md). Flow 4 and the live proofs use it; v0.6 only commits locally.
 */
export const ARENA_REPOSITORY = "dunalduck0/archon-lite-arena-c1";
/** The host account the service and its dev containers write as (A-28). */
export const HOST_USER = "copilot-dev";
/** Relative to the arena: the service's per-session git dirs and worktrees (C-12). */
export const GITDIRS_DIR = "data/gitdirs";
export const WORKTREES_DIR = "data/worktrees";
/** Relative to the arena: the self-signed certificate and its 0600 key, made once by deploy. */
export const TLS_CERT_FILE = "data/tls/cert.pem";
export const TLS_KEY_FILE = "data/tls/key.pem";
export const TLS_DAYS = 825;
/** The private PostgreSQL container (C-07, A-13, A-16): c1- names, loopback only, 1 GiB. */
export const DB_CONTAINER = "c1-pg";
export const DB_VOLUME = "c1-pgdata";
/** Pinned by digest; CI's service uses the same reference (checked offline). */
export const DB_IMAGE = "postgres:17-alpine@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325";
export const DB_BIND = "127.0.0.1";
export const DB_PORT = 4132;
export const DB_MEMORY_BYTES = 1024 * 1024 * 1024;
export const DB_USER = "archon";
export const DB_NAME = "archon";
export const DB_TEST_NAME = "c1_test";
/** Relative to the arena; generated once by `db up`, mode 0600, never printed. */
export const DB_PASSWORD_FILE = "data/db-password";
export const DB_SERVICE_URL = `postgres://${DB_USER}@${DB_BIND}:${DB_PORT}/${DB_NAME}`;
export const DB_TEST_URL = `postgres://${DB_USER}@${DB_BIND}:${DB_PORT}/${DB_TEST_NAME}`;
export const DB_READY_TIMEOUT_S = 60;
export const HEALTH_TIMEOUT_MS = 30 * 1000;
export const QUICK_TIMEOUT_MS = 60 * 1000;

/** A failure with one clear summary line and optional detail lines printed before it. */
export class Failure extends Error {
  readonly details: string[];
  constructor(message: string, details: string[] = []) {
    super(message);
    this.details = details;
  }
}

export interface SshResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs one SSH command. Output is captured, or streamed to this console with `stream`. */
export function ssh(
  command: string,
  options: { input?: string | Readable; stream?: boolean; timeoutMs: number },
): Promise<SshResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("ssh", [...SSH_OPTIONS, SSH_HOST, command], {
      stdio: ["pipe", options.stream ? "inherit" : "pipe", options.stream ? "inherit" : "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    const timer = setTimeout(() => child.kill(), options.timeoutMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(new Failure(`could not run ssh (${error.name})`));
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolvePromise({ code, stdout, stderr });
    });
    const stdin = child.stdin;
    if (stdin === null) return;
    stdin.on("error", () => {});
    const input = options.input ?? "";
    if (typeof input === "string") stdin.end(input);
    else input.pipe(stdin);
  });
}

/** A bash script as one SSH command (base64, so no quoting reaches the remote shell). */
export function bashCommand(script: string): string {
  return `bash -c "$(printf %s ${Buffer.from(script, "utf8").toString("base64")} | base64 -d)"`;
}

/** Node's absolute path on the host, as the login shell finds it. */
export async function remoteNode(): Promise<string> {
  const found = await ssh("command -v node", { timeoutMs: QUICK_TIMEOUT_MS });
  if (found.code === 255) throw new Failure(`could not reach ${SSH_HOST} over SSH`);
  const path = found.stdout.trim();
  if (found.code !== 0 || !/^\/[A-Za-z0-9._/-]+$/.test(path)) throw new Failure(`Node was not found over SSH on ${SSH_HOST}`);
  return path;
}

/** A PEM certificate, as read from the host (public; checked before it is trusted). */
export const PEM_CERTIFICATE = /^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\r?\n?$/;

export interface HealthTarget {
  host: string;
  port: number;
  /** The only certificate trusted for this server (the deployed one, read over SSH). */
  ca: string | Buffer;
}

/** One GET /healthz over HTTPS that trusts only `target.ca`; true only for 200 `ok`. */
function healthOnce(target: HealthTarget): Promise<boolean> {
  return new Promise((done) => {
    const req = httpsRequest(
      { host: target.host, port: target.port, path: "/healthz", method: "GET", agent: false, timeout: 2000, ca: target.ca, rejectUnauthorized: true },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (body = (body + chunk).slice(0, 100)));
        res.on("end", () => done(res.statusCode === 200 && body.trim() === "ok"));
        res.on("error", () => done(false));
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => done(false));
    req.end();
  });
}

/** Polls GET /healthz over HTTPS, pinned to `target.ca`, until it answers 200 or the time is up. */
export async function httpsHealthy(target: HealthTarget, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await healthOnce(target)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((done) => setTimeout(done, 500));
  }
}

/** The service's /healthz from this machine, trusting only the deployed certificate `ca`. */
export function serviceHealthy(ca: string, timeoutMs: number): Promise<boolean> {
  return httpsHealthy({ host: SERVICE_HOST, port: SERVICE_PORT, ca }, timeoutMs);
}

/** The deployed server's browser-session cookie (C-02). */
export const SESSION_COOKIE = "__Host-archon_session";

/** One request outside the browser, never following redirects. */
export interface Probe {
  method: "GET" | "POST";
  path: string;
  /** The browser-session cookie to send; none when absent. */
  cookie?: string;
  /** The Origin header to send; none when absent. */
  origin?: string;
  form?: Record<string, string>;
}

export interface ProbeResult {
  status: number;
  location: string;
}

/** One request to the service that trusts only the deployed certificate `ca` and follows no redirect. */
export function serviceProbe(ca: string, input: Probe): Promise<ProbeResult> {
  const body = input.form === undefined ? undefined : new URLSearchParams(input.form).toString();
  const headers: Record<string, string> = {};
  if (input.cookie !== undefined) headers.Cookie = `${SESSION_COOKIE}=${input.cookie}`;
  if (input.origin !== undefined) headers.Origin = input.origin;
  if (body !== undefined) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    headers["Content-Length"] = String(Buffer.byteLength(body));
  }
  return new Promise((done, fail) => {
    const req = httpsRequest(
      { host: SERVICE_HOST, port: SERVICE_PORT, path: input.path, method: input.method, headers, ca, agent: false, timeout: 10_000, rejectUnauthorized: true },
      (res) => {
        res.resume();
        res.on("end", () => done({ status: res.statusCode ?? 0, location: String(res.headers.location ?? "") }));
        res.on("error", () => fail(new Failure(`the ${input.method} ${input.path} request failed`)));
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => fail(new Failure(`the ${input.method} ${input.path} request failed with the deployed certificate`)));
    req.end(body);
  });
}

/** True once a TCP connection to `port` on the LAN address is refused (or cannot be made) within the time. */
export async function portClosed(port: number, timeoutMs: number, host = SERVICE_HOST): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const open = await new Promise<boolean>((done) => {
      const socket = connect({ host, port, timeout: 2000 });
      socket.once("connect", () => {
        socket.destroy();
        done(true);
      });
      socket.once("timeout", () => {
        socket.destroy();
        done(false);
      });
      socket.once("error", () => done(false));
    });
    if (!open) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((done) => setTimeout(done, 500));
  }
}
