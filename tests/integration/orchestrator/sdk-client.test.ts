import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CopilotClient, CopilotSession } from '@github/copilot-sdk';
import { afterEach, expect, it, vi } from 'vitest';
import { runSdkProbe } from '../../../src/orchestrator/sdk-client.js';
import { startLoopbackModel } from './loopback-model.js';

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(model: string) {
  const dir = mkdtempSync(join(tmpdir(), 'archon-stdio-'));
  dirs.push(dir);
  const cliPath = join(dir, model === 'wrong' ? 'wrong.js' : 'peer.js');
  copyFileSync(new URL('./sdk-child.js', import.meta.url), cliPath);
  const trace = join(dir, 'trace');
  return {
    options: { target: { kind: 'scripted' as const, cliPath, model }, githubUserId: '42' },
    events: (): unknown[] => existsSync(trace)
      ? readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [],
  };
}

it('uses the bundled 1.0.112 runtime with only the credential-free loopback model', async () => {
  const create = vi.spyOn(CopilotClient.prototype, 'createSession');
  const send = vi.spyOn(CopilotSession.prototype, 'sendAndWait');
  const replace = vi.spyOn(CopilotSession.prototype, 'setTools');
  const model = await startLoopbackModel();
  try {
    const result = await runSdkProbe({
      target: { kind: 'loopback', port: model.port }, githubUserId: '42', timeoutMs: 30_000,
    });
    expect(result).toMatchObject({
      ok: true, source: 'loopback', reason: 'compatible-reuse', idleTurns: 2, sdk: '1.0.34', requiredCli: '1.0.112',
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.contexts[1]).toBe(send.mock.contexts[0]);
    expect(replace).not.toHaveBeenCalled();
    expect(model.exchanges).toEqual(['user', 'tool', 'user', 'tool']);
  } finally {
    await model.close();
  }
});

it('rejects invalid loopback ports rather than falling back to another provider', async () => {
  for (const port of [0, 65536, 1.5, NaN]) {
    await expect(runSdkProbe({ target: { kind: 'loopback', port }, githubUserId: '42' }))
      .rejects.toThrow('Invalid SDK probe inputs');
  }
});

it('scripted peer observes one registration and no tool replacement across isolated sends', async () => {
  vi.stubEnv('GITHUB_TOKEN', 'not-for-the-child');
  vi.stubEnv('DATABASE_URL', 'not-for-the-child');
  const peer = fixture('clean');
  const result = await runSdkProbe(peer.options);
  expect(result).toMatchObject({
    ok: true, reason: 'compatible-reuse', idleTurns: 2,
    sdk: '1.0.34', requiredCli: '1.0.112',
  });
  const events = peer.events();
  expect(events.filter(e => typeof e === 'string')).toEqual([
    'connect', 'status.get', 'session.create', 'session.options.update',
    'session.tools.initializeAndValidate', 'session.tools.getCurrentMetadata',
    'session.sendAndWait', 'session.tools.handlePendingToolCall',
    'answered', 'session.tools.listPendingRequests',
    'session.tools.initializeAndValidate', 'session.tools.getCurrentMetadata',
    'session.sendAndWait', 'session.tools.handlePendingToolCall',
    'answered', 'session.tools.listPendingRequests',
  ]);
  expect(events).toContainEqual(expect.objectContaining({
    home: expect.stringMatching(/[/\\]42$/), isolated: true, empty: true, stdio: true, assigned: false, inherited: false,
  }));
  expect(events).toContainEqual({
    tools: [expect.objectContaining({
      name: 'read_file', hasHandler: true,
      parameters: expect.objectContaining({ required: ['path'], additionalProperties: false }),
    })],
    allow: ['read_file'],
    instructions: { mode: 'replace', content: expect.stringContaining('read_file') },
  });
  expect(events).toContainEqual({ skipInstructions: true });
  expect(events).not.toContain('session.tools.set');
  const bindings = events.flatMap(e => e && typeof e === 'object' && 'binding' in e ? [e.binding] : []);
  expect(new Set(bindings).size).toBe(2);
  for (const e of events) {
    if (e && typeof e === 'object' && 'home' in e && typeof e.home === 'string') {
      expect(existsSync(e.home)).toBe(false);
    }
  }
});

it.each([
  ['wrong', 'version-mismatch', 0, 0],
  ['extra', 'unsafe-catalog', 0, 0],
  ['external', 'unsafe-catalog', 0, 0],
  ['pending', 'uncertain-completion', 1, 1],
  ['reject', 'sdk-error', 1, 0],
  ['aborted', 'uncertain-completion', 1, 1],
  ['unsettled', 'uncertain-completion', 1, 1],
  ['no-idle', 'uncertain-completion', 1, 1],
  ['identity', 'invalid-callback', 1, 0],
  ['during', 'invalid-callback', 1, 1],
  ['late', 'invalid-callback', 2, 1],
  ['stale-result', 'uncertain-completion', 2, 2],
] as const)('scripted fault: refuses %s without fallback or stale result', async (scenario, reason, sends, answered) => {
  const peer = fixture(scenario);
  const result = await runSdkProbe(peer.options);
  expect(result).toMatchObject({ ok: false, reason });
  expect(JSON.stringify(result)).not.toMatch(/PRIVATE_CHILD_DETAIL|fixture-only/);
  const events = peer.events();
  expect(events.filter(e => e === 'session.sendAndWait')).toHaveLength(sends);
  expect(events.filter(e => e === 'answered')).toHaveLength(answered);
  expect(events.filter(e => e === 'session.create')).toHaveLength(scenario === 'wrong' ? 0 : 1);
  expect(events).not.toContain('session.resume');
  if (reason === 'invalid-callback') expect(events).toContain('refused');
  if (scenario === 'late' || scenario === 'stale-result') {
    expect(result).toMatchObject({ idleTurns: 1 });
  }
});

it('waits for settlement without imposing an order on idle and tool-completion notifications', async () => {
  const peer = fixture('idle-first');
  expect(await runSdkProbe(peer.options)).toMatchObject({ ok: true, idleTurns: 2 });
});

const access = { githubUserId: '42', authorized: true, capabilityRevision: 'original' };

it.each([
  ['actor', { githubUserId: '43' }],
  ['authority', { authorized: false }],
  ['capabilities', { capabilityRevision: 'changed' }],
] as const)('scripted change of %s prevents a second send', async (_change, update) => {
  const peer = fixture('clean');
  const currentAccess = () => peer.events().filter(e => e === 'session.tools.getCurrentMetadata').length === 2
    ? { ...access, ...update } : access;
  const result = await runSdkProbe({
    ...peer.options, target: { ...peer.options.target, currentAccess },
  });
  expect(result).toMatchObject({ ok: false, reason: 'incompatible-access', idleTurns: 1 });
  expect(peer.events().filter(e => e === 'session.sendAndWait')).toHaveLength(1);
  expect(peer.events().filter(e => e === 'session.create')).toHaveLength(1);
});

it('rechecks authority before dispatch and before returning an asynchronous tool result', async () => {
  for (const beforeDispatch of [true, false]) {
    const peer = fixture('clean');
    let dispatched = false;
    const currentAccess = () => ({
      ...access, authorized: beforeDispatch ? !peer.events().includes('session.sendAndWait') : !dispatched,
    });
    const duringRead = async () => { dispatched = true; };
    const result = await runSdkProbe({
      ...peer.options, target: { ...peer.options.target, currentAccess, duringRead },
    });
    expect(dispatched).toBe(!beforeDispatch);
    expect(result).toMatchObject({ ok: false, reason: 'incompatible-access', idleTurns: 0 });
    expect(peer.events()).toContain('refused');
    expect(peer.events()).not.toContain('answered');
  }
});

it.each([
  [undefined, 120_000],
  [90_000, 90_000],
] as const)('gives both sends the full probe budget (timeoutMs: %s)', async (timeoutMs, budget) => {
  const peer = fixture('clean');
  const send = vi.spyOn(CopilotSession.prototype, 'sendAndWait');
  const result = await runSdkProbe({ ...peer.options, timeoutMs });
  expect(result).toMatchObject({ ok: true, reason: 'compatible-reuse', idleTurns: 2 });
  expect(send.mock.calls.map(call => call[1])).toEqual([budget, budget]);
});

it('fences a stalled request on Stop and distinguishes an expired deadline', async () => {
  const retire = vi.spyOn(CopilotClient.prototype, 'forceStop');
  const peer = fixture('stall');
  const stop = new AbortController();
  const running = runSdkProbe({ ...peer.options, signal: stop.signal });
  try {
    await vi.waitFor(() => expect(peer.events()).toContain('session.sendAndWait'), { timeout: 5_000 });
  } finally {
    stop.abort();
  }
  expect(await running).toMatchObject({ ok: false, reason: 'stopped', idleTurns: 0 });
  expect(retire).toHaveBeenCalledTimes(1);
  expect(peer.events()).not.toContain('session.tools.set');
  expect(peer.events().filter(e => e === 'session.sendAndWait')).toHaveLength(1);
  const stalled = fixture('stall');
  expect(await runSdkProbe({ ...stalled.options, timeoutMs: 1_000 }))
    .toMatchObject({ ok: false, reason: 'timeout', idleTurns: 0 });
  expect(retire).toHaveBeenCalledTimes(2);
  expect(stalled.events()).not.toContain('session.tools.set');
  expect(stalled.events().filter(e => e === 'session.sendAndWait')).toHaveLength(1);
});

it('rejects invalid actors before launching a child', async () => {
  const peer = fixture('clean');
  await expect(runSdkProbe({ ...peer.options, githubUserId: '../42' })).rejects.toThrow('Invalid SDK probe inputs');
  expect(peer.events()).toEqual([]);
});
