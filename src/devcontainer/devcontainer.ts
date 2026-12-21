// C-14 Dev container: runs one command per call in a throwaway `docker run --rm` container from
// the pinned image, without network, with fixed limits and only the worktree mounted (A-28).
// Docker is started from an argument list, never a host shell, and gets only PATH and
// DOCKER_HOST from the environment. Every failure is a fixed result; nothing runs on the host.
// The only code that starts Docker (A-28); Main picks the real or the unavailable runner.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { isAbsolute } from "node:path";

/** The shared node:24-alpine image, only ever run by this digest (A-13), as installed on homeserver-dev. */
export const DEV_IMAGE = "node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f";
/** Every dev container's name starts with this, and cleanUp removes nothing else (A-13). */
export const CONTAINER_PREFIX = "c1-dc-";

/** The fixed C-14 limits, in the contract's order. */
export const LIMITS: readonly string[] = [
  "--network",
  "none",
  "--memory",
  "1g",
  "--memory-swap",
  "1g",
  "--cpus",
  "2",
  "--pids-limit",
  "256",
  "--cap-drop",
  "ALL",
  "--security-opt",
  "no-new-privileges",
  "--user",
  "0:0",
];

export interface RunRequest {
  sessionId: string;
  /** The session's worktree: the only folder mounted, at /workspace. */
  worktree: string;
  command: string;
  timeoutMs: number;
  /** Most bytes of output kept: the head and tail halves of stdout and stderr together. */
  outputCap: number;
}

export type RunResult = { exitCode: number; output: string; truncated: boolean } | "unavailable" | "failed-to-start" | "timed-out" | "cancelled";

export interface DevContainer {
  /**
   * Runs `sh -c <command>` in a new container; any Docker failure is "failed-to-start", never a
   * host fallback. Aborting `signal` kills the container by its exact name: "cancelled".
   */
  run(request: RunRequest, signal?: AbortSignal): Promise<RunResult>;
  /** Force-removes leftover `c1-dc-*` containers and nothing else; resolves to how many. Rejects with a code-only DevContainerError. */
  cleanUp(): Promise<number>;
}

/** A Docker failure that carries only a code (A-05). */
export class DevContainerError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`dev container error ${code}`);
    this.name = "DevContainerError";
    this.code = code;
  }
}

/** Marks where the middle of a long output was left out. */
export const TRUNCATION_MARKER = "\n[… output truncated …]\n";

/** Docker's own failure (daemon, image, name, mount): the container never ran the command. */
const DOCKER_FAILED = 125;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CONTAINER_NAME = /^c1-dc-[A-Za-z0-9][A-Za-z0-9_.-]*$/;
/** The longest a helper call (info, ps, kill, rm) or a killed run's client may take. */
const HELPER_TIMEOUT_MS = 30_000;
/** How soon a kill that found no container (still starting) is tried again. */
const KILL_RETRY_MS = 200;

/** The runner for hosts without Docker (Windows, or ARCHON_DEVCONTAINER not `docker`): nothing ever runs. */
export function createUnavailableRunner(): DevContainer {
  return {
    async run() {
      return "unavailable";
    },
    async cleanUp() {
      return 0;
    },
  };
}

export interface DockerRunnerOptions {
  /** The environment PATH and DOCKER_HOST are taken from. Default process.env. */
  env?: Record<string, string | undefined>;
  /** The Docker client as a file and leading arguments. Default `docker` on PATH (tests use a scripted one). */
  docker?: { file: string; args?: readonly string[] };
  /** Clock for the first name number. Default Date.now. */
  now?: () => number;
}

/** Keeps the head and tail halves of a stream of chunks within `cap` bytes. */
class CappedOutput {
  private readonly head: Buffer[] = [];
  private headBytes = 0;
  private readonly tail: Buffer[] = [];
  private tailBytes = 0;
  private total = 0;
  private readonly cap: number;

  constructor(cap: number) {
    this.cap = cap;
  }

  add(chunk: Buffer): void {
    this.total += chunk.length;
    const headRoom = Math.ceil(this.cap / 2) - this.headBytes;
    if (headRoom > 0) {
      const part = chunk.subarray(0, headRoom);
      this.head.push(part);
      this.headBytes += part.length;
      chunk = chunk.subarray(part.length);
    }
    if (chunk.length === 0) return;
    this.tail.push(chunk);
    this.tailBytes += chunk.length;
    const tailCap = Math.floor(this.cap / 2);
    while (this.tailBytes > tailCap) {
      const first = this.tail[0] as Buffer;
      const excess = this.tailBytes - tailCap;
      if (first.length <= excess) {
        this.tail.shift();
        this.tailBytes -= first.length;
      } else {
        this.tail[0] = first.subarray(excess);
        this.tailBytes -= excess;
      }
    }
  }

  result(): { output: string; truncated: boolean } {
    const head = Buffer.concat(this.head);
    const tail = Buffer.concat(this.tail);
    if (this.total <= this.cap) return { output: Buffer.concat([head, tail]).toString("utf8"), truncated: false };
    return { output: `${head.toString("utf8")}${TRUNCATION_MARKER}${tail.toString("utf8")}`, truncated: true };
  }
}

/**
 * The real runner over rootless Docker. It refuses (failed-to-start, or a rejected cleanUp) unless
 * `docker info` reports rootless, so container root is the service's own user.
 */
