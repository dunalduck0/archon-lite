import { constants } from 'node:fs';
import { access, lstat, open, readdir, readFile, readlink, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { accessEnvironment } from '../copilot-access-linux.ts';
import { linuxCliSupervisor } from '../linux-cli.ts';
import {
  proveRandomDevice, proveScopedScratch, requireEvidence, type BackingNode, type Mount, type ObservedNode,
} from './linux-evidence.ts';

const randomPaths = ['/dev/random', '/dev/urandom'] as const;
type RandomPath = (typeof randomPaths)[number];
const writes = 'write-file,remove-dir,remove-file,make-char,make-dir,make-reg,make-sock,make-fifo,make-block,make-sym,refer,truncate';
const reads = 'read-file,read-dir';
const mnt = '/sys/fs/cgroup';
const swapLimit = `${mnt}/memory.swap.max`;

const inside = (parent: string, child: string) => {
  const sub = relative(parent, child);
  return !!sub && sub !== '..' && !sub.startsWith(`..${sep}`) && !isAbsolute(sub);
};
const text = (path: string) => readFile(path, 'utf8');

function decode(path: string) {
  return path.replace(/\\(040|011|012|134)/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));
}

async function mounts(): Promise<Mount[]> {
  return (await text('/proc/self/mountinfo')).trim().split('\n').map(line => {
    const fields = line.split(' ');
    const separator = fields.indexOf('-');
    requireEvidence(separator >= 6 && fields.length === separator + 4 &&
      /^\d+$/.test(fields[0]) && /^\d+$/.test(fields[1]) && /^\d+:\d+$/.test(fields[2]));
    return {
      id: fields[0], parent: fields[1], device: fields[2], root: decode(fields[3]), path: decode(fields[4]),
      options: fields[5].split(','), propagation: fields.slice(6, separator), type: fields[separator + 1],
      superOptions: fields[separator + 3].split(','),
    };
  });
}

function exactMount(table: Mount[], path: string) {
  const matches = table.filter(row => row.path === path);
  requireEvidence(matches.length === 1);
  return matches[0];
}

function device(value: bigint) {
  return `${((value >> 32n) & 0xfffff000n) | ((value >> 8n) & 0xfffn)}:${((value >> 12n) & 0xffffff00n) | (value & 0xffn)}`;
}

async function observedNode(path: RandomPath): Promise<ObservedNode> {
  const [info, canonical] = await Promise.all([lstat(path, { bigint: true }), realpath(path)]);
  return { uid: Number(info.uid), dev: device(info.dev), ino: info.ino, rdev: device(info.rdev),
    canonical, character: info.isCharacterDevice() };
}

async function protectedDirectory(path: string) {
  const info = await lstat(path);
  return await realpath(path) === path && info.isDirectory() && info.uid === 0 && !(info.mode & 0o022);
}

async function privateDirectory(path: string) {
  const info = await lstat(path, { bigint: true });
  requireEvidence(await realpath(path) === path && info.isDirectory() && info.uid === BigInt(process.getuid?.() ?? -1) &&
    (info.mode & 0o7777n) === 0o700n);
  return info;
}

// Collected by the trusted launcher on the Ubuntu host, never from a browser
// or from the CLI. The launcher binds this to the inspected init PID.
export type HostEvidence = {
  random: Record<RandomPath, BackingNode>;
  overflow: string;
  uidMap: string;
  userNamespace: string;
  mountNamespace: string;
  cgroupNamespace: string;
  swapFile: { dev: bigint; ino: bigint };
};

