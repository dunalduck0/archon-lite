import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createWorktree } from '../src/agent/worktree.js';

const root = process.argv[2];
if (!/^\/home\/copilot-dev\/arena\/c5\/c5-[a-f0-9]{32}$/.test(root || '')) throw new Error('Worktree proof requires an owned Ubuntu deployment path.');
const temporary = await mkdtemp(join(root, 'c5-worktree-proof-'));
const alice = { repository: 'dunalduck0/archon-lite-arena-c5', actor: { id: '51274745', login: 'dunalduck0' } };
const bob = { repository: 'dunalduck2/archon-lite-arena-bob', actor: { id: '371530974', login: 'dunalduck2' } };
const sources = { [alice.repository]: join(temporary, 'alice'), [bob.repository]: join(temporary, 'bob') };
const scope = (id, owner) => ({ sessionId: 'c5-proof', runId: id, actor: owner.actor, generation: 0, active: () => true });
const git = (source, ...args) => { const result = spawnSync('git', args, { cwd: source, encoding: 'utf8' }); assert.equal(result.status, 0, result.stderr); };
const options = { root: join(temporary, 'worktrees'), sources, policy: [alice, bob].map(owner => ({ id: owner.actor.id, login: owner.actor.login, repository: owner.repository })) };
let worktree = createWorktree(options);
try {
  for (const owner of [alice, bob]) {
    const source = sources[owner.repository]; await mkdir(source);
    git(source, 'init', '-q'); git(source, 'config', 'user.email', 'fixture@example.test'); git(source, 'config', 'user.name', 'Fixture');
    await writeFile(join(source, 'package.json'), JSON.stringify({ scripts: { test: 'node test.js', build: 'node -e "console.log(123)"', typecheck: 'node -e "console.log(456)"' } }));
    await writeFile(join(source, 'tracked.txt'), 'base\n');
    await writeFile(join(source, 'test.js'), `const fs = require('node:fs'); const assert = require('node:assert/strict');
assert.equal(process.getuid(), 1000); assert.equal(process.getgid(), 1000);
assert.equal(fs.existsSync('/var/run/docker.sock'), false);
assert.equal(fs.existsSync('/workspace/../other-worktree'), false);
assert.equal(fs.readFileSync('/proc/net/route', 'utf8').trim().split('\\n').length, 1);
assert.equal(process.env.GITHUB_TOKEN, undefined);
console.log('c5-worktree-proof ' + fs.readFileSync('tracked.txt', 'utf8').trim());`);
    git(source, 'add', '.'); git(source, 'commit', '-qm', 'fixture'); git(source, 'remote', 'add', 'origin', `https://github.com/${owner.repository}.git`);
  }
  const a = scope('alice-proof', alice); const b = scope('bob-proof', bob);
  const allocatedA = await worktree.allocate(a); const allocatedB = await worktree.allocate(b);
  assert.notEqual(allocatedA.path, allocatedB.path);
  const status = await worktree.execute(a, 'status');
  assert.equal(status.code, 0, status.stderr); assert.equal(status.stdout, '');
  const aliceTest = await worktree.execute(a, 'test');
  assert.equal(aliceTest.code, 0, aliceTest.stderr); assert.match(aliceTest.stdout, /c5-worktree-proof base/);
  assert.deepEqual(await worktree.edit(b, { operation: 'update', path: 'tracked.txt', content: 'bob-retained\n' }), { operation: 'update', path: 'tracked.txt' });
  const changed = await worktree.execute(b, 'diff');
  assert.equal(changed.code, 0, changed.stderr); assert.match(changed.stdout, /bob-retained/);
  await worktree.cancel(b);
  worktree = createWorktree(options);
  await worktree.recover();
  assert.equal((await worktree.allocate(b)).path, allocatedB.path);
  assert.equal(await readFile(join(allocatedB.path, 'tracked.txt'), 'utf8'), 'bob-retained\n');
  const resumed = { ...b, generation: 1 };
  const bobTest = await worktree.execute(resumed, 'test');
  assert.equal(bobTest.code, 0, bobTest.stderr); assert.match(bobTest.stdout, /c5-worktree-proof bob-retained/);
  const build = await worktree.execute(resumed, 'build'); const typecheck = await worktree.execute(resumed, 'typecheck');
  assert.equal(build.code, 0, build.stderr); assert.match(build.stdout, /123/);
  assert.equal(typecheck.code, 0, typecheck.stderr); assert.match(typecheck.stdout, /456/);
  assert.equal((await worktree.execute(a, 'status')).stdout, '');
  console.log(JSON.stringify({ ok: true, docker: 'node:24-bookworm', network: 'none', uid: '1000:1000', alice: aliceTest.code, bob: bobTest.code, build: build.code, typecheck: typecheck.code, retained: true, separate: true }));
} finally {
  await worktree.cancel(scope('alice-proof', alice));
  await worktree.cancel(scope('bob-proof', bob));
  await worktree.recover();
  await rm(temporary, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
}
