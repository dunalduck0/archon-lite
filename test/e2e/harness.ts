import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type BrowserContext, type Page } from "playwright-core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const ENTRYPOINT = path.join(REPO_ROOT, "test", "e2e", "server.ts");

export const E2E_HOST = "127.0.0.1";
export const E2E_DEFAULT_PORT = 4301;
export const E2E_PORT_MIN = 4310;
export const E2E_PORT_MAX = 4329;

export interface E2eSession {
  readonly url: string;
  readonly port: number;
  readonly profileDir: string;
  readonly worktreesDir: string;
  readonly context: BrowserContext;
  readonly page: Page;
}

export interface RunWithE2eOptions {
  readonly port?: number;
  readonly admittedGithubIds?: string;
  readonly devContainerRunner?: "standin" | "docker";
  readonly devContainerStandinFail?: boolean;
  readonly repoPath?: string;
  readonly readinessTimeoutMs?: number;
  readonly onReady?: (info: { port: number; profileDir: string; worktreesDir: string; url: string }) => void;
}

export async function isPortFree(host: string, port: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const tester = net.createServer();
    tester.once("error", () => resolve(false));
    tester.once("listening", () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, host);
  });
}

export async function findAvailableE2ePort(preferred?: number): Promise<number> {
  if (preferred !== undefined) {
    const allowed =
      preferred === E2E_DEFAULT_PORT ||
      (preferred >= E2E_PORT_MIN && preferred <= E2E_PORT_MAX);
    if (!allowed) {
      throw new Error(
        `E2E port ${preferred} is outside allowed ports (${E2E_DEFAULT_PORT} or ${E2E_PORT_MIN}-${E2E_PORT_MAX}).`,
      );
    }
    if (await isPortFree(E2E_HOST, preferred)) {
      return preferred;
    }
    throw new Error(`Preferred E2E port ${preferred} is already in use.`);
  }

  if (await isPortFree(E2E_HOST, E2E_DEFAULT_PORT)) {
    return E2E_DEFAULT_PORT;
  }

  for (let port = E2E_PORT_MIN; port <= E2E_PORT_MAX; port += 1) {
    if (await isPortFree(E2E_HOST, port)) {
      return port;
    }
  }
  throw new Error(
    `No free port available on ${E2E_DEFAULT_PORT} or in range ${E2E_PORT_MIN}-${E2E_PORT_MAX}.`,
  );
}

export function createVerifiedDisposableProfileDir(): string {
  const tmpRoot = path.resolve(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(tmpRoot, "archon-lite-msedge-"));
  const resolved = path.resolve(dir);

  // Fail closed if the profile directory is not a fresh empty directory inside os.tmpdir().
  if (!resolved.startsWith(tmpRoot + path.sep)) {
    throw new Error("Refusing to launch Edge: profile directory is outside os.tmpdir().");
  }
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new Error("Refusing to launch Edge: profile path is not a directory.");
  }
  const entries = fs.readdirSync(resolved);
  if (entries.length !== 0) {
    throw new Error("Refusing to launch Edge: disposable profile directory is not empty.");
  }
  return resolved;
}

export async function removeDirWithRetries(dirPath: string, attempts = 20): Promise<void> {
  for (let i = 0; i < attempts; i += 1) {
    if (!fs.existsSync(dirPath)) {
      return;
    }
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      if (!fs.existsSync(dirPath)) {
        return;
      }
    } catch {
      // Windows Edge child processes may release locks a few ms after close().
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  if (fs.existsSync(dirPath)) {
    fs.rmSync(dirPath, { recursive: true, force: true });
  }
}

async function waitForServerReady(
  url: string,
  child: ChildProcess,
  timeoutMs: number,
  stderrChunks: string[],
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `App server exited early with code ${child.exitCode}: ${stderrChunks.join("").trim()}`,
      );
    }
    try {
      const res = await fetch(`${url}/login`);
      if (res.status === 200) {
        return;
      }
    } catch {
      // Server not listening yet.
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${url}/ to become ready.`);
}

async function stopChildProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) {
    return;
  }

  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
  });

  child.kill("SIGTERM");

  const timer = setTimeout(() => {
    if (child.exitCode === null) {
      child.kill("SIGKILL");
    }
  }, 3000);
  timer.unref();

  await exited;
  clearTimeout(timer);
}

export async function runWithE2eHarness<T>(
  fn: (session: E2eSession) => Promise<T>,
  options: RunWithE2eOptions = {},
): Promise<T> {
  const port = await findAvailableE2ePort(options.port);
  const url = `http://${E2E_HOST}:${port}`;
  const profileDir = createVerifiedDisposableProfileDir();
  const worktreesDir = fs.mkdtempSync(path.join(os.tmpdir(), "archon-lite-e2e-worktrees-"));
  const stderrChunks: string[] = [];

  const childEnv: Record<string, string | undefined> = {
    ...process.env,
    HOST: E2E_HOST,
    PORT: String(port),
    ARCHON_AUTH_MODE: "standin",
    ARCHON_GITHUB_MODE: "standin",
    ARCHON_ADMITTED_GITHUB_IDS: options.admittedGithubIds ?? "1001",
    ARCHON_OWNER_GITHUB_ID: "1001",
    ARCHON_COPILOT_MODE: "offline",
    ARCHON_COPILOT_TOKEN: "",
    ARCHON_WORKTREES_DIR: worktreesDir,
    ARCHON_DEVCONTAINER_RUNNER: options.devContainerRunner ?? "standin",
    ...(options.devContainerStandinFail ? { ARCHON_DEVCONTAINER_STANDIN_FAIL: "1" } : {}),
    ...(options.repoPath ? { ARCHON_REPO_PATH: options.repoPath } : {}),
  };
  delete childEnv.DATABASE_URL;
  if (!options.devContainerStandinFail) {
    delete childEnv.ARCHON_DEVCONTAINER_STANDIN_FAIL;
  }

  const child = spawn(process.execPath, [ENTRYPOINT], {
    cwd: REPO_ROOT,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });

  child.stderr?.on("data", (chunk: Buffer) => {
    stderrChunks.push(chunk.toString("utf8"));
  });

  let context: BrowserContext | undefined;

  try {
    await waitForServerReady(url, child, options.readinessTimeoutMs ?? 10_000, stderrChunks);

    context = await chromium.launchPersistentContext(profileDir, {
      channel: "msedge",
      headless: true,
      viewport: { width: 1280, height: 800 },
    });

    const page = context.pages()[0] ?? (await context.newPage());
    options.onReady?.({ port, profileDir, worktreesDir, url });

    return await fn({ url, port, profileDir, worktreesDir, context, page });
  } finally {
    if (context !== undefined) {
      try {
        await context.close();
      } catch {
        // Ensure server and temporary profile are still cleaned up.
      }
    }
    await stopChildProcess(child);
    await removeDirWithRetries(profileDir);
    await removeDirWithRetries(worktreesDir);
  }
}
