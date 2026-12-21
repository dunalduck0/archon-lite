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

export const DEFAULT_DEVCONTAINER_IMAGE = "node@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f";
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
  readonly prepareWorktree?: (worktreePath: string, signal?: AbortSignal) => Promise<void>;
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
          "Configure ARCHON_DEVCONTAINER_IMAGE to a trusted image pinned by sha256 digest.",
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
  let probeSeq = 0;
  let mappedContainerUid: number | undefined;

  async function prepareWritableWorktree(worktreePath: string, signal?: AbortSignal): Promise<void> {
    if (process.platform !== "linux" || process.getuid === undefined) {
      throw new DevContainerStartupError("Writable non-root Docker worktrees require Linux POSIX ACL support.");
    }
    const hostUid = process.getuid();
    const parent = await fs.promises.stat(path.dirname(worktreePath));
    if (parent.uid !== hostUid || (parent.mode & 0o077) !== 0) {
      throw new DevContainerStartupError("The worktrees parent must be private to the application user (mode 0700).", {
        nextAction: "Restrict the configured ARCHON_WORKTREES_DIR to its application owner before starting workspace commands.",
      });
    }
    const preparationSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
      : AbortSignal.timeout(30_000);
    if (mappedContainerUid === undefined) {
      const probeName = `c3-idmap-${process.pid}-${++probeSeq}`;
      try {
        const probe = await execCommand(dockerBinary, {
          args: [
            "run", "--rm", "--pull=never", "--name", probeName, "--user", user,
            "--network=none", "--memory=512m", "--cpus=1", "--pids-limit=128",
            "--cap-drop=ALL", "--security-opt=no-new-privileges",
            "--entrypoint", "sh",
            image, "-c", "id -u; cat /proc/self/uid_map",
          ],
          env: buildMinimalDockerHostEnv(), signal: preparationSignal,
        });
        if (probe.exitCode !== 0 || probe.spawnErrorCode) throw new Error("UID-map probe failed");
        const lines = probe.stdout.trim().split(/\r?\n/);
        const containerUid = Number(lines.shift());
        if (!Number.isSafeInteger(containerUid) || containerUid <= 0) throw new Error("Container UID must be nonzero");
        for (const line of lines) {
          const fields = line.trim().split(/\s+/).map(Number);
          if (fields.length !== 3 || fields.some((value) => !Number.isSafeInteger(value) || value < 0)) throw new Error("Invalid UID mapping");
          const [inside, outside, length] = fields as [number, number, number];
          if (containerUid >= inside && containerUid - inside < length) {
            const mapped = outside + containerUid - inside;
            if (!Number.isSafeInteger(mapped) || mapped <= 0) throw new Error("Unsafe mapped UID");
            mappedContainerUid = mapped;
          }
        }
        if (mappedContainerUid === undefined) throw new Error("Container UID is not mapped");
      } catch {
        throw new DevContainerStartupError("Cannot establish the non-root container's host UID mapping.", {
          nextAction: "Verify the trusted image contains sh/id/cat and rootless Docker is healthy; no workspace command was executed.",
        });
      } finally {
        await forceRemoveContainer(probeName);
      }
    }

    const ownedFiles: string[] = [];
    const ownedDirectories: string[] = [];
    async function collect(directory: string): Promise<void> {
      const stat = await fs.promises.lstat(directory);
      if (stat.isSymbolicLink()) return;
      if (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1)) {
        throw new DevContainerStartupError("Worktree permissions cannot be prepared for special or hard-linked files.");
      }
      if (stat.uid === hostUid) {
        (stat.isDirectory() ? ownedDirectories : ownedFiles).push(directory);
      } else {
        if (stat.uid !== mappedContainerUid || (stat.mode & 0o400) === 0 ||
            (stat.isDirectory() && (stat.mode & 0o300) !== 0o300)) {
          throw new DevContainerStartupError("Worktree contains unsupported ownership or inaccessible container-created files.");
        }
        await fs.promises.access(directory, fs.constants.R_OK | (stat.isDirectory() ? fs.constants.W_OK | fs.constants.X_OK : 0));
      }
      if (stat.isDirectory()) {
        for (const entry of await fs.promises.readdir(directory)) await collect(path.join(directory, entry));
      }
    }
    try {
      await collect(worktreePath);
      async function applyAcl(entries: readonly string[], defaults: boolean): Promise<void> {
        for (let offset = 0; offset < entries.length; offset += 128) {
          const users = `u:${mappedContainerUid}:rwX,u:${hostUid}:rwX`;
          const access = defaults ? `${users},d:u:${mappedContainerUid}:rwx,d:u:${hostUid}:rwx` : users;
          const result = await execCommand("setfacl", {
            args: ["--physical", "-m", access, "--", ...entries.slice(offset, offset + 128)],
            env: buildMinimalDockerHostEnv(), signal: preparationSignal,
          });
          if (result.exitCode !== 0 || result.spawnErrorCode) throw new Error("POSIX ACL preparation failed");
        }
      }
      await applyAcl(ownedDirectories, true);
      await applyAcl(ownedFiles, false);
    } catch {
      throw new DevContainerStartupError("Cannot prepare the private worktree for non-root container writes.", {
        nextAction: "Install the host acl utilities and verify worktree ownership/POSIX ACL support. Do not run containers as root or broaden world permissions.",
      });
    }
  }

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
      await (options.prepareWorktree ?? prepareWritableWorktree)(realWorktreePath, request.signal);
      if (request.signal?.aborted) {
        throw new DevContainerStartupError("Run was aborted during dev container preparation.");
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
        "--pull=never",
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
        "--env=GIT_CONFIG_COUNT=1",
        "--env=GIT_CONFIG_KEY_0=safe.directory",
        "--env=GIT_CONFIG_VALUE_0=/workspace",
        "--workdir",
        "/workspace",
        "--mount",
        `type=bind,source=${realWorktreePath},target=/workspace`,
        // Execute the requested program directly. An inherited image entrypoint
        // may rewrite argv (or let env parse program flags as its own options).
        // Docker receives each argument separately; no shell or env wrapper.
        "--entrypoint",
        request.command,
        image,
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
