import test from 'node:test';
import assert from 'node:assert/strict';
import { generate as run } from '../src/model/index.js';
import { fake } from './fake.js';
import * as service from '../src/sessions/index.js';
import * as tools from '../src/sessions/content.js';
import { uniquePath } from '../src/sessions/files.js';
import { markdown, staticHtml } from '../src/web/render.js';

test('operator requires all stand-ins and binds tools to interactive author clients', async () => {
  const env = { C2_IDS: '101,102', C2_FINGERPRINT_KEY: 'a'.repeat(64),
    C2_OAUTH: 'standin', C2_SDK: 'standin', C2_COPILOT_GRANTS: 'standin', C2_REPOSITORY_GRANTS: 'standin',
    C2_QUESTIONS: 'fixture', C2_TOOLS: 'fixture', C2_FILES: 'fixture', C2_REPOSITORIES: 'fixture', C2_DELIVERY: 'fixture' };
  assert.equal(typeof service.operator, 'function');
  for (const key of Object.keys(env)) assert.throws(() => service.operator({ ...env, [key]: undefined }));
  const app = service.operator(env);
  for (const value of ['0', '-1', '1.5', '2x', '', '99999999999999999999'])
    assert.throws(() => service.operator({ ...env, C2_CAPACITY: value }), /capacity/);
  assert.equal(service.operator({ ...env, C2_CAPACITY: '3' }).capacity, 3);
  assert.ok(app.delivery && app.homes && app.catalog.has('sample'));
  const calls = [];
  const invoke = async (...args) => { calls.push(args); return { items: [] }; };
  const task = text => run([], text, app.clients, '102', { questions: true, toolsFixture: true, invoke });
  assert.deepEqual(await task('/ask Colour?'), { question: 'Colour?' });
  await task('/memory.search {"author":"101"}');
  assert.deepEqual(calls, [['task', 'memory.search', { author: '101' }]]);
  await task('/approve');
  assert.equal(calls.length, 1);
});

test('strict calls, canonical equality, byte caps and complete checks before snippets', () => {
  const policy = service.contentPolicy({ C2_FINGERPRINT_KEY: 'a'.repeat(64) });
  const parse = (...args) => tools.parseCall(policy, ...args);
  const query = parse('find', 'memory.search', { author: '101', text: 'token=secret' });
  assert.deepEqual(query, parse('find', 'memory.search', { text: 'token=secret', author: '101' }));
  assert.equal(query.args.text, 'token=[redacted]');
  for (const args of [{ author: '101', text: 'no' }, { text: 'x', sessionId: 'other' },
    { text: ' ' }, { text: '🚀'.repeat(1024) }, null, []]) {
    assert.throws(() => parse('x', 'note.append', args), /Invalid/);
  }
  assert.throws(() => parse('x', 'memory.update', { id: 'x', text: 'x' }), /Invalid/);
  const rows = Array.from({ length: 21 }, (_, i) => ({ id: `${i}`, text: 'ok' }));
  const result = tools.bounded(policy.check, rows);
  assert.equal(result.items.length, 20);
  assert.equal(result.incomplete, true);
  const large = tools.bounded(policy.check, [{ text: 'x'.repeat(8100) + 'token=' + 'secret'.repeat(1000) },
    { text: '🚀'.repeat(5000) }]);
  assert.ok(Buffer.byteLength(JSON.stringify(large)) <= 8192);
  assert.equal(large.incomplete, true);
  assert.doesNotMatch(JSON.stringify(large), /secret/);
});

const generate = (history, text, client) => run(history, text, new Map([['101', client]]), '101');

test('live text checks fields before encoding and refuses a match across JSON framing', async () => {
  const { check } = service.contentPolicy({ C2_FINGERPRINT_KEY: 'b'.repeat(64),
    C2_LITERALS: JSON.stringify(['left","reply":"right', 'peachfruit']) });
  const sent = [];
  const clients = new Map([['live', fake(input => {
    sent.push(input);
    return input.text === 'bad response' ? 'broken\ud800' : 'before peachfruit token=melon after';
  })]]);
  const task = (history, text) => run(history, text, clients, 'live', { check });
  for (const history of [[{ text: 'left', reply: 'right' }], [{ text: 'ok', reply: '\ud800' }]]) {
    assert.deepEqual(await task(history, 'next'), { error: 'Content withheld' });
  }
  assert.equal(sent.length, 0);
  const turn = { text: 'peachfruit', reply: 'token=melon end' };
  assert.deepEqual(await task([turn], 'next'), { reply: 'before [redacted] token=[redacted] after' });
  assert.deepEqual(sent, [{ history: [{ text: '[redacted]', reply: 'token=[redacted] end' }], text: 'next' }]);
  await task([{ text: 'Authorization: fruit', reply: 'ok' }], 'token=melon');
  assert.deepEqual(sent[1], { history: [{ text: 'Authorization: [redacted]', reply: 'ok' }], text: 'token=[redacted]' });
  assert.deepEqual(await task([], 'bad response'), { error: 'Content withheld' });
});

