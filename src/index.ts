import path from "node:path";
import { pathToFileURL } from "node:url";
import { createAgentTools, type AgentTools } from "./agent-tools/index.ts";
import {
  createCopilotAdapter,
  resolveAdapterConfigFromEnv,
  type CopilotAdapter,
  type OfflineScript,
} from "./copilot-adapter/index.ts";
import {
  createIdentityStore,
  resolveIdentityConfigFromEnv,
  type IdentityStore,
} from "./identity/index.ts";
import { createMemoryStore, type MemoryStore } from "./memory/index.ts";
import { formatSafeErrorForLog } from "./redaction/index.ts";
import { createSessionStore, type DurableSessionStore } from "./sessions/index.ts";
import {
  assertSafeBindHost,
  createWebServer,
  type WebServer,
  type WebServerAddress,
} from "./web/index.ts";

export interface ServerConfig {
  readonly host: string;
  readonly port: number;
}

export interface CreateAppOptions {
  readonly env?: Record<string, string | undefined>;
  readonly offlineScript?: OfflineScript;
}

export interface ArchonLiteApp {
  readonly identity: IdentityStore;
  readonly adapter: CopilotAdapter;
  readonly sessions: DurableSessionStore;
  readonly memory: MemoryStore;
  readonly agentTools: AgentTools;
  readonly web: WebServer;
  start(): Promise<WebServerAddress>;
  stop(): Promise<void>;
}

export function resolveServerConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): ServerConfig {
  const host = assertSafeBindHost(env.HOST?.trim() || "127.0.0.1");

  const rawPort = env.PORT?.trim();
  if (rawPort === undefined || rawPort.length === 0) {
    return { host, port: 4301 };
  }
  if (!/^\d+$/.test(rawPort)) {
    throw new Error(`Invalid PORT "${rawPort}". Expected an integer between 0 and 65535.`);
  }
  const port = Number.parseInt(rawPort, 10);
  if (port < 0 || port > 65535) {
    throw new Error(`Invalid PORT "${rawPort}". Expected an integer between 0 and 65535.`);
  }
  return { host, port };
}

export function createApp(options: CreateAppOptions = {}): ArchonLiteApp {
  const env = options.env ?? process.env;
  const serverConfig = resolveServerConfigFromEnv(env);
  const identityConfig = resolveIdentityConfigFromEnv(env);
  const adapterConfig = resolveAdapterConfigFromEnv(env);

  const identity = createIdentityStore(identityConfig);
  const adapter = createCopilotAdapter(
    adapterConfig.mode === "live"
      ? { mode: "live" }
      : {
          mode: "offline",
          ...(options.offlineScript ? { offlineScript: options.offlineScript } : {}),
        },
  );
  const sessions = createSessionStore({
    adapter,
    identity,
    ...(identityConfig.databaseUrl !== undefined
      ? { databaseUrl: identityConfig.databaseUrl }
      : {}),
  });
  const memory = createMemoryStore({
    ...(identityConfig.databaseUrl !== undefined
      ? { databaseUrl: identityConfig.databaseUrl }
      : {}),
  });
  const agentTools = createAgentTools({
    sessions,
    memory,
  });
  adapter.setToolProvider?.(agentTools.createToolSet);
  const web = createWebServer({
    identity,
    sessions,
    host: serverConfig.host,
    port: serverConfig.port,
  });

  return {
    identity,
    adapter,
    sessions,
    memory,
    agentTools,
    web,
    async start(): Promise<WebServerAddress> {
      await identity.migrate();
      await sessions.migrate();
      await memory.migrate();
      if (identity.authMode === "standin" && adapter.mode === "offline") {
        const members = await identity.listMembers();
        for (const member of members) {
          const existing = await identity.getCredential(member.githubId, "copilotToken");
          if (existing === null) {
            await identity.setCredential(
              member.githubId,
              "copilotToken",
              `standin-copilot-token-${member.githubId}`,
            );
          }
        }
      }
      await sessions.recover();
      return web.start();
    },
    async stop(): Promise<void> {
      await web.stop();
      await sessions.dispose();
      await adapter.dispose();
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
  const app = createApp();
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
      process.stdout.write(
        `Archon-Lite listening on ${address.url} (adapter: ${app.adapter.mode})\n`,
      );
    })
    .catch((error) => {
      process.stderr.write(
        `Failed to start Archon-Lite: ${formatSafeErrorForLog(error, "Startup failed (diagnostic withheld).")}\n`,
      );
      process.exit(1);
    });
}
