import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sessions } from '../src/sessions/index.js';
import { Store } from '../src/store/index.js';
import { temporary } from './helpers.js';
import { ServiceError } from '../src/store/common.js';

test('M-28 shared run repository is immutable and worktree tools use original author scope', async t => {
  const directory = await temporary(t);
  const alice = { id: '51274745', login: 'dunalduck0' };
  const bob = { id: '371530974', login: 'dunalduck2' };
  const calls = [];
  const worktree = { async recover() {}, async cancel(scope) { calls.push(scope); }, async execute(scope, name) { calls.push({ scope, name }); return { code: 0 }; }, async edit(scope, input) { calls.push({ scope, input }); return { operation: input.operation, path: input.path }; } };
  const sessions = new Sessions(new Store(directory), { select: () => ({ mode: 'fixture' }), start(task, cb, actor, tools) { calls.push({ actor, tools }); return { cancel() {} }; } }, { shared: true, identity: { admitted: async () => true }, worktree });
  await sessions.init();
  const id = (await sessions.create(alice)).id;
  const run = await sessions.submit(id, 'task', 'same', alice);
  assert.equal(run.repository, 'dunalduck0/archon-lite-arena-c5');
  assert.equal((await sessions.submit(id, 'task', 'same', alice, 'dunalduck0/archon-lite-arena-c5')).id, run.id);
  await assert.rejects(sessions.submit(id, 'task', 'same', alice, 'dunalduck2/archon-lite-arena-bob'), /outside/);
  const scope = await sessions.worktreeScope(id, run.id, 0, alice);
  assert.equal(scope.repository, run.repository);
  await calls.find(item => item.tools).tools.find(item => item.name === 'worktree_status').handler({});
  assert.equal(calls.find(item => item.name === 'status').scope.actor.id, alice.id);
  const edit = calls.find(item => item.tools).tools.find(item => item.name === 'worktree_edit');
  assert.deepEqual(await edit.handler({ operation: 'update', path: 'README.md', content: 'new' }), { operation: 'update', path: 'README.md' });
  assert.equal(calls.find(item => item.input?.path === 'README.md').scope.actor.id, alice.id);
  await assert.rejects(edit.handler({ operation: 'update', path: 'README.md', repository: 'foreign/repo' }), /scope|paths/);
  await sessions.stop(id, run.id, alice);
  assert.equal(calls.find(item => item.sessionId === id && item.generation === 0).actor.id, alice.id);
  await assert.rejects(sessions.worktreeScope(id, run.id, 0, bob), /stale|admitted/);
  await sessions.claim(id, bob);
  const bobRun = await sessions.submit(id, 'bob', 'bob', bob);
  assert.equal(bobRun.repository, 'dunalduck2/archon-lite-arena-bob');
});

test('R1 task and PR writes refuse another repository and keep a selected session binding', async t => {
  const directory = await temporary(t);
  const alice = { id: '51274745', login: 'dunalduck0' };
  const sessions = new Sessions(new Store(directory), { select: () => ({ mode: 'fixture' }), start() { return { cancel() {} }; } }, { shared: true, identity: { admitted: async () => true } });
  const id = (await sessions.create(alice)).id;
  await assert.rejects(sessions.submit(id, 'Work in repository dunalduck0/archon-lite-arena.', undefined, alice, 'dunalduck0/archon-lite-arena-c5'), error => error.status === 403 && /Selected repository.*archon-lite-arena-c5.*names.*archon-lite-arena/.test(error.message));
  const run = await sessions.submit(id, 'Update src/file.js', undefined, alice, 'dunalduck0/archon-lite-arena-c5');
  assert.equal(run.repository, 'dunalduck0/archon-lite-arena-c5');
  assert.equal((await sessions.prScope(id, run.id, 0, alice)).repository, run.repository);
  await assert.rejects(sessions.pullRequests.open({ requestId: 'r', repository: 'dunalduck0/archon-lite-arena', base: 'main', head: 'c5/test', headSha: 'a'.repeat(40), title: 'Wrong' }, await sessions.prScope(id, run.id, 0, alice)), error => error.status === 403 && /outside this run/.test(error.message));
});

test('S8 local push preflight failure is visible and does not create an unconfirmed remote push', async t => {
  const directory = await temporary(t);
  const alice = { id: '51274745', login: 'dunalduck0' };
  const calls = [];
  const worktree = { async pushReady() { throw new ServiceError(409, 'Worktree push requires a passing test on the exact commit. Run worktree_test after committing.'); }, async remoteHead() { throw new Error('must not read remote'); }, async push() { throw new Error('must not push'); } };
  const sessions = new Sessions(new Store(directory), { select: () => ({ mode: 'fixture' }), start(task, cb, actor, tools) { calls.push(tools); return { cancel() {} }; } }, { shared: true, identity: { admitted: async () => true }, worktree });
  const id = (await sessions.create(alice)).id; const run = await sessions.submit(id, 'task', undefined, alice);
  await assert.rejects(calls[0].find(tool => tool.name === 'worktree_push').handler({ headSha: 'a'.repeat(40), branch: 'c5/test' }), /passing test/);
  const events = (await sessions.load(id)).runs[0].events;
  assert(events.some(event => /Tool worktree_push: .*passing test/.test(event.text)));
  assert(!events.some(event => /Git push .*pending/.test(event.text)));
});
