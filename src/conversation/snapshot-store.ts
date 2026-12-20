import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath, rename, unlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { isAbsolute, join } from 'node:path';
import type { Message, Snapshot } from './index.ts';

type State = Pick<Snapshot, 'messages' | 'pending' | 'error'>;
const failure = () => new Error('Private transcript storage unavailable');
const stagePattern = /^\.stage-[0-9a-f-]{36}$/;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validMessage(value: unknown): value is Message {
  return record(value) && Object.keys(value).length === 2 &&
    (value.role === 'user' || value.role === 'assistant') &&
    typeof value.text === 'string' && !!value.text.trim();
}

function validState(value: unknown): value is State {
  if (!record(value) || Object.keys(value).length !== 3 || !Array.isArray(value.messages) ||
      typeof value.pending !== 'boolean' || !value.messages.every(validMessage)) return false;
  const { messages, pending, error } = value;
  const last = messages.at(-1);
  if (messages.some((message, index) => message.role === 'assistant' && messages[index - 1]?.role !== 'user')) return false;
  if (pending) return error === null && last?.role === 'user';
  if (error === null) return !last || last.role === 'assistant';
  return last?.role === 'user' && record(error) && Object.keys(error).length === 2 &&
    typeof error.contextLost === 'boolean' &&
    (error.code === 'model_unavailable' || (error.contextLost === true &&
      (error.code === 'timeout' || error.code === 'model_failure' || error.code === 'interrupted')));
}

function missing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export async function openSnapshotStore(directory: string) {
  if (process.platform !== 'linux' || !isAbsolute(directory)) throw failure();
  const uid = process.getuid?.();
  const initial = await lstat(directory);
  if (!initial.isDirectory() || initial.uid !== uid || (initial.mode & 0o7777) !== 0o700) throw failure();
  const root = await realpath(directory);
  const dir = await open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  const lock = createServer(socket => socket.destroy());
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {
    try { await dir.close(); } finally {
      if (lock.listening) await new Promise<void>(resolve => lock.close(() => resolve()));
    }
  })();
  try {
    const actual = await dir.stat();
    if (actual.ino !== initial.ino || actual.dev !== initial.dev) throw failure();
    // An abstract Linux socket is released by the kernel even after SIGKILL.
    // Device/inode identity also excludes aliases of the same directory.
    const key = createHash('sha256').update(`${actual.dev}:${actual.ino}`).digest('hex');
    await new Promise<void>((resolve, reject) => {
      lock.once('error', reject);
      lock.listen(`\0archon-c4-${key}`, () => {
        lock.off('error', reject);
        resolve();
      });
    });
    const anchored = `/proc/self/fd/${dir.fd}`;
    const file = join(anchored, 'transcript.json');
    for (const entry of await readdir(anchored)) {
      if (stagePattern.test(entry)) await unlink(join(anchored, entry));
    }
    const load = async (): Promise<State | undefined> => {
      let handle;
      try {
        handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      } catch (error) {
        if (missing(error)) return undefined;
        throw failure();
      }
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.uid !== uid || info.nlink !== 1 || (info.mode & 0o7777) !== 0o600) throw failure();
        const decoded = new TextDecoder('utf-8', { fatal: true }).decode(await handle.readFile());
        const parsed: unknown = JSON.parse(decoded);
        if (!validState(parsed)) throw failure();
        return parsed;
      } catch {
        throw failure();
      } finally {
        await handle.close();
      }
    };
    const save = async (state: State) => {
      if (!validState(state)) throw failure();
      const stage = join(anchored, `.stage-${randomUUID()}`);
      try {
        const info = await dir.stat();
        if (info.uid !== uid || (info.mode & 0o7777) !== 0o700) throw failure();
        const handle = await open(stage, 'wx', 0o600);
        try {
          await handle.writeFile(JSON.stringify(state), 'utf8');
          await handle.sync();
        } finally {
          await handle.close();
        }
        await rename(stage, file);
        await dir.sync();
      } catch {
        await unlink(stage).catch(() => {});
        throw failure();
      }
    };
    return { load, save, close };
  } catch {
    await close();
    throw failure();
  }
}
