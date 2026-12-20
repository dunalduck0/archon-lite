import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { DatabaseSettings } from './snapshot-store.ts';

export function beneath(parent: string, child: string) {
  const path = relative(parent, child);
  return !!path && !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
}

async function scoped(name: string) {
  const value = process.env[name];
  if (process.platform !== 'linux' || !value || !isAbsolute(value)) throw new Error('Missing private input');
  const arena = await realpath(join(homedir(), 'arena/c4'));
  const checkout = await realpath(process.cwd());
  // Resolve the parent, not the leaf: open/stat must reject a symbolic link.
  const path = join(await realpath(dirname(value)), basename(value));
  if (!beneath(arena, path) || path === checkout || beneath(checkout, path)) throw new Error('Unscoped private input');
  return path;
}

export async function privateDir(name: string) {
  const path = await scoped(name);
  const info = await lstat(path);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o7777) !== 0o700) {
    throw new Error('Unsafe private directory');
  }
  return path;
}

export async function privateFile(name: string, maxBytes = 32 * 1024, separateFrom: string[] = []) {
  const path = await scoped(name);
  if (separateFrom.some(dir => beneath(dir, path))) throw new Error('Overlapping private inputs');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.uid !== process.getuid?.() || info.nlink !== 1 ||
        (info.mode & 0o7777) !== 0o600 || info.size > maxBytes) throw new Error('Unsafe private file');
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

export const decode = (bytes: Buffer) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

export async function readRetirementConfirmation(runtime: string) {
  if (process.env.C4_RETIREMENT_CONFIRMATION_FILE === undefined) return undefined;
  const value = decode(await privateFile('C4_RETIREMENT_CONFIRMATION_FILE', 37, [runtime]));
  const token = value.endsWith('\n') ? value.slice(0, -1) : value;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(token)) {
    throw new Error('Invalid retirement confirmation');
  }
  return token;
}

export async function readDatabaseSettings(separateFrom?: string[]): Promise<DatabaseSettings> {
  const parsed: unknown = JSON.parse(decode(await privateFile('C4_DATABASE_FILE', undefined, separateFrom)));
  if (typeof parsed !== 'object' || parsed === null || Object.keys(parsed).length !== 4 ||
      !('port' in parsed) || typeof parsed.port !== 'number' || !Number.isInteger(parsed.port) ||
      parsed.port < 4400 || parsed.port > 4499 || parsed.port === 4434 ||
      !('database' in parsed) || typeof parsed.database !== 'string' || !/^c4[a-z0-9_-]{1,61}$/.test(parsed.database) ||
      !('user' in parsed) || typeof parsed.user !== 'string' || !/^[a-z_][a-z0-9_-]{0,62}$/.test(parsed.user) ||
      !('password' in parsed) || typeof parsed.password !== 'string' || !/^[!-~]{32,512}$/.test(parsed.password)) {
    throw new Error('Invalid private database settings');
  }
  return { port: parsed.port, database: parsed.database, user: parsed.user, password: parsed.password };
}
