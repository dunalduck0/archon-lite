import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createCopilotAccessRuntime } from '../src/model/copilot-access.ts';

const cli = join(homedir(), 'arena/c4/c4-tools/node_modules/@github/copilot-linux-x64/copilot');

async function offlineHost() {
  const arena = await realpath(join(homedir(), 'arena/c4'));
  const root = await mkdtemp(join(arena, 'c4-access-host-'));
  const runtime = join(root, 'runtime');
  await mkdir(runtime, { mode: 0o700 });
  try {
    const filter = join(root, 'offline.bpf');
    const reject = 0x00050001;
    const instructions = [
      [0x20, 0, 0, 4], [0x15, 1, 0, 0xc000003e], [0x06, 0, 0, reject],
      [0x20, 0, 0, 0], [0x45, 0, 1, 0x40000000], [0x06, 0, 0, reject],
      // Block network sockets and io_uring; SDK socketpairs for local stdio remain usable.
      ...[41, 425, 426, 427].flatMap(number => [[0x15, 0, 1, number], [0x06, 0, 0, reject]]),
      [0x06, 0, 0, 0x7fff0000],
    ];
    const bpf = Buffer.alloc(instructions.length * 8);
    for (const [i, [op, yes, no, value]] of instructions.entries()) {
      bpf.writeUInt16LE(op, i * 8);
      bpf[i * 8 + 2] = yes;
      bpf[i * 8 + 3] = no;
      bpf.writeUInt32LE(value, i * 8 + 4);
    }
    await writeFile(filter, bpf, { flag: 'wx', mode: 0o600 });
    const { stdout, stderr } = await promisify(execFile)('/usr/bin/setpriv', [
      '--no-new-privs', '--seccomp-filter', filter, process.execPath,
      fileURLToPath(import.meta.url), '--offline-child', runtime,
    ], { env: { HOME: homedir(), PATH: '/usr/bin' }, timeout: 90_000, maxBuffer: 8_192 });
    assert.ok(!stderr && stdout === 'Offline host access refused the synthetic grant and retired.\n');
    assert.deepEqual(await readdir(runtime), []);
    console.log(stdout.trim());
  } finally {
    if ((await readdir(runtime)).length === 0) await rm(root, { force: true, recursive: true });
    else console.error(`Offline host probe retained unconfirmed local retirement at ${root}.`);
  }
}

try {
  assert.ok(process.platform === 'linux' && process.arch === 'x64');
  if (process.argv[2] === '--offline-child') {
    assert.equal(process.argv.length, 4);
    const run = createCopilotAccessRuntime({ runtimeDirectory: process.argv[3], cliExecutable: cli });
    const result = await run({
      token: 'c4_offline_synthetic', login: 'c4-offline', signal: AbortSignal.timeout(75_000),
      isCurrent: async () => true,
    });
    if (result.status !== 'credential-source-unproven') {
      console.error(`Offline host probe did not reach account proof: ${result.status}.`);
      process.exitCode = 1;
    } else {
      console.log('Offline host access refused the synthetic grant and retired.');
    }
  } else {
    assert.equal(process.argv.length, 2);
    await offlineHost();
  }
} catch (error) {
  // The child runs only the fixed synthetic probe. Preserve its bounded stage label.
  const detail = error && typeof error === 'object' && 'stderr' in error ? error.stderr : undefined;
  const stage = typeof detail === 'string' && /^Offline host probe did not reach account proof: [a-z-]+\.\n$/.test(detail)
    ? ` ${detail.trim()}` : '';
  console.error(`Offline host access probe failed.${stage}`);
  process.exitCode = 1;
}
