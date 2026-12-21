import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { backupState, dockerDatabase, restoreState } from '../scripts/backup.js';
import { temporary } from './helpers.js';

const git = promisify(execFile);

test('M-43 backup and restore preserve protected key, worktree edits and database with integrity checks', async t => {
  const root = await temporary(t); const data = join(root, 'data'); const destination = join(root, 'backup'); const restored = join(root, 'restored');
  await mkdir(join(data, 'worktrees', 'run'), { recursive: true });
  await writeFile(join(data, 'identity-grant.key'), 'private-key', { mode: 0o600 });
  await writeFile(join(data, 'worktrees', 'run', 'edited.txt'), 'retained edit');
  let database = 'database';
  let fences = 0;
  const adapter = { async dump(path) { await writeFile(path, database); }, async fence() { fences++; }, async restore(path) { assert.equal(fences, 1); database = await readFile(path, 'utf8'); } };
  assert.equal((await backupState({ data, destination, database: adapter })).files, 6);
  await assert.rejects(backupState({ data, destination, database: adapter }), /already exists/);
  database = 'lost';
  await restoreState({ data: restored, destination, database: adapter });
  assert.equal(database, 'database');
  assert.equal(fences, 2);
  assert.equal(await readFile(join(restored, 'identity-grant.key'), 'utf8'), 'private-key');
  assert.equal(await readFile(join(restored, 'worktrees', 'run', 'edited.txt'), 'utf8'), 'retained edit');
  await assert.rejects(restoreState({ data: restored, destination, database: adapter }), /already exists/);
  await assert.rejects(restoreState({ data: join(root, 'failed'), destination, database: { async restore() { throw new Error('restore failed'); } } }), /restore failed/);
  await assert.rejects(readFile(join(root, 'failed', 'identity-grant.key')), /ENOENT/);
  await writeFile(join(destination, 'database.dump'), 'tampered');
  await assert.rejects(restoreState({ data: join(root, 'other'), destination, database: adapter }), /integrity/);
  assert.equal(database, 'database');
  assert.throws(() => dockerDatabase('foreign', 'c5-postgres'), /Owned PostgreSQL/);
});

test('M-43 restoring to the original data path preserves a real Git worktree and uncommitted edit', async t => {
  const root = await temporary(t); const source = join(root, 'source'); const data = join(root, 'data'); const destination = join(root, 'backup');
  await mkdir(source); await mkdir(join(data, 'worktrees'), { recursive: true });
  await git('git', ['init', '-b', 'main', source]);
  await writeFile(join(source, 'tracked.txt'), 'initial');
  await git('git', ['-C', source, 'add', 'tracked.txt']);
  await git('git', ['-C', source, '-c', 'user.name=C5', '-c', 'user.email=c5@example.test', 'commit', '-m', 'initial']);
  const tree = join(data, 'worktrees', 'run');
  await git('git', ['-C', source, 'worktree', 'add', '-b', 'c5/backup', tree]);
  await writeFile(join(tree, 'tracked.txt'), 'retained');
  await writeFile(join(data, 'identity-grant.key'), 'key');
  const database = { async dump(path) { await writeFile(path, 'db'); }, async restore() {} };
  await backupState({ data, destination, database });
  const { rename } = await import('node:fs/promises'); await rename(data, join(root, 'old'));
  await restoreState({ data, destination, database });
  assert.equal(await readFile(join(tree, 'tracked.txt'), 'utf8'), 'retained');
  const status = await git('git', ['-C', tree, 'status', '--short']);
  assert.match(status.stdout, / M tracked.txt/);
});
