import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  GenerationStaleError, parseGithubRepoId, parseGithubUserId, parseSessionId, RedactedEditConflictError,
  SandboxPolicyError,
} from '../../../src/shared/index.js';
import { WorkspaceBroker, type WorkspaceFence, type WorkspaceRequest } from '../../../src/sandbox/broker.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const original = 'one\ntwo\n';
const secret = `ghp_${'X'.repeat(36)}`;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const edit = {
  path: 'src/file', startLine: 2, endLine: 2, expectedContentHash: hash(original), replacementText: 'new',
};

function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { resolve, promise };
}

function fixture(linkedManifest = false) {
  const root = mkdtempSync(join(tmpdir(), 'archon-trees-'));
  roots.push(root);
  const seed = join(root, 'seed');
  const bare = join(root, '42.git');
  const marker = join(root, 'unexpected');
  mkdirSync(seed);
  const git = (cwd: string, ...args: string[]) => execFileSync('/usr/bin/git', args, {
    cwd, encoding: 'utf8', env: { PATH: '/usr/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();
  git(seed, 'init', '-q', '--template=', '-b', 'main');
  mkdirSync(join(seed, 'src'));
  writeFileSync(join(seed, edit.path), original);
  writeFileSync(join(seed, 'secret'), secret);
  if (linkedManifest) {
    writeFileSync(join(seed, 'manifest-data'), original);
    symlinkSync('manifest-data', join(seed, 'package.json'));
  } else {
    writeFileSync(join(seed, 'package.json'), '{}');
  }
  writeFileSync(join(seed, '.gitignore'), '.npmrc\nignored/\n');
  writeFileSync(join(seed, 'package-lock.json'), '{}');
  writeFileSync(join(seed, '.gitattributes'), 'src/file filter=fixture\n');
  git(seed, 'add', '.');
  git(seed, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'seed');
  const expectedHead = git(seed, 'rev-parse', 'HEAD');
  git(root, 'clone', '-q', '--bare', '--no-hardlinks', '--template=', seed, bare);
  writeFileSync(join(bare, 'config'), '[core]\n\tbare = true\n');
  mkdirSync(join(bare, 'hooks'), { recursive: true });
  writeFileSync(join(bare, 'hooks/post-checkout'), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o700 });
  writeFileSync(join(root, '.gitconfig'), `[filter "fixture"]\n smudge = touch ${marker}\n`);
  const request = (): WorkspaceRequest => ({
    githubRepoId: parseGithubRepoId(42), expectedHead,
    lease: {
      sessionId: parseSessionId(randomUUID()), generation: 1, instanceEpoch: 1,
      holderUserId: parseGithubUserId(10), acquiredAt: '2026-12-18T00:00:00Z',
    },
  });
  const a = request();
  const b = request();
  const tree = (req: WorkspaceRequest) => join(root, req.lease.sessionId);
  const revoked = new Set<string>();
  const fence: WorkspaceFence = async (req, _operation, dispatch) => {
    if (revoked.has(req.lease.sessionId) || req.lease.holderUserId !== 10 || req.lease.generation !== 1) {
      throw new GenerationStaleError('Stale request.');
    }
    return dispatch();
  };
  const broker = new WorkspaceBroker(root, fence);
  return { root, git, bare, marker, a, b, tree, broker, turns: broker.turns, revoked, fence };
}

it('creates distinct linked trees under one common repo, inspects, and patches exact bytes once', async () => {
  const { git, bare, marker, a, b, tree, root, fence } = fixture();
  let administering = false;
  const { turns } = new WorkspaceBroker(root, async (req, operation, dispatch) => {
    if (operation !== 'create') return fence(req, operation, dispatch);
    expect(administering).toBe(false);
    administering = true;
    try {
      return await fence(req, operation, dispatch);
    } finally {
      administering = false;
    }
  });
  const [first, second] = await Promise.all([turns.create(a), turns.create(b)]);
  expect(first.branch).not.toBe(second.branch);
  for (const req of [a, b]) {
    expect(git(tree(req), 'rev-parse', '--git-common-dir')).toBe(bare);
    expect(await turns.inspect(req)).toEqual({
      head: req.expectedHead, branch: git(tree(req), 'symbolic-ref', 'HEAD'), dirty: false,
    });
  }
  expect(existsSync(marker)).toBe(false);
  expect(await turns.read(a, edit.path)).toEqual({ text: original, hash: hash(original) });
  const race = await Promise.allSettled([turns.patch(a, edit), turns.patch(a, edit)]);
  expect(race.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(race).toContainEqual({ status: 'fulfilled', value: { hash: hash('one\nnew\n') } });
  await expect(turns.patch(a, edit)).rejects.toThrow(/hash/i);
  expect(readFileSync(join(tree(a), edit.path), 'utf8')).toBe('one\nnew\n');
  expect((await turns.inspect(a)).dirty).toBe(true);
  expect((await turns.read(b, edit.path)).text).toBe(original);
  expect((await turns.inspect(b)).dirty).toBe(false);
});

it('refuses missing ownership, stale actor, wrong repository, moved head and swapped git pointer', async () => {
  const { turns, a, b, tree, git } = fixture();
  const stale = { ...a, expectedHead: '0'.repeat(40) };
  await expect(turns.create(stale)).rejects.toThrow(SandboxPolicyError);
  expect(existsSync(tree(a))).toBe(false);
  await turns.create(a);
  await expect(turns.inspect(b)).rejects.toThrow(SandboxPolicyError);
  await expect(turns.create(a)).rejects.toThrow(SandboxPolicyError);
  await expect(turns.read({ ...a, githubRepoId: parseGithubRepoId(43) }, edit.path)).rejects.toThrow(SandboxPolicyError);
  await expect(turns.patch({ ...a, lease: { ...a.lease, holderUserId: parseGithubUserId(11) } }, edit))
    .rejects.toThrow(GenerationStaleError);
  await expect(turns.patch(stale, edit)).rejects.toThrow(SandboxPolicyError);
  await turns.create(b);
  git(tree(a), '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'move');
  await expect(turns.patch(a, edit)).rejects.toThrow(SandboxPolicyError);
  writeFileSync(join(tree(b), '.git'), readFileSync(join(tree(a), '.git')));
  await expect(turns.patch(b, edit)).rejects.toThrow(SandboxPolicyError);
  for (const req of [a, b]) expect(readFileSync(join(tree(req), edit.path), 'utf8')).toBe(original);
});

it('refuses local config helpers or substituted remotes before checkout and after binding', async () => {
  const { turns, a, b, bare, tree, marker } = fixture();
  await turns.create(a);
  for (const config of [
    `[filter "fixture"]\n smudge = touch ${marker}\n`, `[credential]\n helper = !touch ${marker}\n`,
    `[remote "origin"]\n url = file:///unexpected\n`,
  ]) {
    writeFileSync(join(bare, 'config'), `[core]\n\tbare = true\n${config}`);
    await expect(turns.create(b)).rejects.toThrow(SandboxPolicyError);
    await expect(turns.patch(a, edit)).rejects.toThrow(SandboxPolicyError);
    expect(existsSync(tree(b))).toBe(false);
    expect(existsSync(marker)).toBe(false);
    expect(readFileSync(join(tree(a), edit.path), 'utf8')).toBe(original);
  }
});

it('rejects a seeded linked manifest before its target can be edited or held', async () => {
  const { turns, broker, a, tree } = fixture(true);
  await expect(turns.create(a)).rejects.toThrow(/reconciliation required/i);
  await expect(turns.patch(a, { ...edit, path: 'manifest-data' })).rejects.toThrow(SandboxPolicyError);
  await expect(broker.withStableTree(a, async () => true)).rejects.toThrow(SandboxPolicyError);
  expect(readFileSync(join(tree(a), 'manifest-data'), 'utf8')).toBe(original);
});

it('requires reconciliation after failed worktree add without adopting or deleting resources', async () => {
  const { turns, a, tree, git, bare } = fixture();
  const branch = `archon/${a.lease.sessionId}`;
  git(bare, 'branch', branch);
  await expect(turns.create(a)).rejects.toMatchObject({
    code: 'SANDBOX_POLICY_VIOLATION', message: 'Workspace creation incomplete; reconciliation required.',
  });
  expect(git(bare, 'rev-parse', branch)).toBe(a.expectedHead);
  const marker = join(tree(a), 'preserve');
  writeFileSync(marker, original);
  await expect(turns.create(a)).rejects.toThrow(/reconciliation required/i);
  await expect(turns.inspect(a)).rejects.toThrow(SandboxPolicyError);
  expect(readFileSync(marker, 'utf8')).toBe(original);
});

it.each(['.npmrc', 'ignored/nested/package.json', 'ignored/package-lock.json', 'new/package.json'])(
  'blocks newly present dependency input %s regardless of ignore rules', async name => {
    const { turns, broker, a, tree } = fixture();
    await turns.create(a);
    const file = join(tree(a), name);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, '{}');
    await expect(turns.inspect(a)).rejects.toThrow(/dependency/i);
    await expect(turns.patch(a, edit)).rejects.toThrow(/dependency/i);
    await expect(broker.withStableTree(a, async () => true)).rejects.toThrow(/dependency/i);
    expect(readFileSync(join(tree(a), edit.path), 'utf8')).toBe(original);
  },
);

it('rejects a staged dependency change even if the original bytes are restored on disk', async () => {
  const { turns, a, tree, git } = fixture();
  await turns.create(a);
  const file = join(tree(a), 'package.json');
  writeFileSync(file, '{"changed": true}');
  git(tree(a), 'add', 'package.json');
  writeFileSync(file, '{}');
  await expect(turns.inspect(a)).rejects.toThrow(/dependency/i);
});

it('allows inspection and recovery edits when status exceeds 64 KiB', async () => {
  const { turns, a, tree, git } = fixture();
  await turns.create(a);
  for (let i = 0; i < 330; i++) writeFileSync(join(tree(a), `${i}-${'a'.repeat(200)}`), '');
  expect(git(tree(a), 'status', '--porcelain=v1').length).toBeGreaterThan(65536);
  expect((await turns.inspect(a)).dirty).toBe(true);
  await turns.patch(a, edit);
  expect((await turns.read(a, edit.path)).text).toBe('one\nnew\n');
});

it('preserves CRLF for replaced lines and newly inserted line breaks', async () => {
  const { turns, a, tree } = fixture();
  await turns.create(a);
  const text = 'one\r\ntwo\r\n';
  writeFileSync(join(tree(a), edit.path), text);
  await turns.patch(a, { ...edit, expectedContentHash: hash(text), replacementText: 'new\nline' });
  expect(readFileSync(join(tree(a), edit.path), 'utf8')).toBe('one\r\nnew\r\nline\r\n');
});

it('rejects drift of tracked dependency inputs before dispatching an edit or runner', async () => {
  const { turns, broker, a, tree } = fixture();
  await turns.create(a);
  let runs = 0;
  for (const name of ['package.json', 'package-lock.json']) {
    const file = join(tree(a), name);
    writeFileSync(file, '{"changed": true}');
    await expect(turns.patch(a, edit)).rejects.toThrow(/dependency/i);
    await expect(broker.withStableTree(a, async () => ++runs)).rejects.toThrow(/dependency/i);
    expect(runs).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe('{"changed": true}');
    expect(readFileSync(join(tree(a), edit.path), 'utf8')).toBe(original);
    writeFileSync(file, '{}');
  }
});

it('bounds regular-file access and denies link, metadata, dependency and credential edits', async () => {
  const { root, turns, a, tree } = fixture();
  await turns.create(a);
  const path = (name: string) => join(tree(a), name);
  writeFileSync(join(root, 'outside'), original);
  symlinkSync(root, path('parent'));
  symlinkSync(join(root, 'outside'), path('link'));
  linkSync(join(root, 'outside'), path('hard'));
  execFileSync('/usr/bin/mkfifo', [path('fifo')]);
  mkdirSync(path('node_modules'));
  writeFileSync(path('node_modules/file'), original);
  mkdirSync(path('src/.git'));
  writeFileSync(path('src/.git/config'), original);
  writeFileSync(path('large'), Buffer.alloc(65537, 65));
  for (const name of [
    '../outside', '/etc/passwd', 'src/../secret', 'parent/outside', 'hard', 'link', 'fifo',
    'src', 'large', '.git', 'src/.git/config', 'node_modules/file',
  ]) {
    await expect(turns.read(a, name)).rejects.toThrow(SandboxPolicyError);
    await expect(turns.patch(a, { ...edit, path: name })).rejects.toThrow(SandboxPolicyError);
  }
  for (const name of ['package.json', 'package-lock.json']) {
    await expect(turns.patch(a, { ...edit, path: name, endLine: 1, startLine: 1, expectedContentHash: hash('{}') }))
      .rejects.toThrow(SandboxPolicyError);
    expect(readFileSync(path(name), 'utf8')).toBe('{}');
  }
  expect(await turns.read(a, 'secret')).toEqual({ text: '[REDACTED]', hash: null });
  for (const replacementText of [secret, 'x'.repeat(65536)]) {
    await expect(turns.patch(a, { ...edit, replacementText })).rejects.toThrow();
  }
  expect(readFileSync(join(root, 'outside'), 'utf8')).toBe(original);
  expect(readFileSync(path(edit.path), 'utf8')).toBe(original);
});

it('rejects sensitive originals identically for matching and stale hashes without modifying them', async () => {
  const { turns, a, tree } = fixture();
  await turns.create(a);
  for (const expectedContentHash of [hash(secret), hash(original)]) {
    const patch = turns.patch(a, { ...edit, path: 'secret', startLine: 1, endLine: 1, expectedContentHash });
    await expect(patch).rejects.toBeInstanceOf(RedactedEditConflictError);
    await expect(patch).rejects.toMatchObject({
      code: 'REDACTED_EDIT_CONFLICT', message: 'Cannot safely apply a sensitive edit.',
    });
    expect(readFileSync(join(tree(a), 'secret'), 'utf8')).toBe(secret);
  }
});

it('holds one tree through inspection and rechecks queued authority without blocking a sibling', async () => {
  const { turns, broker, a, b, tree, revoked } = fixture();
  await Promise.all([turns.create(a), turns.create(b)]);
  const entered = barrier();
  const release = barrier();
  const held = broker.withStableTree(a, async (path, observation) => {
    entered.resolve();
    await release.promise;
    expect(path).toBe(tree(a));
    expect(observation.head).toBe(a.expectedHead);
    expect(readFileSync(join(path, edit.path), 'utf8')).toBe(original);
  });
  await Promise.race([entered.promise, held]);
  const waiting = turns.patch(a, edit);
  try {
    await turns.patch(b, edit);
    revoked.add(a.lease.sessionId);
  } finally {
    release.resolve();
  }
  await held;
  await expect(waiting).rejects.toThrow(GenerationStaleError);
  expect(readFileSync(join(tree(a), edit.path), 'utf8')).toBe(original);
  expect(readFileSync(join(tree(b), edit.path), 'utf8')).toBe('one\nnew\n');
});
