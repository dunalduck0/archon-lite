import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { Socket } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { attemptFrame, attemptReader } from '../../src/model/runner/index.ts';
import type { PreparePendingAttempt } from '../../src/server/oauth-pending-dispatch.ts';
import { prepareJoinedContainer } from './container.ts';

type Verdict = 'completed' | 'ambiguous' | 'refused';
type Message = Record<string, unknown>;
const object = (value: unknown): value is Message => !!value && typeof value === 'object' && !Array.isArray(value);
const identity = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);

// Prevent the trusted app harness and its descendants from opening the
// rootless Docker Unix socket. HTTPS and PostgreSQL use TCP; inherited
// descriptor 3 and the private IPC control pipe do not need socket().
export async function isolateHostedApp(parent: string) {
  assert.equal(process.arch, 'x64');
  const load = 0x20, eq = 0x15, set = 0x45, ret = 0x06;
  const ops = [
    [load, 0, 0, 4], [eq, 1, 0, 0xc000003e], [ret, 0, 0, 0x80000000],
    [load, 0, 0, 0], [set, 7, 0, 0x40000000],
    [eq, 6, 0, 425], [eq, 5, 0, 426], [eq, 4, 0, 427], // io_uring setup/enter/register
    [eq, 1, 0, 41], [eq, 0, 3, 53], // socket/socketpair
    [load, 0, 0, 16], [eq, 0, 1, 1], // AF_UNIX
    [ret, 0, 0, 0x00050001], [ret, 0, 0, 0x7fff0000],
  ];
  const bytes = Buffer.alloc(ops.length * 8);
  for (const [i, [code, yes, no, data]] of ops.entries()) {
    bytes.writeUInt16LE(code, i * 8);
    bytes.writeUInt8(yes, i * 8 + 2);
    bytes.writeUInt8(no, i * 8 + 3);
    bytes.writeUInt32LE(data, i * 8 + 4);
  }
  const filter = join(parent, 'joined-app.bpf');
  await writeFile(filter, bytes, { flag: 'wx', mode: 0o600 });
  return filter;
}

export async function hostedPrepare(): Promise<PreparePendingAttempt> {
  assert.ok(process.send && process.connected);
  const probe = new Socket();
  await new Promise<void>((resolve, reject) => {
    probe.once('connect', reject);
    probe.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EPERM') resolve(); else reject(error);
    });
    probe.connect('/nonexistent-c4-control-probe');
  }).finally(() => probe.destroy());
  const output = new Socket({ fd: 3, readable: false, writable: true });
  output.on('error', () => undefined);
  let used = false;
  return async (id, signal) => {
    assert.ok(!used && identity(id));
    used = true;
    const ready = Promise.withResolvers<boolean>();
    const done = Promise.withResolvers<{ verdict: Verdict; retired: boolean }>();
    const fail = () => {
      ready.resolve(false);
      done.resolve({ verdict: 'ambiguous', retired: false });
    };
    const message = (value: unknown) => {
      if (!object(value) || value.id !== id) return fail();
      if (value.phase === 'prepared' && typeof value.ready === 'boolean') ready.resolve(value.ready);
      else if (value.phase === 'retired' && typeof value.retired === 'boolean' &&
        (value.verdict === 'completed' || value.verdict === 'ambiguous' || value.verdict === 'refused')) {
        done.resolve({ verdict: value.verdict, retired: value.retired });
      } else fail();
    };
    process.on('message', message);
    process.once('disconnect', fail);
    const timeout = setTimeout(fail, 40_000);
    void done.promise.then(() => {
      clearTimeout(timeout);
      process.removeListener('message', message);
      process.removeListener('disconnect', fail);
    });
    process.send?.({ id });
    let closed = false;
    function end(prompt?: string) {
      if (closed) return;
      const frame = prompt === undefined ? undefined : attemptFrame(id, 'prompt', prompt);
      closed = true;
      if (frame) output.end(frame); else output.end();
    }
    return {
      ready: await ready.promise,
      async send(prompt, check) {
        end(check.aborted || signal.aborted ? undefined : prompt);
        return (await done.promise).verdict;
      },
      async retire() {
        end();
        return (await done.promise).retired;
      },
    };
  };
}

export function attachHostedLauncher(child: ChildProcess, mode: 'joined' | 'joined-ack',
  signal: AbortSignal, observe: (stage: 'claimed' | 'send_intent', id: string, signal: AbortSignal) => Promise<void>) {
  const pipe = child.stdio[3];
  assert.ok(pipe instanceof Readable && child.connected);
  const stopped = new AbortController();
  const deadline = AbortSignal.any([signal, stopped.signal]);
  child.once('close', () => stopped.abort());
  let task: Promise<void> | undefined;
  const launch = prepareJoinedContainer(mode);
  child.on('message', (message: unknown) => {
    if (task || !object(message) || !identity(message.id)) {
      stopped.abort();
      return;
    }
    const { id } = message;
    task = (async () => {
      let verdict: Verdict = 'refused';
      let retired = false;
      let channel: Awaited<ReturnType<typeof launch>> | undefined;
      try {
        await observe('claimed', id, deadline);
        channel = await launch(id, deadline);
        if (child.connected) child.send({ id, phase: 'prepared', ready: channel.ready });
        if (channel.ready) {
          const prompt = await attemptReader(pipe, id, deadline).prompt().catch(() => undefined);
          if (prompt !== undefined) {
            await observe('send_intent', id, deadline);
            verdict = await channel.send(prompt, deadline);
          }
        }
      } catch {
        verdict = 'ambiguous';
      } finally {
        if (channel) retired = await channel.retire();
        if (child.connected) {
          if (!channel) child.send({ id, phase: 'prepared', ready: false });
          child.send({ id, phase: 'retired', verdict, retired });
        }
      }
    })();
    void task.catch(() => stopped.abort());
  });
  return async () => { await task; };
}
