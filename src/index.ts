import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  createAgentTools,
  createDockerDevContainerRunner,
  type AgentTools,
  type DevContainerRunner,
} from "./agent-tools/index.ts";
import {
  createCopilotAdapter,
  resolveAdapterConfigFromEnv,
  type CopilotAdapter,
} from "./copilot-adapter/index.ts";
import {
  createGitHubAdapter,
  resolveGitHubConfigFromEnv,
  type GitHubAdapter,
} from "./github/index.ts";
import {
  createIdentityStore,
  resolveIdentityConfigFromEnv,
  type IdentityStore,
} from "./identity/index.ts";
import {
  IsolationSuspendedError,
  createIsolationGuard,
  type IsolationGuard,
} from "./isolation-guard.ts";
import { createMemoryStore, type MemoryStore } from "./memory/index.ts";
import { formatSafeErrorForLog } from "./redaction/index.ts";
import {
  createSessionStore,
  type DurableSessionStore,
  type SessionPersistence,
} from "./sessions/index.ts";
import {
  InvalidTlsConfigError,
  assertSafeBindHost,
  createWebServer,
  type WebServer,
  type WebServerAddress,
  type WebServerTlsConfig,
} from "./web/index.ts";

export { IsolationSuspendedError, createIsolationGuard };
export type { IsolationGuard };

export interface ServerTlsPaths {
  readonly certPath: string;
  readonly keyPath: string;
}

export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  readonly tls?: ServerTlsPaths;
}

export interface CreateAppOptions {
  readonly env?: Record<string, string | undefined>;
  readonly identity?: IdentityStore;
  readonly adapter?: CopilotAdapter;
  readonly github?: GitHubAdapter;
  readonly memory?: MemoryStore;
  readonly sessionPersistence?: SessionPersistence;
  readonly devContainerRunner?: DevContainerRunner;
  readonly isolationGuard?: IsolationGuard;
  readonly requireDockerRunner?: boolean;
}

export interface ArchonLiteApp {
  readonly identity: IdentityStore;
  readonly adapter: CopilotAdapter;
  readonly github: GitHubAdapter;
  readonly sessions: DurableSessionStore;
  readonly memory: MemoryStore;
  readonly agentTools: AgentTools;
  readonly devContainerRunner: DevContainerRunner;
  readonly isolationGuard: IsolationGuard;
  readonly web: WebServer;
  start(): Promise<WebServerAddress>;
  stop(): Promise<void>;
}

export function resolveDevContainerRunnerFromEnv(
  env: Record<string, string | undefined> = process.env,
): DevContainerRunner {
  const rawRunner = env.ARCHON_DEVCONTAINER_RUNNER?.trim().toLowerCase();
  if (rawRunner !== undefined && rawRunner !== "" && rawRunner !== "docker") {
    throw new Error(
      `Invalid ARCHON_DEVCONTAINER_RUNNER "${rawRunner}". Production only supports "docker".`,
    );
  }
  return createDockerDevContainerRunner({
    ...(env.ARCHON_DEVCONTAINER_IMAGE !== undefined &&
    env.ARCHON_DEVCONTAINER_IMAGE.trim().length > 0
      ? { image: env.ARCHON_DEVCONTAINER_IMAGE.trim() }
      : {}),
    ...(env.ARCHON_DEVCONTAINER_USER !== undefined &&
    env.ARCHON_DEVCONTAINER_USER.trim().length > 0
      ? { user: env.ARCHON_DEVCONTAINER_USER.trim() }
      : {}),
  });
}

