import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  createCopilotAdapter,
  resolveAdapterConfigFromEnv,
  type CopilotAdapter,
  type OfflineScript,
} from "./copilot-adapter/index.ts";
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
  readonly dataDir?: string;
}

export interface CreateAppOptions {
  readonly env?: Record<string, string | undefined>;
  readonly offlineScript?: OfflineScript;
}

export interface ArchonLiteApp {
  readonly adapter: CopilotAdapter;
  readonly sessions: DurableSessionStore;
  readonly web: WebServer;
  start(): Promise<WebServerAddress>;
  stop(): Promise<void>;
}

export function resolveServerConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): ServerConfig {
  const host = assertSafeBindHost(env.HOST?.trim() || "127.0.0.1");
  const rawDataDir = env.ARCHON_DATA_DIR?.trim();
  const dataDir = rawDataDir && rawDataDir.length > 0 ? rawDataDir : undefined;

  const rawPort = env.PORT?.trim();
  if (rawPort === undefined || rawPort.length === 0) {
    return { host, port: 4301, ...(dataDir !== undefined ? { dataDir } : {}) };
  }
  if (!/^\d+$/.test(rawPort)) {
    throw new Error(`Invalid PORT "${rawPort}". Expected an integer between 0 and 65535.`);
  }
  const port = Number.parseInt(rawPort, 10);
  if (port < 0 || port > 65535) {
    throw new Error(`Invalid PORT "${rawPort}". Expected an integer between 0 and 65535.`);
  }
  return { host, port, ...(dataDir !== undefined ? { dataDir } : {}) };
}

export function createApp(options: CreateAppOptions = {}): ArchonLiteApp {
  const env = options.env ?? process.env;
  const serverConfig = resolveServerConfigFromEnv(env);
  const adapterConfig = resolveAdapterConfigFromEnv(env);

  const adapter = createCopilotAdapter(
    adapterConfig.mode === "live"
      ? { mode: "live", token: adapterConfig.token }
      : {
          mode: "offline",
          ...(options.offlineScript ? { offlineScript: options.offlineScript } : {}),
        },
  );
  const sessions = createSessionStore({
    adapter,
    ...(serverConfig.dataDir !== undefined ? { dataDir: serverConfig.dataDir } : {}),
  });
  const web = createWebServer({
    sessions,
    host: serverConfig.host,
    port: serverConfig.port,
  });

  return {
    adapter,
    sessions,
    web,
    async start(): Promise<WebServerAddress> {
      await sessions.recover();
      return web.start();
    },
    async stop(): Promise<void> {
      await web.stop();
      await sessions.dispose();
      await adapter.dispose();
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
          `Shutdown error: ${error instanceof Error ? error.message : String(error)}\n`,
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
        `Failed to start Archon-Lite: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exit(1);
    });
}
