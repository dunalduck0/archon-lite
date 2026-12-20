import assert from 'node:assert/strict';
import test from 'node:test';
import { matchWorktreeMounts } from './c4-node-validation-worker.ts';
import { reviewedPackage, reviewedTree } from './c4-worktree-validation-source.ts';

test('only the reviewed dependency-free test package and regular tracked paths pass', () => {
  const packageText = '{"name":"archon-lite-arena","version":"0.0.0","private":true,"scripts":{"test":"node --test"}}';
  assert.equal(reviewedPackage(packageText), true);
  assert.equal(reviewedPackage(packageText.replace('"test"', '"pretest":"echo no","test"')), false);
  const paths = ['.github/workflows/ci.yml', '.github/workflows/review.yml', 'README.md', 'package.json', 'sanity.test.js'];
  const tree = paths.map(path => `100644 blob ${'a'.repeat(40)}\t${path}\0`).join('');
  assert.equal(reviewedTree(tree), true);
  assert.equal(reviewedTree(tree.replace('100644', '120000')), false);
  assert.equal(reviewedTree(tree.replace('README.md', '.gitattributes')), false);
});

test('worktree mount policy refuses a mismatched source, unmasked Git or writable mounts', () => {
  const tree = { source: '/owned/a/source', mask: '/owned/a/mask', label: 'a' as const, async verify() {} };
  const bindings = [[tree.source, '/worktree'], [tree.mask, '/worktree/.git']];
  const host = bindings.map(([Source, Target]) => ({
    Type: 'bind', Source, Target, ReadOnly: true, BindOptions: { Propagation: 'rprivate', NonRecursive: true },
  }));
  const effective = bindings.map(([Source, Destination]) => ({
    Type: 'bind', Source, Destination, RW: false, Propagation: 'rprivate',
  }));
  assert.equal(matchWorktreeMounts(host, effective, tree), true);
  assert.equal(matchWorktreeMounts(host, effective.slice(0, 1), tree), false);
  assert.equal(matchWorktreeMounts(host, [{ ...effective[0], Source: '/owned/b/source' }, effective[1]], tree), false);
  assert.equal(matchWorktreeMounts(host, [{ ...effective[0], RW: true }, effective[1]], tree), false);
  assert.equal(matchWorktreeMounts(host, [...effective, effective[0]], tree), false);
});
