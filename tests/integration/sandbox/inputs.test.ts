import { once } from 'node:events';
import {
  appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  readlinkSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { lookupInputs, treeDigest } from '../../../src/sandbox/input-cache.js';
import { SandboxPolicyError } from '../../../src/shared/index.js';
import { fixture } from './inputs.fixture.js';

const refusal = (stage: string) => ({ code: 1, output: `Operator preparation refused (${stage}).\n` });
const refused = refusal('inputs');
const verified = { code: 0, output: 'Sealed inputs verified.\n' };

it('Inputs C-04 A-06: only the operator recipe can publish, once, from the approved registry', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.cleanup);
  expect(await f.prepare('--agent')).toEqual(refused);
  expect(f.requests).toEqual([]);
  expect(readdirSync(f.root)).toEqual(['approval.json', 'inputs']);
  expect(await f.prepare()).toEqual(verified);
  expect(await f.prepare()).toEqual(verified);
  expect(f.requests).toEqual(['GET /example/-/example-1.0.0.tgz anonymous']);
  expect(existsSync(f.marker)).toBe(false);
  expect(readdirSync(f.root)).toHaveLength(4);
  expect(readdirSync(f.root)).toEqual(expect.arrayContaining([
    expect.stringMatching(/^[a-f0-9]{64}\.sha256$/),
    expect.stringMatching(/^[a-f0-9]{64}\.tree$/),
    'approval.json', 'inputs',
  ]));
});

it('Inputs: rejects even re-hashed unsafe sources and toolchain drift before fetching', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.cleanup);
  const settings = join(f.inputs, '.npmrc');
  writeFileSync(settings, '_authToken=repository-canary');
  expect(await f.prepare()).toEqual(refused);
  rmSync(settings);
  for (const changes of [
    { node: '24.0.999' }, { npm: '11.0.999' }, { platform: 'linux-foreign' },
    { image: 'node:24' }, { policy: 'unknown' }, { registry: 'https://u:canary@example.invalid' },
    { token: 'operator-canary' }, { lockHash: 'c'.repeat(64) }, { manifestHash: 'd'.repeat(64) },
  ]) {
    f.approve(undefined, undefined, changes);
    expect(await f.prepare()).toEqual(refused);
  }
  for (const changes of [
    { resolved: 'file:../local' }, { resolved: 'git+ssh://example.invalid/repo' },
    { resolved: f.entry.resolved + '?token=canary' }, { resolved: 'https://example.invalid/example.tgz' },
    { version: 'latest' }, { link: true }, { integrity: 'sha512-short' },
    { hasInstallScript: true }, { dependencies: { other: 'file:../local' } },
  ]) {
    f.approve(undefined, { ...f.lock, packages: {
      '': f.manifest, 'node_modules/example': { ...f.entry, ...changes },
    } });
    expect(await f.prepare()).toEqual(refused);
  }
  for (const change of [
    { config: { token: 'repository-canary' } }, { scripts: { prepare: `touch ${f.marker}` } },
    { dependencies: { example: 'file:../example' } }, { dependencies: { example: '*' } },
  ]) {
    f.approve({ ...f.manifest, ...change });
    expect(await f.prepare()).toEqual(refused);
  }
  f.approve();
  const path = join(f.inputs, 'package.json');
  rmSync(path);
  symlinkSync(join(f.workspace, 'package.json'), path);
  expect(await f.prepare()).toEqual(refused);
  expect(f.requests).toEqual([]);
  expect(existsSync(f.marker)).toBe(false);
  expect(readdirSync(f.root)).toEqual(['approval.json', 'inputs']);
});

it('Inputs: checks the installed package even when the lock hides lifecycle dependence', async ({ onTestFinished }) => {
  const f = await fixture('lifecycle');
  onTestFinished(f.cleanup);
  expect(await f.prepare()).toEqual(refusal('installed packages'));
  expect(f.requests).toHaveLength(1);
  expect(existsSync(f.marker)).toBe(false);
  expect(readdirSync(f.root)).toEqual(['approval.json', 'inputs']);
});

it('Inputs: never publishes when a declared executable is missing', async ({ onTestFinished }) => {
  const f = await fixture('missing-bin');
  onTestFinished(f.cleanup);
  expect(await f.prepare()).toEqual(refusal('installed packages'));
  expect(f.requests).toHaveLength(1);
  expect(readdirSync(f.root)).toEqual(['approval.json', 'inputs']);
});

it('Inputs: interruption while npm is fetching cannot publish or poison a retry', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.cleanup);
  f.server.removeAllListeners('request');
  const request = once(f.server, 'request');
  const job = f.start();
  await Promise.race([request, job.result.then(() => { throw new Error('Preparation exited before fetch'); })]);
  job.child.kill('SIGTERM');
  expect(await job.result).toEqual(refusal('interrupted'));
  expect(readdirSync(f.root)).toEqual(['approval.json', 'inputs']);
  f.server.on('request', f.serve);
  expect(await f.prepare()).toEqual(verified);
});

it('Inputs: approval replaced during npm ci cannot authorize publication', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.cleanup);
  f.server.prependOnceListener('request', () => {
    f.approve(undefined, undefined, { revision: 'd'.repeat(40) });
  });
  expect(await f.prepare()).toEqual(refusal('publication'));
  expect(f.requests).toHaveLength(1);
  expect(readdirSync(f.root)).toEqual(['approval.json', 'inputs']);
});