test('only selected shared fixture receives the checked call channel', async () => {
  const clients = new Map([['101', fake(async (_, emit, invoke) =>
    invoke ? (await invoke('one', 'memory.search', {})).items[0] : 'ordinary')]]);
  let calls = 0;
  const invoke = async () => { calls++; return { items: ['safe'] }; };
  const task = '{"operation":"note.append"}';
  assert.equal((await run([], task, clients, '101', { invoke })).reply, 'ordinary');
  assert.equal(calls, 0);
  assert.equal((await run([], task, clients, '101', { invoke, toolsFixture: true })).reply, 'safe');
  assert.equal(calls, 1);
});

test('tool continuations cannot exceed serialized budget or survive cancellation', async () => {
  const client = fake(async (_, emit, invoke) => {
    await invoke('find', 'memory.search', {});
    return 'continued';
  });
  const clients = new Map([['101', client]]);
  const result = await run([], 'x'.repeat(15000), clients, '101', {
    toolsFixture: true, invoke: async () => ({ items: ['y'.repeat(2000)] })
  });
  assert.match(result.error, /shorter/);
  const controller = new AbortController();
  let continued = false;
  const paused = fake(async (_, emit, invoke) => {
    await invoke('read', 'memory.search', {});
    continued = true;
    return 'late';
  });
  await run([], 'task', new Map([['101', paused]]), '101', {
    signal: controller.signal, toolsFixture: true, invoke: async () => { controller.abort(); return {}; }
  });
  assert.equal(continued, false);
});

test('complete content and original equality, including failed checks', () => {
  const { check, fingerprint } = service.contentPolicy({
    C2_FINGERPRINT_KEY: 'a'.repeat(64), C2_LITERALS: '["synthetic-only"]'
  });
  const capture = value => { if (value.includes('synthetic-only')) throw Error('Leak'); };
  assert.throws(() => capture('control: synthetic-only'), /Leak/);
  for (const value of ['synthetic-only', 'ghp_synthetic123', 'github_pat_synthetic_123',
    'password: "private phrase"', 'token=private', 'api-key: private', 'Authorization: Bearer private',
    'key: -----BEGIN PRIVATE KEY-----\nprivate\n-----END PRIVATE KEY-----',
    'password: Bearer private', 'token=ghp_synthetic-onlyprivate',
    '-----BEGIN RSA PRIVATE KEY-----\nprivate\n-----END RSA PRIVATE KEY-----']) {
    const safe = check('x'.repeat(1020) + value);
    capture(safe);
    assert.doesNotMatch(safe, /synthetic|private/);
    assert.match(safe, /\[redacted\]/);
  }
  assert.equal(check('token=first'), check('token=second'));
  assert.notEqual(fingerprint('first'), fingerprint('second'));
  assert.throws(() => check('\ud800'), /Content withheld/);
  const snippet = tools.bounded(check, [{ text: 'x'.repeat(1020) + 'synthetic-only' + 'x'.repeat(9000) }]);
  assert.ok(snippet.incomplete);
  assert.doesNotMatch(snippet.items[0].text, /synt/);
});

test('independent SDK calls overlap, abort one and deliver its delayed callback last', async t => {
  const gates = [Promise.withResolvers(), Promise.withResolvers()];
  const started = [], canceled = [], observed = [];
  const controller = new AbortController();
  const calls = gates.map(({ promise }, i) => run([], 'task', new Map([['101', fake(() => {
    started.push(i);
    return promise;
  }, [], () => canceled.push(i))]]), '101', {
    signal: i ? undefined : controller.signal,
    dispatched: () => observed.push(`send:${i}`),
    cancelled: () => observed.push(`abort:${i}`)
  }));
  await t.waitFor(() => assert.deepEqual(started, [0, 1]));
  controller.abort();
  gates[1].resolve('second');
  assert.deepEqual(await calls[1], { reply: 'second' });
  gates[0].resolve('late');
  assert.ok((await calls[0]).error);
  assert.deepEqual(canceled, [0]);
  assert.deepEqual(observed, ['send:0', 'send:1', 'abort:0']);
});