export async function inspectHost(pid: number, containerId: string): Promise<HostEvidence> {
  requireEvidence(Number.isSafeInteger(pid) && pid > 1 &&
    /^[a-f0-9]{64}$/.test(containerId) &&
    /^\s*0\s+0\s+4294967295\s*$/.test(await text('/proc/self/uid_map')));
  const parent = `/proc/${pid}`;
  const table = await mounts();
  const mount = exactMount(table, '/dev');
  requireEvidence(mount.type === 'devtmpfs' && mount.root === '/' &&
    await protectedDirectory('/') && await protectedDirectory('/dev'));
  const random = { '/dev/random': await observedNode('/dev/random'), '/dev/urandom': await observedNode('/dev/urandom') };
  for (const path of randomPaths) {
    const node = random[path];
    requireEvidence(node.canonical === path && node.character && node.uid === 0 && node.dev === mount.device &&
      !table.some(row => row.path === path));
  }
  const scope = /^0::(\/[A-Za-z0-9_./@-]+)\n$/.exec(await text(`${parent}/cgroup`))?.[1];
  requireEvidence(scope && !scope.split('/').includes('..') && scope.endsWith(`/docker-${containerId}.scope`));
  const swap = `${mnt}${scope}/memory.swap.max`;
  requireEvidence((await text(swap)).trim() === '0');
  const { dev, ino } = await stat(swap, { bigint: true });
  return {
    random, overflow: await text('/proc/sys/kernel/overflowuid'), uidMap: await text(`${parent}/uid_map`),
    userNamespace: await readlink(`${parent}/ns/user`), mountNamespace: await readlink(`${parent}/ns/mnt`),
    cgroupNamespace: await readlink(`${parent}/ns/cgroup`), swapFile: { dev, ino },
  };
}

async function runtimeProof(arena: string, scratch: string, host: HostEvidence) {
  const [table, status, limits] = await Promise.all([
    mounts(), text('/proc/self/status'), text('/proc/self/limits'),
  ]);
  const root = exactMount(table, '/');
  const dev = exactMount(table, '/dev');
  const interfaces = await readdir('/sys/class/net');
  requireEvidence(root.options.includes('ro') && dev.parent === root.id &&
    interfaces.length === 1 && interfaces[0] === 'lo' &&
    await protectedDirectory('/') && await protectedDirectory('/dev') &&
    /^NoNewPrivs:\s+1$/m.test(status) && /^Seccomp:\s+2$/m.test(status) &&
    ['Inh', 'Prm', 'Eff', 'Bnd', 'Amb'].every(key => new RegExp(`^Cap${key}:\\s+0{16}$`, 'm').test(status)) &&
    /^Max core file size\s+0\s+0\s+bytes/m.test(limits) &&
    await readlink('/proc/self/ns/user') === host.userNamespace &&
    await readlink('/proc/self/ns/mnt') === host.mountNamespace &&
    await readlink('/proc/self/ns/cgroup') === host.cgroupNamespace);
  const ram = exactMount(table, scratch);
  const cgroup = exactMount(table, mnt);
  const swap = await stat(swapLimit, { bigint: true });
  proveScopedScratch({
    ram, statDevice: device((await privateDirectory(scratch)).dev),
    hasAlias: table.some(row => row.id !== ram.id && row.device === ram.device),
    hasNestedMount: table.some(row => inside(scratch, row.path)),
    cgroup, scope: await text('/proc/self/cgroup'), expectedSwap: host.swapFile,
    actualSwap: { dev: swap.dev, ino: swap.ino, limit: await text(swapLimit) },
    member: (await text(`${mnt}/cgroup.procs`)).split('\n').includes(String(process.pid)),
  });

  const uidMap = await text('/proc/self/uid_map');
  const overflow = await text('/proc/sys/kernel/overflowuid');
  const randomRules = await Promise.all(randomPaths.map(async path => {
    requireEvidence(!inside(arena, path));
    return proveRandomDevice(path, {
      backing: host.random[path], node: await observedNode(path), mount: exactMount(table, path), dev,
      parentProtected: true, grants: ['read-file'], handlesWrites: writes.split(',').includes('write-file'),
      uidMap, hostUidMap: host.uidMap, overflow, hostOverflow: host.overflow,
    });
  }));
  return { ram, randomRules };
}

