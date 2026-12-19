import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, rename, unlink, type FileHandle } from 'node:fs/promises';
import {
  redactSensitive, RedactedEditConflictError, SandboxPolicyError, type PatchEditRequest,
} from '../shared/index.js';

const limit = 64 * 1024;
const directory = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
export const dependencyInput = /^(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|\.npmrc)$/i;
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function components(path: string): string[] {
  if (typeof path !== 'string' || path.length > 4096 || /[\\:]|\p{Cc}/u.test(path)
      || redactSensitive(path).redactionCount) {
    throw new SandboxPolicyError('Invalid workspace path.');
  }
  const parts = path.split('/');
  if (parts.length > 128 || parts.some(part => !part || part === '.' || part === '..'
      || /^(?:\.git|node_modules)$/i.test(part))) {
    throw new SandboxPolicyError('Forbidden workspace path.');
  }
  return parts;
}

// Linux openat equivalent: keep each parent pinned while opening its child.
async function confined<T>(root: string, path: string, use: (parent: string, leaf: string) => Promise<T>): Promise<T> {
  const parts = components(path);
  const leaf = parts.pop()!;
  let parent = await open(root, directory);
  try {
    for (const part of parts) {
      const previous = parent;
      parent = await open(`/proc/self/fd/${previous.fd}/${part}`, directory);
      await previous.close();
    }
    return await use(`/proc/self/fd/${parent.fd}`, leaf);
  } finally {
    await parent.close();
  }
}

async function bounded(file: FileHandle, size: number): Promise<Buffer> {
  const bytes = Buffer.alloc(size + 1);
  let used = 0;
  while (used <= size) {
    const { bytesRead } = await file.read(bytes, used, bytes.length - used);
    if (!bytesRead) break;
    used += bytesRead;
  }
  if (used !== size) throw new SandboxPolicyError('Workspace file changed during read.');
  return bytes.subarray(0, used);
}

async function load(path: string) {
  const info = await lstat(path, { bigint: true });
  if (!info.isFile() || info.nlink !== 1n || info.size > BigInt(limit)) {
    throw new SandboxPolicyError('Expected a bounded, unlinked regular file.');
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const actual = await file.stat({ bigint: true });
    if (actual.ino !== info.ino || actual.dev !== info.dev || !actual.isFile() || actual.nlink !== 1n) {
      throw new SandboxPolicyError('Workspace file replaced.');
    }
    const bytes = await bounded(file, Number(info.size));
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (text.includes('\0')) throw new SandboxPolicyError('Expected text.');
    const { redacted, redactionCount } = redactSensitive(text);
    return { text: redacted, hash: redactionCount ? null : digest(bytes), info };
  } finally {
    await file.close();
  }
}

export function readFile(root: string, path: string) {
  return confined(root, path, async (parent, leaf) => {
    const { text, hash } = await load(`${parent}/${leaf}`);
    return { text, hash };
  });
}

export function patchFile(root: string, edit: PatchEditRequest) {
  return confined(root, edit.path, async (parent, leaf) => {
    const { startLine, endLine, replacementText } = edit;
    if (dependencyInput.test(leaf) || replacementText.length > limit
        || replacementText.includes('\0') || Buffer.from(replacementText).toString() !== replacementText) {
      throw new SandboxPolicyError('Disallowed workspace edit.');
    }
    const target = `${parent}/${leaf}`;
    const { text, hash, info } = await load(target);
    if (hash === null) throw new RedactedEditConflictError('Cannot safely apply a sensitive edit.');
    if (hash !== edit.expectedContentHash) throw new SandboxPolicyError('Stale file hash.');
    const lines = text.split('\n');
    if (endLine > lines.length) throw new SandboxPolicyError('Invalid line range.');
    lines.splice(startLine - 1, endLine - startLine + 1, replacementText);
    const updated = lines.join('\n');
    const bytes = Buffer.from(updated);
    if (bytes.length > limit) throw new SandboxPolicyError('Edit exceeds file limit.');
    if ([replacementText, updated].some(value => redactSensitive(value).redactionCount)) {
      throw new RedactedEditConflictError('Cannot safely apply a sensitive edit.');
    }

    // The broker is the sole writer under the tree lock. Publish complete bytes
    // with a same-directory rename; never truncate or follow the original path.
    const temp = `${parent}/.archon-${randomUUID()}`;
    const file = await open(temp, 'wx', 0o600);
    try {
      try {
        await file.writeFile(bytes);
        await file.chmod(Number(info.mode & 0o777n));
      } finally {
        await file.close();
      }
      const current = await lstat(target, { bigint: true });
      if (current.dev !== info.dev || current.ino !== info.ino || current.ctimeNs !== info.ctimeNs) {
        throw new SandboxPolicyError('Workspace file changed before edit.');
      }
      await rename(temp, target);
    } catch (error) {
      await unlink(temp);
      throw error;
    }
    return { hash: digest(bytes) };
  });
}
