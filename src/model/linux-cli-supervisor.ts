// Entry point for SDK-spawned stdio on Linux. Only the detached group leader
// signals its group, while its own membership makes PID/PGID reuse impossible.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [, , role, control, parentPid, ...command] = process.argv;
if (process.platform !== 'linux' || !control || !command[0]) process.exit(1);
const stop = join(control, 'stop');
const parent = Number(parentPid);
if (!Number.isSafeInteger(parent) || parent <= 1 || process.ppid !== parent) process.exit(1);

if (role === 'group') {
  // Node's detached launch is a new session. Check before issuing even a
  // group-directed signal, so a mislaunched helper cannot hit a caller's group.
  const stat = readFileSync('/proc/self/stat', 'utf8');
  const [, , group, session] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  if (Number(group) !== process.pid || Number(session) !== process.pid) process.exit(1);
  const killOwnedGroup = () => { process.kill(-process.pid, 'SIGKILL'); };
  if (existsSync(stop) || parent === 1) killOwnedGroup();
  const child = spawn(command[0], command.slice(1), { stdio: 'inherit' });
  child.once('error', killOwnedGroup);
  child.once('exit', killOwnedGroup); // Includes adopted-by-init descendants.
  setInterval(() => {
    if (existsSync(stop) || process.ppid !== parent) killOwnedGroup();
  }, 25);
} else if (role === 'supervise') {
  const request = () => writeFileSync(stop, '', { mode: 0o600 });
  process.on('SIGTERM', request);
  const group = spawn(process.execPath, [fileURLToPath(import.meta.url), 'group', control, String(process.pid), ...command], {
    detached: true, stdio: 'inherit',
  });
  const monitor = setInterval(() => { if (process.ppid !== parent) request(); }, 25);
  const signal = await new Promise<NodeJS.Signals | null>((resolve, reject) => {
    group.once('error', reject);
    group.once('exit', (_code, signal) => resolve(signal));
  });
  clearInterval(monitor);
  // Unexpected guardian loss (including failed setup) has no positive proof.
  if (signal !== 'SIGKILL' || group.pid === undefined) process.exit(1);
  // Zero sends no signal. ESRCH is an atomic group absence check, not a
  // snapshot of a process list. A recycled group can only delay confirmation.
  const limit = performance.now() + 5_000;
  while (performance.now() < limit) {
    try {
      process.kill(-group.pid, 0);
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ESRCH') process.exit(1);
      writeFileSync(join(control, 'retired'), 'retired\n', { flag: 'wx', mode: 0o600 });
      process.exit(0);
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  process.exit(1);
} else {
  process.exit(1);
}
