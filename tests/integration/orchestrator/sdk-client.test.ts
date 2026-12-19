import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CopilotSession } from '@github/copilot-sdk';
import { afterEach, expect, it, vi } from 'vitest';
import { runSdkProbe } from '../../../src/orchestrator/sdk-client.js';

const dirs: string[] = [];
afterEach(() => {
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
    options: { cliPath, model, githubToken: 'fixture-only', githubUserId: '42' },
    events: (): unknown[] => existsSync(trace)
      ? readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [],
  };
}

it('observes two isolated canaries on one pinned SDK session but never certifies a drain', async () => {
  vi.stubEnv('GITHUB_TOKEN', 'not-for-the-child');
  vi.stubEnv('DATABASE_URL', 'not-for-the-child');
  const peer = fixture('clean');
  const result = await runSdkProbe(peer.options);
  expect(result).toMatchObject({
    coding: 'blocked', reason: 'unproven-drain', idleTurns: 2, callsWithoutTurnId: 2,
    sdk: '1.0.34', requiredCli: '1.0.112',
  });
  const events = peer.events();
  expect(events.filter(e => typeof e === 'string')).toEqual([
    'connect', 'status.get', 'session.create', 'session.options.update',
    'session.tools.initializeAndValidate', 'session.tools.getCurrentMetadata',
    'session.sendAndWait', 'session.tools.handlePendingToolCall',
    'answered', 'session.tools.listPendingRequests', 'session.tools.set',
    'session.tools.initializeAndValidate', 'session.tools.getCurrentMetadata',
    'session.sendAndWait', 'session.tools.handlePendingToolCall',
    'answered', 'session.tools.listPendingRequests',
  ]);
  expect(events).toContainEqual(expect.objectContaining({
    home: expect.stringMatching(/[/\\]42$/), isolated: true, empty: true, stdio: true, assigned: true, inherited: false,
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
  expect(events).toContainEqual(['read_file']);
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
  ['pending', 'uncertain-completion', 1, 1],
  ['reject', 'replacement-rejected', 1, 1],
  ['identity', 'invalid-callback', 1, 0],
  ['during', 'invalid-callback', 1, 1],
  ['late', 'invalid-callback', 2, 1],
  ['stale-result', 'uncertain-completion', 2, 2],
] as const)('blocks %s without a fallback or stale result', async (scenario, reason, sends, answered) => {
  const peer = fixture(scenario);
  const result = await runSdkProbe(peer.options);
  expect(result).toMatchObject({ coding: 'blocked', reason });
  expect(JSON.stringify(result)).not.toMatch(/PRIVATE_CHILD_DETAIL|fixture-only/);
  const events = peer.events();
  expect(events.filter(e => e === 'session.sendAndWait')).toHaveLength(sends);
  expect(events.filter(e => e === 'answered')).toHaveLength(answered);
  expect(events.filter(e => e === 'session.create')).toHaveLength(scenario === 'wrong' ? 0 : 1);
  expect(events).not.toContain('session.resume');
  if (reason === 'invalid-callback') expect(events).toContain('refused');
  if (scenario === 'late' || scenario === 'stale-result') {
    expect(result).toMatchObject({ idleTurns: 1, callsWithoutTurnId: 2 });
  }
});

it.each([
  [undefined, 120_000],
  [90_000, 90_000],
] as const)('gives both sends the full probe budget (timeoutMs: %s)', async (timeoutMs, budget) => {
  const peer = fixture('clean');
  const send = vi.spyOn(CopilotSession.prototype, 'sendAndWait');
  try {
    const result = await runSdkProbe({ ...peer.options, timeoutMs });
    expect(result).toMatchObject({ coding: 'blocked', reason: 'unproven-drain', idleTurns: 2 });
    expect(send.mock.calls.map(call => call[1])).toEqual([budget, budget]);
  } finally {
    send.mockRestore();
  }
});

it('fences a stalled request on Stop and distinguishes an expired deadline', async () => {
  const peer = fixture('stall');
  const stop = new AbortController();
  const running = runSdkProbe({ ...peer.options, signal: stop.signal });
  try {
    await vi.waitFor(() => expect(peer.events()).toContain('session.sendAndWait'), { timeout: 5_000 });
  } finally {
    stop.abort();
  }
  expect(await running).toMatchObject({ coding: 'blocked', reason: 'stopped', idleTurns: 0 });
  expect(peer.events()).not.toContain('session.tools.set');
  const stalled = fixture('stall');
  expect(await runSdkProbe({ ...stalled.options, timeoutMs: 1_000 }))
    .toMatchObject({ coding: 'blocked', reason: 'timeout', idleTurns: 0 });
  expect(stalled.events()).not.toContain('session.tools.set');
});

it('rejects invalid actors before launching a child', async () => {
  const peer = fixture('clean');
  await expect(runSdkProbe({ ...peer.options, githubUserId: '../42' })).rejects.toThrow('Invalid SDK probe inputs');
  expect(peer.events()).toEqual([]);
});
