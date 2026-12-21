import { constants, mkdtempSync, rmSync } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative } from 'node:path';

export const toolName = 'write_workspace_file';
export const liveFile = 'c2-v19-tool.txt';
export const liveBody = 'archon-lite c2 v1.9 tool\n';
export const permissionFile = 'c2-v118-permission.txt';
export const permissionBody = 'archon-lite c2 v1.18 permission\n';
export const permissionInvocation = 'v118';
export const permissionPrompt = 'Call write_workspace_file exactly once. path is c2-v118-permission.txt. content is archon-lite c2 v1.18 permission followed by one newline. Then reply done.';

export function createWorkspace() {
  return mkdtempSync(join(tmpdir(), 'c2-v19-'));
}

export function removeWorkspace(root) {
  if (typeof root !== 'string' || !basename(root).startsWith('c2-v19-')) return;
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}

export function createPermissionWorkspace() {
  return mkdtempSync(join(tmpdir(), 'c2-v118-'));
}

export function removePermissionWorkspace(root) {
  if (typeof root !== 'string' || !basename(root).startsWith('c2-v118-')) return;
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}

function rejected(path) {
  if (typeof path !== 'string' || !path || path.includes('\0')) return true;
  if (isAbsolute(path) || /^[a-zA-Z]:/.test(path) || path.startsWith('\\\\')) return true;
  return path.split(/[/\\]/).some(part => !part || part === '.' || part === '..');
}

function stays(rootReal, candidate) {
  const rel = relative(rootReal, candidate);
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel);
}

async function inside(root, path) {
  const rootReal = await realpath(root);
  const parts = path.split(/[/\\]/);
  const fileName = parts.pop();
  let dir = rootReal;
  for (const part of parts) {
    let handle;
    try { handle = await open(join(dir, part), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY); }
    catch { return null; }
    try {
      if (!(await handle.stat()).isDirectory()) return null;
    } finally { await handle.close(); }
    dir = await realpath(join(dir, part));
    if (!stays(rootReal, dir)) return null;
  }
  const destination = join(dir, fileName);
  return stays(rootReal, destination) ? destination : null;
}

export async function writeWorkspaceFile(root, args, check, signal) {
  if (signal?.aborted) return { error: 'Unavailable' };
  if (!root || !args || Object.getPrototypeOf(args) !== Object.prototype ||
      Object.keys(args).length !== 2 || !Object.hasOwn(args, 'path') || !Object.hasOwn(args, 'content')) {
    return { error: 'Invalid' };
  }
  const { path, content } = args;
  if (rejected(path) || typeof content !== 'string' || !content.isWellFormed() || content.includes('\0')) {
    return { error: 'Invalid' };
  }
  try {
    if (check && check(content) !== content) return { error: 'Content withheld' };
  } catch { return { error: 'Content withheld' }; }
  if (signal?.aborted) return { error: 'Unavailable' };
  const destination = await inside(root, path).catch(() => null);
  if (!destination) return { error: 'Invalid' };
  let handle;
  try {
    handle = await open(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
  } catch { return { error: 'Invalid' }; }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return { error: 'Invalid' };
    if (signal?.aborted) return { error: 'Unavailable' };
    await handle.writeFile(content);
  } finally { await handle.close(); }
  return signal?.aborted ? { error: 'Unavailable' } : { ok: true };
}

export async function readWorkspaceBytes(root, name) {
  if (rejected(name)) return null;
  const destination = await inside(root, name).catch(() => null);
  if (!destination) return null;
  let handle;
  try { handle = await open(destination, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch { return null; }
  try {
    if (!(await handle.stat()).isFile()) return null;
    return await handle.readFile();
  } finally { await handle.close(); }
}
