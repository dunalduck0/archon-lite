import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { arch, homedir, platform } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import {
  CHILD, IMAGE, INDEX, confirmRemoval, matchCompletion, matchGroupLimit, matchLocalImage,
  matchOwnedImage, matchOwnership, record, runtimeLine, workStages,
} from './c4-node-validation-policy.ts';
import { runtime } from './c4-node-validation-workload.ts';
import { pin, prepare, type ReviewedWorktree } from './c4-worktree-validation-source.ts';

const execute = promisify(execFile);
const uid = process.getuid?.();
const privateRoot = join(homedir(), 'arena/c4');
const dockerSocket = `/run/user/${uid}/docker.sock`;
const dockerService = 'docker.service';
const bytes = 268435456;
const small = 16777216;
const scratch = 'rw,noexec,nosuid,nodev,size=16m,mode=1777';
const executable = '/usr/local/bin/node';
const fullId = /^[a-f0-9]{64}$/;
const runName = /^c4-node-validation-[a-zA-Z0-9]{6}$/;
const path = '/usr/local/bin:/usr/bin:/bin';

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Refusal(reason);
}
class Refusal extends Error {}
function txt(file: string) {
  return readFileSync(file, 'utf8').trim();
}
async function command(binary: string, args: string[], dir: string, timeout = 5000) {
  const { stdout } = await execute(binary, args, {
    timeout, maxBuffer: 64 * 1024, cwd: dir, env: {
      PATH: path, LANG: 'C', HOME: dir, DOCKER_CONFIG: dir,
      XDG_RUNTIME_DIR: `/run/user/${uid}`, DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${uid}/bus`,
    },
  });
  return stdout.trim();
}
function docker(dir: string, ...args: string[]) {
  return command('/usr/bin/docker', ['--host', `unix://${dockerSocket}`, ...args], dir);
}
function asRecord(value: unknown, reason: string) {
  check(record(value), reason);
  return value;
}
function json(value: string): unknown {
  return JSON.parse(value);
}
function empty(value: unknown) {
  return value === '' || value === null || value === undefined || (Array.isArray(value) && value.length === 0) ||
    (record(value) && Object.keys(value).length === 0);
}
function equal(value: unknown, expected: unknown) {
  return JSON.stringify(value) === JSON.stringify(expected);
}
function show(dir: string, evidence: string) {
  // Every event is constructed internally; never persist daemon output.
  writeFileSync(join(dir, 'evidence'), evidence + '\n', { flag: 'a', mode: 0o600 });
}
function startRefusal(error: unknown, daemonError: unknown) {
  const details = record(error) ? error : {};
  const stderr = typeof details.stderr === 'string' ? details.stderr : '';
  const text = `${stderr}\n${typeof daemonError === 'string' ? daemonError : ''}`;
  const tags = [
    ['cgroup', /cgroup/i], ['systemd', /systemd|scope/i], ['cpu', /cpu\.max|cpu quota/i],
    ['memory', /memory\.max|memory limit/i], ['swap', /memory\.swap\.max|swap limit/i],
    ['pids', /pids\.max/i], ['mount', /\bmount/i], ['scratch', /\/scratch\b/],
    ['shm', /\/dev\/shm\b/], ['namespace', /namespace/i], ['IPC', /\bipc\b/i],
    ['network', /network|netns/i], ['runc', /\brunc\b/i], ['OCI', /\boci\b/i],
    ['permission denied', /permission denied/i], ['operation not permitted', /operation not permitted/i],
    ['not supported', /not supported/i], ['missing path', /no such file|not found/i],
    ['platform', /platform|architecture/i], ['image', /image|manifest|snapshot|layer/i],
    ['invalid argument', /invalid argument|invalid option|unknown flag/i],
    ['OCI arguments too large', /argument list too long|E2BIG/i],
    ['read-only filesystem', /read-only file system|EROFS/i], ['exec', /exec format|executable/i],
    ['cancelled', /cancell?ed|deadline exceeded/i], ['daemon connection', /connect to the docker daemon/i],
    ['logging driver', /logging driver/i],
  ] as const;
  const code = typeof details.code === 'number' ? details.code : 'unavailable';
  return `${tags.filter(([, pattern]) => pattern.test(text)).map(([label]) => label).join(', ') || 'unclassified'}; ` +
    `CLI status ${code}, stderr bytes ${Buffer.byteLength(stderr)}, ${details.killed ? 'client timeout' : 'no client timeout'}`;
}
function groupPath(value: string) {
  check(/^\/(?:[a-zA-Z0-9_.@\\:-]+\/)*[a-zA-Z0-9_.@\\:-]+$/.test(value) &&
    value.split('/').every(part => part !== '.' && part !== '..'), 'cgroup path');
  return value;
}
function groups(value: string, leaf: boolean) {
  const base = '/sys/fs/cgroup';
  for (let id = groupPath(value); id !== ''; id = id.slice(0, id.lastIndexOf('/'))) {
    const location = `${base}${id}`;
    for (const file of ['cpu.max', 'memory.max', 'memory.swap.max', 'pids.max']) {
      const value = txt(`${location}/${file}`);
      check(matchGroupLimit(file, value, leaf), `effective ${file}`);
    }
    leaf = false;
  }
}
async function preflight(dir: string) {
  check(platform() === 'linux' && arch() === 'x64' && uid && process.versions.node.startsWith('24.') &&
    txt('/etc/os-release').split('\n').includes('ID=ubuntu'), 'Ubuntu Node 24 required');
  const socket = lstatSync(dockerSocket);
  check(socket.isSocket() && socket.uid === uid, 'fixed Docker socket');
  const status = await docker(dir, 'info', '--format',
    '{{.CgroupVersion}} {{.CgroupDriver}} {{.MemoryLimit}} {{.SwapLimit}} {{.CPUCfsQuota}} {{.PidsLimit}} {{json .SecurityOptions}}');
  check(status.startsWith('2 systemd true true true true ') &&
    ['name=rootless', 'name=cgroupns', 'name=seccomp'].every(name => status.includes(`"${name}`)), 'rootless Docker controls');
  const ctrl = txt('/sys/fs/cgroup/cgroup.controllers').split(' ');
  check(['cpu', 'memory', 'pids'].every(key => ctrl.includes(key)), 'cgroup v2 controllers');
  const delegated = (await command('/usr/bin/systemctl',
    ['--user', 'show', dockerService, '-p', 'ActiveState', '-p', 'Delegate', '-p', 'DelegateControllers', '-p', 'ControlGroup'], dir))
    .split('\n');
  const enabled = delegated.find(line => line.startsWith('DelegateControllers='))?.slice(20).split(' ') ?? [];
  check(delegated.includes('ActiveState=active') && delegated.includes('Delegate=yes') &&
    ['cpu', 'memory', 'pids'].every(key => enabled.includes(key)), 'Docker controller delegation');
  const group = delegated.find(line => line.startsWith('ControlGroup='))?.slice(13);
  check(group, 'Docker controller group');
  groups(group, false);
  check(await command('/usr/bin/loginctl', ['show-user', String(uid), '-p', 'Linger', '--value'], dir) === 'yes',
    'SSH-independent user service');
  const image = json(await docker(dir, 'image', 'inspect', '--platform=linux/amd64', '--format', '{{json .}}', IMAGE));
  check(matchLocalImage(image), 'pinned child selection');
}
async function inspect(dir: string, id: string) {
  return asRecord(json(await docker(dir, 'container', 'inspect', '--format', '{{json .}}', id)), 'container readback');
}
function ownership(value: Record<string, unknown>, id: string, name: string) {
  check(matchOwnership(value, id, name), 'ownership proof');
}
const worktreeMounts = (tree: ReviewedWorktree) => [
  [tree.source, '/worktree'], [tree.mask, '/worktree/.git'],
] as const;

export function matchWorktreeMounts(hostMounts: unknown, effectiveMounts: unknown, tree: ReviewedWorktree): boolean {
  const expected = worktreeMounts(tree);
  return Array.isArray(hostMounts) && Array.isArray(effectiveMounts) &&
    [hostMounts, effectiveMounts].every(mounts => mounts.length === expected.length) &&
    expected.every(([src, dst]) =>
      hostMounts.some((item: unknown) => record(item) && item.Type === 'bind' && item.Source === src &&
        item.Target === dst && item.ReadOnly === true && record(item.BindOptions) &&
        item.BindOptions.Propagation === 'rprivate' && item.BindOptions.NonRecursive === true) &&
      effectiveMounts.some((item: unknown) => record(item) && item.Type === 'bind' && item.Source === src &&
        item.Destination === dst && item.RW === false && item.Propagation === 'rprivate'));
}

export function configuration(value: Record<string, unknown>, source: string, tree?: ReviewedWorktree) {
  const host = asRecord(value.HostConfig, 'host config');
  const config = asRecord(value.Config, 'container config');
  const state = asRecord(value.State, 'pre-start state');
  const network = asRecord(value.NetworkSettings, 'network config');
  check(matchOwnedImage(value), 'owned index/child/platform proof');
  check(state.Status === 'created' && value.Path === executable && equal(value.Args, ['-e', source]) &&
    equal(config.Entrypoint, [executable]) && equal(config.Cmd, ['-e', source]) && config.User === '10001:10001' &&
    config.WorkingDir === '/' && config.OpenStdin === false && config.Tty === false &&
    config.StdinOnce === false && empty(config.Volumes) && empty(config.ExposedPorts), 'command and input config');
  const env = config.Env;
  check(Array.isArray(env) && env.length === 4 &&
    env.includes('PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin') &&
    env.includes('HOME=/scratch') && env.includes('NODE_VERSION=24.24.0') &&
    env.some((entry: unknown) => typeof entry === 'string' && /^YARN_VERSION=\d+\.\d+\.\d+$/.test(entry)), 'fixed image environment');
  check(host.ReadonlyRootfs === true && host.NetworkMode === 'none' && host.PublishAllPorts === false &&
    host.Privileged === false && host.AutoRemove === false && host.CgroupnsMode === 'private' &&
    host.IpcMode === 'private' && host.Runtime === 'runc' && equal(host.CapDrop, ['ALL']) &&
    equal(host.SecurityOpt, ['no-new-privileges']) && host.NanoCpus === 1_000_000_000 &&
    host.Memory === bytes && host.MemorySwap === bytes && host.PidsLimit === 64 && host.ShmSize === small &&
    equal(host.Tmpfs, { '/scratch': scratch }) &&
    equal(host.LogConfig, { Type: 'json-file', Config: { 'max-file': '1', 'max-size': '16k' } }) &&
    asRecord(host.RestartPolicy, 'restart policy').Name === 'no', 'isolation and limit configuration');
  check(tree ? matchWorktreeMounts(host.Mounts, value.Mounts, tree) : empty(host.Mounts) && empty(value.Mounts),
    'worktree mount scope or Git mask');
  check(['Binds', 'VolumesFrom', 'Devices', 'DeviceRequests', 'DeviceCgroupRules', 'GroupAdd', 'CapAdd', 'PidMode',
    'UTSMode', 'UsernsMode', 'PortBindings', 'ExtraHosts', 'Links'].every(key => empty(host[key])) &&
    empty(network.Ports) && record(network.Networks) &&
    Object.keys(network.Networks).every(key => key === 'none'), 'unexpected mounts, joins or ports');
}
async function remove(dir: string, id: string, name: string) {
  const value = await inspect(dir, id);
  ownership(value, id, name);
  const state = asRecord(value.State, 'cleanup state');
  if (state.Running === true) await docker(dir, 'container', 'stop', '--timeout=1', id);
  await docker(dir, 'container', 'rm', id);
  check(await confirmRemoval(() => docker(dir, 'container', 'ls', '--all', '--no-trunc', '--filter', `id=${id}`, '--format', '{{.ID}}')),
    'exact container absence');
  show(dir, `removed ${id}`);
}

async function validateContainer(dir: string, name: string, live: () => void, stall: boolean, tree?: ReviewedWorktree) {
  let id: string | undefined;
  const source = `${runtime}\nrun(${stall}${tree ? `, '${tree.label}'` : ''});`;
  try {
    const raw = await docker(dir, 'container', 'create', '--name', name,
      '--label', `c4.validation.run=${name}`, '--platform=linux/amd64', '--pull=never',
      '--user=10001:10001', '--read-only', '--network=none', '--cap-drop=ALL',
      '--security-opt=no-new-privileges', '--cgroupns=private', '--ipc=private', '--restart=no',
      '--cpus=1', '--memory=256m', '--memory-swap=256m', '--pids-limit=64', '--shm-size=16m',
      '--tmpfs', `/scratch:${scratch}`, '--log-driver=json-file', '--log-opt=max-size=16k', '--log-opt=max-file=1',
      '--env=HOME=/scratch', ...(tree ? worktreeMounts(tree).flatMap(([src, dst]) =>
        ['--mount', `type=bind,src=${src},dst=${dst},readonly,bind-propagation=rprivate,bind-recursive=disabled`]) : []),
      '--entrypoint', executable, IMAGE, '-e', source);
    check(fullId.test(raw), 'create response; ownership unknown');
    id = raw;
    const value = await inspect(dir, id);
    ownership(value, id, name);
    show(dir, `owned ${id} ${IMAGE} --platform=linux/amd64 --pull=never`);
    configuration(value, source, tree);
    show(dir, `pre-start ${INDEX} ${CHILD} linux/amd64 config pass`);
    live();
    const deadline = performance.now() + 30_000;
    function window() {
      live();
      check(performance.now() < deadline, '30 second deadline');
    }
    try {
      await docker(dir, 'container', 'start', id);
    } catch (error) {
      const current = await inspect(dir, id);
      ownership(current, id, name);
      throw new Refusal(`start refused: ${startRefusal(error, asRecord(current.State, 'startup state').Error)}`);
    }
    show(dir, `started ${id}`);
    let signaled = false;
    while (true) {
      window();
      const evidence = await docker(dir, 'container', 'logs', id);
      const inspected = await inspect(dir, id);
      ownership(inspected, id, name);
      const state = asRecord(inspected.State, 'runtime state');
      window();
      const [runtimeEvidence, ...workloadEvidence] = evidence.split('\n');
      const reportedNamespaces = runtimeLine.exec(runtimeEvidence ?? '');
      if (signaled && state.Running === false) {
        if (tree) {
          const refusal = /^c4 repository npm test refused: (launch or limit|nonzero exit|missing TAP totals)$/.exec(workloadEvidence[0] ?? '');
          check(!refusal, `repository npm test refused: ${refusal?.[1]}`);
          check(state.ExitCode === 0 && reportedNamespaces && equal(workloadEvidence, ['c4 repository npm test pass']),
            'repository npm test failed or incomplete');
          show(dir, `worktree ${tree.label}: repository npm test pass`);
        } else {
          check(matchCompletion(state.ExitCode, evidence), 'incomplete workload stages');
          for (const line of workStages) show(dir, line);
        }
        return id;
      }
      const refusal = /^c4 runtime refused: (identity|cgroup|root|scratch|network|namespace|worktree)$/.exec(runtimeEvidence ?? '');
      check(!refusal, `runtime ${refusal?.[1] ?? 'readback'} refused`);
      check(state.Running === true, 'runtime isolation refused');
      if (!signaled && reportedNamespaces?.[1] && workloadEvidence.length === 0) {
        const pid = state.Pid;
        check(typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 1, 'owned runtime PID');
        const cgroup = txt(`/proc/${pid}/cgroup`);
        check(cgroup.startsWith('0::/') && cgroup.includes(id), 'owned runtime cgroup');
        groups(cgroup.slice(3), true);
        const inodes = reportedNamespaces[1].trim().split(' ');
        check(['mnt', 'net', 'pid', 'user', 'cgroup'].every((ns, i) =>
          String(statSync(`/proc/self/ns/${ns}`).ino) !== inodes[i]), 'owned runtime namespace isolation');
        window();
        show(dir, 'effective controls: uid/gid 10001; loopback only; read-only root; CPU 1; memory 256 MiB; swap 0; PID 64; scratch and shm 16 MiB');
        await docker(dir, 'container', 'kill', '--signal=USR2', id);
        signaled = true;
      }
      await sleep(100);
    }
  } catch (error) {
    if (!id && !(error instanceof Refusal)) throw new Refusal('container create failed; no proven ID');
    throw error;
  } finally {
    if (id) {
      try {
        await remove(dir, id, name);
      } catch {
        throw new Refusal('exact cleanup unverified');
      }
    }
  }
}

export async function supervise(name: string, stall: boolean, repository = false) {
  if (!runName.test(name)) return 1;
  const dir = join(privateRoot, name);
  const folder = lstatSync(dir);
  if (!uid || !folder.isDirectory() || folder.uid !== uid || (folder.mode & 0o777) !== 0o700) return 1;
  const live = () => check(Date.now() - statSync(join(dir, 'lease')).mtimeMs < 2500, 'operator disconnected');
  let failure: string | undefined;
  try {
    const candidate = await command(process.execPath, ['tests/c4-candidate-id.ts'], process.cwd());
    check(/^[1-9]\d{0,3} files: [a-f0-9]{64}$/.test(candidate), 'candidate identity');
    show(dir, `candidate ${candidate}`);
    await preflight(dir);
    show(dir, `local child ${CHILD} linux/amd64`);
    live();
    if (!repository) {
      await validateContainer(dir, name, live, stall);
    } else {
      const a = await prepare(dir, 'a');
      live();
      const b = await prepare(dir, 'b');
      live();
      show(dir, `reviewed main ${pin}; two independent Git worktrees`);
      const first = await validateContainer(dir, `${name}-a`, live, stall, a);
      await validateContainer(dir, `${name}-b`, live, false, b);
      await a.verify();
      const replacement = await validateContainer(dir, `${name}-replacement`, live, false, a);
      check(first !== replacement, 'container identity reused');
      await a.verify();
      rmSync(join(dir, 'a'), { recursive: true });
      await b.verify();
      show(dir, 'same edited worktree survived replacement; peer remained intact after run removal');
    }
  } catch (error) {
    failure = error instanceof Refusal ? error.message : 'source, host preflight, or runtime readback failed';
  } finally {
    if (repository && !failure?.match(/unverified|unknown|no proven ID/)) {
      try {
        for (const label of ['a', 'b']) {
          const owned = join(dir, label);
          rmSync(owned, { recursive: true, force: true });
          check(!existsSync(owned), 'worktree cleanup unverified');
        }
        show(dir, 'owned worktrees removed');
      } catch {
        failure = 'worktree cleanup unverified';
      }
    }
    show(dir, failure ? `fail: ${failure}` : 'pass');
    writeFileSync(join(dir, 'result'), failure ? '1' : '0', { mode: 0o600 });
  }
  return failure ? 1 : 0;
}

if (import.meta.main) {
  process.exitCode = process.argv.length === 3 && process.argv[2] ?
    await supervise(process.argv[2], false).catch(() => 1) : 1;
}
