import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';

function beneath(parent: string, child: string) {
  const path = relative(parent, child);
  return !!path && !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
}

export async function hostedConfig() {
  if (process.platform !== 'linux') throw new Error('Hosted mode requires Linux');
  const arena = await realpath(join(homedir(), 'arena/c4'));
  const checkout = await realpath(process.cwd());
  const uid = process.getuid?.();
  async function scoped(name: string) {
    const value = process.env[name];
    if (!value || !isAbsolute(value)) throw new Error('Missing hosted input');
    const path = await realpath(value);
    if (!beneath(arena, path) || path === checkout || beneath(checkout, path)) throw new Error('Unscoped hosted input');
    return path;
  }
  async function privateDir(name: string) {
    const path = await scoped(name);
    const info = await lstat(path);
    if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o7777) !== 0o700) throw new Error('Unsafe hosted directory');
    return path;
  }
  async function privateFile(name: string) {
    const path = await scoped(name);
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.uid !== uid || info.nlink !== 1 || (info.mode & 0o7777) !== 0o600 ||
          info.size > 32 * 1024) throw new Error('Unsafe hosted input');
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  }
  const authSource = process.env.C4_COPILOT_AUTH_SOURCE ?? 'scoped';
  if (authSource !== 'scoped' && (authSource !== 'arena-existing' || process.env.C4_COPILOT_LOGIN_DIR !== undefined)) {
    throw new Error('Invalid hosted authentication selection');
  }
  const [directory, runtime, login, cert, key, operator] = await Promise.all([
    privateDir('C4_STATE_DIR'), privateDir('C4_RUNTIME_DIR'),
    authSource === 'scoped' ? privateDir('C4_COPILOT_LOGIN_DIR') : undefined,
    privateFile('C4_TLS_CERT_FILE'), privateFile('C4_TLS_KEY_FILE'), privateFile('C4_OPERATOR_SECRET_FILE'),
  ]);
  const dirs = login ? [directory, runtime, login] : [directory, runtime];
  if (dirs.some((value, index) => dirs.slice(index + 1).some(other =>
    value === other || beneath(value, other) || beneath(other, value)))) throw new Error('Overlapping hosted directories');
  const secret = new TextDecoder('utf-8', { fatal: true }).decode(operator).replace(/\r?\n$/, '');
  if (!/^[!-~]{32,512}$/.test(secret)) throw new Error('Invalid operator secret');
  return { directory, runtime, cert, key, secret };
}
