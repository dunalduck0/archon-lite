import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  RedactionError,
  createStreamingRedactor,
  defaultRedactor,
  formatSafeErrorForLog,
  type Redactor,
} from "../redaction/index.ts";
import {
  AgentToolInputError,
  AgentToolScopeError,
  DevContainerStartupError,
} from "./errors.ts";
import type {
  DevContainerRunRequest,
  DevContainerRunResult,
  DevContainerRunner,
} from "./types.ts";

export const DEFAULT_DEVCONTAINER_IMAGE = "node:24-alpine";
export const DEFAULT_DEVCONTAINER_USER = "node";
export const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
export const MAX_COMMAND_TIMEOUT_MS = 120_000;

export const DEVCONTAINER_NAME_PATTERN = /^c3-dev-[a-zA-Z0-9_.-]+-\d+$/;

const DOCKER_STARTUP_ERROR_PATTERNS: readonly RegExp[] = [
  /cannot connect to the docker daemon/i,
  /is the docker daemon running/i,
  /unable to find image/i,
  /pull access denied/i,
  /manifest unknown/i,
  /no such image/i,
  /error response from daemon/i,
  /failed to create task for container/i,
  /invalid mount config/i,
  /permission denied while trying to connect to the docker/i,
  /executable file not found/i,
];

export interface DockerCliExecOptions {
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly onStdout?: (chunk: string) => void;
  readonly onStderr?: (chunk: string) => void;
  readonly signal?: AbortSignal;
}

export interface DockerCliExecResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly spawnErrorCode?: string;
  readonly spawnErrorMessage?: string;
}

export type DockerCliExecutor = (
  binary: string,
  options: DockerCliExecOptions,
) => Promise<DockerCliExecResult>;

export interface DockerDevContainerRunnerOptions {
  readonly image?: string;
  readonly user?: string;
  readonly dockerBinary?: string;
  readonly defaultTimeoutMs?: number;
  readonly maxTimeoutMs?: number;
  readonly redactor?: Redactor;
  readonly execCommand?: DockerCliExecutor;
}

function validateImageName(raw: string | undefined): string {
  const image = (raw ?? DEFAULT_DEVCONTAINER_IMAGE).trim();
  if (
    image.length === 0 ||
    image.startsWith("-") ||
    /\s/.test(image) ||
    /[\0\r\n]/.test(image)
  ) {
    throw new DevContainerStartupError(
      "Invalid ARCHON_DEVCONTAINER_IMAGE configuration.",
      {
        nextAction:
          "Configure ARCHON_DEVCONTAINER_IMAGE to a valid trusted container image (for example, node:24-alpine).",
      },
    );
  }
  return image;
}

function validateNonRootUser(raw: string | undefined): string {
  const user = (raw ?? DEFAULT_DEVCONTAINER_USER).trim();
  if (
    user.length === 0 ||
    user.startsWith("-") ||
    /\s/.test(user) ||
    /^(?:root|0)(?::.*)?$/i.test(user)
  ) {
    throw new DevContainerStartupError(
      "Dev container user must be a non-root user or non-zero UID.",
      {
        nextAction:
          "Configure ARCHON_DEVCONTAINER_USER to a non-root user (default: node).",
      },
    );
  }
  return user;
}

function sanitizeRunIdForContainerName(runId: string): string {
  const cleaned = runId.trim().replace(/[^a-zA-Z0-9_.-]/g, "-");
  if (cleaned.length === 0) {
    throw new AgentToolScopeError("Invalid runId for dev container naming.");
  }
  return cleaned.slice(0, 48);
}

function buildMinimalDockerHostEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const allowedKeys = [
    "PATH",
    "HOME",
    "USER",
    "XDG_RUNTIME_DIR",
    "DOCKER_HOST",
    "DOCKER_CONTEXT",
    "SYSTEMROOT",
    "COMSPEC",
    "TMP",
    "TEMP",
  ];
  for (const key of allowedKeys) {
    const val = process.env[key];
    if (val !== undefined) {
      env[key] = val;
    }
  }
  return env;
}

