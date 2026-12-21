import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createDockerAdapter, createWorktree } from '../src/agent/worktree.js';
import { createAgentTools, register } from '../src/agent/tools/index.js';

const alice = { id: '51274745', login: 'dunalduck0' };
const bob = { id: '371530974', login: 'dunalduck2' };
const ar = 'dunalduck0/archon-lite-arena';
const br = 'dunalduck2/archon-lite-arena-bob';
const scope = (actor = alice, runId = 'run', generation = 0) => ({ sessionId: 'session', runId, generation, actor });
const temp = async t => { const value = await mkdtemp(join(tmpdir(), 'c5-worktree-test-')); t.after(() => rm(value, { recursive: true, force: true, maxRetries: 8 })); return value; };
const git = (cwd, ...args) => { const p = spawnSync('git', args, { cwd, encoding: 'utf8' }); assert.equal(p.status, 0, p.stderr); return p.stdout.trim(); };
async function source(root, name, repository) {
  const path = join(root, name); await mkdir(path);
  git(path, 'init', '-q'); git(path, 'config', 'user.email', 'fixture@example.test'); git(path, 'config', 'user.name', 'Fixture');
  await writeFile(join(path, 'package.json'), JSON.stringify({ scripts: { test: 'node test.js', typecheck: 'node --check test.js', build: 'node test.js' } }));
  await writeFile(join(path, 'test.js'), 'console.log("fixture");\n');
  git(path, 'add', '.'); git(path, 'commit', '-qm', 'fixture'); git(path, 'remote', 'add', 'origin', `https://github.com/${repository}.git`);
  return path;
}
function fake() {
  const calls = [];
  return { calls, async run(args, context) {
    calls.push({ args, context });
    if (context.operation === 'status') return { code: 0, stdout: ' M test.js\n' };
    if (context.operation === 'diff') return { code: 0, stdout: 'diff --git a/test.js b/test.js\n' };
    if (context.operation === 'test') return { code: 0, stdout: 'safe ghp_1234567890abcdefghijklmnopqrstuvwxyz\n' };
    return { code: 0, stdout: 'ok\n' };
  }, async remove() {} };
}
function setup(root, sources, docker = fake()) {
  return { docker, worktree: createWorktree({ root: join(root, 'worktrees'), sources, docker }) };
}

test('M-28 configured author defaults and explicit immutable bindings do not require checkout for chat', async t => {
  const root = await temp(t);
  const { worktree } = setup(root, {});
  assert.equal(worktree.bind(scope()).repository, ar);
  assert.equal(worktree.bind(scope(bob)).repository, br);
  assert.equal(worktree.bind(scope(), { repository: ar }).repository, ar);
  assert.throws(() => worktree.bind(scope(), { repository: br }), e => e.status === 403);
  assert.throws(() => worktree.bind(scope(bob), { repository: ar }), e => e.status === 403);
  assert.throws(() => worktree.bind(scope(), { repository: 'https://github.com/dunalduck0/archon-lite-arena' }), e => e.status === 403);
  assert.throws(() => worktree.bind(scope(), { repository: 'meiyang_microsoft/archon-lite-arena-bob' }), e => e.status === 403);
  assert.throws(() => worktree.bind(scope(), { repository: ar, path: '/tmp/no' }), e => e.status === 403);
  assert.throws(() => worktree.bind(scope(), { repository: br }, { repository: ar }), e => e.status === 409);
  assert.throws(() => worktree.bind(scope(), { repository: ar }, { repository: ar, actor: bob }), e => e.status === 409);
  assert.throws(() => worktree.bind({ ...scope(), actor: {} }), e => e.status === 403);
  assert.equal(worktree.bind(scope(), {}, { repository: ar }).repository, ar);
  const injected = createWorktree({ root: join(root, 'custom'), repositoryDefaults: { custom: 'fixture/repo' }, repositories: { custom: ['fixture/repo'] }, sources: {} });
  assert.equal(injected.bind({ ...scope(), actor: { id: 'custom' } }).repository, 'fixture/repo');
  assert.equal(injected.bind({ ...scope(), actor: { id: 'custom' } }, { repository: 'fixture/repo' }).repository, 'fixture/repo');
});

