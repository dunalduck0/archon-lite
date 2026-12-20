// The Ubuntu host as seen from Windows (C-07, A-13): arena and service constants, the SSH
// transport shared by deploy, remote control and the Ubuntu smoke, and HTTP/TCP probes of the
// service. Independent of src/: node: built-ins only.
import { spawn } from "node:child_process";
import { request } from "node:http";
import { connect } from "node:net";
import type { Readable } from "node:stream";

export const SSH_HOST = "homeserver-dev";
/** Non-interactive, and never any port forwarding (the host disables it; no tunnels). */
export const SSH_OPTIONS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "ClearAllForwardings=yes"];
/** Everything this contestant writes on the host lives under `$HOME/<ARENA>`. */
export const ARENA = "arena/c1";
export const UNIT = "c1-archon";
export const SERVICE_HOST = "192.168.1.55";
export const SERVICE_PORT = 4110;
export const SERVICE_URL = `http://${SERVICE_HOST}:${SERVICE_PORT}`;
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

/** One GET /healthz; true only for 200 `ok`. */
function healthOnce(): Promise<boolean> {
  return new Promise((done) => {
    const req = request(
      { host: SERVICE_HOST, port: SERVICE_PORT, path: "/healthz", method: "GET", agent: false, timeout: 2000 },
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

/** Polls the service's /healthz from this machine until it answers 200 or the time is up. */
export async function serviceHealthy(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await healthOnce()) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((done) => setTimeout(done, 500));
  }
}

/** True once a TCP connection to the service port is refused (or cannot be made) within the time. */
export async function servicePortClosed(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const open = await new Promise<boolean>((done) => {
      const socket = connect({ host: SERVICE_HOST, port: SERVICE_PORT, timeout: 2000 });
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