test('only explicit fixture questions, saved answers count toward serialized limit', async () => {
  const clients = new Map([['101', fake(() => ({ question: 'Which?' }))]]);
  assert.ok((await run([], 'ask', clients, '101')).error);
  assert.deepEqual(await run([], 'task', clients, '101', { questions: true }), { question: 'Which?' });
  assert.deepEqual(await generate([], 'ask', fake(() => '{"question":"Which?"}')), { reply: '{"question":"Which?"}' });
  assert.match((await run([], 'task', clients, '101', { answers: ['x'.repeat(16384)] })).error, /shorter/);
});

test('shared startup requires explicit stand-ins and verified numeric candidates', async () => {
  const env = { C2_OAUTH: 'standin', C2_SDK: 'standin', C2_IDS: '1,2,3,4,5,6,7,8,9,10',
    C2_COPILOT_GRANTS: 'standin', C2_REPOSITORY_GRANTS: 'standin', C2_FINGERPRINT_KEY: 'a'.repeat(64) };
  assert.throws(() => service.shared({ ...env, C2_FINGERPRINT_KEY: '' }));
  for (const change of [{ C2_OAUTH: '' }, { C2_SDK: 'live' }, { C2_COPILOT_GRANTS: '' }, { C2_REPOSITORY_GRANTS: '' }, { C2_IDS: '1,2,3,4,5,6,7,8,9,1' },
    { C2_IDS: '1,2,3,4,5,6,7,8,9,name' }, { C2_IDS: '1' }]) {
    assert.throws(() => service.shared({ ...env, ...change }), /stand-ins/);
  }
  const ordinary = service.shared(env);
  assert.deepEqual(ordinary.identity.initial, ['1','2']);
  const authorize = ordinary.identity.authorize;
  assert.doesNotThrow(() => authorize('1', 'repository', 'sample', 'merge'));
  const scopes = ordinary.identity.repository.get('1').get('sample');
  for (const wrong of [{ author: '2' }, { service: 'copilot' }, { repo: 'broken-test' }, { op: 'open' }]) {
    scopes.set('merge', { author: '1', service: 'repository', repo: 'sample', op: 'merge', ...wrong });
    assert.throws(() => authorize('1', 'repository', 'sample', 'merge'), /Repository denied/);
  }
  for (const args of [['name','copilot',null,'generate'],['1','wrong','sample','merge'],
    ['1','repository','unknown','merge'], ['1','repository','sample','delete'], ['1','copilot','sample','merge']])
    assert.throws(() => authorize(...args));
  const text = 'ask a question?';
  assert.match((await run([], text, ordinary.clients, '1', ordinary)).reply, /ask a question/);
  const fixture = service.shared({ ...env, C2_QUESTIONS: 'fixture' });
  const { question } = await run([], text, fixture.clients, '1', fixture);
  assert.ok(question);
  const result = await run([], text, fixture.clients, '1', { ...fixture, answers: [{ question, answer: 'blue' }] });
  assert.match(result.reply, /blue/);
});

test('deny permissions and tools, preserve complete text history', async () => {
  const history = [{ text: 'first', reply: 'detail' }];
  const result = await generate(history, 'next', fake(input => {
    assert.deepEqual(input, { history, text: 'next' });
    return 'ok';
  }));
  assert.deepEqual(result, { reply: 'ok' });
});

test('missing saved author cannot select another client', async () => {
  const clients = new Map([['101', fake(() => 'wrong')]]);
  assert.match((await run([], 'x', clients, '102')).error, /author/);
});

