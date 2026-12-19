import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { parseGithubRepoId, SandboxPolicyError } from '../shared/index.js';

export interface InputTarget {
  readonly repoId: number;
  readonly image: string;
  readonly node: string;
  readonly npm: string;
  readonly platform: string;
  readonly policy: string;
}

export function requireInput(condition: unknown): asserts condition {
  if (!condition) throw new SandboxPolicyError('Dependencies unavailable; operator verification required.');
}

export function sha256(data: Buffer) {
  return createHash('sha256').update(data).digest('hex');
}

export async function readInput(path: string, limit = 8 * 1024 * 1024) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    requireInput(stat.isFile() && stat.nlink === 1 && stat.size <= limit);
    return await file.readFile();
  } finally {
    await file.close();
  }
}

export function record(value: unknown): Record<string, unknown> {
  requireInput(value !== null && typeof value === 'object' && !Array.isArray(value));
  return Object.fromEntries(Object.entries(value));
}

export function parseObject(bytes: Buffer) {
  return record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
}

function text(value: unknown, pattern: RegExp) {
  requireInput(typeof value === 'string' && value.length <= 512 && pattern.test(value));
  return value;
}

export async function approvalFor(root: string) {
  requireInput(process.platform === 'linux' && await realpath(root) === root);
  const dir = await lstat(root);
  requireInput(dir.isDirectory() && dir.uid === process.getuid?.() && (dir.mode & 0o777) === 0o700);
  const path = join(root, 'approval.json');
  const stat = await lstat(path);
  requireInput(stat.uid === dir.uid && (stat.mode & 0o177) === 0);
  const raw = await readInput(path, 8192);
  const data = parseObject(raw);
  const target: InputTarget = {
    repoId: parseGithubRepoId(data.repoId),
    image: text(data.image, /^[a-z0-9][a-z0-9./_:-]*@sha256:[0-9a-f]{64}$/),
    node: text(data.node, /^24\.\d+\.\d+$/),
    npm: text(data.npm, /^\d+\.\d+\.\d+$/),
    platform: text(data.platform, /^linux-[a-z0-9]+$/),
    policy: text(data.policy, /^npm-ci-v1$/),
  };
  const registry = text(data.registry, /^(?:https:\/\/[a-z0-9.-]+(?::\d+)?|http:\/\/127\.0\.0\.1:\d+)$/);
  requireInput(new URL(registry).origin === registry);
  text(data.revision, /^[0-9a-f]{40}$/);
  const manifestHash = text(data.manifestHash, /^[0-9a-f]{64}$/);
  const lockHash = text(data.lockHash, /^[0-9a-f]{64}$/);
  requireInput(Object.keys(data).length === Object.keys(target).length + 4);
  // Include the entire independent operator grant, including its revision and policy.
  const key = sha256(raw);
  return {
    key, target, registry, manifestHash, lockHash,
    tree: join(root, `${key}.tree`), seal: join(root, `${key}.sha256`),
  };
}

export type Approval = Awaited<ReturnType<typeof approvalFor>>;

export async function approvedBytes(dir: string, approval: Approval) {
  requireInput(await realpath(dir) === dir);
  const manifest = await readInput(join(dir, 'package.json'));
  const lock = await readInput(join(dir, 'package-lock.json'));
  requireInput(sha256(manifest) === approval.manifestHash && sha256(lock) === approval.lockHash);
  return { manifest, lock };
}
