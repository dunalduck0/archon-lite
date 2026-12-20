import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import {
  createVerifiedDisposableProfileDir,
  removeDirWithRetries,
} from "./harness.ts";

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

export const UBUNTU_SSH_HOST = "homeserver-dev";
export const UBUNTU_LAN_HOST = "192.168.1.55";
export const UBUNTU_LAN_PORT = 4302;
export const UBUNTU_URL = `http://${UBUNTU_LAN_HOST}:${UBUNTU_LAN_PORT}`;
export const UBUNTU_BASE_DIR = "$HOME/arena/c3";
export const UBUNTU_APP_DIR = "$HOME/arena/c3/app";
export const UBUNTU_DATA_DIR = "$HOME/arena/c3/data";
export const UBUNTU_PID_FILE = "$HOME/arena/c3/server.pid";
export const UBUNTU_LOG_FILE = "$HOME/arena/c3/server.log";

export async function runSsh(command: string, timeoutMs = 60_000): Promise<string> {
  const { stdout } = await execFileAsync(
    "ssh",
    [
      "-n",
      "-T",
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=15",
      "-o",
      "ServerAliveInterval=10",
      UBUNTU_SSH_HOST,
      command,
    ],
    { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 },
  );
  return stdout.trim();
}

let deployedOnce = false;