test('stored repository tool offers only read_stored_repository and does not hardcode the row', async () => {
  const seen = [];
  const disposable = { branch: 'topic/demo', sha: 'ab'.repeat(20), readme: 'docs/README.md' };
  const client = () => ({
    async createSession(config) {
      seen.push(config);
      const tool = config.tools.find(item => item.name === 'read_stored_repository');
      return {
        sessionId: 'sdk-stored',
        rpc: { tools: {
          async initializeAndValidate() {},
          async getCurrentMetadata() { return { tools: [{ name: 'read_stored_repository' }] }; }
        } },
        on() {},
        async abort() {},
        async sendAndWait() {
          const value = await tool.handler({});
          return { data: { content: JSON.stringify(value) } };
        }
      };
    },
    async deleteSession() {},
    async stop() {}
  });
  const { check } = service.contentPolicy({ C2_FINGERPRINT_KEY: 'e'.repeat(64) });
  const result = await run([], 'Use only read_stored_repository and return its stored result.', new Map([['101', options => {
    assert.equal(options.gitHubToken === 'secret-grant', true);
    assert.equal(options.useLoggedInUser, false);
    return client();
  }]]), '101', {
    grant: 'secret-grant', check, storedTool: async () => disposable
  });
  assert.equal(result.reply, JSON.stringify(disposable));
  assert.deepEqual(result.stored, disposable);
  assert.equal(result.tool.invocations, 1);
  assert.equal(seen[0].tools.some(item => item.name === 'write_workspace_file'), false);
  assert.deepEqual(seen[0].availableTools, ['read_stored_repository']);
  assert.deepEqual(seen[0].excludedTools, ['builtin:*', 'mcp:*']);
  assert.equal(seen[0].onPermissionRequest({ kind: 'custom-tool', toolName: 'read_stored_repository', toolCallId: 'once' }).kind, 'approve-once');
  assert.equal(seen[0].onPermissionRequest({ kind: 'custom-tool', toolName: 'read_stored_repository', toolCallId: 'once' }).kind, 'denied-interactively-by-user');
  assert.equal(seen[0].onPermissionRequest({ kind: 'custom-tool', toolName: 'write_workspace_file' }).kind, 'denied-interactively-by-user');
  assert.equal(seen[0].hooks.onPreToolUse({ toolName: 'read_stored_repository' }).permissionDecision, 'deny');
  assert.equal(JSON.stringify(result).includes('secret-grant'), false);
  const rejected = Error('private token=secret-grant');
  rejected.status = 401;
  const denied = await run([], 'Use only read_stored_repository and return its stored result.', new Map([['101', () => { throw rejected; }]]), '101', {
    grant: 'secret-grant', check, storedTool: async () => disposable
  });
  assert.equal(denied.signIn, true);
  assert.equal(JSON.stringify(denied).includes('secret-grant'), false);
  assert.equal(JSON.stringify(denied).includes('private'), false);
});

test('author-bound clients keep the grant on the client and one confined tool', async () => {
  const { acceptCopilotGrant } = await import('../src/identity/index.js');
  const { writeWorkspaceFile, createWorkspace, removeWorkspace, readWorkspaceBytes, liveBody } = await import('../src/sessions/workspace-file.js');
  assert.equal(acceptCopilotGrant({ revoked: false, admitted: false, bound: true, version: 'v', grant: 'secret-grant' }), null);
  const accepted = acceptCopilotGrant({ revoked: false, admitted: true, bound: true, version: 'v1', grant: 'secret-grant' });
  assert.equal(accepted.version, 'v1');
  assert.equal(accepted.grant === 'secret-grant', true);
  const seen = [];
  const client = () => ({
    async createSession(config) {
      seen.push(config);
      const tool = config.tools.find(item => item.name === 'write_workspace_file');
      return {
        sessionId: 'sdk-author',
        rpc: { tools: {
          async initializeAndValidate() {},
          async getCurrentMetadata() { return { tools: [{ name: 'write_workspace_file' }] }; }
        } },
        on() {},
        async abort() {},
        async sendAndWait() {
          await tool.handler({ path: 'c2-v19-tool.txt', content: liveBody });
          return { data: { content: 'wrote token=secret-grant' } };
        }
      };
    },
    async deleteSession() {},
    async stop() {}
  });
  const workspace = createWorkspace();
  const { check } = service.contentPolicy({ C2_FINGERPRINT_KEY: 'c'.repeat(64), C2_LITERALS: '["secret-grant"]' });
  try {
    const result = await run([], 'write the workspace file', new Map([['101', options => {
      assert.equal(options.gitHubToken === 'secret-grant', true);
      assert.equal(options.useLoggedInUser, false);
      assert.equal(options.env, undefined);
      assert.notEqual(options.baseDirectory, workspace);
      return client(options);
    }]]), '101', {
      grant: 'secret-grant', check, workspace,
      fileTool: args => writeWorkspaceFile(workspace, args, check)
    });
    assert.equal(result.reply.includes('secret-grant'), false);
    assert.equal(seen[0].gitHubToken, undefined);
    assert.equal(seen[0].gitHubTokenProvider, undefined);
    assert.deepEqual(seen[0].availableTools, ['write_workspace_file']);
    assert.deepEqual(seen[0].excludedTools, ['builtin:*', 'mcp:*']);
    assert.equal(seen[0].tools[0].skipPermission, undefined);
    assert.deepEqual(seen[0].onPermissionRequest({ kind: 'custom-tool', toolName: 'write_workspace_file' }), { kind: 'approve-once' });
    assert.equal(Object.hasOwn(seen[0].onPermissionRequest({ kind: 'custom-tool', toolName: 'write_workspace_file' }), 'approvedInteractively'), false);
    assert.equal(seen[0].onPermissionRequest({ kind: 'custom-tool', toolName: 'write_workspace_files' }).kind, 'denied-interactively-by-user');
    assert.equal(seen[0].hooks.onPreToolUse({ toolName: 'write_workspace_file' }).permissionDecision, 'allow');
    assert.equal(seen[0].hooks.onPreToolUse({}).permissionDecision, 'deny');
    assert.equal((await readWorkspaceBytes(workspace, 'c2-v19-tool.txt')).equals(Buffer.from(liveBody)), true);
  } finally { removeWorkspace(workspace); }
});

