import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout } from 'node:timers/promises';
import { attemptFrame, attemptReader } from '../../src/model/runner/index.ts';
import { inspectHost } from '../../src/model/runner/linux.ts';

const exec = promisify(execFile);
const image = 'sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f';
const candidate = '/candidate';
export const scratch = '/c4-home/arena/c4/scratch';
export const cliExecutable = '/c4-home/arena/c4/c4-tools/copilot';
const cliSource = 'c4-tools/node_modules/@github/copilot-linux-x64/copilot';
const libraryRoot = '/usr/lib/x86_64-linux-gnu';

type Exchange = {
  identity: string;
  mode: 'prepare' | 'joined' | 'joined-ack';
  signal: AbortSignal;
  prompt(signal: AbortSignal): Promise<string | undefined>;
  retired?(): void;
};

async function rootlessContainer(exchange?: Exchange) {
  const arena = await realpath(join(homedir(), 'arena/c4'));
  const release = await readFile('/etc/os-release', 'utf8');
  const uid = process.getuid?.();
  assert.ok(uid && /^ID=ubuntu$/m.test(release));
  const socket = `/run/user/${uid}/docker.sock`;
  assert.equal((await stat(socket)).uid, uid);
  const docker = (args: string[]) => exec('/usr/bin/docker', ['--host', `unix://${socket}`, ...args], {
    env: { HOME: homedir(), PATH: '/usr/bin:/bin', DOCKER_CONFIG: join(tmpdir(), '.c4-offline-docker-config') },
    timeout: 20_000, maxBuffer: 128 * 1024,
  });
  const { stdout: info } = await docker(['info', '--format', '{{.CgroupVersion}} {{json .SecurityOptions}}']);
  assert.match(info, /^2 /);
  assert.match(info, /"name=rootless"/);
  const { stdout: id } = await docker(['image', 'inspect', image, '--format', '{{.Id}}']);
  assert.equal(id.trim(), image);
  const home = await mkdtemp(join(arena, 'c4-m27-'));
  const name = home.slice(arena.length + 1);
  let owned: string | undefined;
  let scope: string | undefined;
  let verifiedPreparation = false;
  try {
    const checkout = await realpath(process.cwd());
    assert.ok(checkout.startsWith(`${arena}/`), 'use a disposable readable candidate stage under the arena');
    const tools = join(home, 'tools');
    await mkdir(tools, { mode: 0o755 });
    await copyFile(join(arena, cliSource), join(tools, 'copilot'), constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    await chmod(join(tools, 'copilot'), 0o555);
    const wrapper = join(home, 'setpriv');
    await writeFile(wrapper, '#!/bin/sh\nexec /opt/c4/ld --library-path /opt/c4 /opt/c4/setpriv "$@"\n',
      { flag: 'wx', mode: 0o555 });
    await access(checkout, constants.R_OK);
    const bind = (source: string, dest: string) => ['--mount', `type=bind,src=${source},dst=${dest},readonly`];
    const { stdout: created } = await docker([
      'create', '--name', name, '--init', '--pull=never', '--network=none', '--read-only', '--memory=1g',
      '--memory-swap=1g', '--pids-limit=128', '--ulimit', 'core=0:0', '--security-opt', 'no-new-privileges',
      '--cap-drop=ALL', '--user', '1000:1000', '--env', 'HOME=/c4-home', '--workdir', candidate,
      ...bind(checkout, candidate), ...bind(tools, '/c4-home/arena/c4/c4-tools'),
      ...bind(wrapper, '/usr/bin/setpriv'), ...bind('/usr/bin/setpriv', '/opt/c4/setpriv'),
      ...bind(join(libraryRoot, 'ld-linux-x86-64.so.2'), '/opt/c4/ld'),
      ...bind(join(libraryRoot, 'libc.so.6'), '/opt/c4/libc.so.6'),
      ...bind(await realpath(join(libraryRoot, 'libcap-ng.so.0')), '/opt/c4/libcap-ng.so.0'),
      '--tmpfs', `${scratch}:rw,exec,nosuid,nodev,size=512m,mode=0700,uid=1000,gid=1000`,
      image, 'sleep', '120',
    ]);
    assert.match(created.trim(), /^[a-f0-9]{64}$/);
    owned = created.trim();
    await docker(['start', owned]);
    const { stdout: initialLayer } = await docker(['diff', owned]);
    const { stdout: details } = await docker(['inspect', owned, '--format',
      '{{.Image}} {{.State.Running}} {{.State.Pid}} {{.HostConfig.NetworkMode}} {{.HostConfig.ReadonlyRootfs}} {{.Id}}']);
    const [runningImage, running, pid, network, readOnly, containerId] = details.trim().split(' ');
    assert.deepEqual([runningImage, running, network, readOnly], [image, 'true', 'none', 'true']);
    assert.equal(containerId, owned);
    const evidence = async (target: string) => JSON.stringify(await inspectHost(Number(target), containerId),
      (_, value: unknown) => typeof value === 'bigint' ? `${value}n` : value);
    const encoded = await evidence(pid);
    const cgroup = /^0::(\/[A-Za-z0-9_./@-]+)\n$/.exec(await readFile(`/proc/${pid}/cgroup`, 'utf8'))?.[1];
    assert.ok(cgroup?.endsWith(`/docker-${owned}.scope`) && !cgroup.split('/').includes('..'));
    scope = `/sys/fs/cgroup${cgroup}`;
    if (exchange) {
      const { identity } = exchange;
      const deadline = AbortSignal.timeout(exchange.mode === 'prepare' ? 12_000 : 30_000);
      const child = spawn('/usr/bin/docker', ['--host', `unix://${socket}`, 'exec', '-i', owned,
        'node', 'tests/runner/worker.ts', encoded, exchange.mode, identity], {
        signal: deadline, stdio: ['pipe', 'pipe', 'pipe'],
        env: { DOCKER_CONFIG: join(home, 'docker-config') },
      });
      let failed = false;
      const exited = new Promise<number | null>(resolve => {
        child.on('error', () => { failed = true; });
        child.once('close', resolve);
      });
      child.stdin.on('error', () => { failed = true; });
      child.stderr.on('data', (chunk: Buffer) => {
        failed = true;
        if (chunk.length > 256) return;
        const line = chunk.toString('utf8').trim();
        if (/^joined-runner phase=[a-z-]+ received=(?:true|false) rpc=\d+ provider=\d+ exact=(?:true|false) ack=\d+ assistant=(?:true|false) idle=(?:true|false)$/.test(line)) console.error(line);
      });
      try {
        const channel = attemptReader(child.stdout, identity, deadline);
        await channel.prepared();
        const prompt = await exchange.prompt(AbortSignal.any([deadline, exchange.signal]));
        if (prompt === undefined || exchange.signal.aborted) child.stdin.end();
        else child.stdin.end(attemptFrame(identity, 'prompt', prompt));
        const verdict = await channel.verdict();
        assert.equal(await exited, 0);
        assert.equal(failed, false);
        verifiedPreparation = exchange.mode === 'prepare' && verdict === 'refused';
        return verdict;
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await exited;
      }
    }
    const run = async (mode: string, proof = encoded) => {
      const result = await docker(['exec', name, 'node', 'tests/runner/worker.ts', proof, mode]).catch((error: unknown) => {
        const stderr = error && typeof error === 'object' && 'stderr' in error && typeof error.stderr === 'string'
          ? error.stderr : '';
        const stdout = error && typeof error === 'object' && 'stdout' in error && typeof error.stdout === 'string'
          ? error.stdout : '';
        const safe = stdout.split('\n').filter(line => /^[a-z0-9]+: status=[-a-z]+, retirement=[-a-z]+, app=\d+, provider=\d+, ack=\d+, user=(?:true|false), assistant=(?:true|false), idle=(?:true|false), journal=(?:true|false)$/.test(line) ||
          /^[a-z0-9:-]+( [a-z0-9:-]+)*$/.test(line)).join('\n');
        const flags = ['ENOSPC', 'EACCES', 'ERR_DLOPEN_FAILED', 'model not found', 'retirement'].filter(flag =>
          stderr.includes(flag));
        throw new Error(`disposable runtime did not qualify (${mode}; ${flags.join(',')})\n${safe}`);
      });
      assert.equal(result.stderr.length, 0);
      console.log(result.stdout.trim());
    };
    for (const mode of ['success', '503', 'delay', 'ack', 'late', 'intent', 'authority', 'pin', 'restriction']) {
      await run(mode);
      await docker(['exec', name, 'rm', `${scratch}/wire-summary`]);
    }
    const crash = docker(['exec', name, 'node', 'tests/runner/worker.ts', encoded, 'crash'])
      .then(() => false, () => true);
    try {
      const limit = performance.now() + 10_000;
      let witnessed = false;
      while (performance.now() < limit) {
        const readiness = await docker(['exec', name, 'cat', `${scratch}/crash-ready`])
          .catch(() => undefined);
        if (readiness?.stdout === 'journal and fence confirmed\n') {
          witnessed = true;
          break;
        }
        await setTimeout(100);
      }
      assert.ok(witnessed, 'journal and concurrent fence proof before SIGKILL');
      const listed = await docker(['top', name, '-eo', 'pid']);
      const pids = listed.stdout.trim().split('\n').slice(1).map(line => line.trim());
      assert.ok(pids.length >= 3 && pids.every(value => /^[1-9]\d*$/.test(value)));
      await docker(['kill', '--signal=KILL', name]);
      assert.equal(await crash, true);
      const retired = await docker(['inspect', name, '--format', '{{.State.Running}} {{.State.Pid}} {{.State.ExitCode}}']);
      assert.equal(retired.stdout.trim(), 'false 0 137');
      for (const pid of pids) await assert.rejects(stat(`/proc/${pid}`), { code: 'ENOENT' });
      await docker(['start', name]);
      const fresh = await docker(['exec', name, 'ls', '-A', scratch]);
      assert.equal(fresh.stdout, '');
      console.log('SIGKILL: journal and fence present; owned processes gone; fresh tmpfs empty');
      const restarted = await docker(['inspect', name, '--format', '{{.State.Pid}}']);
      await run('retirement', await evidence(restarted.stdout.trim()));
      const { stdout: layer } = await docker(['diff', name]);
      assert.deepEqual(layer.trim().split('\n').sort(), initialLayer.trim().split('\n').sort(),
        'no writes to the container backing layer');
    } finally {
      // The outer ownership is retained until forced removal below also
      // confirms the exact container is no longer present.
      void crash;
    }
  } finally {
    if (owned) {
      await docker(['rm', '-f', owned]);
      const { stdout } = await docker(['ps', '-a', '--no-trunc', '--filter', `id=${owned}`, '--format', '{{.ID}}']);
      assert.equal(stdout.trim(), '');
      if (scope) {
        const events = await readFile(join(scope, 'cgroup.events'), 'utf8').catch((error: unknown) => {
          if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return '';
          throw error;
        });
        assert.ok(!events || /^populated 0$/m.test(events), 'owned cgroup retired or empty');
      }
        }
        await rm(home, { recursive: true, force: true });
        if (owned && scope) exchange?.retired?.();
        if (verifiedPreparation) console.log('prompt-free stdio preparation; exact container removed and scope retired');
      }
    }

    export async function inRootlessContainer() {
      const identity = randomBytes(16).toString('hex');
      assert.equal(await rootlessContainer({
        identity, mode: 'prepare', signal: AbortSignal.timeout(15_000), async prompt() { return undefined; },
      }), 'refused');
      await rootlessContainer();
    }

    export function prepareJoinedContainer(mode: 'joined' | 'joined-ack') {
      return async (identity: string, signal: AbortSignal) => {
        const ready = Promise.withResolvers<boolean>();
        const input = Promise.withResolvers<string | undefined>();
        let sent = false;
        let retired = false;
        const result = rootlessContainer({
          identity, mode, signal,
          retired() { retired = true; },
          async prompt(signal) {
            if (signal.aborted) return;
            const cancel = () => input.resolve(undefined);
            signal.addEventListener('abort', cancel, { once: true });
            ready.resolve(true);
            try { return await input.promise; } finally { signal.removeEventListener('abort', cancel); }
          },
        }).then(verdict => {
          ready.resolve(false);
          return verdict;
        }, () => {
          ready.resolve(false);
          return undefined;
        });
        return {
          ready: await ready.promise,
          async send(prompt: string, signal: AbortSignal) {
            if (sent || signal.aborted) return 'refused' as const;
            sent = true;
            input.resolve(prompt);
            return await result ?? 'ambiguous';
          },
          async retire() {
            input.resolve(undefined);
            await result;
            return retired;
          },
        };
      };
}
