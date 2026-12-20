import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  ConfigError,
  createSafeLogger,
  type SafeLogger,
} from '../shared/index.js';
import {
  createIdentityStore,
  type IdentityDatabaseConfig,
} from '../storage/index.js';
import {
  createIdentityService,
  parseInitialRosterIds,
} from '../auth/index.js';
import { startWebServer, type RunningWebServer } from './web-server.js';

export interface StartupFileConfig {
  readonly host?: string;
  readonly port?: number;
  readonly tlsCertPath: string;
  readonly tlsKeyPath: string;
  readonly callbackUrl: string;
  readonly githubClientId: string;
  readonly githubClientSecret: string;
  readonly githubAuthorizeOrigin?: string;
  readonly githubApiOrigin?: string;
  readonly initialRosterIds: readonly [number, number];
  readonly postgres: IdentityDatabaseConfig;
}

export interface StartedApplication {
  readonly web: RunningWebServer;
  close(): Promise<void>;
}

export async function startApplicationFromConfig(
  config: StartupFileConfig,
  logger: SafeLogger = createSafeLogger(),
): Promise<StartedApplication> {
  const roster = parseInitialRosterIds(config.initialRosterIds);
  const cert = fs.readFileSync(config.tlsCertPath);
  const key = fs.readFileSync(config.tlsKeyPath);

  const store = createIdentityStore(config.postgres);
  try {
    await store.initializeSchema();

    const identity = createIdentityService(store, {
      initialRosterIds: roster,
      githubClientId: config.githubClientId,
      githubClientSecret: config.githubClientSecret,
      callbackUrl: config.callbackUrl,
      githubAuthorizeOrigin: config.githubAuthorizeOrigin,
      githubApiOrigin: config.githubApiOrigin,
      logger,
    });

    const web = await startWebServer({
      tls: { cert, key },
      identity,
      logger,
      host: config.host ?? '127.0.0.1',
      port: config.port ?? 0,
    });

    return {
      web,
      async close(): Promise<void> {
        await web.close();
        await store.close();
      },
    };
  } catch (err) {
    await store.close().catch(() => undefined);
    throw err;
  }
}

function parseConfigPathFromArgv(argv: readonly string[]): string {
  const idx = argv.indexOf('--config');
  const value = idx >= 0 ? argv[idx + 1] : undefined;
  if (!value || value.trim().length === 0) {
    throw new ConfigError('Usage: tsx src/app/main.ts --config <path-to-config.json>');
  }
  return value;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const logger = createSafeLogger();
  const configPath = parseConfigPathFromArgv(process.argv.slice(2));
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as StartupFileConfig;
  startApplicationFromConfig(raw, logger)
    .then((app) => {
      const shutdown = () => {
        void app.close().finally(() => process.exit(0));
      };
      process.once('SIGTERM', shutdown);
      process.once('SIGINT', shutdown);
    })
    .catch(() => {
      logger.error('application_startup_failed');
      process.exitCode = 1;
    });
}
