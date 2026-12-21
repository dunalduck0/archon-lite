import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const trust = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes'];
const host = 'homeserver-dev';
export const digest = text => createHash('sha256').update(text).digest('hex');

// Both ends derive disposable test words from the fresh public certificate pin.
export function samples(pin) {
  const seed = digest(pin);
  const literal = 'peach' + seed.slice(0, 12);
  const labeled = 'melon' + seed.slice(12, 24);
  const clean = value => !value.includes(literal) && !value.includes(labeled);
  const assembled = value => value.trim() === `start ${literal} token=${labeled} finish`;
  const expected = 'start [redacted] token=[redacted] finish';
  return { literal, labeled, clean, assembled, expected };
}
const ssh = (cmd, input) => execFileSync('ssh', [...trust, host, cmd],
  { input, stdio: [input ? 'pipe' : 'ignore', 'inherit', 'inherit'] });

export async function remote(mode, run) {
  assert.ok(['offline', 'edge', 'live', 'postgres', 'store', 'isolation', 'restore', 'capacity', 'device', 'checkout', 'read-test', 'read', 'stored-test', 'stored', 'push-test', 'push', 'pull-test', 'pull-once', 'pull-list', 'parented-test', 'parented-once', 'parented-pull-test', 'parented-pull-once', 'parented-pull-list', 'failed-check-test', 'permission-test', 'permission-once', 'shared-test', 'shared-once'].includes(mode));
  const dir = `c2-${randomUUID()}`;
  const cd = 'cd ~/arena/c2 && ';
  const archive = execFileSync('tar', ['-cf', '-', 'src', 'test', 'package.json', 'package-lock.json'], { maxBuffer: 8 * 1024 * 1024 });
  ssh(cd + `mkdir -m 700 ${dir}`);
  try {
    const root = cd + `cd ${dir} && export TMPDIR=$PWD npm_config_cache=$PWD/../c2-cache && `;
    if (mode === 'checkout') {
      execFileSync('ssh', [...trust, host, root + 'tar -xf - && npm ci --no-audit --no-fund && node test/probe-checkout.js --alice-once'], {
        input: archive, stdio: ['pipe', 'inherit', 'inherit'], timeout: 480000
      });
      return;
    }
    if (mode === 'read') {
      execFileSync('ssh', [...trust, host, root + 'tar -xf - && npm ci --no-audit --no-fund && node test/probe-read.js --alice-once'], {
        input: archive, stdio: ['pipe', 'inherit', 'inherit'], timeout: 300000
      });
      return;
    }
    if (mode === 'push') {
      execFileSync('ssh', [...trust, host, root + 'tar -xf - && npm ci --no-audit --no-fund && node test/probe-push.js --alice-once'], {
            input: archive, stdio: ['pipe', 'inherit', 'inherit'], timeout: 600000
      });
      return;
    }
    if (mode === 'parented-once') {
      execFileSync('ssh', [...trust, host, root + 'tar -xf - && npm ci --no-audit --no-fund && node test/probe-parented.js --alice-once'], {
        input: archive, stdio: ['pipe', 'inherit', 'inherit'], timeout: 600000
      });
      return;
    }
    if (mode === 'pull-once') {
      execFileSync('ssh', [...trust, host, root + 'tar -xf - && npm ci --no-audit --no-fund && node test/probe-pull.js --alice-once'], {
        input: archive, stdio: ['pipe', 'inherit', 'inherit'], timeout: 600000
      });
      return;
    }
    if (mode === 'pull-list') {
      execFileSync('ssh', [...trust, host, root + 'tar -xf - && npm ci --no-audit --no-fund && node test/probe-pull.js --list-only'], {
        input: archive, stdio: ['pipe', 'inherit', 'inherit'], timeout: 600000
      });
      return;
    }
    if (mode === 'parented-pull-once') {
      execFileSync('ssh', [...trust, host, root + 'tar -xf - && npm ci --no-audit --no-fund && node test/probe-parented-pull.js --alice-once'], {
        input: archive, stdio: ['pipe', 'inherit', 'inherit'], timeout: 600000
      });
      return;
    }
    if (mode === 'parented-pull-list') {
      execFileSync('ssh', [...trust, host, root + 'tar -xf - && npm ci --no-audit --no-fund && node test/probe-parented-pull.js --list-only'], {
        input: archive, stdio: ['pipe', 'inherit', 'inherit'], timeout: 600000
      });
      return;
    }
    if (mode === 'stored') {
      execFileSync('ssh', [...trust, host, root + 'tar -xf - && npm ci --no-audit --no-fund && node test/probe-stored.js --alice-once'], {
            input: archive, stdio: ['pipe', 'inherit', 'inherit'], timeout: 600000
      });
      return;
    }
    if (mode === 'permission-once') {
      execFileSync('ssh', [...trust, host, root + 'tar -xf - && npm ci --no-audit --no-fund && node test/probe-permission.js --alice-once'], {
        input: archive, stdio: ['pipe', 'inherit', 'inherit'], timeout: 600000
      });
      return;
    }
    if (mode === 'shared-once') {
      execFileSync('ssh', [...trust, host, root + 'tar -xf - && npm ci --no-audit --no-fund && node test/probe-shared.js --alice-once'], {
        input: archive, stdio: ['pipe', 'inherit', 'inherit'], timeout: 600000
      });
      return;
    }
    ssh(root + 'tar -xf - && npm ci --no-audit --no-fund && npm test --if-present', archive);
    if (mode === 'offline') return;
    if (mode === 'restore') return ssh(root + 'node test/restore.js');
    if (mode === 'capacity') return ssh(root + 'node test/capacity.js');
    if (mode === 'isolation') return ssh(root + 'node --test test/isolation.js');
    if (mode === 'postgres') return ssh(root + 'npm run test:postgres');
    if (mode === 'store') return ssh(root + 'node test/database.js store');
    if (mode === 'read-test') return ssh(root + 'node test/database.js read-test');
    if (mode === 'stored-test') return ssh(root + 'node test/database.js stored-test');
    if (mode === 'push-test') return ssh(root + 'node test/database.js push-test');
    if (mode === 'parented-test') return ssh(root + 'node test/database.js parented-test');
    if (mode === 'pull-test') return ssh(root + 'node test/database.js pull-test');
    if (mode === 'parented-pull-test') return ssh(root + 'node test/database.js parented-pull-test');
    if (mode === 'failed-check-test') return ssh(root + 'node test/database.js failed-check-test');
    if (mode === 'permission-test') return ssh(root + 'node test/database.js permission-test');
    if (mode === 'shared-test') return ssh(root + 'node test/database.js shared-test');
    const child = spawn('ssh', [...trust, host, root + `node test/database.js ${mode}`], { stdio: ['pipe', 'pipe', 'inherit'] });
    const done = once(child, 'exit');
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    async function receive() {
      let timer;
      try {
        const { value, done } = await Promise.race([lines.next(), new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Observation unavailable')), 120000);
        })]);
        assert.ok(!done);
        return value;
      } finally { clearTimeout(timer); }
    }
    let status;
    try {
      await run({ receive, send: line => child.stdin.write(line + '\n') });
    } finally {
      child.stdin.end();
      [status] = await done;
    }
    assert.equal(status, 0);
  } finally {
    ssh(cd + `rm -rf -- ${dir} && test ! -e ${dir}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2] ?? 'offline';
  assert.ok(['offline', 'postgres', 'store', 'isolation', 'restore', 'capacity', 'device', 'checkout', 'read-test', 'read', 'stored-test', 'stored', 'push-test', 'push', 'pull-test', 'pull-once', 'pull-list', 'parented-test', 'parented-once', 'parented-pull-test', 'parented-pull-once', 'parented-pull-list', 'failed-check-test', 'permission-test', 'permission-once', 'shared-test', 'shared-once'].includes(mode));
  await remote(mode);
}
