import { constants } from 'node:fs';
import { access, lstat, open, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AccessRuntime } from './copilot-access.ts';
import { linuxCliSupervisor } from './linux-cli.ts';

const writes = 'write-file,remove-dir,remove-file,make-char,make-dir,make-reg,make-sock,make-fifo,make-block,make-sym,refer,truncate';
const reads = 'read-file,read-dir';
export function accessEnvironment(root: string) {
  return {
    PATH: '/usr/local/bin:/usr/bin',
    HOME: join(root, 'home'), TMPDIR: join(root, 'tmp'), XDG_RUNTIME_DIR: join(root, 'xdg-runtime'),
    XDG_CONFIG_HOME: join(root, 'config'), XDG_CACHE_HOME: join(root, 'cache'),
    XDG_DATA_HOME: join(root, 'data'), XDG_STATE_HOME: join(root, 'xdg-state'),
    GH_CONFIG_DIR: join(root, 'gh'), COPILOT_CACHE_HOME: join(root, 'cache'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CEILING_DIRECTORIES: root,
    NODE_DISABLE_COMPILE_CACHE: '1', COPILOT_MCP_TOOL_CACHE: 'false',
    COPILOT_TELEMETRY_DISABLED: 'true', USE_TGREP: 'false',
  };
}
const inside = (parent: string, child: string) => {
  const path = relative(parent, child);
  return !!path && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
};

function requireRuntime(condition: unknown): asserts condition {
  if (!condition) throw new Error('ineligible access runtime');
}

export async function resolveAccessRuntime({ runtimeDirectory, cliExecutable }: {
  runtimeDirectory: string; cliExecutable: string;
}): Promise<AccessRuntime> {
  requireRuntime(process.platform === 'linux' && process.arch === 'x64' && process.getuid?.());
  requireRuntime(isAbsolute(runtimeDirectory) && isAbsolute(cliExecutable));
  const arena = await realpath(join(homedir(), 'arena/c4'));
  const installed = await realpath(join(arena, 'c4-tools'));
  const parent = await realpath(runtimeDirectory);
  const cli = await realpath(cliExecutable);
  requireRuntime(inside(arena, installed) && inside(installed, cli) &&
    parent === runtimeDirectory && inside(arena, parent) && parent !== installed && !inside(installed, parent));
  const parentInfo = await stat(parent);
  requireRuntime(parentInfo.isDirectory() && parentInfo.uid === process.getuid?.() &&
    (parentInfo.mode & 0o7777) === 0o700);
  const checkout = await realpath(process.cwd());
  requireRuntime(parent !== checkout && !inside(checkout, parent));
  // Never run beneath a worktree, even if the configured scratch is outside this checkout.
  for (let path = parent; ; path = dirname(path)) {
    const git = await lstat(join(path, '.git')).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    });
    requireRuntime(!git);
    if (path === dirname(path)) break;
  }
  await access(cli, constants.X_OK);
  const executable = await open(cli, 'r');
  try {
    const abi = Buffer.alloc(20);
    requireRuntime((await executable.stat()).isFile() &&
      (await executable.read(abi)).bytesRead === abi.length &&
      abi.readUInt32BE(0) === 0x7f454c46 && abi[4] === 2 && abi[5] === 1 && abi.readUInt16LE(18) === 62);
  } finally { await executable.close(); }

  const limits = await readFile('/proc/self/limits', 'utf8');
  requireRuntime(/^Max core file size\s+0\s+0\s+bytes/m.test(limits));
  const loader = await realpath('/lib64/ld-linux-x86-64.so.2');
  const runtimeFiles = await Promise.all([
    '/etc/ssl/certs', '/etc/ssl/openssl.cnf', '/usr/share/ca-certificates', '/usr/lib', '/etc/ld.so.cache', '/etc/nsswitch.conf',
    '/etc/hosts', '/etc/resolv.conf', '/dev/urandom', '/dev/random',
  ].map(async path => {
    const target = await realpath(path);
    const info = await stat(target);
    const systemdResolver = path === '/etc/resolv.conf' &&
      (target === '/run/systemd/resolve/stub-resolv.conf' || target === '/run/systemd/resolve/resolv.conf') &&
      (await lstat(path)).uid === 0 && (await stat('/run/systemd')).uid === 0 &&
      info.uid !== process.getuid?.() && (await stat(dirname(target))).uid === info.uid;
    requireRuntime((info.uid === 0 || systemdResolver) && !inside(arena, target));
    return `path-beneath:${info.isDirectory() ? reads : 'read-file'}:${target}`;
  }));
  const sdkEntry = new URL(import.meta.resolve('@microsoft/copilot-sdk'));
  const metadata: unknown = JSON.parse(await readFile(new URL('../package.json', sdkEntry), 'utf8'));
  const sdkVersion = metadata && typeof metadata === 'object' && 'version' in metadata ? metadata.version : undefined;
  return {
    parent, sdkVersion,
    async supervise(control, root, args) {
      const supervisor = await linuxCliSupervisor(control, [
        '--no-new-privs', '--landlock-access', `fs:${writes},${reads},execute`,
        '--landlock-rule', `path-beneath:${writes},${reads}:${root}`,
        '--landlock-rule', 'path-beneath:read-file,write-file:/dev/null',
        '--landlock-rule', `path-beneath:read-file,execute:${cli}`,
        '--landlock-rule', `path-beneath:read-file,execute:${loader}`,
        ...runtimeFiles.flatMap(rule => ['--landlock-rule', rule]),
        '--', cli,
      ], args);
      return {
        ...supervisor,
        args: [fileURLToPath(new URL('./copilot-access-stdio.ts', import.meta.url)), ...supervisor.args],
      };
    },
  };
}
