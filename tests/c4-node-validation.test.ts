import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHILD, INDEX, confirmRemoval, matchCompletion, matchGroupLimit, matchLocalImage, matchOwnedImage, matchOwnership,
} from './c4-node-validation-policy.ts';
import { configuration } from './c4-node-validation-worker.ts';

test('only the independently pinned platform passes local selection', () => {
  const good = { Id: CHILD, Os: 'linux', Architecture: 'amd64', RepoDigests: [`node@${INDEX}`] };
  assert.equal(matchLocalImage(good), true, 'approved metadata must permit creation');
  for (const bad of [null, {}, { ...good, Id: INDEX }, { ...good, Os: 'other' },
    { ...good, Architecture: 'arm64' }, { ...good, RepoDigests: [] }]) {
    assert.equal(matchLocalImage(bad), false);
  }
});

test('only the exact index and owned child descriptor pass before start', () => {
  const descriptor = { digest: CHILD, platform: { os: 'linux', architecture: 'amd64' } };
  const good = { Image: INDEX, ImageManifestDescriptor: descriptor };
  assert.equal(matchOwnedImage(good), true, 'approved owned image must permit the next pre-start gate');
  for (const bad of [null, {}, { ...good, Image: CHILD }, { ...good, ImageManifestDescriptor: null },
    { ...good, ImageManifestDescriptor: { ...descriptor, digest: INDEX } },
    { ...good, ImageManifestDescriptor: { ...descriptor, platform: { os: 'other', architecture: 'amd64' } } },
    { ...good, ImageManifestDescriptor: { ...descriptor, platform: { os: 'linux', architecture: 'arm64' } } }]) {
    assert.equal(matchOwnedImage(bad), false);
  }
});

test('never adopt a name collision, truncated ID, or other run label', () => {
  const id = 'a'.repeat(64);
  const name = 'c4-node-validation-zz9999';
  const config = { Labels: { 'c4.validation.run': name } };
  const good = { Id: id, Name: `/${name}`, Config: config };
  assert.ok(matchOwnership(good, id, name));
  assert.equal(matchOwnership(good, id.slice(0, 12), name), false);
  assert.equal(matchOwnership({ ...good, Id: 'b'.repeat(64) }, id, name), false);
  assert.equal(matchOwnership({ ...good, Config: { Labels: {} } }, id, name), false);
});

test('unexpected ports, mounts, credentials and lost isolation fail pre-start configuration', () => {
  const source = 'fixed fixture';
  const entry = '/usr/local/bin/node';
  const args = ['-e', source];
  const host = {
    ReadonlyRootfs: true, NetworkMode: 'none', PublishAllPorts: false, Privileged: false,
    AutoRemove: false, CgroupnsMode: 'private', IpcMode: 'private', Runtime: 'runc', CapDrop: ['ALL'],
    SecurityOpt: ['no-new-privileges'], NanoCpus: 1_000_000_000, Memory: 268435456,
    MemorySwap: 268435456, PidsLimit: 64, ShmSize: 16777216,
    Tmpfs: { '/scratch': 'rw,noexec,nosuid,nodev,size=16m,mode=1777' },
    LogConfig: { Type: 'json-file', Config: { 'max-file': '1', 'max-size': '16k' } },
    RestartPolicy: { Name: 'no' },
  };
  const config = {
    Entrypoint: [entry], Cmd: args, User: '10001:10001', WorkingDir: '/', OpenStdin: false, Tty: false,
    StdinOnce: false, Env: ['PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      'HOME=/scratch', 'NODE_VERSION=24.24.0', 'YARN_VERSION=1.22.22'],
  };
  const value = {
    Image: INDEX, ImageManifestDescriptor: { digest: CHILD, platform: { os: 'linux', architecture: 'amd64' } },
    Path: entry, Args: args, Config: config, State: { Status: 'created' }, HostConfig: host,
    NetworkSettings: { Networks: { none: {} } },
  };
  assert.doesNotThrow(() => configuration(value, source));
  for (const bad of [
    { MemorySwap: -1 }, { NanoCpus: 0 }, { ShmSize: 0 }, { SecurityOpt: [] },
    { PidMode: 'host' }, { PortBindings: { '80/tcp': [{}] } }, { Binds: ['/host:/scratch'] },
  ]) {
    assert.throws(() => configuration({ ...value, HostConfig: { ...host, ...bad } }, source));
  }
  assert.throws(() => configuration({ ...value, Config: { ...config, Env: [...config.Env, 'TOKEN=mock'] } }, source));
});

test('effective caps cannot be ignored, missing, or contradicted by a tighter ancestor', () => {
  for (const [name, good, unsupported] of [
    ['cpu.max', '100000 100000', 'max 100000'], ['memory.max', '268435456', 'max'],
    ['memory.swap.max', '0', 'max'], ['pids.max', '64', 'max'],
  ] as const) {
    assert.ok(matchGroupLimit(name, good, true));
    assert.ok(matchGroupLimit(name, unsupported, false));
    assert.equal(matchGroupLimit(name, unsupported, true), false);
    assert.equal(matchGroupLimit(name, '', true), false);
  }
  assert.equal(matchGroupLimit('pids.max', '63', false), false);
  assert.equal(matchGroupLimit('cpu.max', '50000 100000', false), false);
});

test('exit zero alone is not completion, and failed removal cannot pass', async () => {
  const complete = 'c4 runtime pass 1 2 3 4 5\nc4 smoke pass\nc4 build pass\nc4 test pass';
  assert.ok(matchCompletion(0, complete));
  assert.equal(matchCompletion(1, complete), false);
  assert.equal(matchCompletion(0, complete.replace('c4 build pass\n', '')), false);
  assert.equal(matchCompletion(0, complete.replace('c4 runtime pass 1 2 3 4 5\n', '')), false);
  assert.equal(await confirmRemoval(async () => 'a'.repeat(64)), false);
  await assert.rejects(confirmRemoval(async () => { throw new Error('mock daemon unavailable'); }), /unavailable/);
  assert.ok(await confirmRemoval(async () => ''));
});
