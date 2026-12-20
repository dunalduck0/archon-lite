import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

test('a fixed worktree stall removes its exact container and both worktrees', () => {
  const result = spawnSync(process.execPath, ['tests/c4-worktree-validation-stall.ts'], {
    encoding: 'utf8', timeout: 125_000, maxBuffer: 16 * 1024,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1, result.stdout);
  const id = /^started ([a-f0-9]{64})$/m.exec(result.stdout)?.[1];
  assert.ok(id, result.stdout);
  assert.ok(result.stdout.includes(`removed ${id}`), result.stdout);
  assert.match(result.stdout, /^owned worktrees removed$/m);
  assert.match(result.stdout, /^fail: 30 second deadline$/m);
  assert.doesNotMatch(result.stdout, /repository npm test pass/);
});
