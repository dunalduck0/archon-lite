import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { assessCopilotAccessRuntime, createCopilotAccessRunner, createCopilotAccessRuntime } from '../src/model/copilot-access.ts';

test('requires the exact SDK, CLI and wire protocol', () => {
  for (const [sdk, status] of [
    ['2.0.13-preview.2', { version: '1.0.129', protocolVersion: 4 }],
    ['2.0.13-preview.3', { version: '1.0.126-3', protocolVersion: 4 }],
    ['2.0.13-preview.3', { version: '1.0.129', protocolVersion: '4' }],
    ['2.0.13-preview.3', { version: '1.0.129', protocolVersion: 3 }],
    ['2.0.13-preview.3', null],
  ]) {
    assert.equal(assessCopilotAccessRuntime(sdk, status), 'runtime-unqualified');
  }
});

type Client = ReturnType<Parameters<typeof createCopilotAccessRunner>[1]>;
type Session = Awaited<ReturnType<Client['createSession']>>;
type Reply = NonNullable<Awaited<ReturnType<Session['sendAndWait']>>>;
type Account = NonNullable<Awaited<ReturnType<Session['rpc']['account']['getActive']>>>;
const token = 'synthetic_author_grant';
const ambient = ['COPILOT_SDK_AUTH_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'HTTPS_PROXY',
  'SSH_AUTH_SOCK', 'DBUS_SESSION_BUS_ADDRESS', 'NODE_OPTIONS', 'LD_PRELOAD', 'COPILOT_API_URL'];
const identity = { host: 'https://github.com/', login: 'Test-Author' };
const reply: Reply = {
  id: 'synthetic-reply', timestamp: '2026-12-20T00:00:00Z', parentId: null,
  type: 'assistant.message', data: { messageId: 'message', content: 'private synthetic reply' },
};

