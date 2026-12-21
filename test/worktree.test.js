import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createDockerAdapter, createWorktree, WORKTREE_IMAGE } from '../src/agent/worktree.js';
import { createAgentTools, register } from '../src/agent/tools/index.js';
import { Store } from '../src/store/index.js';
import { safety } from '../src/store/common.js';
import './helpers.js';

const alice = { id: '51274745', login: 'dunalduck0' };
const bob = { id: '371530974', login: 'dunalduck2' };
const ar = 'dunalduck0/archon-lite-arena-c5';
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
  assert.throws(() => worktree.bind(scope(), { repository: 'https://github.com/dunalduck0/archon-lite-arena-c5' }), e => e.status === 403);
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

test('M-48 a retained worktree author mismatch suspends GitHub writes globally', async t => {
  const root = await temp(t); const path = await source(root, 'source', ar); const store = new Store(join(root, 'store'));
  const worktree = createWorktree({ root: join(root, 'worktrees'), sources: { [ar]: path }, docker: fake(), store });
  await worktree.allocate(scope());
  const restarted = createWorktree({ root: join(root, 'worktrees'), sources: { [ar]: path }, docker: fake(), store });
  await assert.rejects(restarted.allocate(scope(bob)), e => e.status === 409);
  assert.deepEqual(await safety(store), { suspended: true, reason: 'isolation' });
});

test('M-38 fixed Git commit and push use the original scratch author and exact tested clean HEAD', async t => {
  const root = await temp(t); const path = await source(root, 'source', ar);
  const calls = []; const docker = fake(); let remote;
  const worktree = createWorktree({ root: join(root, 'worktrees'), sources: { [ar]: path }, docker, gitPush: async (...args) => {
    calls.push(args);
    if (args[1].includes('ls-remote')) return remote === null ? { code: 2, stdout: '' } : { code: 0, stdout: `${remote}\trefs/heads/c5/fixture\n` };
    return { code: 0, stdout: 'ok' };
  } });
  const actor = scope(); const allocation = await worktree.allocate(actor);
  const tools = Object.fromEntries(worktree.register(() => ({ ...actor, credential: async () => ({ token: 'private-grant', scopes: ['repo'] }) })).map(tool => [tool.name, tool.handler]));
  await writeFile(join(allocation.path, 'test.js'), 'console.log("changed");\n');
  await assert.rejects(tools.worktree_commit({ message: 'x', paths: ['.env'] }), e => e.status === 403);
  await assert.rejects(tools.worktree_commit({ message: 'x', paths: ['../outside'] }), e => e.status === 403);
  assert.equal((await tools.worktree_test({})).code, 0);
  const committed = await tools.worktree_commit({ message: 'Fixed fixture', paths: ['test.js'] });
  assert.equal(committed.headSha, git(allocation.path, 'rev-parse', 'HEAD'));
  assert.equal(git(allocation.path, 'log', '-1', '--format=%s|%an|%ae'), 'Fixed fixture|dunalduck0|51274745+dunalduck0@users.noreply.github.com');
  assert.equal(git(path, 'rev-parse', 'HEAD') !== committed.headSha, true);
  const input = { headSha: committed.headSha, branch: 'c5/fixture' };
  await assert.rejects(tools.worktree_push(input), e => e.status === 409);
  assert.equal((await tools.worktree_test({})).code, 0);
  await assert.rejects(tools.worktree_push({ ...input, branch: 'main' }), e => e.status === 400);
  await assert.rejects(tools.worktree_push({ ...input, headSha: 'a'.repeat(40) }), e => e.status === 409);
  await assert.rejects(worktree.push({ ...actor, credential: async () => ({ token: 'private-grant', scopes: ['read:user'] }) }, input), e => e.status === 503);
  const pushed = await tools.worktree_push(input);
  assert.deepEqual(pushed, { headSha: committed.headSha, branch: 'c5/fixture', repository: ar });
  assert.deepEqual(calls[0][1].slice(-2), [`https://github.com/${ar}.git`, 'HEAD:refs/heads/c5/fixture']);
  assert.equal(calls[0][1].some(value => value.includes('private-grant')), false);
  assert.equal(calls[0][2].env.GIT_CONFIG_VALUE_0, `AUTHORIZATION: basic ${Buffer.from('x-access-token:private-grant').toString('base64')}`);
  assert.equal(await tools.worktree_push(input).then(value => value.headSha), committed.headSha);
  assert.equal(calls.length, 2);
  remote = committed.headSha;
  assert.equal(await worktree.remoteHead({ ...actor, credential: async () => ({ token: 'private-grant' }) }, input), committed.headSha);
  assert.deepEqual(calls[2][1].slice(-2), [`https://github.com/${ar}.git`, 'refs/heads/c5/fixture']);
  remote = null;
  assert.equal(await worktree.remoteHead({ ...actor, credential: async () => ({ token: 'private-grant' }) }, input), null);
  await writeFile(join(allocation.path, 'test.js'), 'dirty\n');
  await assert.rejects(tools.worktree_push(input), e => e.status === 409);
  const denied = createWorktree({ root: join(root, 'other'), sources: { [ar]: path }, docker, gitPush: () => { throw new Error('must not run'); } });
  await assert.rejects(denied.push({ ...scope(bob), repository: ar, credential: async () => ({ token: 'private-grant' }) }, input), e => e.status === 403);
});