it('Inputs: refuses redirects and actual tarball integrity failures without a publication', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.cleanup);
  f.server.removeAllListeners('request');
  f.server.on('request', (req, res) => {
    f.requests.push(req.url ?? '');
    res.writeHead(302, { location: '/other' }).end();
  });
  expect(await f.prepare()).toEqual(refusal('npm ci E403'));
  expect(f.requests).toEqual(['/example/-/example-1.0.0.tgz']);
  f.server.removeAllListeners('request');
  f.server.on('request', f.serve);
  f.approve(undefined, { ...f.lock, packages: {
    '': f.manifest, 'node_modules/example': { ...f.entry, integrity: `sha512-${'A'.repeat(86)}==` },
  } });
  expect(await f.prepare()).toEqual(refusal('npm ci E403'));
  expect(f.requests).toHaveLength(2);
  expect(readdirSync(f.root)).toEqual(['approval.json', 'inputs']);
});

it('Reuse C-04 A-06: cold miss, two hits, and all compatibility/approval misses are read-only', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.cleanup);
  const lookup = (changes = {}) => lookupInputs(f.root, f.workspace, { ...f.target, ...changes });
  await expect(lookup()).rejects.toThrow(SandboxPolicyError);
  expect(f.requests).toEqual([]);
  expect(readdirSync(f.root)).toEqual(['approval.json', 'inputs']);
  expect(await f.prepare()).toEqual(verified);
  const hit = await lookup();
  expect(hit.tree).toBe(join(f.root, `${hit.key}.tree`));
  expect(hit.digest).toMatch(/^[a-f0-9]{64}$/);
  expect(await lookup()).toEqual(hit);
  expect(lstatSync(hit.tree).mode & 0o777).toBe(0o555);
  expect(lstatSync(join(hit.tree, 'example/package.json')).mode & 0o777).toBe(0o444);
  expect(readlinkSync(join(hit.tree, '.bin/example'))).toBe('../example/cli.js');
  for (const changes of [
    { repoId: 18 }, { node: '24.0.999' }, { npm: '11.0.999' }, { platform: 'linux-foreign' },
    { image: `node@sha256:${'b'.repeat(64)}` }, { policy: 'npm-ci-v2' },
  ]) await expect(lookup(changes)).rejects.toThrow(/operator/);
  for (const name of ['package.json', 'package-lock.json']) {
    appendFileSync(join(f.workspace, name), ' ');
    await expect(lookup()).rejects.toThrow(/operator/);
    f.approve();
  }
  f.approve(undefined, undefined, { revision: 'c'.repeat(40) });
  await expect(lookup()).rejects.toThrow(/operator/);
  rmSync(f.approvalPath);
  await expect(lookup()).rejects.toThrow(/operator/);
  f.approve();
  await expect(lookupInputs(f.root, f.inputs, f.target)).rejects.toThrow(/operator/);
  for (const name of ['node_modules', '.npmrc', 'npm-shrinkwrap.json']) {
    const path = join(f.workspace, name);
    symlinkSync('absent', path);
    await expect(lookup()).rejects.toThrow(/operator/);
    rmSync(path);
  }
  mkdirSync(join(f.workspace, 'node_modules'));
  await expect(lookup()).rejects.toThrow(/operator/);
  rmSync(join(f.workspace, 'node_modules'), { recursive: true });
  expect(await lookup()).toEqual(hit);
  expect(f.requests).toHaveLength(1);
});

it('Reuse: refuses writable, escaped, dangling or modified contents even when the operator retries', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.cleanup);
  const lookup = () => lookupInputs(f.root, f.workspace, f.target);
  expect(await f.prepare()).toEqual(verified);
  const hit = await lookup();
  const dir = join(hit.tree, '.bin');
  const bin = join(dir, 'example');
  const script = join(hit.tree, 'example/cli.js');
  chmodSync(dir, 0o755);
  await expect(lookup()).rejects.toThrow(/operator/);
  for (const link of ['../../../workspace/package.json', script, '../example/missing']) {
    rmSync(bin);
    symlinkSync(link, bin);
    chmodSync(dir, 0o555);
    await expect(treeDigest(hit.tree)).rejects.toThrow(SandboxPolicyError);
    await expect(lookup()).rejects.toThrow(/operator/);
    chmodSync(dir, 0o755);
  }
  rmSync(bin);
  symlinkSync('../example/cli.js', bin);
  chmodSync(dir, 0o555);
  expect(await lookup()).toEqual(hit);
  const receipt = join(f.root, `${hit.key}.sha256`);
  const trusted = readFileSync(receipt);
  chmodSync(script, 0o755);
  appendFileSync(script, 'tampered');
  chmodSync(script, 0o555);
  await expect(lookup()).rejects.toThrow(/operator/);
  expect(await f.prepare()).toEqual(refusal('reuse'));
  expect(readFileSync(receipt)).toEqual(trusted);
  rmSync(receipt);
  await expect(lookup()).rejects.toThrow(/operator/);
  expect(await f.prepare()).toEqual(refusal('reuse'));
  expect(f.requests).toHaveLength(1);
});
