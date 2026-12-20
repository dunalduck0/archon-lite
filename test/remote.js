import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const trust = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes'];
const host = 'homeserver-dev';
const ssh = (cmd, input) => execFileSync('ssh', [...trust, host, cmd],
  { input, stdio: [input ? 'pipe' : 'ignore', 'inherit', 'inherit'] });

export async function remote(mode, run) {
  assert.ok(['offline', 'edge', 'live', 'postgres', 'isolation', 'restore', 'capacity'].includes(mode));
  const dir = `c2-${randomUUID()}`;
  const cd = 'cd ~/arena/c2 && ';
  const archive = execFileSync('tar', ['-cf', '-', 'src', 'test', 'package.json', 'package-lock.json']);
  ssh(cd + `mkdir -m 700 ${dir}`);
  try {
    const root = cd + `cd ${dir} && export TMPDIR=$PWD npm_config_cache=$PWD/../c2-cache && `;
    ssh(root + 'tar -xf - && npm ci --no-audit --no-fund && npm test --if-present', archive);
    if (mode === 'offline') return;
    if (mode === 'restore') return ssh(root + 'node test/restore.js');
    if (mode === 'capacity') return ssh(root + 'node test/capacity.js');
    if (mode === 'isolation') return ssh(root + 'node --test test/isolation.js');
    if (mode === 'postgres') return ssh(root + 'npm run test:postgres');
    const child = spawn('ssh', [...trust, host, root + `node test/database.js ${mode}`], { stdio: ['pipe', 'pipe', 'inherit'] });
    const done = once(child, 'exit');
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    async function receive() {
      const { value, done } = await lines.next();
      assert.ok(!done);
      return value;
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
  assert.ok(['offline', 'postgres', 'isolation', 'restore', 'capacity'].includes(mode));
  await remote(mode);
}
