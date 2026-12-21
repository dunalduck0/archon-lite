import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { proveRandomDevice, proveScopedScratch } from '../src/model/runner/linux-evidence.ts';
import { oneTurn } from '../src/model/runner/turn.ts';
import { inRootlessContainer } from './runner/container.ts';

const mount = {
  id: '39', parent: '38', device: '0:7', root: '/random', path: '/dev/random',
  options: ['rw', 'nosuid'], propagation: ['master:2'], type: 'devtmpfs', superOptions: ['rw'],
};
const dev = {
  id: '38', parent: '37', device: '0:49', root: '/', path: '/dev',
  options: ['rw', 'nosuid'], propagation: [], type: 'tmpfs', superOptions: ['rw'],
};
const backing = { uid: 0, dev: '0:7', ino: 9n, rdev: '1:8' };
const node = { ...backing, uid: 65534, canonical: '/dev/random', character: true };
const evidence = {
  backing, node, mount, dev, parentProtected: true, handlesWrites: true, grants: ['read-file'],
  uidMap: '0 1001 1\n1 165536 65536\n', hostUidMap: '0 1001 1\n1 165536 65536\n',
  overflow: '65534\n', hostOverflow: '65534\n',
};

const randomNodes = [['random', 8], ['urandom', 9]] as const;
function randomEvidence(name: string, minor: number) {
  const path = `/dev/${name}`;
  const rdev = `1:${minor}`;
  return { ...evidence, backing: { ...backing, rdev },
    node: { ...node, rdev, canonical: path }, mount: { ...mount, path, root: `/${name}` } };
}

test('only the two canonical backing nodes qualify under the effective overflow mapping', () => {
  for (const [name, minor] of randomNodes) {
    assert.doesNotThrow(() => proveRandomDevice(`/dev/${name}`, randomEvidence(name, minor)));
  }
  assert.throws(() => proveRandomDevice('/dev/zero', evidence));
});

test('missing, contradictory and unsafe random-device evidence refuses', () => {
  for (const [name, minor] of randomNodes) {
    const proof = randomEvidence(name, minor);
    for (const bad of [
      { backing: { ...proof.backing, uid: 65534 } },
      { backing: { ...proof.backing, ino: 10n } },
      { node: { ...proof.node, uid: 0 } },
      { node: { ...proof.node, canonical: `/run/redirect/${name}` } },
      { node: { ...proof.node, character: false } },
      { node: { ...proof.node, rdev: minor === 8 ? '1:9' : '1:8' } },
      { uidMap: '' },
      { uidMap: '0 0 65536\n', hostUidMap: '0 0 65536\n' },
      { uidMap: '0 1 65534\n65534 0 1\n', hostUidMap: '0 1 65534\n65534 0 1\n' },
      { hostUidMap: '0 1002 1\n1 165536 65536\n' },
      { overflow: '' },
      { hostOverflow: '65533\n' },
      { parentProtected: false },
      { dev: { ...dev, propagation: ['shared:20'] } },
      { mount: { ...proof.mount, type: 'tmpfs' } },
      { mount: { ...proof.mount, root: minor === 8 ? '/urandom' : '/random' } },
      { mount: { ...proof.mount, parent: '37' } },
      { handlesWrites: false },
      { grants: ['read-file', 'write-file'] },
    ]) {
      assert.throws(() => proveRandomDevice(`/dev/${name}`, { ...proof, ...bad }),
        { message: 'unqualified volatile runtime' });
    }
  }
});

test('only unaliased private tmpfs with effective scoped swap exclusion qualifies', () => {
  const ram = { ...dev, options: ['rw', 'nodev', 'nosuid'] };
  const cgroup = { ...dev, device: '0:30', type: 'cgroup2', options: ['ro'] };
  const swap = { dev: 30n, ino: 100n };
  const proof = { ram, cgroup, statDevice: ram.device, hasAlias: false, hasNestedMount: false,
    expectedSwap: swap, actualSwap: { ...swap, limit: '0\n' }, scope: '0::/\n', member: true };
  assert.doesNotThrow(() => proveScopedScratch(proof));
  for (const bad of [
    { ram: { ...ram, type: 'ext4' } },
    { ram: { ...ram, propagation: ['shared:20'] } },
    { ram: { ...ram, root: '/elsewhere' } },
    { hasAlias: true },
    { hasNestedMount: true },
    { statDevice: '0:99' },
    { cgroup: { ...cgroup, options: ['rw'] } },
    { scope: '0::/different\n' },
    { member: false },
    { actualSwap: undefined },
    { actualSwap: { ...swap, ino: 101n, limit: '0\n' } },
    { actualSwap: { ...swap, limit: 'max\n' } },
    { actualSwap: { ...swap, limit: '1\n' } },
  ]) assert.throws(() => proveScopedScratch({ ...proof, ...bad }), { message: 'unqualified volatile runtime' });
});

