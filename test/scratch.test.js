import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { aliceRepository, bobRepository } from '../scripts/scratch.js';

const execute = promisify(execFile);
const template = fileURLToPath(new URL('../scripts/scratch-repo/', import.meta.url));
const read = path => readFile(new URL(`../scripts/scratch-repo/${path}`, import.meta.url), 'utf8');

test('owned scratch seed is passing, CI is required by name, and reviewer posts as GitHub Actions', async () => {
  assert.equal(aliceRepository, process.env.C5_ALICE_REPOSITORY || 'dunalduck0/archon-lite-arena-c5');
  assert.equal(bobRepository, process.env.C5_BOB_REPOSITORY || 'dunalduck2/archon-lite-arena-bob');
  const pkg = JSON.parse(await read('package.json'));
  assert.equal(pkg.scripts.test, 'node --test');
  const ci = await read('.github/workflows/ci.yml');
  assert.match(ci, /jobs:\r?\n  test:/);
  assert.match(ci, /node-version: 24/);
  assert.match(ci, /run: npm test/);
  const review = await read('.github/workflows/review.yml');
  assert.match(review, /workflow_dispatch:/);
  assert.match(review, /pull-requests: write/);
  assert.match(review, /APPROVE\) flag=--approve/);
  const result = await execute(process.execPath, ['--test', 'test/seed.test.cjs'], { cwd: template, env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
  assert.match(result.stdout, /(?:# pass|pass) 1/);
});
