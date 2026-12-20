import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';

test('actual rootless workload emits distinct stages and proves removal before passing', { timeout: 70_000 }, async () => {
  const child = spawn(process.execPath, ['tests/c4-node-validation.ts'], { stdio: ['ignore', 'pipe', 'ignore'] });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', data => { output += data; });
  assert.deepEqual(await once(child, 'close'), [0, null], output);
  const id = /^owned ([0-9a-f]{64}) /m.exec(output)?.[1];
  assert.ok(id);
  assert.match(output, /^pre-start .* linux\/amd64 config pass$/m);
  assert.match(output, /^effective controls:/m);
  assert.match(output, /c4 smoke pass\nc4 build pass\nc4 test pass\n/);
  assert.ok(output.endsWith(`removed ${id}\npass\n`));
});

test('actual stall reaches the 30-second deadline with no work and exact cleanup', { timeout: 70_000 }, async () => {
  const child = spawn(process.execPath, ['tests/c4-node-validation-stall.ts'], { stdio: ['ignore', 'pipe', 'ignore'] });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', data => { output += data; });
  assert.deepEqual(await once(child, 'close'), [1, null]);
  const id = /^started ([0-9a-f]{64})$/m.exec(output)?.[1];
  assert.ok(id, output);
  assert.match(output, /^effective controls:/m);
  assert.doesNotMatch(output, /c4 (?:smoke|build|test) pass/);
  assert.ok(output.endsWith(`removed ${id}\nfail: 30 second deadline\n`), output);
});