test('v1.18 invocation asks once and writes only after that callback', async () => {
  const { writeWorkspaceFile, createWorkspace, removeWorkspace, createPermissionWorkspace, removePermissionWorkspace,
    readWorkspaceBytes, permissionFile, permissionBody, permissionInvocation, permissionPrompt } = await import('../src/sessions/workspace-file.js');
  const seen = [];
  function client(drive) {
    return () => ({
      async createSession(config) {
        seen.push(config);
        const tool = config.tools.find(item => item.name === 'write_workspace_file');
        return {
          sessionId: 'sdk-permission',
          rpc: { tools: {
            async initializeAndValidate() {},
            async getCurrentMetadata() { return { tools: [{ name: 'write_workspace_file' }] }; }
          } },
          on() {},
          async abort() {},
          async sendAndWait() {
            if (drive) await drive(config, tool);
            return { data: { content: 'done token=secret-grant' } };
          }
        };
      },
      async deleteSession() {},
      async stop() {}
    });
  }
  const workspace = createPermissionWorkspace();
  const legacy = createWorkspace();
  const { check } = service.contentPolicy({ C2_FINGERPRINT_KEY: 'f'.repeat(64), C2_LITERALS: '["secret-grant"]' });
  try {
    const legacyResult = await run([], permissionPrompt, new Map([['101', client()]]), '101', {
      grant: 'secret-grant', check, workspace: legacy, fileTool: args => writeWorkspaceFile(legacy, args, check)
    });
    assert.equal(legacyResult.callback, undefined);
    assert.equal(seen.at(-1).hooks.onPreToolUse({ toolName: 'write_workspace_file' }).permissionDecision, 'allow');
    const result = await run([], 'unrelated text', new Map([['101', options => {
      assert.equal(options.gitHubToken === 'secret-grant', true);
      assert.equal(options.useLoggedInUser, false);
      return client(async (config, tool) => {
        const ask = config.hooks.onPreToolUse({ toolName: 'write_workspace_file', toolCallId: 'fresh', toolArgs: {} });
        assert.equal(ask.permissionDecision, 'ask');
        assert.equal(config.hooks.onPreToolUse({ toolName: 'shell', toolCallId: 'other' }).permissionDecision, 'deny');
        const approved = config.onPermissionRequest({ kind: 'custom-tool', toolName: 'write_workspace_file', toolCallId: 'fresh' });
        assert.deepEqual(approved, { kind: 'approve-once' });
        await tool.handler({ path: permissionFile, content: permissionBody });
      })();
    }]]), '101', {
      grant: 'secret-grant', check, workspace, invocation: permissionInvocation,
      fileTool: args => writeWorkspaceFile(workspace, args, check)
    });
    assert.equal(result.reply.includes('secret-grant'), false);
    assert.equal(result.callback.decision, 'ask');
    assert.equal(result.callback.approved, 1);
    assert.equal(result.tool.invocations, 1);
    assert.equal(result.responded, true);
    assert.equal(JSON.stringify(result).includes('secret-grant'), false);
    assert.equal(seen.at(-1).tools[0].skipPermission, undefined);
    assert.equal((await readWorkspaceBytes(workspace, permissionFile)).equals(Buffer.from(permissionBody)), true);
    const gate = seen.at(-1);
    assert.equal(gate.onPermissionRequest({ kind: 'custom-tool', toolName: 'write_workspace_file', toolCallId: 'fresh' }).kind, 'denied-interactively-by-user');
    assert.equal(gate.onPermissionRequest({ kind: 'shell', toolName: 'write_workspace_file', toolCallId: 'fresh' }).kind, 'denied-interactively-by-user');
    assert.equal(gate.onPermissionRequest(null).kind, 'denied-interactively-by-user');
    assert.equal(gate.onPermissionRequest({ kind: 'custom-tool', toolName: 'write_workspace_file', toolCallId: 'stale' }).kind, 'denied-interactively-by-user');
    assert.equal(gate.hooks.onPreToolUse({ toolName: 'write_workspace_file', toolCallId: 'late' }).permissionDecision, 'deny');
    await gate.tools[0].handler({ path: permissionFile, content: permissionBody });
    await gate.tools[0].handler({ path: '../c2-v118-permission.txt', content: permissionBody });
    assert.equal((await readWorkspaceBytes(workspace, permissionFile)).equals(Buffer.from(permissionBody)), true);
    assert.equal(removeWorkspace(workspace), undefined);
    assert.equal((await readWorkspaceBytes(workspace, permissionFile)).equals(Buffer.from(permissionBody)), true);
    const skipped = createPermissionWorkspace();
    const silent = await run([], 'unrelated text', new Map([['101', client(async (_config, tool) => {
      await tool.handler({ path: permissionFile, content: permissionBody });
    })]]), '101', {
      grant: 'secret-grant', check, workspace: skipped, invocation: permissionInvocation,
      fileTool: args => writeWorkspaceFile(skipped, args, check)
    });
    assert.equal(silent.callback.decision, 'deny');
    assert.equal(silent.callback.approved, 0);
    assert.equal(silent.tool.invocations, 1);
    assert.equal(await readWorkspaceBytes(skipped, permissionFile), null);
    const malformed = seen.at(-1);
    assert.equal(malformed.onPermissionRequest({ kind: 'custom-tool' }).kind, 'denied-interactively-by-user');
    assert.equal(malformed.onPermissionRequest([]).kind, 'denied-interactively-by-user');
    assert.equal(malformed.hooks.onPreToolUse({ toolName: 'write_workspace_file' }).permissionDecision, 'deny');
    const wrong = createPermissionWorkspace();
    await run([], 'unrelated text', new Map([['101', client(async (config, tool) => {
      config.hooks.onPreToolUse({ toolName: 'write_workspace_file', toolCallId: 'fresh' });
      config.onPermissionRequest({ kind: 'custom-tool', toolName: 'write_workspace_file', toolCallId: 'fresh' });
      await tool.handler({ path: permissionFile, content: 'secret-grant\n' });
      await tool.handler({ path: 'nested/other.txt', content: permissionBody });
    })]]), '101', {
      grant: 'secret-grant', check, workspace: wrong, invocation: permissionInvocation,
      fileTool: args => writeWorkspaceFile(wrong, args, check)
    });
    assert.equal(await readWorkspaceBytes(wrong, permissionFile), null);
    assert.equal(await readWorkspaceBytes(wrong, 'nested/other.txt'), null);
    const broken = createPermissionWorkspace();
    const failed = await run([], 'unrelated text', new Map([['101', () => ({
      async createSession() {
        return {
          sessionId: 'sdk-permission',
          rpc: { tools: {
            async initializeAndValidate() {},
            async getCurrentMetadata() { return { tools: [{ name: 'write_workspace_file' }] }; }
          } },
          on() {}, async abort() {},
          async sendAndWait() { throw Error('lost token=secret-grant'); }
        };
      },
      async deleteSession() {}, async stop() {}
    })]]), '101', {
      grant: 'secret-grant', check, workspace: broken, invocation: permissionInvocation,
      fileTool: () => { throw Error('must not write'); }
    });
    assert.equal(failed.responded, false);
    assert.equal(JSON.stringify(failed).includes('secret-grant'), false);
    assert.equal(await readWorkspaceBytes(broken, permissionFile), null);
    removePermissionWorkspace(skipped);
    removePermissionWorkspace(wrong);
    removePermissionWorkspace(broken);
    assert.equal(await readWorkspaceBytes(skipped, permissionFile), null);
  } finally {
    removePermissionWorkspace(workspace);
    removeWorkspace(legacy);
  }
});

