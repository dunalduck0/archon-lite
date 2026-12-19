import {
  IdentityStore,
  createGitHubOAuthClient,
  parseEncryptionKey,
} from '../src/identity/index.js';
import { createRedactedLogger, redactForOutput } from '../src/redaction/index.js';
import { createAppServer } from '../src/web/index.js';

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

async function main(): Promise<void> {
  const port = Number(process.env.PORT ?? '3000');
  const host = process.env.HOST ?? '127.0.0.1';
  const databaseUrl = requireEnv('DATABASE_URL');
  const encryptionKey = parseEncryptionKey(requireEnv('IDENTITY_ENCRYPTION_KEY_HEX'));
  const githubClientId = requireEnv('GITHUB_CLIENT_ID');
  const githubClientSecret = requireEnv('GITHUB_CLIENT_SECRET');
  const githubRedirectUri = requireEnv('GITHUB_REDIRECT_URI');
  const secureCookies = process.env.SECURE_COOKIES === 'true';

  const logger = createRedactedLogger((entry) => {
    const line = JSON.stringify(entry);
    if (entry.level === 'error') {
      console.error(line);
    } else {
      console.log(line);
    }
  });

  const identityStore = new IdentityStore({
    poolConfig: { connectionString: databaseUrl },
    encryptionKey,
  });
  await identityStore.initialize();

  const oauthClient = createGitHubOAuthClient({
    clientId: githubClientId,
    clientSecret: githubClientSecret,
    redirectUri: githubRedirectUri,
  });

  const server = createAppServer({
    identityStore,
    oauthClient,
    logger,
    secureCookies,
  });

  server.listen(port, host, () => {
    logger.info('server.listening', `Archon-Lite listening on http://${host}:${port}`);
  });

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    try {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      await identityStore.close();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error('server.shutdown_error', msg);
      process.exitCode = 1;
    }
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(redactForOutput(msg).output);
  process.exitCode = 1;
});