export function createDockerRunner(options: DockerRunnerOptions = {}): DevContainer {
  const source = options.env ?? process.env;
  const env: Record<string, string> = {};
  if (source.PATH !== undefined) env.PATH = source.PATH;
  if (source.DOCKER_HOST !== undefined) env.DOCKER_HOST = source.DOCKER_HOST;
  const dockerFile = options.docker?.file ?? "docker";
  const dockerArgs = options.docker?.args ?? [];
  let next = (options.now ?? Date.now)();
  let rootless = false;

  function start(args: readonly string[]): ChildProcess | undefined {
    try {
      return spawn(dockerFile, [...dockerArgs, ...args], { env, stdio: ["ignore", "pipe", "pipe"], shell: false, windowsHide: true });
    } catch {
      return undefined;
    }
  }

  /** Runs a Docker helper command to the end (killed after the helper timeout); keeps up to `capture` bytes of stdout. */
  function helper(args: readonly string[], capture = 64 * 1024): Promise<{ ok: boolean; stdout: string }> {
    return new Promise((resolve) => {
      const child = start(args);
      if (!child) return resolve({ ok: false, stdout: "" });
      const output: Buffer[] = [];
      let kept = 0;
      child.stdout?.on("data", (chunk: Buffer) => {
        if (kept < capture) output.push(chunk.subarray(0, capture - kept));
        kept += chunk.length;
      });
      child.stderr?.resume();
      const timer = setTimeout(() => child.kill("SIGKILL"), HELPER_TIMEOUT_MS);
      child.once("error", () => {
        clearTimeout(timer);
        resolve({ ok: false, stdout: "" });
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        resolve({ ok: code === 0, stdout: Buffer.concat(output).toString("utf8") });
      });
    });
  }

  /** Whether the daemon is rootless; only a positive answer is remembered. */
  async function isRootless(): Promise<boolean> {
    if (rootless) return true;
    const info = await helper(["info", "--format", "{{json .SecurityOptions}}"]);
    if (!info.ok) return false;
    let securityOptions: unknown;
    try {
      securityOptions = JSON.parse(info.stdout);
    } catch {
      return false;
    }
    rootless = Array.isArray(securityOptions) && securityOptions.some((entry) => typeof entry === "string" && entry.split(",").includes("name=rootless"));
    return rootless;
  }

  function valid(request: RunRequest): boolean {
    return (
      SESSION_ID.test(request.sessionId) &&
      typeof request.worktree === "string" &&
      isAbsolute(request.worktree) &&
      !/[\0\r\n,]/.test(request.worktree) &&
      typeof request.command === "string" &&
      request.command !== "" &&
      !request.command.includes("\0") &&
      Number.isSafeInteger(request.timeoutMs) &&
      request.timeoutMs > 0 &&
      Number.isSafeInteger(request.outputCap) &&
      request.outputCap > 0
    );
  }

  return {
    async run(request, signal) {
      if (signal?.aborted) return "cancelled";
      if (!valid(request) || !(await isRootless())) return "failed-to-start";
      if (signal?.aborted) return "cancelled";
      const name = `${CONTAINER_PREFIX}${request.sessionId.slice(0, 8)}-${next++}`;
      const mount = `${request.worktree}:/workspace`;
      const args = ["run", "--rm", "--pull", "never", "--name", name, ...LIMITS, "-v", mount, "-w", "/workspace", "-e", "HOME=/tmp", DEV_IMAGE, "sh", "-c", request.command];
      const child = start(args);
      if (!child) return "failed-to-start";
      const output = new CappedOutput(request.outputCap);
      child.stdout?.on("data", (chunk: Buffer) => output.add(chunk));
      child.stderr?.on("data", (chunk: Buffer) => output.add(chunk));
      let stopped: "timed-out" | "cancelled" | undefined;
      let ended = false;
      let lastResort: NodeJS.Timeout | undefined;
      const stop = async (why: "timed-out" | "cancelled") => {
        if (stopped) return;
        stopped = why;
        // A client that outlives every kill is ended after the helper timeout.
        lastResort = setTimeout(() => child.kill("SIGKILL"), HELPER_TIMEOUT_MS);
        // Kill the container by its exact name; its client then exits and --rm removes it. A kill
        // that finds no container yet (it is still starting) is tried again until the client ends.
        while (!ended && !(await helper(["kill", name])).ok && !ended) await new Promise((retry) => setTimeout(retry, KILL_RETRY_MS));
      };
      const timer = setTimeout(() => void stop("timed-out"), request.timeoutMs);
      const onAbort = () => void stop("cancelled");
      signal?.addEventListener("abort", onAbort, { once: true });
      const end = await new Promise<{ code: number | null; failed: boolean }>((resolve) => {
        child.once("error", () => resolve({ code: null, failed: true }));
        child.once("close", (code) => resolve({ code, failed: false }));
      });
      ended = true;
      signal?.removeEventListener("abort", onAbort);
      clearTimeout(timer);
      clearTimeout(lastResort);
      if (stopped) {
        await helper(["rm", "--force", name]);
        return stopped;
      }
      if (end.failed || end.code === null || end.code === DOCKER_FAILED) return "failed-to-start";
      return { exitCode: end.code, ...output.result() };
    },

    async cleanUp() {
      if (!(await isRootless())) throw new DevContainerError("not-rootless");
      const listed = await helper(["ps", "--all", "--filter", `name=${CONTAINER_PREFIX}`, "--format", "{{.Names}}"], 1024 * 1024);
      if (!listed.ok) throw new DevContainerError("list-failed");
      // Docker's name filter matches anywhere in the name; only names that start with the prefix are ours.
      const names = listed.stdout.split(/\r?\n/).filter((line) => CONTAINER_NAME.test(line));
      if (names.length === 0) return 0;
      const removed = await helper(["rm", "--force", ...names]);
      if (!removed.ok) throw new DevContainerError("remove-failed");
      return names.length;
    },
  };
}