test('v1.19 invocation asks once and returns the stored entry only after that callback', async () => {
  const { sharedBody, sharedInvocation, sharedPrompt, toolName } = await import('../src/sessions/shared-entry.js');
  const { sharedInvocation: modelInvocation, sharedToolName } = await import('../src/model/index.js');
  assert.equal(modelInvocation, sharedInvocation);
  assert.equal(sharedToolName, toolName);
  const seen = [];
  let writes = 0;
  const stored = { id: 'c2-shared-run', text: sharedBody, author: '101', version: 1, runId: 'run-1', sessionId: 'session-1' };
  function client(drive) {
    return () => ({
      async createSession(config) {
        seen.push(config);
        return {
          sessionId: 'sdk-shared',
          rpc: { tools: {
            async initializeAndValidate() {},
            async getCurrentMetadata() { return { tools: [{ name: toolName }] }; }
          } },
          on() {}, async abort() {},
          async sendAndWait() {
            if (drive) await drive(config);
            return { data: { content: 'done token=secret-grant' } };
          }
        };
      },
      async deleteSession() {}, async stop() {}
    });
  }
  const { check } = service.contentPolicy({ C2_FINGERPRINT_KEY: 'e'.repeat(64), C2_LITERALS: '["secret-grant"]' });
  function entryTool() {
    writes += 1;
    assert.equal(arguments.length, 0);
    return stored;
  }
  const legacy = await run([], sharedPrompt, new Map([['101', client()]]), '101', {
    grant: 'secret-grant', check, workspace: 'c2-legacy', fileTool: () => ({ ok: true })
  });
  assert.equal(legacy.callback, undefined);
  assert.equal(seen.at(-1).hooks.onPreToolUse({ toolName: 'write_workspace_file' }).permissionDecision, 'allow');
  assert.equal(seen.at(-1).tools.some(item => item.name === toolName), false);
  const result = await run([], 'unrelated text', new Map([['101', options => {
    assert.equal(options.gitHubToken === 'secret-grant', true);
    assert.equal(options.useLoggedInUser, false);
    assert.equal(Object.hasOwn(options, 'skipPermission'), false);
    return client(async config => {
      assert.equal(config.tools[0].skipPermission, undefined);
      assert.deepEqual(config.availableTools, [toolName]);
      assert.deepEqual(config.tools[0].parameters.properties, {});
      assert.equal(config.systemMessage.content.includes('write_workspace_file'), false);
      assert.equal(config.hooks.onPreToolUse({ toolName, toolCallId: 'fresh' }).permissionDecision, 'ask');
      assert.equal(config.hooks.onPreToolUse({ toolName: 'write_workspace_file', toolCallId: 'other' }).permissionDecision, 'deny');
      assert.equal(config.hooks.onPreToolUse({ toolName: 'shell', toolCallId: 'shell' }).permissionDecision, 'deny');
      const approved = config.onPermissionRequest({ kind: 'custom-tool', toolName, toolCallId: 'fresh' });
      assert.deepEqual(approved, { kind: 'approve-once' });
      const echoed = await config.tools[0].handler({ text: sharedBody });
      assert.deepEqual(echoed, { error: 'denied' });
      assert.equal(writes, 0);
      const again = config.hooks.onPreToolUse({ toolName, toolCallId: 'second' });
      assert.equal(again.permissionDecision, 'deny');
    })();
  }]]), '101', { grant: 'secret-grant', check, invocation: sharedInvocation, entryTool });
  assert.equal(writes, 0);
  assert.equal(result.callback.decision, 'ask');
  assert.equal(result.tool.invocations, 1);
  assert.equal(result.stored, null);
  assert.equal(JSON.stringify(result).includes('secret-grant'), false);
  const gate = seen.at(-1);
  assert.equal(gate.onPermissionRequest({ kind: 'custom-tool', toolName, toolCallId: 'fresh' }).kind, 'denied-interactively-by-user');
  assert.equal(gate.onPermissionRequest({ kind: 'shell', toolName, toolCallId: 'fresh' }).kind, 'denied-interactively-by-user');
  assert.equal(gate.onPermissionRequest(null).kind, 'denied-interactively-by-user');
  assert.equal(gate.onPermissionRequest({ kind: 'custom-tool', toolName, toolCallId: 'stale' }).kind, 'denied-interactively-by-user');
  assert.equal(gate.hooks.onPreToolUse({ toolName, toolCallId: 'late' }).permissionDecision, 'deny');
  const committed = await run([], 'unrelated text', new Map([['101', client(async config => {
    config.hooks.onPreToolUse({ toolName, toolCallId: 'fresh' });
    config.onPermissionRequest({ kind: 'custom-tool', toolName, toolCallId: 'fresh' });
    const value = await config.tools[0].handler({});
    assert.equal(value, stored);
    assert.notEqual(value.text, undefined);
  })]]), '101', { grant: 'secret-grant', check, invocation: sharedInvocation, entryTool });
  assert.equal(writes, 1);
  assert.equal(committed.stored, stored);
  assert.equal(committed.callback.approved, 1);
  assert.equal(committed.responded, true);
  const late = seen.at(-1).tools[0];
  await late.handler({});
  assert.equal(writes, 1);
  let built = 0;
  const missing = await run([], sharedPrompt, new Map([['101', () => { built += 1; throw Error('must not build'); }]]), '101', {
    grant: 'secret-grant', check, invocation: sharedInvocation
  });
  assert.equal(built, 0);
  assert.match(missing.error, /unavailable|sign-in/i);
});

