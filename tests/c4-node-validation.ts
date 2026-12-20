import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { arch, homedir, platform } from 'node:os';
import { basename, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = join(homedir(), 'arena/c4');
const worker = fileURLToPath(new URL('./c4-node-validation-worker.ts', import.meta.url));

export async function monitor(entry = worker, budget = 65_000) {
  if (platform() !== 'linux' || arch() !== 'x64' || !process.getuid?.() ||
      !process.versions.node.startsWith('24.') ||
      !readFileSync('/etc/os-release', 'utf8').split('\n').includes('ID=ubuntu')) {
    console.error('refused: Ubuntu amd64 with Node 24 required');
    return 1;
  }
  const dir = mkdtempSync(join(root, 'c4-node-validation-'));
  chmodSync(dir, 0o700);
  const name = basename(dir);
  const lease = join(dir, 'lease');
  const evidencePath = join(dir, 'evidence');
  const resultPath = join(dir, 'result');
  writeFileSync(lease, '', { flag: 'wx', mode: 0o600 });
  let attached = true;
  const lost = () => { attached = false; };
  const signals = ['SIGHUP', 'SIGINT', 'SIGTERM'] as const;
  for (const signal of signals) process.on(signal, lost);
  process.stdout.on('error', lost);
  const child = spawn(process.execPath, [entry, name], {
    detached: true, stdio: 'ignore', cwd: process.cwd(),
    env: { HOME: homedir(), PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C' },
  });
  let spawnFailed = false;
  child.on('error', () => { spawnFailed = true; });
  child.unref();
  try {
    console.log(`validation ${name}`);
    const deadline = performance.now() + budget;
    let last = '';
    let heartbeat = performance.now();
    while (attached && !spawnFailed && performance.now() < deadline) {
      const now = new Date();
      utimesSync(lease, now, now);
      if (existsSync(evidencePath)) {
        const current = readFileSync(evidencePath, 'utf8');
        if (current.length > 4096 || !current.startsWith(last)) break;
        if (current.length > last.length) process.stdout.write(current.slice(last.length));
        last = current;
      }
      if (existsSync(resultPath)) {
        const status = readFileSync(resultPath, 'utf8');
        if ((status === '0' && last.endsWith('pass\n')) || (status === '1' && /\n?fail: [^\n]+\n$/.test(last))) {
          if (!last.includes('unverified') && !last.includes('unknown') && !last.includes('no proven ID')) {
            rmSync(dir, { recursive: true });
          }
          return status === '0' ? 0 : 1;
        }
      }
      if (performance.now() >= heartbeat) {
        process.stdout.write('validation heartbeat\n');
        heartbeat = performance.now() + 1200;
      }
      await sleep(200);
    }
    if (attached) console.error('refused: supervision result unverified');
    return 1;
  } finally {
    for (const signal of signals) process.off(signal, lost);
  }
}

if (import.meta.main) {
  process.exitCode = process.argv.length === 2 ? await monitor().catch(() => {
    console.error('refused: validation launcher failed');
    return 1;
  }) : 1;
}
