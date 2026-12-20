// The SDK unconditionally forwards child stderr. Redirect it before the
// existing supervisor runs, without adding a process or changing its parent.
import { closeSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accessEnvironment } from './copilot-access-linux.ts';

try {
  closeSync(2);
  if (openSync('/dev/null', 'w') !== 2) process.exit(1);
  const entry = new URL('./linux-cli-supervisor.ts', import.meta.url);
  const root = dirname(process.cwd());
  const slot = 'COPILOT_SDK_AUTH_TOKEN';
  const token = process.env[slot];
  const [supervisor, ...args] = process.argv.slice(2);
  const expected = { ...accessEnvironment(root), COPILOT_HOME: join(root, 'state'),
    COPILOT_DISABLE_KEYTAR: '1', [slot]: token };
  const authFlag = args.indexOf('--auth-token-env');
  if (supervisor !== fileURLToPath(entry) || process.cwd() !== join(root, 'work') ||
      typeof token !== 'string' || !/^[A-Za-z0-9_]{1,2048}$/.test(token) ||
      Object.keys(process.env).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([key, value]) => process.env[key] === value) ||
      authFlag < 0 || args[authFlag + 1] !== slot ||
      args.filter(arg => arg === '--auth-token-env').length !== 1 ||
      args.filter(arg => arg === '--no-auto-login').length !== 1) process.exit(1);
  process.argv.splice(1, 1);
  await import(entry.href);
} catch {
  process.exitCode = 1;
}
