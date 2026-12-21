import { closeSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accessEnvironment } from '../copilot-access-linux.ts';

try {
  closeSync(2);
  if (openSync('/dev/null', 'w') !== 2) process.exit(1);
  const entry = new URL('../linux-cli-supervisor.ts', import.meta.url);
  const root = dirname(process.cwd());
  const expected = { ...accessEnvironment(root), COPILOT_HOME: join(root, 'state'), COPILOT_DISABLE_KEYTAR: '1' };
  const [supervisor, ...args] = process.argv.slice(2);
  if (supervisor !== fileURLToPath(entry) || process.cwd() !== join(root, 'work') ||
      Object.keys(process.env).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([key, value]) => process.env[key] === value) ||
      args.includes('--auth-token-env') || args.filter(arg => arg === '--no-auto-login').length !== 1) process.exit(1);
  process.argv.splice(1, 1);
  await import(entry.href);
} catch {
  process.exitCode = 1;
}
