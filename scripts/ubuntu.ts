// The Ubuntu host as seen from Windows (C-07, A-13): arena and service constants, the SSH
// transport shared by deploy, remote control and the Ubuntu smoke, and the HTTPS/HTTP/TCP probes
// of the services. Independent of src/: node: built-ins only.
import { spawn } from "node:child_process";
import { request } from "node:http";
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
/** The OAuth stand-in (C-11) for the GitHub OAuth app the operator has not registered yet. */
export const STANDIN_UNIT = "c1-oauth-standin";
/** Both transient units, in start order (the stand-in first, so sign-in works once Archon-Lite answers). */
export const UNITS = [STANDIN_UNIT, UNIT] as const;
export type UnitName = (typeof UNITS)[number];
export const SERVICE_HOST = "192.168.1.55";
export const SERVICE_PORT = 4143;
export const SERVICE_URL = `https://${SERVICE_HOST}:${SERVICE_PORT}`;
export const STANDIN_PORT = 4144;
/** Plain HTTP on the LAN address, as the stand-in is allowed only on the service's own address (C-01, C-11). */
export const STANDIN_URL = `http://${SERVICE_HOST}:${STANDIN_PORT}`;
/** v0.2–v0.3's plain-HTTP port: nothing of ours may listen there any more (A-20). */
export const LEGACY_PORT = 4110;
/**
 * The owner's numeric GitHub ID (C-07, A-19), confirmed on the operator's Windows machine with
 * `gh api user --jq .id`. Pinned here, never taken from the deployment host.
 */
export const OWNER_GITHUB_ID = "51274745";
/** The stand-in's client ID: not a secret; the real OAuth app's replaces it. */
export const GITHUB_CLIENT_ID = "archon-lite-standin";
/** The real GitHub API: identity is proven live, only the OAuth redirect is stood in (C-11). */
export const GITHUB_API_URL = "https://api.github.com";
export const CALLBACK_URL = `${SERVICE_URL}/auth/github/callback`;
/** Relative to the arena: the self-signed certificate and its 0600 key, made once by deploy. */
export const TLS_CERT_FILE = "data/tls/cert.pem";
export const TLS_KEY_FILE = "data/tls/key.pem";
export const TLS_DAYS = 825;
/** Relative to the arena, both 0600: made once, and rewritten from `gh auth token` on every deploy. */
export const CLIENT_SECRET_FILE = "data/github-client-secret";
export const STANDIN_TOKEN_FILE = "data/standin-token";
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

/** True once the stand-in answers HTTP at all (it has no health route; an unknown path is 404). */
export async function standinAnswers(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const answered = await new Promise<boolean>((done) => {
      const req = request({ host: SERVICE_HOST, port: STANDIN_PORT, path: "/", method: "GET", agent: false, timeout: 2000 }, (res) => {
        res.resume();
        res.on("end", () => done(typeof res.statusCode === "number"));
        res.on("error", () => done(false));
      });
      req.on("timeout", () => req.destroy());
      req.on("error", () => done(false));
      req.end();
    });
    if (answered) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((done) => setTimeout(done, 500));
  }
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