export function resolveServerConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): ServerConfig {
  const host = assertSafeBindHost(env.HOST?.trim() || "127.0.0.1");

  const rawCert = env.ARCHON_TLS_CERT?.trim() ?? "";
  const rawKey = env.ARCHON_TLS_KEY?.trim() ?? "";
  if ((rawCert.length > 0) !== (rawKey.length > 0)) {
    throw new InvalidTlsConfigError(
      "Both ARCHON_TLS_CERT and ARCHON_TLS_KEY must be set together to enable TLS.",
    );
  }
  const tlsPaths: ServerTlsPaths | undefined =
    rawCert.length > 0 && rawKey.length > 0
      ? { certPath: path.resolve(rawCert), keyPath: path.resolve(rawKey) }
      : undefined;

  const rawPort = env.PORT?.trim();
  if (rawPort === undefined || rawPort.length === 0) {
    return { host, port: 4301, ...(tlsPaths !== undefined ? { tls: tlsPaths } : {}) };
  }
  if (!/^\d+$/.test(rawPort)) {
    throw new Error(`Invalid PORT "${rawPort}". Expected an integer between 0 and 65535.`);
  }
  const port = Number.parseInt(rawPort, 10);
  if (port < 0 || port > 65535) {
    throw new Error(`Invalid PORT "${rawPort}". Expected an integer between 0 and 65535.`);
  }
  return { host, port, ...(tlsPaths !== undefined ? { tls: tlsPaths } : {}) };
}

function loadTlsConfigFromPaths(tlsPaths: ServerTlsPaths): WebServerTlsConfig {
  let cert: Buffer;
  let key: Buffer;
  try {
    cert = fs.readFileSync(tlsPaths.certPath);
  } catch {
    throw new InvalidTlsConfigError(
      `Failed to read TLS certificate at ARCHON_TLS_CERT (${tlsPaths.certPath}).`,
    );
  }
  try {
    key = fs.readFileSync(tlsPaths.keyPath);
  } catch {
    throw new InvalidTlsConfigError(
      `Failed to read TLS private key at ARCHON_TLS_KEY (${tlsPaths.keyPath}).`,
    );
  }
  return { cert, key };
}