export const defaultDockerCliExecutor: DockerCliExecutor = (binary, options) =>
  new Promise<DockerCliExecResult>((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (result: DockerCliExecResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (options.signal && onAbort) {
        options.signal.removeEventListener("abort", onAbort);
      }
      resolve(result);
    };

    let child;
    try {
      child = spawn(binary, [...options.args], {
        shell: false,
        env: options.env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      finish({
        exitCode: null,
        stdout: "",
        stderr: "",
        spawnErrorCode: err.code ?? "SPAWN_ERROR",
        spawnErrorMessage: err.message,
      });
      return;
    }

    const onAbort = (): void => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore if child already exited.
      }
    };

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
      } else {
        options.signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
      options.onStdout?.(chunk);
    });

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
      options.onStderr?.(chunk);
    });

    child.on("error", (err: NodeJS.ErrnoException) => {
      finish({
        exitCode: null,
        stdout,
        stderr,
        spawnErrorCode: err.code ?? "SPAWN_ERROR",
        spawnErrorMessage: err.message,
      });
    });

    child.on("close", (code) => {
      finish({
        exitCode: code,
        stdout,
        stderr,
      });
    });
  });

function isDockerStartupFailure(result: DockerCliExecResult, rawStderr: string): boolean {
  if (result.spawnErrorCode !== undefined) {
    return true;
  }
  if (result.exitCode === 125) {
    return true;
  }
  if (result.exitCode !== 0 && result.exitCode !== null) {
    for (const pattern of DOCKER_STARTUP_ERROR_PATTERNS) {
      if (pattern.test(rawStderr)) {
        return true;
      }
    }
  }
  return false;
}

