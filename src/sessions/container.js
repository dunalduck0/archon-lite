import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { basename } from 'node:path';

const image = 'node@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f';
const label = `c2.stage=${basename(process.cwd())}`;
const docker = async (...args) => (await promisify(execFile)('docker', args,
  { timeout: 10000, maxBuffer: 65536 })).stdout.trim();

async function runtime() {
  if (process.platform !== 'linux' || !process.versions.node.startsWith('24.') ||
      !/\/arena\/c2\/c2-[\da-f-]{36}$/.test(process.cwd()) ||
      !JSON.parse(await docker('info', '--format', '{{json .SecurityOptions}}')).includes('name=rootless')) {
    throw Error('Isolation unavailable');
  }
}

export async function reconcile() {
  await runtime();
  const ids = await docker('ps', '-aq', '--filter', `label=${label}`);
  for (const id of ids.split('\n').filter(Boolean)) await docker('rm', '-f', id);
}

// PID 1 enforces a deadline even if the worker dies. Only this trusted
// supervisor can report isolation failure (125); snapshot exits map to 0/1.
const bootstrap = `
  import fs from 'node:fs';
  import os from 'node:os';
  import path from 'node:path';
  import { spawn } from 'node:child_process';
  process.on('uncaughtException', () => process.exit(125));
  setTimeout(() => process.exit(1), 4500);
  const limit = name => fs.readFileSync('/sys/fs/cgroup/' + name, 'utf8').trim();
  const disk = fs.statfsSync('/work');
  if (process.getuid() !== 1000 || limit('memory.max') !== '268435456' ||
      limit('memory.swap.max') !== '0' || limit('cpu.max') !== '50000 100000' ||
      limit('pids.max') !== '32' || disk.type !== 0x01021994 || disk.blocks * disk.bsize > 16777216 ||
      Object.keys(os.networkInterfaces()).some(n => n !== 'lo')) process.exit(125);
  for (const [file, text] of Object.entries(JSON.parse(fs.readFileSync(0, 'utf8')))) {
    if (!/^[A-Za-z0-9._/-]+$/.test(file) || file.split('/').includes('..') || file.startsWith('/')) process.exit(125);
    const parent = path.posix.dirname(file);
    if (parent !== '.') fs.mkdirSync(parent, { recursive: true });
    fs.writeFileSync(file, text, { flag: 'wx' });
  }
  const child = spawn(process.execPath, [process.argv[1]], {stdio:['ignore','pipe','pipe']});
  let bytes = 0;
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
    bytes += chunk.length;
    if (bytes > 65536) process.exit(1);
  });
  child.on('close', code => process.exit(code === 0 ? 0 : 1));
`;

export async function runCheck(name, step, files, signal, confirm) {
  if (!['build', 'test'].includes(step) || !/^c2-[\da-f-]+$/.test(name)) throw Error('Invalid');
  await runtime();
  signal.throwIfAborted();
  const id = await docker('create', '-i', '--name', name, '--label', label, '--pull=never',
    '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
    '--memory=256m', '--memory-swap=256m', '--cpus=0.5', '--pids-limit=32', '--shm-size=1m',
    '--log-driver=none', '--tmpfs=/work:rw,noexec,nosuid,nodev,size=16m,mode=1777',
    '--user=1000:1000', '-w', '/work', '--entrypoint=node', image, '--input-type=module', '-e', bootstrap, `${step}.js`);
  try {
    const { HostConfig: host, Mounts, Config } = JSON.parse(await docker('inspect', id))[0];
    if (!host.ReadonlyRootfs || host.NetworkMode !== 'none' || host.Privileged || Mounts.length ||
        Config.Image !== image || host.LogConfig.Type !== 'none' ||
        Config.Env.some(entry => !/^(PATH|NODE_VERSION|YARN_VERSION)=/.test(entry))) throw Error('Isolation unavailable');
    await confirm();
    signal.throwIfAborted();
    const child = spawn('docker', ['start', '-ai', id], {
      signal, timeout: 6500, killSignal: 'SIGKILL', stdio: ['pipe', 'ignore', 'ignore']
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(files));
    const [code] = await once(child, 'close');
    signal.throwIfAborted();
    const state = JSON.parse(await docker('inspect', '-f', '{{json .State}}', id));
    if (state.Status !== 'exited' || state.ExitCode !== code || code === 125) throw Error('Isolation unavailable');
    return code === 0 && !state.OOMKilled ? 'passed' : 'failed';
  } finally {
    await docker('rm', '-f', id);
  }
}