test('S8 worktree sync merges only the configured main and preserves clean replay', async t => {
  const root = await temp(t); const sourcePath = await source(root, 'source', ar);
  const calls = [];
  const worktree = createWorktree({ root: join(root, 'worktrees'), sources: { [ar]: sourcePath }, docker: fake(), gitPush: async (name, args, options) => {
    calls.push([name, args, options]);
    const remote = args.indexOf(`https://github.com/${ar}.git`);
    assert.notEqual(remote, -1);
    const mapped = args.map((arg, index) => index === remote ? sourcePath : arg);
    const result = spawnSync(name, mapped, { encoding: 'utf8' });
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  } });
  const actor = { ...scope(), credential: async () => ({ token: 'private-grant', scopes: ['repo'] }) };
  const allocation = await worktree.allocate(actor);
  const initial = git(allocation.path, 'rev-parse', 'HEAD');
  git(sourcePath, 'branch', '-M', 'main');
  await writeFile(join(sourcePath, 'base.js'), 'module.exports = "base";\n');
  git(sourcePath, 'add', 'base.js'); git(sourcePath, 'commit', '-qm', 'base advance');
  const base = git(sourcePath, 'rev-parse', 'HEAD');
  await assert.rejects(worktree.sync(actor, { base: 'other' }), error => error.status === 400);
  const result = await worktree.sync(actor, { base: 'main' });
  assert.notEqual(result.headSha, initial);
  assert.equal(git(allocation.path, 'rev-parse', 'HEAD^1'), initial);
  assert.equal(git(allocation.path, 'rev-parse', 'HEAD^2'), base);
  assert.equal((await worktree.sync(actor, { base: 'main' })).headSha, result.headSha);
  assert.equal(calls.length, 2);
  assert.equal(calls[0][1].at(-1), 'refs/heads/main');
  assert.equal(JSON.stringify(calls).includes('private-grant'), false);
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
  assert.deepEqual(Object.keys(tools), ['worktree_status', 'worktree_diff', 'worktree_test', 'worktree_typecheck', 'worktree_build', 'worktree_read', 'worktree_list', 'worktree_shell', 'worktree_edit', 'worktree_commit', 'worktree_push']);
  assert.deepEqual(worktree.register(() => current).map(tool => tool.name), Object.keys(tools));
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

test('S7/S8 retained source reads and fixed diagnostics are scoped and bounded', async t => {
  const root = await temp(t); const path = await source(root, 'source', ar);
  const { worktree, docker } = setup(root, { [ar]: path });
  const current = scope();
  const tools = Object.fromEntries(worktree.register(() => current).map(tool => [tool.name, tool.handler]));
  assert.deepEqual(await tools.worktree_read({ path: 'test.js' }), { path: 'test.js', found: true, content: 'console.log("fixture");\n' });
  assert.deepEqual(await tools.worktree_read({ path: 'missing.js' }), { path: 'missing.js', found: false });
  assert.deepEqual(await tools.worktree_list({}), { files: ['package.json', 'test.js'] });
  await tools.worktree_edit({ operation: 'create', path: 'src/new.js', content: 'safe ghp_1234567890abcdefghijklmnopqrstuvwxyz\n' });
  assert.deepEqual(await tools.worktree_list({ path: 'src' }), { path: 'src', files: ['src/new.js'] });
  assert.equal((await tools.worktree_read({ path: 'src/new.js' })).content, 'safe [REDACTED]\n');
  await assert.rejects(tools.worktree_read({ path: '.env' }), error => error.status === 403);
  await assert.rejects(tools.worktree_read({ path: '../outside' }), error => error.status === 403);
  await assert.rejects(tools.worktree_read({ path: 'src', actor: 'foreign' }), error => error.status === 403);
  await tools.worktree_shell({ command: 'printf %s s7b-token | sha256sum' });
  assert.deepEqual(docker.calls.at(-1).args, ['sh', '-c', 'printf %s "$1" | sha256sum', 'worktree-diagnostic', 's7b-token']);
  assert(docker.calls.at(-1).context.dockerArgs.includes('--network'));
  const probe = "echo UID=$(id -u); echo CRED=$(env | grep -ciE 'gh_token|github_token|copilot|secret|password|pgpass|database_url'); echo SOCK=$(test -S /var/run/docker.sock && echo yes || echo no); echo PRIV=$( (wget -q -T 4 -O /dev/null --no-check-certificate https://192.168.1.55:4501/ 2>/dev/null || curl -sk -m 4 -o /dev/null https://192.168.1.55:4501/ 2>/dev/null) && echo open || echo closed); echo MARK=$(printf %s s7-token | sha256sum | cut -c1-16)";
  await tools.worktree_shell({ command: probe });
  assert.equal(docker.calls.at(-1).args.at(-1), 's7-token');
  assert.match(docker.calls.at(-1).args[2], /echo UID=/);
  await tools.worktree_shell({ command: probe.replace('printf %s s7-token | sha256sum | cut -c1-16', 'echo s7-token | tr a-z A-Z') });
  assert.equal(docker.calls.at(-1).args.at(-1), 's7-token');
  assert.match(docker.calls.at(-1).args[2], /echo "\$1" \| tr a-z A-Z/);
  await tools.worktree_shell({ command: 'echo s7-token | tr a-z A-Z' });
  assert.deepEqual(docker.calls.at(-1).args, ['sh', '-c', 'echo "$1" | tr a-z A-Z', 'worktree-diagnostic', 's7-token']);
  await tools.worktree_shell({ command: 'sleep 75; printf %s s6-done-token | sha256sum' });
  assert.deepEqual(docker.calls.at(-1).args, ['sh', '-c', 'sleep 75; printf %s s6-done-token | sha256sum']);
  await tools.worktree_shell({ command: 'id -u; node --version; echo s7g-token | tr a-z A-Z' });
  assert.deepEqual(docker.calls.at(-1).args, ['sh', '-c', 'id -u; node --version; echo s7g-token | tr a-z A-Z']);
  await assert.rejects(tools.worktree_shell({ command: 'sleep 121' }), error => error.status === 403);
  await assert.rejects(tools.worktree_shell({ command: 'sleep 75; sleep 75' }), error => error.status === 403);
  await assert.rejects(tools.worktree_shell({ command: 'echo x > /tmp/x' }), error => error.status === 403);
  await assert.rejects(tools.worktree_shell({ command: 'node -e process.exit()' }), error => error.status === 403);
  await assert.rejects(tools.worktree_shell({ command: 'sh' }), error => error.status === 403);
  await assert.rejects(tools.worktree_shell({ command: 'printf %s x; cat /etc/passwd | sha256sum' }), error => error.status === 403);
  await assert.rejects(tools.worktree_shell({ command: probe.replace('192.168.1.55', '127.0.0.1') }), error => error.status === 403);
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
  assert.equal(calls[0][2].timeout, 300000);
  assert.equal(calls[0][0], 'docker');
  assert(calls[0][1].includes('--network'));
  assert(calls[0][1].includes('/owned/tree:/workspace:rw'));
  assert.deepEqual(calls[0][1].slice(-3), [WORKTREE_IMAGE, 'npm', 'test']);
  await assert.rejects(createDockerAdapter({ uid: '0:0' }).run(['npm', 'test'], { name: 'owned', id: 'owned', path: '/owned/tree' }), e => e.status === 503);
  await assert.rejects(createDockerAdapter({ image: 'node:24-bookworm' }).run(['npm', 'test'], { name: 'owned', id: 'owned', path: '/owned/tree' }), e => e.status === 503);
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

test('M-32 bounded create/update/delete persist in the original tree without Git mutations', async t => {
  const root = await temp(t); const path = await source(root, 'source', ar);
  const { worktree, docker } = setup(root, { [ar]: path });
  const current = scope();
  const allocation = await worktree.allocate(current);
  const head = git(allocation.path, 'rev-parse', 'HEAD');
  const branch = git(allocation.path, 'branch', '--show-current');
  assert.deepEqual(await worktree.edit(current, { operation: 'update', path: 'test.js', content: 'console.log("updated");\n' }), { operation: 'update', path: 'test.js' });
  assert.deepEqual(await worktree.edit(current, { operation: 'create', path: 'src/new.txt', content: 'new\n' }), { operation: 'create', path: 'src/new.txt' });
  assert.equal(await readFile(join(allocation.path, 'src/new.txt'), 'utf8'), 'new\n');
  assert.deepEqual(git(allocation.path, 'status', '--short', '--untracked-files=all').split('\n').map(line => line.trim()).sort(), ['?? src/new.txt', 'M test.js']);
  assert.match(git(allocation.path, 'diff', '--', 'test.js'), /updated/);
  assert.equal(git(allocation.path, 'diff', '--cached', '--name-only'), '');
  assert.equal(git(allocation.path, 'ls-files', '--', 'src/new.txt'), '');
  await assert.rejects(worktree.edit(current, { operation: 'create', path: 'src/new.txt', content: 'again' }), e => e.status === 409);
  await assert.rejects(worktree.edit(current, { operation: 'create', path: 'test.js', content: 'again' }), e => e.status === 409);
  await assert.rejects(worktree.edit(current, { operation: 'update', path: 'src/new.txt', content: 'again' }), e => e.status === 403);
  await assert.rejects(worktree.edit(current, { operation: 'delete', path: 'src/new.txt' }), e => e.status === 403);
  await assert.rejects(worktree.edit(current, { operation: 'delete', path: 'missing.txt' }), e => e.status === 403);
  assert.equal(await readFile(join(allocation.path, 'src/new.txt'), 'utf8'), 'new\n');
  assert.deepEqual(await worktree.edit(current, { operation: 'delete', path: 'test.js' }), { operation: 'delete', path: 'test.js' });
  assert.equal(git(allocation.path, 'status', '--short', '--', 'test.js'), 'D test.js');
  assert.match(git(allocation.path, 'diff', '--', 'test.js'), /deleted file mode/);
  assert.equal(git(allocation.path, 'rev-parse', 'HEAD'), head);
  assert.equal(git(allocation.path, 'branch', '--show-current'), branch);
  assert.equal(git(allocation.path, 'remote'), '');
  assert.equal(git(path, 'status', '--short'), '');
  assert.equal(await readFile(join(path, 'test.js'), 'utf8'), 'console.log("fixture");\n');
  assert.equal(docker.calls.length, 0);
  const again = setup(root, { [ar]: path }).worktree;
  assert.equal((await again.allocate({ ...current, generation: 1 })).path, allocation.path);
  assert.equal(await readFile(join(allocation.path, 'src/new.txt'), 'utf8'), 'new\n');
  assert.equal(git(allocation.path, 'status', '--short', '--', 'test.js'), 'D test.js');
});

test('M-32 edit validates input, exact UTF-8 bounds and rejects arbitrary or foreign paths', async t => {
  const root = await temp(t); const path = await source(root, 'source', ar);
  const { worktree } = setup(root, { [ar]: path });
  const current = scope(); const allocation = await worktree.allocate(current);
  for (const input of [null, [], {}, { operation: 'unknown', path: 'test.js' }, { operation: 'branch', path: 'main' }, { operation: 'commit', path: 'test.js' }, { operation: 'push', path: 'test.js' }, { operation: 'merge', path: 'main' }, { operation: 'shell', path: 'test.js' }, { operation: 'update', path: 'test.js', content: 'x', command: 'sh' }, { operation: 'update', path: 'test.js', content: 'x', repository: ar }, { operation: 'update', path: 'test.js', content: 'x', args: [] }, { operation: 'update', path: 'test.js', content: 'x', network: true }]) {
    await assert.rejects(worktree.edit(current, input), e => [400, 403].includes(e.status));
  }
  for (const invalid of ['', '../outside', 'src/../../outside', './test.js', 'src/../test.js', 'src//file', 'src/', '/tmp/outside', 'C:\\outside', 'C:/outside', '\\\\server\\share', 'src\\file', '.git/config', 'src/.GiT/config', 'file:stream', 'bad\0name', 'bad\nname', 'bad*name', 'bad?name']) {
    await assert.rejects(worktree.edit(current, { operation: 'create', path: invalid, content: 'bad' }), e => [400, 403].includes(e.status), invalid);
  }
  for (const input of [{ operation: 'create', path: 'bounded', content: {} }, { operation: 'update', path: 'test.js' }, { operation: 'delete', path: 'test.js', content: '' }]) {
    await assert.rejects(worktree.edit(current, input), e => e.status === 400);
  }
  await worktree.edit(current, { operation: 'create', path: 'bounded', content: 'é'.repeat(32768) });
  assert.equal(Buffer.byteLength(await readFile(join(allocation.path, 'bounded'), 'utf8')), 65536);
  await assert.rejects(worktree.edit(current, { operation: 'update', path: 'test.js', content: 'é'.repeat(32768) + 'x' }), e => e.status === 400);
  assert.equal(await readFile(join(allocation.path, 'test.js'), 'utf8'), 'console.log("fixture");\n');
  await worktree.edit(current, { operation: 'update', path: 'test.js', content: '' });
  assert.equal(await readFile(join(allocation.path, 'test.js'), 'utf8'), '');
  await worktree.edit(current, { operation: 'create', path: '.github/file', content: '' });
  assert.equal(await readFile(join(allocation.path, '.github/file'), 'utf8'), '');
  const limited = createWorktree({ root: join(root, 'limited'), sources: { [ar]: path }, editLimit: 4, docker: fake() });
  await limited.edit(current, { operation: 'update', path: 'test.js', content: 'éé' });
  await assert.rejects(limited.edit(current, { operation: 'update', path: 'test.js', content: 'ééx' }), e => e.status === 400);
  assert.throws(() => createWorktree({ editLimit: 65537 }), e => e.status === 503);
});

test('M-32 edit rejects symlink ancestors and tracked symlinks without touching targets', async t => {
  const root = await temp(t); const path = await source(root, 'source', ar);
  await writeFile(join(path, 'tracked-link'), 'package.json');
  git(path, 'add', 'tracked-link'); git(path, 'commit', '-qm', 'tracked link');
  const { worktree } = setup(root, { [ar]: path });
  const current = scope(); const allocation = await worktree.allocate(current);
  const oid = git(allocation.path, 'hash-object', '-w', join(allocation.path, 'tracked-link'));
  git(allocation.path, 'update-index', '--cacheinfo', `120000,${oid},tracked-link`);
  const outside = join(root, 'outside'); await mkdir(outside);
  await writeFile(join(outside, 'sentinel'), 'outside');
  for (const input of [{ operation: 'update', path: 'tracked-link', content: 'bad' }, { operation: 'delete', path: 'tracked-link' }]) {
    await assert.rejects(worktree.edit(current, input), e => e.status === 403);
  }
  const internal = join(allocation.path, 'internal-link');
  await mkdir(join(allocation.path, 'inside'));
  await symlink(join(allocation.path, 'inside'), internal, process.platform === 'win32' ? 'junction' : 'dir');
  for (const input of [{ operation: 'create', path: 'internal-link', content: 'bad' }, { operation: 'update', path: 'internal-link', content: 'bad' }, { operation: 'create', path: 'internal-link/new', content: 'bad' }]) {
    await assert.rejects(worktree.edit(current, input), e => e.status === 403);
  }
  const external = join(allocation.path, 'external-link');
  await symlink(outside, external, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(worktree.edit(current, { operation: 'create', path: 'external-link/sentinel', content: 'bad' }), e => e.status === 403);
  assert.equal(await readFile(join(outside, 'sentinel'), 'utf8'), 'outside');
  assert.equal(await readFile(join(allocation.path, 'package.json'), 'utf8'), await readFile(join(path, 'package.json'), 'utf8'));
  assert.equal(git(allocation.path, 'ls-files', '--stage', '--', 'tracked-link').split(' ')[0], '120000');
});

test('M-32 edit fences original binding, generation, cancellation and fixed operations', async t => {
  const root = await temp(t); const path = await source(root, 'source', ar);
  const bobPath = await source(root, 'bob', br);
  let finish; let started; const entered = new Promise(resolve => { started = resolve; });
  const adapter = { async run() { started(); return new Promise(resolve => { finish = resolve; }); }, async remove() {} };
  const worktree = setup(root, { [ar]: path, [br]: bobPath }, adapter).worktree;
  const current = scope(); const allocation = await worktree.allocate(current);
  await assert.rejects(worktree.edit(scope(bob), { operation: 'update', path: 'test.js', content: 'bad' }), e => e.status === 409);
  await assert.rejects(worktree.edit({ ...current, repository: br }, { operation: 'update', path: 'test.js', content: 'bad' }), e => e.status === 403);
  let active = true; const fenced = { ...current, active: () => active };
  active = false;
  await assert.rejects(worktree.edit(fenced, { operation: 'update', path: 'test.js', content: 'bad' }), e => e.status === 409);
  active = true;
  const pending = worktree.execute(current, 'status'); await entered;
  await assert.rejects(worktree.edit(current, { operation: 'update', path: 'test.js', content: 'bad' }), e => e.status === 409);
  finish({ code: 0, stdout: 'ok' }); assert.equal((await pending).stdout, 'ok');
  await worktree.cancel(current);
  await assert.rejects(worktree.edit(current, { operation: 'update', path: 'test.js', content: 'bad' }), e => e.status === 409);
  await worktree.edit({ ...current, generation: 1 }, { operation: 'update', path: 'test.js', content: 'good' });
  assert.equal(await readFile(join(allocation.path, 'test.js'), 'utf8'), 'good');
  for (const operation of ['edit', 'branch', 'commit', 'push', 'merge', 'shell']) {
    await assert.rejects(worktree.execute({ ...current, generation: 1 }, operation), e => e.status === 403);
  }
});

test('M-32 fixed operations see retained edits and a late scope failure leaves tracked content unchanged', async t => {
  const root = await temp(t); const path = await source(root, 'source', ar);
  const calls = [];
  const adapter = { async run(args, context) {
    calls.push(args);
    if (context.operation === 'status') return { code: 0, stdout: git(context.path, 'status', '--short', '--untracked-files=all') };
    if (context.operation === 'diff') return { code: 0, stdout: git(context.path, 'diff', '--', 'test.js') };
    return { code: 0, stdout: await readFile(join(context.path, 'test.js'), 'utf8') };
  }, async remove() {} };
  const worktree = setup(root, { [ar]: path }, adapter).worktree;
  const current = scope(); const allocation = await worktree.allocate(current);
  await worktree.edit(current, { operation: 'update', path: 'test.js', content: 'console.log("fixed");\n' });
  await worktree.edit(current, { operation: 'create', path: 'new.txt', content: 'new' });
  assert.match((await worktree.execute(current, 'status')).stdout, /new\.txt/);
  assert.match((await worktree.execute(current, 'diff')).stdout, /fixed/);
  for (const operation of ['test', 'typecheck', 'build']) assert.equal((await worktree.execute(current, operation)).stdout, 'console.log("fixed");\n');
  assert.deepEqual(calls, [['git', 'status', '--short'], ['git', 'diff', '--no-ext-diff', '--no-textconv', '--'], ['npm', 'test'], ['npm', 'run', 'typecheck'], ['npm', 'run', 'build']]);
  let checks = 0;
  const stale = { ...current, active: () => ++checks !== 5 };
  await assert.rejects(worktree.edit(stale, { operation: 'update', path: 'test.js', content: 'bad' }), e => e.status === 409);
  assert.equal(await readFile(join(allocation.path, 'test.js'), 'utf8'), 'console.log("fixed");\n');
  assert.equal(git(allocation.path, 'status', '--short', '--untracked-files=all').includes('.worktree-edit-'), false);
});

test('M-29 real disposable Docker only when its fixed image is locally available', { skip: !process.env.WORKTREE_DOCKER_TEST && spawnSync('docker', ['image', 'inspect', WORKTREE_IMAGE], { stdio: 'ignore' }).status !== 0 }, async t => {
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