export function createDockerDevContainerRunner(
  options: DockerDevContainerRunnerOptions = {},
): DevContainerRunner {
  const image = validateImageName(options.image);
  const user = validateNonRootUser(options.user);
  const dockerBinary = options.dockerBinary?.trim() || "docker";
  const maxTimeoutMs = Math.min(
    Math.max(1_000, options.maxTimeoutMs ?? MAX_COMMAND_TIMEOUT_MS),
    MAX_COMMAND_TIMEOUT_MS,
  );
  const defaultTimeoutMs = Math.min(
    Math.max(1_000, options.defaultTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS),
    maxTimeoutMs,
  );
  const redactor = options.redactor ?? defaultRedactor;
  const execCommand = options.execCommand ?? defaultDockerCliExecutor;

  let containerSeq = 0;

  async function forceRemoveContainer(containerName: string): Promise<void> {
    try {
      await execCommand(dockerBinary, {
        args: ["rm", "-f", containerName],
        env: buildMinimalDockerHostEnv(),
      });
    } catch {
      // Best-effort idempotent container cleanup.
    }
  }

  return {
    kind: "docker",

    async runCommand(request: DevContainerRunRequest): Promise<DevContainerRunResult> {
      if (request.command.trim().length === 0) {
        throw new AgentToolInputError('Argument "command" must be a non-empty string.');
      }

      let realWorktreePath: string;
      try {
        const lstat = await fs.promises.lstat(request.worktreePath);
        if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
          throw new AgentToolScopeError("Run worktree path must be a real directory.");
        }
        realWorktreePath = await fs.promises.realpath(request.worktreePath);
      } catch (err) {
        if (err instanceof AgentToolScopeError) {
          throw err;
        }
        throw new DevContainerStartupError("Run worktree directory is unavailable for container mount.", {
          cause: err,
        });
      }

      if (request.signal?.aborted) {
        throw new DevContainerStartupError("Run was aborted before dev container startup.");
      }

      containerSeq += 1;
      const containerName = `c3-dev-${sanitizeRunIdForContainerName(request.runId)}-${containerSeq}`;
      const timeoutMs = Math.min(
        Math.max(100, request.timeoutMs ?? defaultTimeoutMs),
        maxTimeoutMs,
      );

      // Fixed operator-configured image, non-root user, --network=none, strict resource limits,
      // single bind mount of ONLY the run's worktree at /workspace, no repo devcontainer.json,
      // no Docker socket, no host credentials, no server env vars.
      const dockerArgs: readonly string[] = [
        "run",
        "--name",
        containerName,
        "--label",
        "archon.managed=true",
        "--label",
        `archon.runId=${sanitizeRunIdForContainerName(request.runId)}`,
        "--user",
        user,
        "--network=none",
        "--memory=512m",
        "--cpus=1",
        "--pids-limit=128",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--workdir",
        "/workspace",
        "--mount",
        `type=bind,source=${realWorktreePath},target=/workspace`,
        image,
        request.command,
        ...request.args,
      ];

      const stdoutRedactor = createStreamingRedactor(redactor);
      const stderrRedactor = createStreamingRedactor(redactor);
      let safeStdout = "";
      let safeStderr = "";
      let redactionFailure: RedactionError | undefined;
      let rawStderrForStartupDetection = "";

      const runAbortController = new AbortController();
      let timedOut = false;
      let aborted = false;
      let removalPromise: Promise<void> | undefined;

      const triggerRemoval = (): Promise<void> => {
        if (removalPromise === undefined) {
          removalPromise = forceRemoveContainer(containerName);
        }
        return removalPromise;
      };

      const onExternalAbort = (): void => {
        aborted = true;
        runAbortController.abort();
        void triggerRemoval();
      };

      if (request.signal) {
        request.signal.addEventListener("abort", onExternalAbort, { once: true });
      }

      const timeoutHandle = setTimeout(() => {
        timedOut = true;
        runAbortController.abort();
        void triggerRemoval();
      }, timeoutMs);

      try {
        const result = await execCommand(dockerBinary, {
          args: dockerArgs,
          env: buildMinimalDockerHostEnv(),
          signal: runAbortController.signal,
          onStdout: (chunk) => {
            if (redactionFailure !== undefined) {
              return;
            }
            try {
              safeStdout += stdoutRedactor.push(chunk);
            } catch (err) {
              if (err instanceof RedactionError) {
                redactionFailure = err;
                runAbortController.abort();
                void triggerRemoval();
              }
            }
          },
          onStderr: (chunk) => {
            if (rawStderrForStartupDetection.length < 4096) {
              rawStderrForStartupDetection += chunk;
            }
            if (redactionFailure !== undefined) {
              return;
            }
            try {
              safeStderr += stderrRedactor.push(chunk);
            } catch (err) {
              if (err instanceof RedactionError) {
                redactionFailure = err;
                runAbortController.abort();
                void triggerRemoval();
              }
            }
          },
        });

        // Always await container removal before returning so no stale container can write to the worktree.
        await triggerRemoval();

        if (redactionFailure !== undefined) {
          throw redactionFailure;
        }

        // Flush any remaining buffered streaming redactor bytes.
        safeStdout += stdoutRedactor.flush();
        safeStderr += stderrRedactor.flush();

        // Check if execCommand returned stdout/stderr without streaming callbacks (e.g. simple stub).
        if (safeStdout.length === 0 && result.stdout.length > 0) {
          safeStdout = redactor.redactForStorage(result.stdout);
        }
        if (safeStderr.length === 0 && result.stderr.length > 0) {
          safeStderr = redactor.redactForStorage(result.stderr);
        }

        if (!timedOut && !aborted) {
          const stderrForCheck =
            rawStderrForStartupDetection.length > 0 ? rawStderrForStartupDetection : result.stderr;
          if (isDockerStartupFailure(result, stderrForCheck)) {
            const safeReason =
              result.spawnErrorCode !== undefined
                ? `Docker CLI unavailable (${result.spawnErrorCode}).`
                : formatSafeErrorForLog(
                    new Error(safeStderr.trim() || `Docker exited with code ${String(result.exitCode)}`),
                    "Dev container failed to start.",
                    redactor,
                  );
            throw new DevContainerStartupError(
              `Dev container startup failed for image "${image}": ${safeReason}`,
            );
          }
        }

        return {
          exitCode: result.exitCode ?? (timedOut || aborted ? 137 : 1),
          stdout: safeStdout,
          stderr: safeStderr,
          timedOut,
          aborted,
          containerName,
        };
      } finally {
        clearTimeout(timeoutHandle);
        if (request.signal) {
          request.signal.removeEventListener("abort", onExternalAbort);
        }
        await triggerRemoval();
      }
    },

    async cleanupOrphanContainers(): Promise<readonly string[]> {
      const removed: string[] = [];
      let listResult: DockerCliExecResult;
      try {
        listResult = await execCommand(dockerBinary, {
          args: ["ps", "-a", "--filter", "name=^/c3-dev-", "--format", "{{.Names}}"],
          env: buildMinimalDockerHostEnv(),
        });
      } catch {
        return removed;
      }
      if (listResult.spawnErrorCode !== undefined || listResult.exitCode !== 0) {
        return removed;
      }
      const names = listResult.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((name) => DEVCONTAINER_NAME_PATTERN.test(name));

      for (const name of names) {
        await forceRemoveContainer(name);
        removed.push(name);
      }
      return removed;
    },
  };
}