test('author-bound failures stay closed and do not leak SDK diagnostics', async () => {
  const { createWorkspace, removeWorkspace, writeWorkspaceFile, readWorkspaceBytes } = await import('../src/sessions/workspace-file.js');
  const workspace = createWorkspace();
  const outside = createWorkspace();
  const { check } = service.contentPolicy({ C2_FINGERPRINT_KEY: 'd'.repeat(64), C2_LITERALS: '["secret-grant"]' });
  const rejected = Error('private token=secret-grant');
  rejected.status = 401;
  try {
    const denied = await run([], 'write the workspace file', new Map([['101', () => { throw rejected; }]]), '101', {
      grant: 'secret-grant', check, workspace, fileTool: () => ({ ok: true })
    });
    assert.equal(denied.signIn, true);
    assert.equal(JSON.stringify(denied).includes('secret-grant'), false);
    assert.equal(JSON.stringify(denied).includes('private'), false);
    const inventory = await run([], 'write the workspace file', new Map([['101', () => ({
      async createSession() {
        return {
          sessionId: 'sdk-author',
          rpc: { tools: { async initializeAndValidate() {}, async getCurrentMetadata() { return { tools: ['shell'] }; } } },
          on() {}, async abort() {}, async sendAndWait() { return { data: { content: 'no' } }; }
        };
      },
      async deleteSession() {}, async stop() {}
    })]]), '101', { grant: 'secret-grant', check, workspace, fileTool: () => ({ ok: true }) });
    assert.match(inventory.error, /tools/);
    assert.deepEqual(await writeWorkspaceFile(workspace, { path: '../outside.txt', content: 'x\n' }, check), { error: 'Invalid' });
    assert.equal((await writeWorkspaceFile(workspace, { path: outside, content: 'x\n' }, check)).error, 'Invalid');
    const signal = AbortSignal.abort();
    assert.deepEqual(await writeWorkspaceFile(workspace, { path: 'c2-v19-tool.txt', content: 'archon-lite c2 v1.9 tool\n' }, check, signal), { error: 'Unavailable' });
    assert.equal(await readWorkspaceBytes(workspace, 'c2-v19-tool.txt'), null);
  } finally {
    removeWorkspace(workspace);
    removeWorkspace(outside);
  }
});

