import fs from "node:fs";
import path from "node:path";
import { defaultRedactor, type Redactor } from "./redaction/index.ts";

export class IsolationSuspendedError extends Error {
  readonly statusCode = 503;
  readonly reason: string;

  constructor(reason: string) {
    super(`Operations suspended due to isolation/attribution failure: ${reason}`);
    this.name = "IsolationSuspendedError";
    this.reason = reason;
  }
}

export interface IsolationVerificationInput {
  readonly copilotHomesDir: string;
  readonly worktreesDir: string;
  readonly devContainerRunnerKind: "docker" | "standin";
  readonly requireDockerRunner?: boolean;
}

export interface IsolationVerificationResult {
  readonly ok: boolean;
  readonly checks: readonly string[];
  readonly failures: readonly string[];
}

export interface IsolationGuard {
  readonly isSuspended: () => boolean;
  readonly suspensionReason: () => string | null;
  readonly suspend: (reason: string) => void;
  readonly assertWritable: () => void;
  readonly assertAdmissionsAllowed: () => void;
  readonly verifyStartupIsolation: (
    input: IsolationVerificationInput,
  ) => Promise<IsolationVerificationResult>;
  readonly verifyRuntimeIsolation: () => Promise<IsolationVerificationResult>;
}

export function createIsolationGuard(options: { readonly redactor?: Redactor } = {}): IsolationGuard {
  const redactor = options.redactor ?? defaultRedactor;
  let suspendedReason: string | null = null;
  let lastInput: IsolationVerificationInput | null = null;

  function suspend(reason: string): void {
    const safeReason = redactor.redactForLog(reason.trim() || "Unspecified isolation failure.");
    suspendedReason = safeReason;
  }

  async function verifyIsolationInternal(
    input: IsolationVerificationInput,
    options?: { readonly createDirs?: boolean },
  ): Promise<IsolationVerificationResult> {
    const checks: string[] = [];
    const failures: string[] = [];

    if (input.requireDockerRunner !== false && input.devContainerRunnerKind !== "docker") {
      failures.push(
        `Expected Docker dev container runner in production, got "${input.devContainerRunnerKind}".`,
      );
    } else {
      checks.push(`dev_container_runner=${input.devContainerRunnerKind}`);
    }

    const resolvedHomes = path.resolve(input.copilotHomesDir);
    const resolvedWorktrees = path.resolve(input.worktreesDir);
    try {
      if (options?.createDirs !== false) {
        await fs.promises.mkdir(resolvedHomes, { recursive: true, mode: 0o700 });
        await fs.promises.mkdir(resolvedWorktrees, { recursive: true, mode: 0o755 });
      }
      const homesStat = await fs.promises.lstat(resolvedHomes);
      const worktreesStat = await fs.promises.lstat(resolvedWorktrees);
      if (homesStat.isSymbolicLink() || !homesStat.isDirectory()) {
        failures.push("copilotHomesDir must be a real non-symlink directory.");
      } else {
        checks.push(`copilot_homes_dir=${resolvedHomes}`);
      }
      if (worktreesStat.isSymbolicLink() || !worktreesStat.isDirectory()) {
        failures.push("worktreesDir must be a real non-symlink directory.");
      } else {
        checks.push(`worktrees_dir=${resolvedWorktrees}`);
      }
    } catch (err) {
      failures.push(
        `Failed to verify isolation directories: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (resolvedHomes === resolvedWorktrees) {
      failures.push("copilotHomesDir must not equal worktreesDir.");
    } else {
      checks.push("copilot_homes_separate_from_worktree_mounts=ok");
    }

    if (failures.length > 0) {
      suspend(failures.join("; "));
    }

    return {
      ok: failures.length === 0,
      checks,
      failures,
    };
  }

  return {
    isSuspended(): boolean {
      return suspendedReason !== null;
    },

    suspensionReason(): string | null {
      return suspendedReason;
    },

    suspend,

    assertWritable(): void {
      if (suspendedReason !== null) {
        throw new IsolationSuspendedError(suspendedReason);
      }
    },

    assertAdmissionsAllowed(): void {
      if (suspendedReason !== null) {
        throw new IsolationSuspendedError(suspendedReason);
      }
    },

    async verifyStartupIsolation(
      input: IsolationVerificationInput,
    ): Promise<IsolationVerificationResult> {
      lastInput = input;
      return verifyIsolationInternal(input, { createDirs: true });
    },

    async verifyRuntimeIsolation(): Promise<IsolationVerificationResult> {
      if (suspendedReason !== null) {
        return { ok: false, checks: [], failures: [suspendedReason] };
      }
      if (lastInput === null) {
        return { ok: true, checks: [], failures: [] };
      }
      return verifyIsolationInternal(lastInput, { createDirs: false });
    },
  };
}