export interface StandinDevContainerHandlerContext {
  readonly containerName: string;
  readonly request: DevContainerRunRequest;
  readonly realWorktreePath: string;
  readonly pushStdout: (chunk: string) => void;
  readonly pushStderr: (chunk: string) => void;
}

export type StandinDevContainerHandler = (
  ctx: StandinDevContainerHandlerContext,
) => Promise<{ readonly exitCode: number }> | { readonly exitCode: number };

export interface StandinDevContainerRunnerOptions {
  readonly failStartup?: boolean;
  readonly startupErrorMessage?: string;
  readonly redactor?: Redactor;
  readonly handler?: StandinDevContainerHandler;
  readonly onContainerCreated?: (containerName: string, runId: string) => void;
  readonly onContainerRemoved?: (containerName: string, runId: string) => void;
}

export interface StandinDevContainerRunner extends DevContainerRunner {
  readonly kind: "standin";
  readonly createdContainers: readonly string[];
  readonly removedContainers: readonly string[];
  readonly activeContainers: readonly string[];
}

export function createStandinDevContainerRunner(
  options: StandinDevContainerRunnerOptions = {},
): StandinDevContainerRunner {
  const redactor = options.redactor ?? defaultRedactor;
  let seq = 0;
  const createdContainers: string[] = [];
  const removedContainers: string[] = [];
  const activeSet = new Set<string>();

  async function defaultStandinHandler(
    ctx: StandinDevContainerHandlerContext,
  ): Promise<{ readonly exitCode: number }> {
    const { command, args, signal } = ctx.request;

    // Safe deterministic stand-in commands (never invokes host shell):
    // 1. "sleep" <ms> — interruptible wait for Stop/timeout tests
    if (command === "sleep") {
      const ms = Number.parseInt(args[0] ?? "5000", 10);
      const waitMs = Number.isFinite(ms) && ms > 0 ? Math.min(ms, 60_000) : 5_000;
      ctx.pushStdout(`Container ${ctx.containerName} running (${waitMs}ms)...\n`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        }, waitMs);
        const onAbort = (): void => {
          clearTimeout(timer);
          resolve();
        };
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener("abort", onAbort, { once: true });
      });
      return { exitCode: signal?.aborted ? 137 : 0 };
    }

    // 2. "cat" <relPath> or "test-file" <relPath> [expectedSubstring]
    if (command === "cat" || command === "test-file") {
      const rel = args[0] ?? "";
      const resolved = path.resolve(ctx.realWorktreePath, rel);
      const relativeCheck = path.relative(ctx.realWorktreePath, resolved);
      if (
        relativeCheck.length === 0 ||
        relativeCheck.startsWith("..") ||
        path.isAbsolute(relativeCheck)
      ) {
        ctx.pushStderr(`Access denied outside /workspace: ${rel}\n`);
        return { exitCode: 1 };
      }
      try {
        const realFile = await fs.promises.realpath(resolved);
        const realRel = path.relative(ctx.realWorktreePath, realFile);
        if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
          ctx.pushStderr(`Access denied outside /workspace: ${rel}\n`);
          return { exitCode: 1 };
        }
        const content = await fs.promises.readFile(realFile, "utf8");
        if (command === "test-file") {
          const expected = args[1];
          if (expected !== undefined && !content.includes(expected)) {
            ctx.pushStderr(`Test failed: "${rel}" did not contain expected content.\n`);
            return { exitCode: 1 };
          }
          ctx.pushStdout(`PASS ${rel} (${ctx.containerName})\n${content}\n`);
          return { exitCode: 0 };
        }
        ctx.pushStdout(content);
        return { exitCode: 0 };
      } catch {
        ctx.pushStderr(`File not found in /workspace: ${rel}\n`);
        return { exitCode: 1 };
      }
    }

    // 3. Default deterministic echo of command in isolated container
    ctx.pushStdout(
      `[standin ${ctx.containerName}] executed ${command}${args.length > 0 ? " " + args.join(" ") : ""}\n`,
    );
    return { exitCode: 0 };
  }

  return {
    kind: "standin",
    get createdContainers(): readonly string[] {
      return [...createdContainers];
    },
    get removedContainers(): readonly string[] {
      return [...removedContainers];
    },
    get activeContainers(): readonly string[] {
      return [...activeSet];
    },

    async runCommand(request: DevContainerRunRequest): Promise<DevContainerRunResult> {
      if (request.command.trim().length === 0) {
        throw new AgentToolInputError('Argument "command" must be a non-empty string.');
      }

      if (options.failStartup) {
        throw new DevContainerStartupError(
          options.startupErrorMessage ??
            "Stand-in dev container startup failed (simulated Docker unavailability).",
        );
      }

      let realWorktreePath: string;
      try {
        const lstat = await fs.promises.lstat(request.worktreePath);
        if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
          throw new AgentToolScopeError("Run worktree path must be a real directory.");
        }
        realWorktreePath = await fs.promises.realpath(request.worktreePath);
      } catch (err) {
        if (err instanceof AgentToolScopeError) {
          throw err;
        }
        throw new DevContainerStartupError("Run worktree directory is unavailable.", {
          cause: err,
        });
      }

      seq += 1;
      const containerName = `c3-dev-${sanitizeRunIdForContainerName(request.runId)}-${seq}`;
      createdContainers.push(containerName);
      activeSet.add(containerName);
      options.onContainerCreated?.(containerName, request.runId);

      const stdoutRedactor = createStreamingRedactor(redactor);
      const stderrRedactor = createStreamingRedactor(redactor);
      let safeStdout = "";
      let safeStderr = "";
      let redactionFailure: RedactionError | undefined;
      let timedOut = false;
      let aborted = false;

      const internalAbort = new AbortController();
      const timeoutMs = Math.min(
        Math.max(50, request.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS),
        MAX_COMMAND_TIMEOUT_MS,
      );

      const onExternalAbort = (): void => {
        aborted = true;
        internalAbort.abort();
      };
      if (request.signal) {
        if (request.signal.aborted) {
          onExternalAbort();
        } else {
          request.signal.addEventListener("abort", onExternalAbort, { once: true });
        }
      }

      const timeoutHandle = setTimeout(() => {
        timedOut = true;
        internalAbort.abort();
      }, timeoutMs);

      try {
        const handler = options.handler ?? defaultStandinHandler;
        const outcome = await handler({
          containerName,
          request: {
            ...request,
            signal: internalAbort.signal,
          },
          realWorktreePath,
          pushStdout: (chunk) => {
            if (redactionFailure !== undefined) {
              return;
            }
            try {
              safeStdout += stdoutRedactor.push(chunk);
            } catch (err) {
              if (err instanceof RedactionError) {
                redactionFailure = err;
                internalAbort.abort();
              }
            }
          },
          pushStderr: (chunk) => {
            if (redactionFailure !== undefined) {
              return;
            }
            try {
              safeStderr += stderrRedactor.push(chunk);
            } catch (err) {
              if (err instanceof RedactionError) {
                redactionFailure = err;
                internalAbort.abort();
              }
            }
          },
        });

        if (redactionFailure !== undefined) {
          throw redactionFailure;
        }

        safeStdout += stdoutRedactor.flush();
        safeStderr += stderrRedactor.flush();

        return {
          exitCode: timedOut || aborted ? 137 : outcome.exitCode,
          stdout: safeStdout,
          stderr: safeStderr,
          timedOut,
          aborted,
          containerName,
        };
      } finally {
        clearTimeout(timeoutHandle);
        if (request.signal) {
          request.signal.removeEventListener("abort", onExternalAbort);
        }
        activeSet.delete(containerName);
        removedContainers.push(containerName);
        options.onContainerRemoved?.(containerName, request.runId);
      }
    },

    async cleanupOrphanContainers(): Promise<readonly string[]> {
      const orphans = [...activeSet];
      for (const name of orphans) {
        activeSet.delete(name);
        removedContainers.push(name);
      }
      return orphans;
    },
  };
}
