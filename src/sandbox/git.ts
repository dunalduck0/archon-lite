import { execFile } from 'node:child_process';
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { SandboxPolicyError, type GithubRepoId } from '../shared/index.js';
import type { TreeInspection, WorkspaceRequest } from './broker.js';
import { dependencyInput } from './files.js';

export interface LinkedTree {
  readonly repoId: GithubRepoId;
  readonly repo: string;
  readonly path: string;
  readonly admin: string;
  readonly branch: string;
  readonly head: string;
  readonly inode: bigint;
}

const execute = promisify(execFile);

// Only fixed local operations; no inherited config, network, prompting, hooks or helpers.
async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execute('/usr/bin/git', [
    '--no-pager', '--no-replace-objects', '--no-optional-locks',
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    '-c', 'credential.helper=', '-c', 'protocol.allow=never',
    '-c', 'submodule.recurse=false', ...args,
  ], {
    cwd, timeout: 30_000, maxBuffer: 65536, encoding: 'utf8',
    env: {
      PATH: '/usr/bin', LC_ALL: 'C', HOME: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '',
    },
  });
  return stdout;
}

async function directory(path: string) {
  const info = await lstat(path, { bigint: true });
  if (!info.isDirectory() || Number(info.uid) !== process.getuid?.() || await realpath(path) !== path) {
    throw new SandboxPolicyError('Untrusted workspace directory.');
  }
  return info;
}

async function requireBytes(path: string, expected: string): Promise<void> {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || info.size !== Buffer.byteLength(expected)
      || !(await readFile(path)).equals(Buffer.from(expected))) {
    throw new SandboxPolicyError('Unexpected Git configuration or linked tree ownership.');
  }
}

// Pre-seeded, broker-private bare repository keyed by immutable ID. No remotes
// are needed locally. Refuse additional settings (including includes) before Git.
async function checkRepo(repo: string): Promise<void> {
  if (((await directory(join(repo, '..'))).mode & 0o077n) !== 0n) {
    throw new SandboxPolicyError('Expected private broker root.');
  }
  await directory(repo);
  await requireBytes(join(repo, 'config'), '[core]\n\tbare = true\n');
}

export async function createLinkedTree(root: string, request: WorkspaceRequest): Promise<LinkedTree> {
  const { githubRepoId: repoId, expectedHead: head, lease: { sessionId } } = request;
  const repo = join(root, `${repoId}.git`);
  const path = join(root, sessionId);
  const branch = `archon/${sessionId}`;
  await checkRepo(repo);
  if (await git(repo, 'rev-parse', '--verify', 'HEAD^{commit}') !== `${head}\n`) {
    throw new SandboxPolicyError('Repository head moved.');
  }
  // Never adopt or clear a pre-existing directory, even an empty one.
  await mkdir(path, { mode: 0o700 });
  const inode = (await directory(path)).ino;
  await git(repo, 'worktree', 'add', '-b', branch, path, head);
  return {
    repoId, repo, path, inode, admin: join(repo, 'worktrees', sessionId),
    branch: `refs/heads/${branch}`, head,
  };
}

export async function inspectLinkedTree(tree: LinkedTree): Promise<TreeInspection> {
  const { path, repo, admin, branch, head } = tree;
  await checkRepo(repo);
  if ((await directory(path)).ino !== tree.inode) throw new SandboxPolicyError('Tree replaced.');
  await directory(admin);
  await requireBytes(join(path, '.git'), `gitdir: ${admin}\n`);
  await requireBytes(join(admin, 'gitdir'), `${path}/.git\n`);
  await requireBytes(join(admin, 'commondir'), '../..\n');
  await requireBytes(join(admin, 'HEAD'), `ref: ${branch}\n`);
  if (await git(path, 'rev-parse', '--verify', 'HEAD^{commit}') !== `${head}\n`) {
    throw new SandboxPolicyError('Tree head moved.');
  }
  // With renames disabled each NUL-delimited record is exactly "XY path".
  const status = await git(path, 'status', '--porcelain=v1', '-z', '--no-renames',
    '--untracked-files=all', '--ignore-submodules=all');
  if (status.split('\0').some(record => dependencyInput.test(basename(record.slice(3))))) {
    throw new SandboxPolicyError('Unexpected dependency input change.');
  }
  return { head, branch, dirty: status.length !== 0 };
}
