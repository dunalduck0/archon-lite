import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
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
export const UBUNTU_LAN_PORT = 4343;
export const UBUNTU_URL = `https://${UBUNTU_LAN_HOST}:${UBUNTU_LAN_PORT}`;
export const UBUNTU_BASE_DIR = "$HOME/arena/c3";
export const UBUNTU_APP_DIR = "$HOME/arena/c3/app";
export const UBUNTU_RUNS_DIR = "$HOME/arena/c3/runs";

export const UBUNTU_PG_CONTAINER = "c3-postgres";
export const UBUNTU_PG_IMAGE = "postgres:16-alpine";
export const UBUNTU_DEVCONTAINER_IMAGE = "node:24-alpine";
export const UBUNTU_PG_HOST = "127.0.0.1";
export const UBUNTU_PG_PORT = 4332;
export const UBUNTU_PG_USER = "archon";
export const UBUNTU_PG_PASSWORD = "archon_test_pw";
const UBUNTU_PG_MEMORY_BYTES = 1024 * 1024 * 1024; // 1g

export function buildUbuntuDatabaseUrl(dbName: string): string {
  return `postgres://${UBUNTU_PG_USER}:${UBUNTU_PG_PASSWORD}@${UBUNTU_PG_HOST}:${UBUNTU_PG_PORT}/${dbName}`;
}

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
    `node -e "const major=Number(process.versions.node.split('.')[0]); if(major<24) process.exit(1); console.log(process.versions.node)" && mkdir -p ${UBUNTU_APP_DIR} ${UBUNTU_RUNS_DIR}`,
  );
  if (!envCheck) {
    throw new Error("Ubuntu Node 24+ check returned empty output.");
  }

  // 2. Clean app source directory (preserve node_modules if present for speed, replace src + manifests + remote pg check)
  await runSsh(
    `rm -rf ${UBUNTU_APP_DIR}/src ${UBUNTU_APP_DIR}/test ${UBUNTU_APP_DIR}/package.json ${UBUNTU_APP_DIR}/package-lock.json ${UBUNTU_APP_DIR}/tsconfig.json`,
  );

  // 3. Stream current source, manifests, and remote PG check script via tar over SSH (never a git worktree on Ubuntu)
  await new Promise<void>((resolve, reject) => {
    const tar = spawn(
      "tar",
      [
        "-cf",
        "-",
        "package.json",
        "package-lock.json",
        "tsconfig.json",
        "src",
        "test/e2e/ubuntu-pg-check.ts",
      ],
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

export async function ensureUbuntuPostgres(): Promise<void> {
  // 1. Verify rootless Docker on homeserver-dev
  const secOpts = await runSsh(`docker info --format '{{.SecurityOptions}}'`);
  if (!secOpts.includes("rootless")) {
    throw new Error(`Expected rootless Docker on ${UBUNTU_SSH_HOST}, got SecurityOptions: "${secOpts}"`);
  }

  // 2. Inspect existing c3-postgres if any; refuse unsafe/conflicting container
  const inspectRaw = await runSsh(
    `docker inspect --format '{{json .}}' ${UBUNTU_PG_CONTAINER} 2>/dev/null || echo NOT_FOUND`,
  );

  if (inspectRaw === "NOT_FOUND") {
    await runSsh(
      `docker run -d --name ${UBUNTU_PG_CONTAINER} --memory=1g -p ${UBUNTU_PG_HOST}:${UBUNTU_PG_PORT}:5432 -e POSTGRES_USER=${UBUNTU_PG_USER} -e POSTGRES_PASSWORD=${UBUNTU_PG_PASSWORD} -e POSTGRES_DB=postgres ${UBUNTU_PG_IMAGE}`,
      120_000,
    );
  } else {
    const container = JSON.parse(inspectRaw) as {
      Config?: { Image?: string };
      HostConfig?: {
        Memory?: number;
        PortBindings?: Record<string, Array<{ HostIp?: string; HostPort?: string }>>;
      };
      State?: { Running?: boolean };
    };
    const mem = container.HostConfig?.Memory ?? 0;
    const bindings = container.HostConfig?.PortBindings?.["5432/tcp"] ?? [];
    const exactLoopbackBinding =
      bindings.length === 1 &&
      bindings[0]?.HostIp === UBUNTU_PG_HOST &&
      bindings[0]?.HostPort === String(UBUNTU_PG_PORT);

    if (mem !== UBUNTU_PG_MEMORY_BYTES || !exactLoopbackBinding) {
      throw new Error(
        `Refusing unsafe existing ${UBUNTU_PG_CONTAINER} container (memory=${mem}, bindings=${JSON.stringify(bindings)}). Expected memory=${UBUNTU_PG_MEMORY_BYTES} and single binding ${UBUNTU_PG_HOST}:${UBUNTU_PG_PORT}.`,
      );
    }

    if (!container.State?.Running) {
      await runSsh(`docker start ${UBUNTU_PG_CONTAINER}`);
    }
  }

  // 3. Verify 127.0.0.1:4332 listener ONLY (never 0.0.0.0 or 192.168.1.55)
  const pgListeners = await runSsh(`ss -tln | grep ':${UBUNTU_PG_PORT} ' || true`);
  const listenerLines = pgListeners
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (
    listenerLines.length === 0 ||
    listenerLines.some((line) => !line.includes(`${UBUNTU_PG_HOST}:${UBUNTU_PG_PORT}`))
  ) {
    throw new Error(
      `Expected ${UBUNTU_PG_CONTAINER} to bind ONLY to ${UBUNTU_PG_HOST}:${UBUNTU_PG_PORT}, got:\n${pgListeners}`,
    );
  }

  // 4. Bounded pg_isready check
  const ready = await runSsh(
    `for i in $(seq 1 40); do docker exec ${UBUNTU_PG_CONTAINER} pg_isready -U ${UBUNTU_PG_USER} -d postgres >/dev/null 2>&1 && { echo PG_READY; exit 0; }; sleep 0.25; done; echo PG_TIMEOUT; exit 1`,
    30_000,
  );
  if (!ready.includes("PG_READY")) {
    throw new Error(`Timed out waiting for ${UBUNTU_PG_CONTAINER} pg_isready.`);
  }
}

export async function stopUbuntuPostgres(): Promise<void> {
  // Never touch any container other than c3-postgres; never run docker system prune
  await runSsh(`docker rm -f ${UBUNTU_PG_CONTAINER} >/dev/null 2>&1 || true`);
}

export async function listUbuntuDevContainers(): Promise<string[]> {
  const out = await runSsh(
    `docker ps -a --filter 'name=^/c3-dev-' --format '{{.Names}}' || true`,
  );
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export async function listUbuntuC3Containers(): Promise<string[]> {
  const out = await runSsh(
    `docker ps -a --filter 'name=^/c3-' --format '{{.Names}}' || true`,
  );
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export async function removeOwnedUbuntuDevContainers(): Promise<void> {
  // Never run docker system prune and never touch non-c3-dev-* containers!
  const names = await listUbuntuDevContainers();
  for (const name of names) {
    if (/^c3-dev-[a-zA-Z0-9_.-]+$/.test(name)) {
      await runSsh(`docker rm -f ${name} >/dev/null 2>&1 || true`);
    }
  }
}

export async function listUbuntuC3Processes(): Promise<string[]> {
  const out = await runSsh(
    `ps -eo pid,args | grep -E 'node src/index\\.ts|arena/c3' | grep -v grep || true`,
  );
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

let devContainerPrereqsVerified = false;

export async function ensureUbuntuDevContainerPrereqs(): Promise<void> {
  if (!devContainerPrereqsVerified) {
    // 1. Verify Git is installed
    const gitVer = await runSsh(`git --version`);
    if (!gitVer.toLowerCase().includes("git version")) {
      throw new Error(`Expected git on ${UBUNTU_SSH_HOST}, got: "${gitVer}"`);
    }

    // 2. Verify rootless Docker
    const secOpts = await runSsh(`docker info --format '{{.SecurityOptions}}'`);
    if (!secOpts.includes("rootless")) {
      throw new Error(`Expected rootless Docker on ${UBUNTU_SSH_HOST}, got SecurityOptions: "${secOpts}"`);
    }

    // 3. Ensure node:24-alpine is available locally on homeserver-dev
    await runSsh(
      `docker image inspect ${UBUNTU_DEVCONTAINER_IMAGE} >/dev/null 2>&1 || docker pull ${UBUNTU_DEVCONTAINER_IMAGE}`,
      180_000,
    );

    devContainerPrereqsVerified = true;
  }

  // Always refuse pre-existing c3-dev-* container conflicts before starting a new run
  const existing = await listUbuntuDevContainers();
  if (existing.length > 0) {
    throw new Error(
      `Refusing to start Ubuntu E2E: pre-existing c3-dev-* containers found on ${UBUNTU_SSH_HOST}: ${existing.join(", ")}`,
    );
  }
}

export async function createRunDatabase(runId: string): Promise<string> {
  const dbName = `c3_run_${runId.replace(/[^a-z0-9]/gi, "").toLowerCase()}`;
  await runSsh(
    `docker exec ${UBUNTU_PG_CONTAINER} psql -U ${UBUNTU_PG_USER} -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE ${dbName};"`,
  );
  return dbName;
}

export async function dropRunDatabase(dbName: string): Promise<void> {
  if (!/^c3_run_[a-z0-9]+$/.test(dbName)) {
    throw new Error(`Refusing to drop non-run database: ${dbName}`);
  }
  await runSsh(
    `docker exec ${UBUNTU_PG_CONTAINER} psql -U ${UBUNTU_PG_USER} -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS ${dbName} WITH (FORCE);" >/dev/null 2>&1 || true`,
  );
}

export async function runUbuntuPostgresIntegrationCheck(): Promise<void> {
  await deployAppToUbuntu();
  await ensureUbuntuPostgres();

  const runId = crypto.randomBytes(6).toString("hex");
  const dbName = await createRunDatabase(runId);
  const databaseUrl = buildUbuntuDatabaseUrl(dbName);

  try {
    const out = await runSsh(
      `cd ${UBUNTU_APP_DIR} && DATABASE_URL='${databaseUrl}' node test/e2e/ubuntu-pg-check.ts`,
      60_000,
    );
    if (!out.includes("UBUNTU_PG_CHECK_OK")) {
      throw new Error(`Unexpected ubuntu-pg-check.ts output:\n${out}`);
    }
  } finally {
    await dropRunDatabase(dbName);
  }
}

export async function isUbuntuPortListening(): Promise<boolean> {
  const out = await runSsh(`ss -tln | grep ':${UBUNTU_LAN_PORT} ' || true`);
  return out.length > 0;
}

export async function ubuntuRunDirExists(runDir: string): Promise<boolean> {
  const out = await runSsh(`test -e ${runDir} && echo EXISTS || echo GONE`);
  return out.trim() === "EXISTS";
}

interface UbuntuRunPaths {
  readonly runId: string;
  readonly runDir: string;
  readonly worktreesDir: string;
  readonly tlsDir: string;
  readonly certFile: string;
  readonly keyFile: string;
  readonly certPem: string;
  readonly pidFile: string;
  readonly logFile: string;
  readonly dbName: string;
  readonly databaseUrl: string;
  readonly admittedGithubIds: string;
  readonly devContainerImage?: string;
}

function httpsGetStatus(urlStr: string, caPem: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: `${u.pathname}${u.search}`,
        method: "GET",
        ca: caPem,
        timeout: 3_000,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error("HTTPS readiness probe timed out"));
    });
    req.on("error", reject);
    req.end();
  });
}

async function generateUbuntuEphemeralTlsCert(
  tlsDir: string,
  certFile: string,
  keyFile: string,
): Promise<string> {
  await runSsh(
    `set -e; mkdir -p ${tlsDir}; chmod 700 ${tlsDir}; openssl req -x509 -newkey rsa:2048 -keyout ${keyFile} -out ${certFile} -days 1 -nodes -subj "/CN=${UBUNTU_LAN_HOST}" -addext "subjectAltName=IP:${UBUNTU_LAN_HOST}" >/dev/null 2>&1; chmod 600 ${keyFile}; chmod 644 ${certFile}`,
    30_000,
  );
  const certPem = await runSsh(`cat ${certFile}`);
  if (!certPem.includes("BEGIN CERTIFICATE")) {
    throw new Error("Failed to generate ephemeral self-signed certificate on homeserver-dev.");
  }
  return certPem;
}

async function waitForUbuntuLoginReady(
  paths: UbuntuRunPaths,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const status = await httpsGetStatus(`${UBUNTU_URL}/login`, paths.certPem);
      if (status === 200) {
        return;
      }
    } catch {
      // Not ready yet
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  const logTail = await runSsh(`tail -n 30 ${paths.logFile} 2>/dev/null || true`);
  throw new Error(`Timed out waiting for Ubuntu HTTPS server at ${UBUNTU_URL}/login. Log:\n${logTail}`);
}

export async function startUbuntuServer(paths: UbuntuRunPaths): Promise<number> {
  const imageEnv =
    paths.devContainerImage !== undefined
      ? ` ARCHON_DEVCONTAINER_IMAGE='${paths.devContainerImage}'`
      : ` ARCHON_DEVCONTAINER_IMAGE='${UBUNTU_DEVCONTAINER_IMAGE}'`;
  const pidStr = await runSsh(
    `set -e; if ss -tln | grep -q ':${UBUNTU_LAN_PORT} '; then echo "PORT_IN_USE" >&2; exit 2; fi; cd ${UBUNTU_APP_DIR}; HOST=${UBUNTU_LAN_HOST} PORT=${UBUNTU_LAN_PORT} ARCHON_TLS_CERT="${paths.certFile}" ARCHON_TLS_KEY="${paths.keyFile}" DATABASE_URL='${paths.databaseUrl}' ARCHON_COPILOT_MODE=offline ARCHON_COPILOT_TOKEN="" ARCHON_AUTH_MODE=standin ARCHON_GITHUB_MODE=standin ARCHON_ADMITTED_GITHUB_IDS='${paths.admittedGithubIds}' ARCHON_OWNER_GITHUB_ID=1001 ARCHON_COOKIE_SECRET=ubuntu-e2e-secret ARCHON_WORKTREES_DIR="${paths.worktreesDir}" ARCHON_DEVCONTAINER_RUNNER=docker${imageEnv} nohup node src/index.ts </dev/null >${paths.logFile} 2>&1 & PID=$!; echo $PID > ${paths.pidFile}; echo $PID`,
  );
  const pid = Number.parseInt(pidStr, 10);
  if (!Number.isFinite(pid) || pid <= 0) {
    throw new Error(`Failed to capture valid remote PID: "${pidStr}"`);
  }

  await waitForUbuntuLoginReady(paths);

  // Verify exact LAN listener (never 0.0.0.0)
  const listener = await runSsh(`ss -tln | grep ':${UBUNTU_LAN_PORT} ' || true`);
  const listenerLines = listener
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (
    listenerLines.length === 0 ||
    listenerLines.some((line) => !line.includes(`${UBUNTU_LAN_HOST}:${UBUNTU_LAN_PORT}`))
  ) {
    await stopUbuntuServer(paths, pid);
    throw new Error(`Expected exclusive listener on ${UBUNTU_LAN_HOST}:${UBUNTU_LAN_PORT}, got: "${listener}"`);
  }

  return pid;
}

export async function stopUbuntuServer(
  paths: UbuntuRunPaths,
  pid?: number,
  options: { readonly removeRunDir?: boolean } = {},
): Promise<void> {
  const killSnippet = pid
    ? `PID=${pid}`
    : `PID=$(cat ${paths.pidFile} 2>/dev/null || true)`;
  const cleanSnippet = options.removeRunDir ? `rm -rf ${paths.runDir};` : "";

  const result = await runSsh(
    `${killSnippet}; if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then kill -TERM "$PID" 2>/dev/null || true; for i in $(seq 1 30); do kill -0 "$PID" 2>/dev/null || break; sleep 0.1; done; if kill -0 "$PID" 2>/dev/null; then kill -KILL "$PID" 2>/dev/null || true; fi; fi; rm -f ${paths.pidFile}; ${cleanSnippet} for i in $(seq 1 30); do ss -tln | grep -q ':${UBUNTU_LAN_PORT} ' || { echo PORT_FREE; exit 0; }; sleep 0.1; done; echo PORT_BUSY; exit 1`,
  );
  if (!result.includes("PORT_FREE")) {
    throw new Error(`Ubuntu port ${UBUNTU_LAN_PORT} is still listening after stopping server.`);
  }
}

export async function runDatabaseExists(dbName: string): Promise<boolean> {
  if (!/^c3_run_[a-z0-9]+$/.test(dbName)) {
    throw new Error(`Invalid run database name: ${dbName}`);
  }
  const out = await runSsh(
    `docker exec ${UBUNTU_PG_CONTAINER} psql -U ${UBUNTU_PG_USER} -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '${dbName}';"`,
  );
  return out.trim() === "1";
}

export interface UbuntuE2eSession {
  readonly url: string;
  readonly profileDir: string;
  readonly dbName: string;
  readonly runDir: string;
  readonly worktreesDir: string;
  readonly tlsDir: string;
  readonly certPem: string;
  readonly logFile: string;
  readonly context: BrowserContext;
  readonly page: Page;
  restartServer(): Promise<number>;
}

export async function runWithUbuntuHarness<T>(
  fn: (session: UbuntuE2eSession) => Promise<T>,
  options: {
    readonly admittedGithubIds?: string;
    readonly devContainerImage?: string;
    readonly onReady?: (info: { profileDir: string; pid: number; dbName: string; runDir: string }) => void;
  } = {},
): Promise<T> {
  await deployAppToUbuntu();
  await ensureUbuntuPostgres();
  await ensureUbuntuDevContainerPrereqs();

  const runId = crypto.randomBytes(6).toString("hex");
  const runDir = `${UBUNTU_RUNS_DIR}/${runId}`;
  const worktreesDir = `${runDir}/worktrees`;
  const tlsDir = `${runDir}/tls`;
  const certFile = `${tlsDir}/server.crt`;
  const keyFile = `${tlsDir}/server.key`;
  const pidFile = `${runDir}/server.pid`;
  const logFile = `${runDir}/server.log`;
  const dbName = await createRunDatabase(runId);

  await runSsh(`mkdir -p ${worktreesDir}`);
  const certPem = await generateUbuntuEphemeralTlsCert(tlsDir, certFile, keyFile);

  const paths: UbuntuRunPaths = {
    runId,
    runDir,
    worktreesDir,
    tlsDir,
    certFile,
    keyFile,
    certPem,
    pidFile,
    logFile,
    dbName,
    databaseUrl: buildUbuntuDatabaseUrl(dbName),
    admittedGithubIds: options.admittedGithubIds ?? "1001",
    ...(options.devContainerImage !== undefined
      ? { devContainerImage: options.devContainerImage }
      : {}),
  };

  const profileDir = createVerifiedDisposableProfileDir();
  let currentPid: number | undefined;
  let context: BrowserContext | undefined;
  let cleanupError: unknown;

  try {
    currentPid = await startUbuntuServer(paths);

    context = await chromium.launchPersistentContext(profileDir, {
      channel: "msedge",
      headless: true,
      ignoreHTTPSErrors: true,
      viewport: { width: 1280, height: 800 },
    });

    const page = context.pages()[0] ?? (await context.newPage());
    options.onReady?.({ profileDir, pid: currentPid, dbName, runDir });

    return await fn({
      url: UBUNTU_URL,
      profileDir,
      dbName,
      runDir,
      worktreesDir,
      tlsDir,
      certPem,
      logFile,
      context,
      page,
      async restartServer(): Promise<number> {
        await stopUbuntuServer(paths, currentPid);
        currentPid = undefined;
        currentPid = await startUbuntuServer(paths);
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
      await stopUbuntuServer(paths, currentPid, { removeRunDir: true });
    } catch (err) {
      cleanupError = cleanupError ?? err;
    }
    try {
      await removeOwnedUbuntuDevContainers();
    } catch (err) {
      cleanupError = cleanupError ?? err;
    }
    try {
      await dropRunDatabase(dbName);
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