export async function deployAppToUbuntu(): Promise<void> {
  if (deployedOnce) {
    return;
  }

  // 1. Verify Node 24+ and writable ~/arena/c3/
  const envCheck = await runSsh(
    `node -e "const major=Number(process.versions.node.split('.')[0]); if(major<24) process.exit(1); console.log(process.versions.node)" && mkdir -p ${UBUNTU_APP_DIR} ${UBUNTU_DATA_DIR}`,
  );
  if (!envCheck) {
    throw new Error("Ubuntu Node 24+ check returned empty output.");
  }

  // 2. Clean app source directory (preserve node_modules if present for speed, replace src + manifests)
  await runSsh(`rm -rf ${UBUNTU_APP_DIR}/src ${UBUNTU_APP_DIR}/package.json ${UBUNTU_APP_DIR}/package-lock.json ${UBUNTU_APP_DIR}/tsconfig.json`);

  // 3. Stream current source and manifests via tar over SSH (never a git worktree on Ubuntu)
  await new Promise<void>((resolve, reject) => {
    const tar = spawn(
      "tar",
      ["-cf", "-", "package.json", "package-lock.json", "tsconfig.json", "src"],
      { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"] },
    );
    const ssh = spawn(
      "ssh",
      ["-o", "BatchMode=yes", UBUNTU_SSH_HOST, `tar -xf - -C ${UBUNTU_APP_DIR}`],
      { stdio: ["pipe", "pipe", "pipe"] },
    );

    let tarErr = "";
    let sshErr = "";
    tar.stderr.on("data", (d: Buffer) => {
      tarErr += d.toString("utf8");
    });
    ssh.stderr.on("data", (d: Buffer) => {
      sshErr += d.toString("utf8");
    });

    tar.stdout.pipe(ssh.stdin);

    let tarCode: number | null = null;
    let sshCode: number | null = null;
    const maybeDone = (): void => {
      if (tarCode === null || sshCode === null) {
        return;
      }
      if (tarCode !== 0) {
        reject(new Error(`tar failed (${tarCode}): ${tarErr}`));
      } else if (sshCode !== 0) {
        reject(new Error(`ssh tar extract failed (${sshCode}): ${sshErr}`));
      } else {
        resolve();
      }
    };

    tar.on("error", reject);
    ssh.on("error", reject);
    tar.on("close", (code) => {
      tarCode = code ?? 1;
      maybeDone();
    });
    ssh.on("close", (code) => {
      sshCode = code ?? 1;
      maybeDone();
    });
  });

  // 4. Provision Linux npm cache if needed and verify offline production install in ~/arena/c3/app only
  await runSsh(
    `cd ${UBUNTU_APP_DIR} && (npm ci --offline --omit=dev --no-audit --no-fund >/dev/null 2>&1 || (npm ci --omit=dev --no-audit --no-fund >/dev/null && npm ci --offline --omit=dev --no-audit --no-fund >/dev/null))`,
    120_000,
  );

  deployedOnce = true;
}

export async function isUbuntuPortListening(): Promise<boolean> {
  const out = await runSsh(`ss -tln | grep ':${UBUNTU_LAN_PORT} ' || true`);
  return out.length > 0;
}

async function waitForUbuntuReady(timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${UBUNTU_URL}/`);
      if (res.status === 200) {
        return;
      }
    } catch {
      // Not ready yet
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  const logTail = await runSsh(`tail -n 30 ${UBUNTU_LOG_FILE} 2>/dev/null || true`);
  throw new Error(`Timed out waiting for Ubuntu server at ${UBUNTU_URL}/. Log:\n${logTail}`);
}

export async function startUbuntuServer(): Promise<number> {
  const pidStr = await runSsh(
    `set -e; if ss -tln | grep -q ':${UBUNTU_LAN_PORT} '; then echo "PORT_IN_USE" >&2; exit 2; fi; cd ${UBUNTU_APP_DIR}; HOST=${UBUNTU_LAN_HOST} PORT=${UBUNTU_LAN_PORT} ARCHON_DATA_DIR=${UBUNTU_DATA_DIR} ARCHON_COPILOT_MODE=offline ARCHON_COPILOT_TOKEN="" nohup node src/index.ts </dev/null >${UBUNTU_LOG_FILE} 2>&1 & PID=$!; echo $PID > ${UBUNTU_PID_FILE}; echo $PID`,
  );
  const pid = Number.parseInt(pidStr, 10);
  if (!Number.isFinite(pid) || pid <= 0) {
    throw new Error(`Failed to capture valid remote PID: "${pidStr}"`);
  }

  await waitForUbuntuReady();

  // Verify exact LAN listener (never 0.0.0.0)
  const listener = await runSsh(`ss -tln | grep '${UBUNTU_LAN_HOST}:${UBUNTU_LAN_PORT}' || true`);
  if (!listener.includes(`${UBUNTU_LAN_HOST}:${UBUNTU_LAN_PORT}`)) {
    await stopUbuntuServer(pid);
    throw new Error(`Expected listener on ${UBUNTU_LAN_HOST}:${UBUNTU_LAN_PORT}, got: "${listener}"`);
  }

  return pid;
}

export async function stopUbuntuServer(
  pid?: number,
  options: { readonly cleanDataDir?: boolean } = {},
): Promise<void> {
  const killSnippet = pid
    ? `PID=${pid}`
    : `PID=$(cat ${UBUNTU_PID_FILE} 2>/dev/null || true)`;
  const cleanSnippet = options.cleanDataDir ? `rm -rf ${UBUNTU_DATA_DIR};` : "";

  const result = await runSsh(
    `${killSnippet}; if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then kill -TERM "$PID" 2>/dev/null || true; for i in $(seq 1 30); do kill -0 "$PID" 2>/dev/null || break; sleep 0.1; done; if kill -0 "$PID" 2>/dev/null; then kill -KILL "$PID" 2>/dev/null || true; fi; fi; rm -f ${UBUNTU_PID_FILE}; ${cleanSnippet} for i in $(seq 1 30); do ss -tln | grep -q ':${UBUNTU_LAN_PORT} ' || { echo PORT_FREE; exit 0; }; sleep 0.1; done; echo PORT_BUSY; exit 1`,
  );
  if (!result.includes("PORT_FREE")) {
    throw new Error(`Ubuntu port ${UBUNTU_LAN_PORT} is still listening after stopping server.`);
  }
}

export interface UbuntuE2eSession {
  readonly url: string;
  readonly profileDir: string;
  readonly context: BrowserContext;
  readonly page: Page;
  restartServer(): Promise<number>;
}

export async function runWithUbuntuHarness<T>(
  fn: (session: UbuntuE2eSession) => Promise<T>,
  options: { onReady?: (info: { profileDir: string; pid: number }) => void } = {},
): Promise<T> {
  await deployAppToUbuntu();

  // Clean data directory before each test run
  await runSsh(`rm -rf ${UBUNTU_DATA_DIR} && mkdir -p ${UBUNTU_DATA_DIR}`);

  const profileDir = createVerifiedDisposableProfileDir();
  let currentPid: number | undefined;
  let context: BrowserContext | undefined;
  let cleanupError: unknown;

  try {
    currentPid = await startUbuntuServer();

    context = await chromium.launchPersistentContext(profileDir, {
      channel: "msedge",
      headless: true,
      viewport: { width: 1280, height: 800 },
    });

    const page = context.pages()[0] ?? (await context.newPage());
    options.onReady?.({ profileDir, pid: currentPid });

    return await fn({
      url: UBUNTU_URL,
      profileDir,
      context,
      page,
      async restartServer(): Promise<number> {
        await stopUbuntuServer(currentPid);
        currentPid = undefined;
        currentPid = await startUbuntuServer();
        return currentPid;
      },
    });
  } finally {
    if (context !== undefined) {
      try {
        await context.close();
      } catch (err) {
        cleanupError = cleanupError ?? err;
      }
    }
    try {
      await stopUbuntuServer(currentPid, { cleanDataDir: true });
    } catch (err) {
      cleanupError = cleanupError ?? err;
    }
    try {
      await removeDirWithRetries(profileDir);
      if (fs.existsSync(profileDir)) {
        throw new Error(`Disposable Edge profile directory still exists: ${profileDir}`);
      }
    } catch (err) {
      cleanupError = cleanupError ?? err;
    }

    if (cleanupError !== undefined) {
      throw cleanupError;
    }
  }
}