export function createApp(options: CreateAppOptions = {}): ArchonLiteApp {
  const env = options.env ?? process.env;
  const serverConfig = resolveServerConfigFromEnv(env);
  const tlsConfig =
    serverConfig.tls !== undefined ? loadTlsConfigFromPaths(serverConfig.tls) : undefined;
  const isolationGuard = options.isolationGuard ?? createIsolationGuard();
  const devContainerRunner =
    options.devContainerRunner ?? resolveDevContainerRunnerFromEnv(env);
  const worktreesDir =
    env.ARCHON_WORKTREES_DIR !== undefined && env.ARCHON_WORKTREES_DIR.trim().length > 0
      ? path.resolve(env.ARCHON_WORKTREES_DIR.trim())
      : path.join(os.tmpdir(), "archon-lite-worktrees");
  const copilotHomesDir =
    env.ARCHON_COPILOT_HOMES_DIR !== undefined && env.ARCHON_COPILOT_HOMES_DIR.trim().length > 0
      ? path.resolve(env.ARCHON_COPILOT_HOMES_DIR.trim())
      : path.join(worktreesDir, "copilot-homes");
  const artifactsDir =
    env.ARCHON_ARTIFACTS_DIR !== undefined && env.ARCHON_ARTIFACTS_DIR.trim().length > 0
      ? path.resolve(env.ARCHON_ARTIFACTS_DIR.trim())
      : undefined;
  const repoPath =
    env.ARCHON_REPO_PATH !== undefined && env.ARCHON_REPO_PATH.trim().length > 0
      ? path.resolve(env.ARCHON_REPO_PATH.trim())
      : undefined;

  const identityConfig = options.identity === undefined ? resolveIdentityConfigFromEnv(env) : undefined;
  const identity =
    options.identity ??
    createIdentityStore({
      ...identityConfig!,
      isAdmissionSuspended: () => isolationGuard.isSuspended(),
    });
  if (options.adapter === undefined) {
    resolveAdapterConfigFromEnv(env);
  }
  const adapter =
    options.adapter ?? createCopilotAdapter({ mode: "live", copilotHomesDir });
  const githubConfig = options.github === undefined ? resolveGitHubConfigFromEnv(env) : undefined;
  const github = options.github ?? createGitHubAdapter(githubConfig);
  const databaseUrl = identityConfig?.databaseUrl ?? env.DATABASE_URL?.trim();
  const sessions = createSessionStore({
    adapter,
    identity,
    github,
    worktreesDir,
    copilotHomesDir,
    ...(artifactsDir !== undefined ? { artifactsDir } : {}),
    ...(repoPath !== undefined ? { repoPath } : {}),
    ...(githubConfig?.gitBaseUrl !== undefined ? { gitBaseUrl: githubConfig.gitBaseUrl } : {}),
    ...(options.sessionPersistence !== undefined
      ? { persistence: options.sessionPersistence }
      : databaseUrl !== undefined && databaseUrl.length > 0
        ? { databaseUrl }
        : {}),
  });
  const memory =
    options.memory ??
    createMemoryStore({
      ...(databaseUrl !== undefined && databaseUrl.length > 0 ? { databaseUrl } : {}),
    });
  const agentTools = createAgentTools({
    sessions,
    memory,
    github,
    devContainerRunner,
    assertWritable: () => isolationGuard.assertWritable(),
  });
  adapter.setToolProvider?.(agentTools.createToolSet);
  const web = createWebServer({
    identity,
    sessions,
    host: serverConfig.host,
    port: serverConfig.port,
    ...(tlsConfig !== undefined ? { tls: tlsConfig } : {}),
    verifyIsolation: async () => {
      await isolationGuard.verifyRuntimeIsolation();
      isolationGuard.assertAdmissionsAllowed();
      isolationGuard.assertWritable();
    },
  });

  return {
    identity,
    adapter,
    github,
    sessions,
    memory,
    agentTools,
    devContainerRunner,
    isolationGuard,
    web,
    async start(): Promise<WebServerAddress> {
      const isolation = await isolationGuard.verifyStartupIsolation({
        copilotHomesDir,
        worktreesDir,
        devContainerRunnerKind: devContainerRunner.kind,
        ...(options.requireDockerRunner !== undefined
          ? { requireDockerRunner: options.requireDockerRunner }
          : {}),
      });
      if (!isolation.ok) {
        throw new IsolationSuspendedError(isolation.failures.join("; "));
      }
      await identity.migrate();
      await github.migrate();
      await sessions.migrate();
      await memory.migrate();
      await devContainerRunner.cleanupOrphanContainers?.();
      await sessions.recover();
      return web.start();
    },
    async stop(): Promise<void> {
      await web.stop();
      await sessions.dispose();
      await adapter.dispose();
      await github.dispose();
      await memory.dispose();
      await identity.dispose();
    },
  };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isMainModule()) {
  let app: ArchonLiteApp;
  try {
    app = createApp();
  } catch (error) {
    process.stderr.write(
      `Failed to initialize Archon-Lite: ${formatSafeErrorForLog(error, "Startup failed (diagnostic withheld).")}\n`,
    );
    process.exit(1);
  }
  let shuttingDown = false;

  const shutdown = (signal: string): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    process.stdout.write(`Received ${signal}, shutting down Archon-Lite...\n`);
    void app
      .stop()
      .then(() => {
        process.exit(0);
      })
      .catch((error) => {
        process.stderr.write(
          `Shutdown error: ${formatSafeErrorForLog(error, "Shutdown failed (diagnostic withheld).")}\n`,
        );
        process.exit(1);
      });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  void app
    .start()
    .then((address) => {
      const cap = app.sessions.hostCapacity;
      const ramMiB = cap !== undefined ? Math.round(cap.totalMemoryBytes / (1024 * 1024)) : "?";
      process.stdout.write(
        `Archon-Lite listening on ${address.url} (adapter: ${app.adapter.mode}, maxConcurrentRuns: ${cap?.maxConcurrentRuns ?? "?"}, cpus: ${cap?.cpuCount ?? "?"}, ramMiB: ${ramMiB})\n`,
      );
    })
    .catch((error) => {
      process.stderr.write(
        `Failed to start Archon-Lite: ${formatSafeErrorForLog(error, "Startup failed (diagnostic withheld).")}\n`,
      );
      process.exit(1);
    });
}