test('unsafe configuration, access failure and overflow fail closed', async () => {
  assert.match((await generate([], 'x', fake(() => 'bad\0reply'))).error, /sign-in/);
  let calls = 0;
  const count = () => { calls++; return 'unexpected'; };
  for (const offered of [null, ['shell']]) {
    assert.match((await generate([], 'x', fake(count, offered))).error, /tools/);
  }
  const broken = options => {
    const client = fake(count)(options);
    const create = client.createSession;
    client.createSession = async config => {
      const session = await create(config);
      session.rpc.tools.initializeAndValidate = () => { throw Error('private'); };
      return session;
    };
    return client;
  };
  assert.match((await generate([], 'x', broken)).error, /tools/);
  assert.match((await generate([{ text: 'x'.repeat(20000), reply: 'y' }], 'x', fake(count))).error, /shorter/);
  assert.equal(calls, 0);
  for (const factory of [() => { throw Error('private'); }, fake(() => { throw Error('private'); })]) {
    const { error } = await generate([], 'x', factory);
    assert.match(error, /sign-in/);
    assert.doesNotMatch(error, /private/);
  }
  for (const type of ['session.truncation', 'session.compaction_start']) {
    const result = await generate([], 'x', fake((_, emit) => {
      emit({ type });
      return 'partial';
    }));
    assert.match(result.error, /shorter/);
  }
});

test('a tool execution or SDK session error invalidates any partial answer', async () => {
  for (const type of ['tool.execution_start', 'session.error']) {
    const result = await generate([], 'x', fake((_, emit) => {
      emit({ type });
      return 'partial';
    }));
    assert.ok(result.error);
    assert.equal(result.reply, undefined);
  }
});

test('A-06 occupied suffixes remain reserved', () => {
  assert.equal(uniquePath('docs/report.md', new Set(['docs/report.md', 'docs/report-2.md'])), 'docs/report-3.md');
});

test('A-05/A-06 inert Markdown and static HTML', () => {
  const html = markdown('<script>evil</script> ![no](https://image.invalid) [bad](javascript:evil) [file](file:///a) [no](/claim) [a](http://a.test) [b](https://b.test) [c](mailto:c@example.org)');
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script|<img|href="(?!https?:|mailto:)/);
  assert.equal(html.match(/target="_blank"/g).length, 3);
  const preview = staticHtml('<meta http-equiv="refresh"><form><input></form><a href="/claim">x</a><script>evil</script>');
  assert.doesNotMatch(preview, /<meta|<form|<input|href|<script/);
  const links = staticHtml('<a href="report.md">report</a><a href="../../../logout">bad</a>', '/sessions/a/files/index.html');
  assert.match(links, /href="\/sessions\/a\/files\/report.md"/);
  assert.doesNotMatch(links, /logout/);
});