export async function resolveVolatileRuntime({ scratch, cliExecutable, host }: {
  scratch: string; cliExecutable: string; host: HostEvidence;
}) {
  requireEvidence(process.platform === 'linux' && process.arch === 'x64' && process.getuid?.() &&
    isAbsolute(scratch) && isAbsolute(cliExecutable));
  const arena = await realpath(join(homedir(), 'arena/c4'));
  const installed = await realpath(join(arena, 'c4-tools'));
  const cli = await realpath(cliExecutable);
  const checkout = await realpath(process.cwd());
  requireEvidence(inside(arena, installed) && inside(installed, cli) &&
    inside(arena, scratch) && scratch !== installed && !inside(installed, scratch) &&
    scratch !== checkout && !inside(checkout, scratch));
  for (let path = scratch; ; path = dirname(path)) {
    const git = await lstat(join(path, '.git')).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    });
    requireEvidence(!git);
    if (path === dirname(path)) break;
  }
  await access(cli, constants.X_OK);
  const executable = await open(cli, 'r');
  try {
    const abi = Buffer.alloc(20);
    requireEvidence((await executable.stat()).isFile() &&
      (await executable.read(abi)).bytesRead === abi.length &&
      abi.readUInt32BE(0) === 0x7f454c46 && abi[4] === 2 && abi[5] === 1 && abi.readUInt16LE(18) === 62);
  } finally { await executable.close(); }

  const proof = await runtimeProof(arena, scratch, host);
  const loader = await realpath('/lib64/ld-linux-x86-64.so.2');
  const systemRules = await Promise.all([
    '/etc/ssl/certs', '/etc/ssl/openssl.cnf', '/usr/share/ca-certificates', '/usr/lib', '/etc/ld.so.cache', '/etc/nsswitch.conf',
    '/etc/hosts', '/etc/resolv.conf',
  ].map(async path => {
    const target = await realpath(path);
    const info = await stat(target);
    const systemdResolver = path === '/etc/resolv.conf' &&
      (target === '/run/systemd/resolve/stub-resolv.conf' || target === '/run/systemd/resolve/resolv.conf') &&
      (await lstat(path)).uid === 0 && (await stat('/run/systemd')).uid === 0 &&
      info.uid !== process.getuid?.() && (await stat(dirname(target))).uid === info.uid;
    requireEvidence((info.uid === 0 || systemdResolver) && !inside(arena, target));
    return `path-beneath:${info.isDirectory() ? reads : 'read-file'}:${target}`;
  }));
  const sdkEntry = new URL(import.meta.resolve('@microsoft/copilot-sdk'));
  const metadata: unknown = JSON.parse(await readFile(new URL('../package.json', sdkEntry), 'utf8'));
  const sdkVersion = metadata && typeof metadata === 'object' && 'version' in metadata ? metadata.version : undefined;
  const verifyRoots = async (root: string, paths: readonly string[]) => {
    const current = await runtimeProof(arena, scratch, host);
    requireEvidence(current.ram.id === proof.ram.id && current.ram.device === proof.ram.device && inside(scratch, root));
    for (const path of [root, ...paths]) {
      requireEvidence((path === root || inside(root, path)) && device((await privateDirectory(path)).dev) === proof.ram.device);
    }
  };
  return {
    sdkVersion, verifyRoots, randomRules: proof.randomRules,
    async supervise(control: string, root: string, args: string[]) {
      requireEvidence(!inside(root, control) && control !== root);
      const env = accessEnvironment(root);
      const dirs = [...new Set([env.HOME, env.TMPDIR, env.XDG_RUNTIME_DIR, env.XDG_CONFIG_HOME, env.XDG_CACHE_HOME,
        env.XDG_DATA_HOME, env.XDG_STATE_HOME, env.GH_CONFIG_DIR, join(root, 'work'), join(root, 'state'), join(root, 'logs')])];
      await verifyRoots(root, dirs);
      return linuxCliSupervisor(control, [
        '--no-new-privs', '--landlock-access', `fs:${writes},${reads},execute`,
        '--landlock-rule', `path-beneath:${writes},${reads}:${root}`,
        '--landlock-rule', 'path-beneath:read-file,write-file:/dev/null',
        '--landlock-rule', `path-beneath:read-file,execute:${cli}`,
        '--landlock-rule', `path-beneath:read-file,execute:${loader}`,
        ...[...systemRules, ...proof.randomRules].flatMap(rule => ['--landlock-rule', rule]),
        '--', cli,
      ], args);
    },
  };
}
