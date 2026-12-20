import {
  IdentityStore,
  parseEncryptionKey,
  runRosterCli,
} from '../src/identity/index.js';
import { redactForOutput } from '../src/redaction/index.js';

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

async function main(): Promise<void> {
  const databaseUrl = requireEnv('DATABASE_URL');
  const encryptionKey = parseEncryptionKey(requireEnv('IDENTITY_ENCRYPTION_KEY_HEX'));
  const store = new IdentityStore({
    poolConfig: { connectionString: databaseUrl },
    encryptionKey,
  });

  try {
    await store.initialize();
    const result = await runRosterCli(process.argv.slice(2), store);
    if (result.stdout) {
      console.log(result.stdout);
    }
    if (result.stderr) {
      console.error(result.stderr);
    }
    process.exitCode = result.exitCode;
  } finally {
    await store.close();
  }
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(redactForOutput(msg).output);
  process.exitCode = 1;
});