if (process.platform === 'linux') {
  test('actual Ubuntu rootless preflight', { timeout: 90_000 }, () => inRootlessContainer());
}

const prompt = 'synthetic input';
function turnFixture() {
  const signal = new AbortController();
  let handler: ((event: unknown) => void) | undefined;
  let resolveAck: (value: unknown) => void = () => undefined;
  let started: (id: string) => void = () => undefined;
  const sent = new Promise<string>(resolve => { started = resolve; });
  let sends = 0;
  const result = oneTurn({
    sessionId: 'fresh',
    on(listener) { handler = listener; return () => { handler = undefined; }; },
    send(input) {
      sends++;
      assert.equal(input.prompt, prompt);
      started(input.clientTurnId);
      return new Promise(resolve => { resolveAck = resolve; });
    },
  }, prompt, signal.signal, async () => true);
  return { signal, result, sent, count: () => sends, active: () => !!handler,
    emit: (event: unknown) => handler?.(event), ack: (value: unknown = 'message') => resolveAck(value) };
}

function events(clientTurnId: string) {
  return [
    { type: 'user.message', data: { clientTurnId, turnId: 'turn', messageId: 'message', content: prompt } },
    { type: 'assistant.turn_start', data: { turnId: 'turn' } },
    { type: 'assistant.message', data: { turnId: 'turn', messageId: 'reply', content: 'synthetic reply' } },
    { type: 'assistant.turn_end', data: { turnId: 'turn' } },
    { type: 'session.idle', data: {} },
  ];
}

test('all events may precede the acknowledgment, but cannot independently complete a send', async () => {
  const turn = turnFixture();
  for (const event of events(await turn.sent)) turn.emit(event);
  assert.equal(await Promise.race([turn.result, Promise.resolve('pending')]), 'pending');
  turn.ack();
  assert.equal(await turn.result, 'completed');
  assert.equal(turn.active(), false);
  assert.equal(turn.count(), 1);
});

test('wrong session, mismatched IDs, missing, contradictory and late evidence never complete or replay', async () => {
  const cases: ((ordered: ReturnType<typeof events>) => unknown[])[] = [
    all => all.map(event => ({ ...event, sessionId: 'wrong' })),
    all => all.map((event, i) => i === 0 ? { ...event, data: { ...event.data, clientTurnId: 'wrong' } } : event),
    all => all.map((event, i) => i === 2 ? { ...event, data: { ...event.data, turnId: 'wrong' } } : event),
    all => all.map((event, i) => i === 4 ? { ...event, data: { aborted: true } } : event),
    all => all.filter((_, i) => i !== 2),
    all => all.slice(0, -1),
    all => [...all.slice(0, 3), all[2], ...all.slice(3)],
  ];
  for (const modify of cases) {
    const turn = turnFixture();
    const ordered = events(await turn.sent);
    for (const event of modify(ordered)) turn.emit(event);
    turn.ack();
    await setImmediate();
    turn.signal.abort();
    assert.equal(await turn.result, 'ambiguous');
    for (const event of ordered) turn.emit(event);
    assert.equal(await turn.result, 'ambiguous');
    assert.equal(turn.active(), false);
    assert.equal(turn.count(), 1);
  }
  for (const ack of [null, 'unrelated']) {
    const turn = turnFixture();
    for (const event of events(await turn.sent)) turn.emit(event);
    if (ack) turn.ack(ack); else turn.signal.abort();
    assert.equal(await turn.result, 'ambiguous');
    turn.ack();
    assert.equal(turn.count(), 1);
  }
});
