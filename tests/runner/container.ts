import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout } from 'node:timers/promises';
import { inspectHost } from '../../src/model/runner/linux.ts';

const exec = promisify(execFile);
const image = 'sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f';
const candidate = '/candidate';
export const scratch = '/c4-home/arena/c4/scratch';
export const cliExecutable = '/c4-home/arena/c4/c4-tools/copilot';
const cliSource = 'c4-tools/node_modules/@github/copilot-linux-x64/copilot';
const libraryRoot = '/usr/lib/x86_64-linux-gnu';

export async function inRootlessContainer() {
  const arena = await realpath(join(homedir(), 'arena/c4'));
  const release = await readFile('/etc/os-release', 'utf8');
  const uid = process.getuid?.();
  assert.ok(uid && /^ID=ubuntu$/m.test(release));
  const socket = `/run/user/${uid}/docker.sock`;
  assert.equal((await stat(socket)).uid, uid);
  const docker = (args: string[]) => exec('/usr/bin/docker', ['--host', `unix://${socket}`, ...args], {
    env: { ...process.env, DOCKER_CONTEXT: undefined, DOCKER_CONFIG: join(tmpdir(), '.c4-offline-docker-config') },
    timeout: 20_000, maxBuffer: 128 * 1024,
  });
  const { stdout: info } = await docker(['info', '--format', '{{.CgroupVersion}} {{json .SecurityOptions}}']);
  assert.match(info, /^2 /);
  assert.match(info, /"name=rootless"/);
  const { stdout: id } = await docker(['image', 'inspect', image, '--format', '{{.Id}}']);
  assert.equal(id.trim(), image);
  const home = await mkdtemp(join(arena, 'c4-m27-'));
  const name = home.slice(arena.length + 1);
  let owned = false;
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
    await docker([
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
    owned = true;
    await docker(['start', name]);
    const { stdout: initialLayer } = await docker(['diff', name]);
    const { stdout: details } = await docker(['inspect', name, '--format',
      '{{.Image}} {{.State.Running}} {{.State.Pid}} {{.HostConfig.NetworkMode}} {{.HostConfig.ReadonlyRootfs}} {{.Id}}']);
    const [runningImage, running, pid, network, readOnly, containerId] = details.trim().split(' ');
    assert.deepEqual([runningImage, running, network, readOnly], [image, 'true', 'none', 'true']);
    const evidence = async (target: string) => JSON.stringify(await inspectHost(Number(target), containerId),
      (_, value: unknown) => typeof value === 'bigint' ? `${value}n` : value);
    const encoded = await evidence(pid);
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
      await docker(['rm', '-f', name]);
      const { stdout } = await docker(['ps', '-a', '--filter', `name=^/${name}$`, '--format', '{{.ID}}']);
      assert.equal(stdout.trim(), '');
    }
    await rm(home, { recursive: true, force: true });
  }
}
