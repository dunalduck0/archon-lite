import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function mixedCheckout() {
  const root = mkdtempSync(join(tmpdir(), 'delta source '));
  const cleanup = () => rmSync(root, { recursive: true, force: true });
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'core.autocrlf=false', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
    ...args,
  ], {
    cwd: root, stdio: 'pipe',
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    },
  });
  const write = (path: string, data: Buffer | string) => writeFileSync(join(root, path), data);
  const read = (path: string) => readFileSync(join(root, path));
  const before = new Map([
    ['.gitignore', Buffer.from('ignored.txt\n')],
    ['.gitattributes', Buffer.from('edit.txt text eol=lf\nomit.txt export-ignore\n')],
    ['edit.txt', Buffer.from('original\n')],
    ['omit.txt', Buffer.from('keep despite export-ignore\n')],
    ['remove.txt', Buffer.from('gone\n')],
    ['old name', Buffer.from('move\n')],
    ['binary', Buffer.from([0, 255, 1])],
  ]);
  const added = 'intended file.txt';
  try {
    git('init', '--quiet', '--template=', '--object-format=sha1');
    for (const [path, bytes] of before) write(path, bytes);
    chmodSync(join(root, 'omit.txt'), 0o755);
    git('add', '.');
    git('update-index', '--chmod=+x', 'omit.txt');
    git('commit', '--quiet', '--no-gpg-sign', '-m', 'baseline');
    const pin = git('rev-parse', 'HEAD').toString().trim();
    write('edit.txt', 'staged\n');
    renameSync(join(root, 'old name'), join(root, 'new name'));
    git('add', 'edit.txt', 'old name', 'new name');
    git('update-index', '--chmod=+x', 'edit.txt');
    chmodSync(join(root, 'edit.txt'), 0o755);
    write('edit.txt', 'staged\r\nfurther\r\n');
    rmSync(join(root, 'remove.txt'));
    write('binary', Buffer.from([255, 0, 2, 13, 10]));
    write(added, 'intended\r\n');
    write('private.txt', 'private-canary');
    write('ignored.txt', 'ignored-canary');
    const paths = ['.gitignore', '.gitattributes', 'edit.txt', 'omit.txt', 'new name', 'binary', added];
    const expected = paths.sort().map(path => ({
      path, mode: path === 'omit.txt' || path === 'edit.txt' ? '100755' : '100644',
      sha256: createHash('sha256').update(read(path)).digest('hex'),
    }));
    const state = () => [
      read('.git/index'), git('ls-files', '--stage'), git('rev-parse', 'HEAD'),
      git('ls-files', '--others'), ...paths.map(read), read('private.txt'), read('ignored.txt'),
      existsSync(join(root, 'remove.txt')), existsSync(join(root, 'old name')),
    ];
    const original = state();
    return {
      root, pin, added, before, expected, write, cleanup,
      unchanged: () => assert.deepEqual(state(), original),
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}

export function assertMixedPatch(patch: Buffer) {
  assert.ok(patch.includes('+++ b/intended file.txt'), 'must include the intended addition');
  assert.ok(patch.includes('old mode 100644\nnew mode 100755'));
  assert.match(patch.toString(), /GIT binary patch/);
  assert.ok(patch.includes('+further\r\n'), 'must retain raw CRLF even with text attributes');
  assert.doesNotMatch(patch.toString(), /private-canary|ignored-canary/);
}
