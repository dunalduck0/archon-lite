import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_COMMAND_TIMEOUT_MS,
  MAX_COMMAND_TIMEOUT_MS,
} from "../../src/agent-tools/devcontainer.ts";
import type {
  DevContainerRunRequest,
  DevContainerRunResult,
  DevContainerRunner,
} from "../../src/agent-tools/types.ts";

function sanitizeRunIdForContainerName(runId: string): string {
  const cleaned = runId.replace(/[^a-zA-Z0-9_.-]/g, "-").slice(0, 32);
  return cleaned.length > 0 ? cleaned : "run";
}
import {
  AgentToolInputError,
  AgentToolScopeError,
  DevContainerStartupError,
} from "../../src/agent-tools/errors.ts";
import {
  RedactionError,
  createStreamingRedactor,
  defaultRedactor,
  type Redactor,
} from "../../src/redaction/index.ts";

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
