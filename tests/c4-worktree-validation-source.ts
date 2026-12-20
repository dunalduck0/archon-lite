import { execFile } from 'node:child_process';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
export const pin = '0023d7347ec1ada83502a4da4ac4fd184689c3a6';
const remote = 'https://github.com/dunalduck0/archon-lite-arena.git';
const expectedPaths = ['.github/workflows/ci.yml', '.github/workflows/review.yml', 'README.md', 'package.json', 'sanity.test.js'];

export function reviewedTree(tree: string): boolean {
  const rows = tree.split('\0');
  if (rows.pop() !== '' || rows.length !== expectedPaths.length) return false;
  return rows.every((row, i) => row.match(/^100644 blob [a-f0-9]{40}\t(.+)$/)?.[1] === expectedPaths[i]);
}

export function reviewedPackage(text: string): boolean {
  try {
    const value = JSON.parse(text);
    return JSON.stringify(value) === '{"name":"archon-lite-arena","version":"0.0.0","private":true,"scripts":{"test":"node --test"}}';
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

export async function prepare(dir: string, label: 'a' | 'b') {
  const base = join(dir, label);
  const repo = join(base, 'admin.git');
  const source = join(base, 'source');
  const mask = join(base, 'git-mask');
  await mkdir(base, { mode: 0o700 });
  const git = async (...args: string[]) => (await execute('/usr/bin/git', [
    '-c', 'core.hooksPath=/dev/null', '-c', 'credential.helper=', '-c', 'http.followRedirects=false',
    '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'submodule.recurse=false',
    '-c', 'core.autocrlf=false', ...args,
  ], {
    cwd: base, timeout: 15_000, maxBuffer: 64 * 1024,
    env: { PATH: '/usr/bin:/bin', HOME: base, LANG: 'C', GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' },
  })).stdout;
  if ((await git('ls-remote', '--exit-code', remote, 'refs/heads/main')).trim() !== `${pin}\trefs/heads/main`) {
    throw new Error('Public main did not match the reviewed pin.');
  }
  await git('init', '--bare', '--template=', repo);
  const inRepo = (...args: string[]) => git('--git-dir', repo, ...args);
  await inRepo('fetch', '--depth=1', '--no-tags', '--no-recurse-submodules', remote, 'refs/heads/main');
  if ((await inRepo('rev-parse', 'FETCH_HEAD')).trim() !== pin ||
      !reviewedTree(await inRepo('ls-tree', '-r', '-z', pin)) ||
      !reviewedPackage(await inRepo('show', `${pin}:package.json`))) {
    throw new Error('Fetched revision, file modes, or package did not match reviewed inputs.');
  }
  await inRepo('worktree', 'add', '--detach', source, pin);
  await chmod(source, 0o755);
  await writeFile(mask, '', { flag: 'wx', mode: 0o444 });
  const file = join(source, 'sanity.test.js');
  const original = await readFile(file, 'utf8');
  const marked = original + `\n// Reviewed c4 worktree marker ${label}\n`;
  await writeFile(file, marked);
  for (const path of ['.github', '.github/workflows']) await chmod(join(source, path), 0o755);
  for (const path of expectedPaths) await chmod(join(source, path), 0o644);
  await chmod(mask, 0o444);
  const verify = async () => {
    const at = (...args: string[]) => git('-C', source, ...args);
    if ((await at('rev-parse', 'HEAD')).trim() !== pin ||
        (await at('status', '--porcelain=v1', '-z')) !== ' M sanity.test.js\0' ||
        await readFile(file, 'utf8') !== marked) throw new Error('Retained worktree identity or edit changed.');
  };
  await verify();
  return { source, mask, label, verify };
}

export type ReviewedWorktree = Awaited<ReturnType<typeof prepare>>;
