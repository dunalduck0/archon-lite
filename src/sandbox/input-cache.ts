import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { chmod, lstat, readdir, readlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { SandboxPolicyError } from '../shared/index.js';
import {
  approvalFor, approvedBytes, readInput, requireInput, sha256, type Approval, type InputTarget,
} from './inputs.js';

// Never follow a link, including during sealing. Its canonical relative spelling
// must point directly to a regular file observed in this very walk.
export async function treeDigest(root: string, seal = false) {
  // A receipt issued before graph and archive enforcement cannot attest to it.
  const hash = createHash('sha256').update('sealed-inputs:graph-and-archive-v1\0');
  const files = new Set<string>();
  const targets: string[] = [];
  async function visit(path: string): Promise<void> {
    const name = relative(root, path);
    const stat = await lstat(path);
    if (stat.isSymbolicLink()) {
      const link = await readlink(path);
      const target = resolve(dirname(path), link);
      requireInput(!isAbsolute(link) && relative(dirname(path), target) === link);
      targets.push(target);
      hash.update(JSON.stringify([name, 'link', link]));
      return;
    }
    requireInput(stat.isDirectory() || (stat.isFile() && stat.nlink === 1));
    const mode = stat.isDirectory() || (stat.mode & 0o111) !== 0 ? 0o555 : 0o444;
    if (stat.isDirectory()) {
      hash.update(JSON.stringify([name, 'directory', mode]));
      for (const child of (await readdir(path)).sort()) {
        requireInput(!child.includes('\uFFFD'));
        await visit(join(path, child));
      }
    } else {
      files.add(path);
      hash.update(JSON.stringify([name, 'file', mode, sha256(await readInput(path, 128 * 1024 * 1024))]));
    }
    if (seal) await chmod(path, mode);
    else requireInput((stat.mode & 0o7777) === mode);
  }
  requireInput((await lstat(root)).isDirectory());
  await visit(root);
  requireInput(files.size > 0 && targets.every(target => files.has(target)));
  return hash.digest('hex');
}

export async function verifiedTree(approval: Approval) {
  const { key, tree, seal } = approval;
  const stat = await lstat(seal);
  requireInput(stat.uid === process.getuid?.() && (stat.mode & 0o7777) === 0o400);
  const expected = await readInput(seal, 130);
  const digest = await treeDigest(tree);
  requireInput(expected.equals(Buffer.from(`${key} ${digest}\n`)));
  return { key, tree, digest };
}

// Broker internal. The caller holds the owned worktree stable through check
// teardown. No preparation import, install callback, or writable cache handle.
export async function lookupInputs(root: string, workspace: string, target: InputTarget) {
  try {
    const approval = await approvalFor(root);
    requireInput(root !== workspace && !root.startsWith(`${workspace}/`) && !workspace.startsWith(`${root}/`));
    const pin = approval.target;
    requireInput(target.repoId === pin.repoId && target.image === pin.image &&
      target.node === pin.node && target.npm === pin.npm &&
      target.platform === pin.platform && target.policy === pin.policy);
    await approvedBytes(workspace, approval);
    for (const name of ['node_modules', '.npmrc', 'npm-shrinkwrap.json']) {
      requireInput(!lstatSync(join(workspace, name), { throwIfNoEntry: false }));
    }
    const hit = await verifiedTree(approval);
    requireInput((await approvalFor(root)).key === hit.key);
    return hit;
  } catch {
    throw new SandboxPolicyError('Dependencies unavailable; operator verification required.');
  }
}