async function fixture(t: { after(clean: () => Promise<void>): void }) {
  const parent = await mkdtemp(join(tmpdir(), 'c4-controlled-access-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const calls = { start: 0, send: 0, retire: 0, stop: 0, create: 0 };
  const abort = new AbortController();
  const attempt = { token, login: 'test-author', signal: abort.signal, isCurrent: async () => true };
  const processAuth: Awaited<ReturnType<Client['getAuthStatus']>> = {
    ...identity, isAuthenticated: true, authType: 'env',
  };
  const sessionAuth: Awaited<ReturnType<Session['rpc']['gitHubAuth']['getStatus']>> = {
    ...identity, isAuthenticated: true, authType: 'token', hasGitHubToken: true,
  };
  const account: Account = {
    ...identity, accountId: 'opaque', kind: 'gitHub', supportsInference: true, authSource: 'token',
  };
  const status = { version: '1.0.129', protocolVersion: 4 };
  const control = {
    sdkVersion: '2.0.13-preview.3',
    beforeStart: async () => {},
    beforeSession: async () => {},
    retired: async () => {},
    stopped: async (): Promise<Error[]> => [],
    answer: async (): Promise<Reply | undefined> => reply,
    account: async (): Promise<Account | null> => account,
    workspace: (path: string) => path,
    tools: (): [] | null => [],
  };
  const inputFaults: unknown[] = [];
  function make(windows?: { attemptMs?: number; retirementMs?: number }) {
    return createCopilotAccessRunner(async () => ({
      parent, sdkVersion: control.sdkVersion,
      async supervise(_control, _root, args) {
        return { path: '/synthetic/supervisor', args,
          async retire() { calls.retire++; await control.retired(); } };
      },
    }), options => {
      // Assertions inside the injected boundary must not be mistaken for product failures.
      try {
        assert.deepEqual(options.github, { token, useLoggedInUser: false });
        assert.equal(options.mode, 'empty');
        assert.deepEqual(options.observability, { logLevel: 'none' });
        assert.equal(options.runtime?.kind, 'spawned-stdio');
        if (options.runtime?.kind !== 'spawned-stdio') throw new Error('not stdio');
        assert.equal(options.runtime.path, '/synthetic/supervisor');
        assert.equal(options.runtime.args?.some(arg => arg.includes(token)), false);
        for (const key of ambient) {
          assert.equal(Object.hasOwn(options.runtime.env ?? {}, key), false);
        }
        assert.equal(options.runtime.env?.HOME, join(parent, 'copilot-access-attempt', 'runtime', 'home'));
      } catch (error) { inputFaults.push(error); }
      return {
        async start() { calls.start++; await control.beforeStart(); },
        async stop() { calls.stop++; return control.stopped(); },
        async getStatus() { return status; },
        async getAuthStatus() { return processAuth; },
        async createSession(options) {
          calls.create++;
          try {
            assert.deepEqual(options.github, { token, telemetryEnabled: false });
            assert.equal(options.enableConfigDiscovery, false);
            assert.deepEqual(options.tools?.availableTools, []);
            assert.deepEqual(options.mcp?.servers, {});
            assert.equal(options.instructions?.skipCustomInstructions, true);
            assert.equal(options.permissions?.mode, 'manual');
            assert.equal(Object.hasOwn(options, 'provider'), false);
            assert.equal(Object.hasOwn(options, 'model'), false);
          } catch (error) { inputFaults.push(error); }
          await control.beforeSession();
          const workspace = options.workingDirectory ?? '';
          return {
            permissionModeResult: { success: true, mode: 'manual' },
            rpc: {
              gitHubAuth: { getStatus: async () => sessionAuth },
              account: { getActive: control.account },
              tools: { initializeAndValidate: async () => ({}), getCurrentMetadata: async () => ({ tools: control.tools() }) },
              mcp: { list: async () => ({ servers: [] }), listConfigured: async () => ({ servers: [] }) },
              permissions: { getMode: async () => ({ mode: 'manual' }),
                getAllowAll: async () => ({ active: false, autoApproval: false, storedAutoApproval: false,
                  runtimeOverride: false, baseline: { tools: false, paths: false, urls: false } }) },
              metadata: {
                snapshot: async () => ({ workingDirectory: control.workspace(workspace), isRemote: false,
                  sessionId: 'synthetic', startTime: '', modifiedTime: '', alreadyInUse: false,
                  workspacePath: null, currentMode: 'interactive', sessionLimits: null }),
                getWorkingDirectoryContext: async ({ cwd }) => ({ cwd }),
              },
            },
            async sendAndWait({ prompt }) {
              calls.send++;
              try { assert.equal(prompt, 'Reply with the single word OK.'); } catch (error) { inputFaults.push(error); }
              return control.answer();
            },
          };
        },
      };
    }, windows);
  }
  t.after(async () => { assert.deepEqual(inputFaults, []); });
  return { parent, abort, attempt, calls, make, processAuth, sessionAuth, account, status, control };
}

test('one exact grant on both SDK boundaries, one fixed send, redacted completion only after retirement', async t => {
  assert.equal(typeof createCopilotAccessRuntime, 'function');
  for (const key of ambient) {
    const prior = process.env[key];
    t.after(() => {
      if (prior === undefined) delete process.env[key];
      else process.env[key] = prior;
    });
    process.env[key] = 'injected_ambient_credential';
  }
  const f = await fixture(t);
  const retiring = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  f.control.retired = () => { retiring.resolve(); return release.promise; };
  const run = f.make();
  let published = false;
  const first = run(f.attempt).then(result => { published = true; return result; });
  await retiring.promise;
  assert.equal(published, false);
  assert.deepEqual(await f.make()(f.attempt), { status: 'fenced' });
  release.resolve();
  assert.deepEqual(await first, { status: 'completed', retirement: 'confirmed' });
  assert.deepEqual(f.calls, { start: 1, send: 1, retire: 1, stop: 1, create: 1 });
  assert.deepEqual(await readdir(f.parent), []);
});

test('wrong pins and incomplete or conflicting sources and capabilities stop before send', async t => {
  const cases: [string, (f: Awaited<ReturnType<typeof fixture>>) => void][] = [
    ['runtime-unqualified', f => { f.control.sdkVersion = 'wrong'; }],
    ['runtime-unqualified', f => { f.status.protocolVersion = 3; }],
    ['credential-source-unproven', f => { delete f.processAuth.login; }],
    ['credential-source-unproven', f => { f.processAuth.authType = 'gh-cli'; }],
    ['credential-source-unproven', f => { f.sessionAuth.host = 'https://ghe.example'; }],
    ['credential-source-unproven', f => { f.sessionAuth.authType = 'token-provider'; }],
    ['credential-source-unproven', f => { delete f.sessionAuth.hasGitHubToken; }],
    ['credential-source-unproven', f => { f.control.account = async () => null; }],
    ['credential-source-unproven', f => { delete f.account.authSource; }],
    ['credential-source-unproven', f => { f.account.authSource = 'GITHUB_TOKEN'; }],
    ['credential-source-unproven', f => { f.account.login = 'someone-else'; }],
    ['credential-source-unproven', f => { f.account.kind = 'microsoft365Copilot'; }],
    ['unsafe-runtime', f => { f.control.tools = () => null; }],
    ['unsafe-runtime', f => { f.control.workspace = () => '/not-the-workspace'; }],
  ];
  for (const [status, configure] of cases) {
    const f = await fixture(t);
    configure(f);
    assert.deepEqual(await f.make()(f.attempt), { status });
    assert.equal(f.calls.send, 0);
    assert.equal(f.calls.retire, f.calls.start);
    assert.deepEqual(await readdir(f.parent), []);
  }
});

test('queued intent is confirmed after restrictions and observed at the only SDK send', async t => {
  const f = await fixture(t);
  let restricted = false;
  let committed = false;
  let intents = 0;
  f.control.tools = () => { restricted = true; return []; };
  f.control.answer = async () => {
    assert.equal(committed, true);
    return reply;
  };
  const result = await f.make()({
    ...f.attempt,
    async confirmSendIntent() {
      assert.equal(restricted, true);
      assert.equal(f.calls.send, 0);
      intents++;
      committed = true;
      return true;
    },
  });
  assert.deepEqual(result, { status: 'completed', retirement: 'confirmed' });
  assert.equal(intents, 1);
  assert.equal(f.calls.send, 1);
});

test('unconfirmed intent, stale authority or abort across the commit gap never sends', async t => {
  for (const reason of ['absent', 'uncertain', 'stale', 'aborted', 'unsafe'] as const) {
    const f = await fixture(t);
    let current = true;
    let intents = 0;
    if (reason === 'unsafe') f.control.tools = () => null;
    const result = await f.make()({
      ...f.attempt,
      isCurrent: async () => current,
      async confirmSendIntent() {
        intents++;
        if (reason === 'uncertain') throw new Error('synthetic lost commit acknowledgment');
        if (reason === 'stale') current = false;
        if (reason === 'aborted') f.abort.abort();
        return reason !== 'absent';
      },
    });
    assert.notEqual(result.status, 'completed', reason);
    assert.equal(f.calls.send, 0, reason);
    assert.equal(intents, reason === 'unsafe' ? 0 : 1, reason);
    assert.equal(f.calls.retire, 1, reason);
    assert.deepEqual(await readdir(f.parent), [], reason);
  }
});

test('a late successful intent after cancellation cannot send', async t => {
  const f = await fixture(t);
  const writing = Promise.withResolvers<void>();
  const committed = Promise.withResolvers<boolean>();
  const result = f.make()({
    ...f.attempt,
    confirmSendIntent() { writing.resolve(); return committed.promise; },
  });
  await writing.promise;
  f.abort.abort();
  assert.deepEqual(await result, { status: 'denied' });
  committed.resolve(true);
  await delay(0);
  assert.equal(f.calls.send, 0);
  assert.equal(f.calls.retire, 1);
});

test('cancellation during session creation cannot send after a late session; stale completion is suppressed', async t => {
  const f = await fixture(t);
  const creating = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  f.control.beforeSession = () => { creating.resolve(); return release.promise; };
  const result = f.make()(f.attempt);
  await creating.promise;
  f.abort.abort();
  assert.deepEqual(await result, { status: 'denied' });
  release.resolve();
  await delay(0);
  assert.equal(f.calls.send, 0);
  assert.equal(f.calls.retire, 1);
  assert.deepEqual(await readdir(f.parent), []);

  const completed = await fixture(t);
  let current = true;
  completed.attempt.isCurrent = async () => current;
  completed.control.retired = async () => { current = false; };
  assert.deepEqual(await completed.make()(completed.attempt), { status: 'denied' });
  assert.equal(completed.calls.send, 1);
  assert.equal(completed.calls.retire, 1);
});

test('revocation while a send is pending retires locally without waiting for or exposing its late result', async t => {
  const f = await fixture(t);
  const sending = Promise.withResolvers<void>();
  const late = Promise.withResolvers<Reply>();
  f.control.answer = () => { sending.resolve(); return late.promise; };
  const result = f.make()(f.attempt);
  await sending.promise;
  f.abort.abort();
  assert.deepEqual(await result, { status: 'denied' });
  assert.deepEqual(f.calls, { start: 1, send: 1, retire: 1, stop: 1, create: 1 });
  assert.deepEqual(await readdir(f.parent), []);
  late.resolve(reply);
});

test('an incomplete reply, lost acknowledgment, failed start or late reply cannot report success or resend', async t => {
  for (const answer of [
    async () => undefined,
    async () => ({ ...reply, data: { ...reply.data, content: ' ' } }),
    async () => { throw new Error(`synthetic private failure ${token}`); },
  ]) {
    const f = await fixture(t);
    f.control.answer = answer;
    assert.deepEqual(await f.make()(f.attempt), { status: 'unavailable' });
    assert.equal(f.calls.send, 1);
    assert.equal(f.calls.retire, 1);
  }
  const failed = await fixture(t);
  failed.control.beforeStart = async () => { throw new Error(token); };
  assert.deepEqual(await failed.make()(failed.attempt), { status: 'unavailable' });
  assert.equal(failed.calls.send, 0);
  assert.equal(failed.calls.retire, 1);
  const timed = await fixture(t);
  const sending = Promise.withResolvers<void>();
  const late = Promise.withResolvers<Reply>();
  timed.control.answer = () => { sending.resolve(); return late.promise; };
  const keepAlive = setInterval(() => {}, 50);
  try {
    const result = timed.make({ attemptMs: 300 })(timed.attempt);
    await Promise.race([sending.promise, result]);
    assert.deepEqual(await result, { status: 'unavailable' });
    late.resolve(reply);
    assert.equal(timed.calls.send, 1);
    assert.equal(timed.calls.retire, 1);
  } finally { clearInterval(keepAlive); }
});

test('unconfirmed retirement survives a fresh runtime instance and even late cleanup', async t => {
  const f = await fixture(t);
  const late = Promise.withResolvers<void>();
  f.control.retired = () => late.promise;
  const keepAlive = setInterval(() => {}, 50);
  try {
    assert.deepEqual(await f.make({ retirementMs: 25 })(f.attempt), { status: 'retirement-unconfirmed' });
    assert.deepEqual(await readdir(f.parent), ['copilot-access-attempt']);
    assert.deepEqual(await f.make()(f.attempt), { status: 'fenced' });
    late.resolve();
    assert.deepEqual(await f.make()(f.attempt), { status: 'fenced' });
    assert.equal(f.calls.send, 1);
    assert.equal(f.calls.start, 1);
  } finally { clearInterval(keepAlive); }
});

test('a confirmed process-group exit alone cannot override SDK or scratch failure', async t => {
  const disposal = await fixture(t);
  disposal.control.stopped = async () => [new Error('synthetic SDK disposal failure')];
  assert.deepEqual(await disposal.make()(disposal.attempt), { status: 'retirement-unconfirmed' });
  assert.equal(disposal.calls.retire, 1);
  assert.deepEqual(await readdir(disposal.parent), ['copilot-access-attempt']);

  const scratch = await fixture(t);
  scratch.control.retired = async () => {
    await writeFile(join(scratch.parent, 'copilot-access-attempt', 'synthetic-residue'), '', {
      mode: 0o600, flag: 'wx',
    });
  };
  assert.deepEqual(await scratch.make()(scratch.attempt), { status: 'retirement-unconfirmed' });
  assert.equal(scratch.calls.retire, 1);
  assert.deepEqual(await readdir(scratch.parent), ['copilot-access-attempt']);
  assert.deepEqual(await scratch.make()(scratch.attempt), { status: 'fenced' });
});

test('never converts status labels, even matching process and Session labels, into source proof', () => {
  for (const routing of [
    {},
    { processAuth: { isAuthenticated: true, authType: 'env' } },
    { processAuth: { isAuthenticated: true, authType: 'token' },
      sessionAuth: { isAuthenticated: true, hasGitHubToken: true, authType: 'token' } },
    { processAuth: { isAuthenticated: true, authType: 'env' },
      sessionAuth: { isAuthenticated: true, hasGitHubToken: true, authType: 'gh-cli' } },
  ]) {
    assert.equal(assessCopilotAccessRuntime('2.0.13-preview.3', {
      version: '1.0.129', protocolVersion: 4, ...routing,
    }), 'credential-source-unproven');
  }
});
