import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  GitHubAuthError,
  buildEphemeralGitEnv,
  buildGitRemoteUrl,
  runGitCommand,
} from "../github/index.ts";
import { defaultRedactor } from "../redaction/index.ts";

const execFileAsync = promisify(execFile);

const SAFE_RUN_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export interface ProvisionRunWorktreeOptions {
  readonly worktreesDir: string;
  readonly runId: string;
  readonly repoPath?: string;
  readonly repository?: string | null;
  readonly githubToken?: string;
  readonly gitBaseUrl?: string;
  readonly authorLogin?: string;
  readonly existingWorktreePath?: string;
}

function buildSafeGitEnv(): NodeJS.ProcessEnv {
  const nullDevice = process.platform === "win32" ? "NUL" : "/dev/null";
  return {
    PATH: process.env.PATH ?? "",
    ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
    ...(process.env.COMSPEC ? { COMSPEC: process.env.COMSPEC } : {}),
    ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
    ...(process.env.USERPROFILE ? { USERPROFILE: process.env.USERPROFILE } : {}),
    ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
    ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: nullDevice,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "file",
  };
}

async function runGit(args: readonly string[], cwd?: string): Promise<void> {
  await execFileAsync("git", [...args], {
    cwd,
    env: buildSafeGitEnv(),
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
  });
}

export function isStrictlyWithinDirectory(realRoot: string, realCandidate: string): boolean {
  const rel = path.relative(realRoot, realCandidate);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}

async function validateContainedDirectory(
  realRoot: string,
  candidatePath: string,
): Promise<string> {
  let lstat: fs.Stats;
  try {
    lstat = await fs.promises.lstat(candidatePath);
  } catch {
    throw new Error("Run worktree directory does not exist.");
  }
  if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
    throw new Error("Run worktree path must be a real directory within the configured worktrees root.");
  }
  const realCandidate = await fs.promises.realpath(candidatePath);
  if (!isStrictlyWithinDirectory(realRoot, realCandidate)) {
    throw new Error("Run worktree path escapes the configured worktrees root.");
  }
  return realCandidate;
}

export async function provisionRunWorktree(
  options: ProvisionRunWorktreeOptions,
): Promise<string> {
  const worktreesDir = options.worktreesDir.trim();
  if (worktreesDir.length === 0) {
    throw new Error("worktreesDir must be a non-empty path.");
  }
  if (!SAFE_RUN_ID_PATTERN.test(options.runId)) {
    throw new Error("Invalid runId for worktree provisioning.");
  }

  await fs.promises.mkdir(worktreesDir, { recursive: true, mode: 0o700 });
  const realRoot = await fs.promises.realpath(worktreesDir);

  if (options.existingWorktreePath !== undefined && options.existingWorktreePath.trim().length > 0) {
    const existing = options.existingWorktreePath.trim();
    const resolvedExisting = path.resolve(existing);
    if (!isStrictlyWithinDirectory(realRoot, resolvedExisting)) {
      throw new Error("Persisted run worktree path is outside the configured worktrees root.");
    }
    return validateContainedDirectory(realRoot, resolvedExisting);
  }

  const targetPath = path.join(realRoot, options.runId);
  if (!isStrictlyWithinDirectory(realRoot, targetPath)) {
    throw new Error("Computed run worktree path escapes the configured worktrees root.");
  }

  // If the directory already exists (e.g., resuming an old null-row run or retry),
  // validate containment and preserve all existing edits without resetting.
  try {
    await fs.promises.lstat(targetPath);
    return await validateContainedDirectory(realRoot, targetPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw err;
    }
  }

  const disabledHooks = "__archon_disabled_hooks__";
  try {
    const repository = options.repository?.trim();
    const githubToken = options.githubToken?.trim();
    const repoPath = options.repoPath?.trim();

    if (
      repository !== undefined &&
      repository.length > 0 &&
      githubToken !== undefined &&
      githubToken.length > 0
    ) {
      const remoteUrl = buildGitRemoteUrl(repository, options.gitBaseUrl);
      const remoteEnv = buildEphemeralGitEnv(remoteUrl, githubToken);
      try {
        await runGitCommand(
          ["clone", "--no-hardlinks", "--", remoteUrl, targetPath],
          { env: remoteEnv, timeoutMs: 60_000 },
        );
      } catch (error) {
        const rawMsg =
          (error instanceof Error ? error.message : String(error)) +
          (typeof (error as { stderr?: unknown })?.stderr === "string"
            ? ` ${(error as { stderr: string }).stderr}`
            : "");
        const safeMsg = defaultRedactor.redactForLog(rawMsg);
        if (
          /authentication failed|401|403|invalid username or token|could not read username|terminal prompts disabled|permission to .* denied|bad credentials/i.test(
            safeMsg,
          )
        ) {
          const who = options.authorLogin ? ` for "${options.authorLogin}"` : "";
          throw new GitHubAuthError(
            `GitHub clone authorization failed${who}. Please sign in with GitHub again.`,
          );
        }
        throw new Error(`Failed to clone repository "${repository}": ${safeMsg}`);
      }
      await runGitCommand(["-C", targetPath, "config", "core.hooksPath", disabledHooks], {
        env: remoteEnv,
      });
      await runGitCommand(["-C", targetPath, "config", "core.fsmonitor", "false"], {
        env: remoteEnv,
      });
      await runGitCommand(["-C", targetPath, "config", "core.symlinks", "false"], {
        env: remoteEnv,
      });
      await runGitCommand(["-C", targetPath, "config", "credential.helper", ""], {
        env: remoteEnv,
      });
      await runGitCommand(["-C", targetPath, "config", "http.followRedirects", "false"], {
        env: remoteEnv,
      });
    } else if (repoPath !== undefined && repoPath.length > 0) {
      const realRepoPath = await fs.promises.realpath(repoPath);
      await runGit([
        "-c",
        `core.hooksPath=${disabledHooks}`,
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.symlinks=false",
        "-c",
        "core.sshCommand=false",
        "-c",
        "credential.helper=",
        "clone",
        "--local",
        "--no-hardlinks",
        "--",
        realRepoPath,
        targetPath,
      ]);
      // Detach origin remote so source repo host path and remotes are not exposed inside the run repo.
      try {
        await runGit(["-C", targetPath, "remote", "remove", "origin"]);
      } catch {
        // Ignore if origin was not created.
      }
      await runGit(["-C", targetPath, "config", "core.hooksPath", disabledHooks]);
      await runGit(["-C", targetPath, "config", "core.fsmonitor", "false"]);
      await runGit(["-C", targetPath, "config", "core.symlinks", "false"]);
    } else {
      await fs.promises.mkdir(targetPath, { recursive: true });
      await runGit([
        "-c",
        `core.hooksPath=${disabledHooks}`,
        "-c",
        "core.fsmonitor=false",
        "init",
        "--",
        targetPath,
      ]);
      await runGit(["-C", targetPath, "config", "core.hooksPath", disabledHooks]);
      await runGit(["-C", targetPath, "config", "core.fsmonitor", "false"]);
      await runGit(["-C", targetPath, "config", "core.symlinks", "false"]);
    }

    return await validateContainedDirectory(realRoot, targetPath);
  } catch (error) {
    try {
      await fs.promises.rm(targetPath, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of failed partial provisioning.
    }
    throw error;
  }
}