test('M-28 independent retained trees from configured source only; mismatch, escaping links and cross-run binding fail', async t => {
  const root = await temp(t);
  const aliceSource = await source(root, 'alice', ar);
  const bobSource = await source(root, 'bob', br);
  const before = git(aliceSource, 'status', '--porcelain');
  const { worktree } = setup(root, { [ar]: aliceSource, [br]: bobSource });
  const a = await worktree.allocate(scope());
  const b = await worktree.allocate(scope(bob, 'other'));
  assert.notEqual(a.path, b.path);
  assert.equal(await readFile(join(a.path, 'test.js'), 'utf8'), 'console.log("fixture");\n');
  assert.equal((await worktree.allocate({ ...scope(), generation: 1 })).path, a.path);
  await writeFile(join(a.path, 'test.js'), 'bob retained\n');
  assert.equal(git(aliceSource, 'status', '--porcelain'), before);
  assert.equal(git(aliceSource, 'worktree', 'list', '--porcelain').includes(a.path), false);
  const again = setup(root, { [ar]: aliceSource, [br]: bobSource }).worktree;
  assert.equal((await again.allocate(scope())).path, a.path);
  assert.equal(await readFile(join(a.path, 'test.js'), 'utf8'), 'bob retained\n');
  await assert.rejects(again.allocate(scope(bob)), e => e.status === 409);
  await assert.rejects(again.allocate({ ...scope(), repository: br }), e => e.status === 403);
  const bad = setup(root, { [ar]: bobSource }).worktree;
  await assert.rejects(bad.allocate(scope(alice, 'wrong')), e => e.status === 503);
  await assert.rejects(setup(root, {}).worktree.allocate(scope(alice, 'missing')), e => e.status === 503);
  const outside = join(root, 'outside'); await mkdir(outside);
  const linked = join(root, 'linked'); await symlink(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(setup(root, { [ar]: linked }).worktree.allocate(scope(alice, 'link')), e => e.status === 503);
  const escaping = await source(root, 'escaping', ar);
  const target = join(root, 'link-target'); await writeFile(target, '../outside');
  const oid = git(escaping, 'hash-object', '-w', target);
  git(escaping, 'update-index', '--add', '--cacheinfo', `120000,${oid},escape`);
  git(escaping, 'commit', '-qm', 'escaping');
  await assert.rejects(setup(root, { [ar]: escaping }).worktree.allocate(scope(alice, 'escape')), e => e.status === 503);
});

test('M-29 only fixed operations and disposable non-root networkless Docker; no host fallback', async t => {
  const root = await temp(t);
  const path = await source(root, 'source', ar);
  const { worktree, docker } = setup(root, { [ar]: path });
  const current = scope();
  const tools = Object.fromEntries(register(worktree, () => current).map(tool => [tool.name, tool.handler]));
  assert.deepEqual(Object.keys(tools), ['worktree_status', 'worktree_diff', 'worktree_test', 'worktree_typecheck', 'worktree_build']);
  assert.equal((await tools.worktree_status({})).stdout, ' M test.js\n');
  assert.match((await tools.worktree_diff({})).stdout, /diff --git/);
  assert.equal((await tools.worktree_test({})).stdout, 'safe [REDACTED]\n');
  assert.equal((await tools.worktree_typecheck({})).stdout, 'ok\n');
  assert.equal((await tools.worktree_build({})).stdout, 'ok\n');
  for (const call of docker.calls) {
    const args = call.context.dockerArgs;
    assert(args.includes('--network') && args[args.indexOf('--network') + 1] === 'none');
    assert(args.includes('--user') && args[args.indexOf('--user') + 1] === '1000:1000');
    assert(args.includes('--cap-drop') && args[args.indexOf('--cap-drop') + 1] === 'ALL');
    assert(args.includes('--read-only'));
    assert(args.includes('--rm'));
    assert(args.some(value => value === `${call.context.path}:/workspace:rw`));
    assert(!args.some(value => /docker.sock|ghp_|GITHUB_TOKEN/.test(value)));
  }
  assert.deepEqual(docker.calls.map(call => call.args), [['git', 'status', '--short'], ['git', 'diff', '--no-ext-diff', '--no-textconv', '--'], ['npm', 'test'], ['npm', 'run', 'typecheck'], ['npm', 'run', 'build']]);
  for (const input of [{ command: 'sh' }, { path: '/tmp' }, { args: ['--network'] }, { repository: br }]) {
    await assert.rejects(tools.worktree_test(input), e => e.status === 403);
  }
  const unavailable = setup(root, { [ar]: path }, { async run() { throw new Error('private docker failure'); }, async remove() {} }).worktree;
  await assert.rejects(unavailable.execute(scope(alice, 'no-host'), 'test'), e => e.status === 503 && !e.message.includes('private'));
  const noBuild = await source(root, 'no-build', ar);
  await writeFile(join(noBuild, 'package.json'), '{"scripts":{"test":"node test.js"}}');
  git(noBuild, 'add', '.'); git(noBuild, 'commit', '-qm', 'no build');
  await assert.rejects(setup(root, { [ar]: noBuild }).worktree.execute(scope(alice, 'no-build'), 'build'), e => e.status === 400);
});

test('M-29 cancellation and late completion are fenced and retained work survives cleanup/restart', async t => {
  const root = await temp(t);
  const path = await source(root, 'source', ar);
  let finish; let started; const entered = new Promise(resolve => { started = resolve; });
  const adapter = { async run() { if (this.removed) return { code: 0, stdout: 'late' }; started(); return new Promise(resolve => { finish = resolve; }); }, async remove(name) { this.removed = name; } };
  const worktree = setup(root, { [ar]: path }, adapter).worktree;
  let active = true;
  const current = { ...scope(), active: () => active };
  const pending = worktree.execute(current, 'status');
  await entered;
  active = false;
  await worktree.cancel(current);
  finish({ code: 0, stdout: 'late' });
  await assert.rejects(pending, e => e.status === 409);
  assert.match(adapter.removed, /^c5-worktree-/);
  await assert.rejects(worktree.execute(current, 'test'), e => e.status === 409);
  const allocation = await worktree.allocate({ ...scope(), generation: 1 });
  await writeFile(join(allocation.path, 'retained'), 'bob edit');
  await worktree.recover();
  assert.equal(await readFile(join(allocation.path, 'retained'), 'utf8'), 'bob edit');
  const resumed = { ...scope(), generation: 1, active: () => true };
  assert.equal((await worktree.execute(resumed, 'status')).stdout, 'late');
});

test('M-29 production Docker arguments are fixed and reject root/unsafe configuration', async () => {
  const calls = [];
  const adapter = createDockerAdapter({ command: async (...args) => { calls.push(args); return { code: 0, stdout: '' }; } });
  await adapter.run(['npm', 'test'], { name: 'c5-worktree-owned', id: 'owned', path: '/owned/tree' });
  assert.equal(calls[0][0], 'docker');
  assert(calls[0][1].includes('--network'));
  assert(calls[0][1].includes('/owned/tree:/workspace:rw'));
  assert.deepEqual(calls[0][1].slice(-3), ['node:24-bookworm', 'npm', 'test']);
  await assert.rejects(createDockerAdapter({ uid: '0:0' }).run(['npm', 'test'], { name: 'owned', id: 'owned', path: '/owned/tree' }), e => e.status === 503);
});

test('M-28/M-29 parent-facing registration fences scope and keeps legacy tools inert when unconfigured', async t => {
  const root = await temp(t);
  const path = await source(root, 'source', ar);
  const { worktree } = setup(root, { [ar]: path });
  let active = true;
  const sessions = { worktree, toolScope: async () => { if (!active) throw new Error('stale'); }, load: async () => ({ runs: [{ id: 'run', repository: ar }] }) };
  const tools = createAgentTools({ sessions, ...scope() });
  assert(tools.some(tool => tool.name === 'worktree_status'));
  assert(!createAgentTools({ sessions: {}, ...scope() }).some(tool => tool.name === 'worktree_status'));
  assert.equal((await tools.find(tool => tool.name === 'worktree_status').handler({})).stdout, ' M test.js\n');
  active = false;
  await assert.rejects(tools.find(tool => tool.name === 'worktree_test').handler({}), e => e.status === 503);
});

test('M-29 real disposable Docker only when its fixed image is locally available', { skip: !process.env.WORKTREE_DOCKER_TEST && spawnSync('docker', ['image', 'inspect', 'node:24-bookworm'], { stdio: 'ignore' }).status !== 0 }, async t => {
  const root = await temp(t);
  const path = await source(root, 'source', ar);
  await writeFile(join(path, 'test.js'), `const fs=require('node:fs');const os=require('node:os');if(process.getuid()===0)throw Error('root');if(Object.keys(os.networkInterfaces()).some(n=>n!=='lo'))throw Error('network');if(fs.existsSync('/var/run/docker.sock'))throw Error('socket');fs.writeFileSync('retained','ok');console.log('uid='+process.getuid());`);
  git(path, 'add', '.'); git(path, 'commit', '-qm', 'container checks');
  const worktree = createWorktree({ root: join(root, 'worktrees'), sources: { [ar]: path } });
  const first = await worktree.execute(scope(), 'test');
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stdout, /uid=1000/);
  const allocation = await worktree.allocate(scope());
  assert.equal(await readFile(join(allocation.path, 'retained'), 'utf8'), 'ok');
  const restart = createWorktree({ root: join(root, 'worktrees'), sources: { [ar]: path } });
  await restart.recover();
  assert.equal((await restart.execute({ ...scope(), generation: 1 }, 'typecheck')).code, 0);
  assert.equal((await restart.execute({ ...scope(), generation: 1 }, 'build')).code, 0);
});
