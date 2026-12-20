import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { ModelCleanupFailed, ModelUnavailable } from './contract.ts';

// x86_64 classic seccomp BPF: prohibit changing session or process group.
// Reject other syscall ABIs (including x32), which use different numbers.
// The filter survives exec and is inherited by every child.
function groupFilter() {
  const load = 0x20, eq = 0x15, set = 0x45, ret = 0x06;
  const instructions = [
    [load, 0, 0, 4], [eq, 1, 0, 0xc000003e], [ret, 0, 0, 0x80000000],
    [load, 0, 0, 0], [set, 2, 0, 0x40000000], [eq, 1, 0, 109], [eq, 0, 1, 112],
    [ret, 0, 0, 0x00050001], [ret, 0, 0, 0x7fff0000],
  ];
  const result = Buffer.alloc(instructions.length * 8);
  for (const [i, [op, yes, no, value]] of instructions.entries()) {
    result.writeUInt16LE(op, i * 8);
    result.writeUInt8(yes, i * 8 + 2);
    result.writeUInt8(no, i * 8 + 3);
    result.writeUInt32LE(value, i * 8 + 4);
  }
  return result;
}

export async function linuxCliSupervisor(control: string, guardArgs: readonly string[], cliArgs: readonly string[]) {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new ModelUnavailable('Linux CLI supervision');
  await mkdir(control, { mode: 0o700 });
  const filter = join(control, 'group.bpf');
  await writeFile(filter, groupFilter(), { flag: 'wx', mode: 0o600 });
  return {
    path: process.execPath,
    args: [fileURLToPath(new URL('./linux-cli-supervisor.ts', import.meta.url)), 'supervise', control, String(process.pid),
      '/usr/bin/setpriv', '--seccomp-filter', filter, ...guardArgs, ...cliArgs],
    async retire(deadline = performance.now() + 5_000) {
      try {
        await writeFile(join(control, 'stop'), '', { mode: 0o600 });
        while (performance.now() < deadline) {
          const proof = await readFile(join(control, 'retired'), 'utf8').catch((error: unknown) => {
            if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return '';
            throw error;
          });
          if (proof === 'retired\n' && performance.now() < deadline) return;
          await setTimeout(25);
        }
      } catch {
        // Missing or unreadable proof is not interchangeable with CLI exit.
      }
      throw new ModelCleanupFailed('Linux CLI exit unconfirmed');
    },
  };
}
