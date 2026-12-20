import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { request, type RequestOptions } from 'node:https';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { openOAuthGrantStore } from '../src/conversation/oauth-grant-store.ts';
import { oauthAccountActor, openOAuthWorkspaceReads } from '../src/conversation/workspace-store.ts';
import { createCopilotAccessRunner } from '../src/model/copilot-access.ts';
import { oauthAdmission } from '../src/server/oauth-admission.ts';
import { listenOAuth, oauthOrigin } from '../src/server/oauth-http.ts';
import { githubOAuth } from '../src/server/oauth-provider.ts';
import { createOAuthValidationQueue } from '../src/server/oauth-validation-queue.ts';
import { createOAuthValidationSlot } from '../src/server/oauth-validation-slot.ts';
import { createOAuthValidationStore, fixedValidationContent } from '../src/server/oauth-validation-store.ts';
import { oauthValidationRoutes } from '../src/server/start-oauth.ts';
import { assertFree, disposablePostgres, inspectWorkspace, sql } from './c4-postgres.ts';

const alice = 51274745;
const bob = 371530974;
const login = 'fixture-author';
const token = (id: number) => `synthetic_${id}`;
const cookie = (kind: string, value: string) => `__Host-c4-oauth-${kind}=${value}`;
const input = (requestId: string, content = fixedValidationContent) => JSON.stringify({ requestId, content });

function client(cert: Buffer) {
  return (path: string, headers: RequestOptions['headers'] = {}, method = 'GET', body?: string) => {
    const response = Promise.withResolvers<{ status: number | undefined; text: string; cookies: string[] }>();
    const req = request(new URL(path, oauthOrigin), { ca: cert, agent: false, method, headers }, res => {
      res.setEncoding('utf8');
      let text = '';
      res.on('data', chunk => { text += chunk; });
      res.on('error', response.reject);
      res.on('end', () => response.resolve({ status: res.statusCode, text, cookies: res.headers['set-cookie'] ?? [] }));
    });
    req.on('error', response.reject);
    req.setTimeout(12_000, () => req.destroy(new Error('Controlled HTTPS timeout')));
    req.end(body);
    return { done: response.promise, disconnect: () => req.destroy() };
  };
}

function sdkDouble(parent: string, send: (id: number) => Promise<void>) {
  const auth = { host: 'https://github.com', login, authType: 'token' as const, isAuthenticated: true };
  return createCopilotAccessRunner(async () => ({
    parent, sdkVersion: '2.0.13-preview.3',
    async supervise(_control, _root, args) {
      return { path: '/synthetic/not-executed', args, async retire() {} };
    },
  }), options => ({
    async start() {},
    async stop() { return []; },
    async getStatus() { return { version: '1.0.129', protocolVersion: 4 }; },
    async getAuthStatus() { return auth; },
    async createSession(session) {
      const id = [alice, bob].find(id => token(id) === session.github?.token);
      assert.ok(id);
      assert.deepEqual(options.github, { token: token(id), useLoggedInUser: false });
      return {
        permissionModeResult: { success: true, mode: 'manual' },
        rpc: {
          gitHubAuth: { getStatus: async () => ({ ...auth, hasGitHubToken: true }) },
          account: { getActive: async () => ({
            ...auth, kind: 'gitHub', accountId: 'fixture', supportsInference: true, authSource: 'token',
          }) },
          tools: { initializeAndValidate: async () => ({}), getCurrentMetadata: async () => ({ tools: [] }) },
          mcp: { list: async () => ({ servers: [] }), listConfigured: async () => ({ servers: [] }) },
          permissions: { getMode: async () => ({ mode: 'manual' }), getAllowAll: async () => ({
            active: false, autoApproval: false, storedAutoApproval: false, runtimeOverride: false,
            baseline: { tools: false, paths: false, urls: false },
          }) },
          metadata: {
            snapshot: async () => ({ workingDirectory: session.workingDirectory ?? '', sessionId: 'fixture', startTime: '',
              modifiedTime: '', isRemote: false, alreadyInUse: false, workspacePath: null, currentMode: 'interactive',
              sessionLimits: null }),
            getWorkingDirectoryContext: async ({ cwd }) => ({ cwd }),
          },
        },
        async sendAndWait({ prompt }) {
          assert.equal(prompt, 'Reply with the single word OK.');
          await send(id);
          return { id: 'reply', timestamp: '', parentId: null, type: 'assistant.message',
            data: { messageId: 'reply', content: 'private synthetic reply' } };
        },
      };
    },
  }));
}

test('real HTTPS protects submission, author lookup and shared durable state', { timeout: 90_000 }, async () => {
  await assertFree('0.0.0.0', 4434);
  const db = await disposablePostgres();
  let owner: Awaited<ReturnType<typeof openOAuthGrantStore>> | undefined;
  let queue: ReturnType<typeof createOAuthValidationQueue> | undefined;
  let app: Awaited<ReturnType<typeof listenOAuth>> | undefined;
  const allowReply = Promise.withResolvers<void>();
  const releaseAcknowledgment = Promise.withResolvers<void>();
  try {
    const { settings, settingsFile } = db;
    const root = dirname(settingsFile);
    const keyFile = join(root, 'oauth.key'), key = randomBytes(32);
    await writeFile(keyFile, key, { mode: 0o600, flag: 'wx' });
    execFileSync(process.execPath, ['src/server/oauth-provision.ts'], {
      env: { ...process.env, C4_DATABASE_FILE: settingsFile, C4_OAUTH_KEY_FILE: keyFile }, timeout: 12_000, stdio: 'pipe',
    });
    const reads = await openOAuthWorkspaceReads(settings);
    const workspace = await inspectWorkspace(settings);
    const sessionId: string = workspace.sessions[0].id;
    const path = `/api/sessions/${sessionId}/copilot-validation`;
    const reconcile = `${path}/reconcile`;
    const query = (statement: string, values: unknown[] = []) => sql(settings, connection => connection.query(statement, values));
    const rows = async () => (await query(`SELECT account_id, request_id, session_id, generation, repository_id, repository, content
      FROM public.c4_oauth_validation ORDER BY ordinal`)).rows;
    const runtime = join(root, 'runtime');
    await mkdir(runtime, { mode: 0o700 });
    const certFile = join(root, 'cert.pem'), tlsFile = join(root, 'key.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=controlled', '-addext', `subjectAltName=IP:${new URL(oauthOrigin).hostname}`,
      '-keyout', tlsFile, '-out', certFile], { timeout: 10_000, stdio: 'pipe' });
    const [cert, tlsKey] = await Promise.all([readFile(certFile), readFile(tlsFile)]);
    const https = client(cert);
    const get = (url: string, cookies = '') => https(url, { Cookie: cookies }).done;
    const post = (url: string, cookies = '', body?: string, extra?: Record<string, string>) => https(url, {
      Cookie: cookies, Origin: oauthOrigin, ...(body ? {
        'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)),
      } : {}), ...extra,
    }, 'POST', body);
    let unexpected = 0, outage = false, offset = 0;
    const provider = githubOAuth(async (url, init) => {
      const id = [alice, bob].find(id => new Headers(init?.headers).get('authorization') === `Bearer ${token(id)}`);
      if (url !== 'https://api.github.com/user' || !id || init?.method !== 'GET' || init.redirect !== 'error') {
        unexpected++;
        return new Response(null, { status: 500 });
      }
      return outage ? new Response(null, { status: 503 }) : Response.json({ id, login });
    });
    const grants = owner = await openOAuthGrantStore(settings, key);
    const first = await grants.commit(alice, token(alice));
    const second = await grants.commit(bob, token(bob));
    const store = createOAuthValidationStore(grants);
    const sendStarted = Promise.withResolvers<void>();
    const acknowledgedAtServer = Promise.withResolvers<void>();
    const sent: number[] = [];
    const slot = createOAuthValidationSlot(root, sdkDouble(runtime, async id => {
      sent.push(id);
      if (id === alice) {
        sendStarted.resolve();
        await allowReply.promise;
      }
    }));
    queue = createOAuthValidationQueue({ store, grants, slot, account: provider.account,
      isAllowed: async (id, session) => !!await reads.read(oauthAccountActor(id), session) });
    const routes = oauthValidationRoutes(queue, store);
    const firstId = randomUUID(), secondId = randomUUID(), missing = randomUUID();
    const timing = { now: () => Date.now() + offset, pause: (ms: number, signal: AbortSignal) =>
      delay(ms, undefined, { signal }) };
    app = await listenOAuth(reads, oauthAdmission(provider, grants, [alice, bob], reads.isMember, timing, { slot }),
      cert, tlsKey, { ...routes, async submit(binding) {
        const result = await routes.submit(binding);
        if (binding.requestId === firstId && binding.accountId === alice) {
          acknowledgedAtServer.resolve();
          await releaseAcknowledgment.promise;
        }
        return result;
      } });
    const recover = async (secret: string) => {
      const home = await get('/');
      const browser = home.cookies[0].split(';')[0];
      const response = await post('/auth/device/recover', `${browser}; ${cookie('recovery', secret)}`).done;
      assert.equal(response.text, '{"status":"signed_in"}');
      return [browser, ...response.cookies.map(value => value.split(';')[0])];
    };
    const a = await recover(first.secret), b = await recover(second.secret);
    const author = a.join('; '), peer = b.join('; ');
    assert.equal((await get(path)).status, 401);
    assert.equal((await post(path, '', input(firstId)).done).status, 401);
    assert.equal((await get(path, [a[0], b[1]].join('; '))).status, 401);
    assert.equal((await get(path, `${author}; ${a[1]}`)).status, 401);
    const initial = await get(path, peer);
    assert.equal(initial.status, 200);
    assert.equal(initial.text, '{"validations":[]}');
    assert.equal((await get(`/api/sessions/${'z'.repeat(24)}/copilot-validation`, peer)).status, 403);
    assert.equal((await get(reconcile, author)).status, 404);
    assert.equal((await post(path, author, input(firstId), { Origin: 'https://wrong.invalid' }).done).status, 403);
    assert.equal((await https(path, { Cookie: author, 'Content-Type': 'application/json',
      'Content-Length': String(input(firstId).length) }, 'POST', input(firstId)).done).status, 403);
    for (const body of [JSON.stringify({ requestId: firstId, content: fixedValidationContent, accountId: bob }),
      input(firstId, 'send-unfixed'), input(firstId, 'free text'), input('bad'), '{',
      `{"requestId":"${firstId}","requestId":"${secondId}"}`, ' '.repeat(257)]) {
      assert.equal((await post(path, author, body).done).status, 400);
    }
    assert.equal((await post(path, author, input(firstId), { 'Content-Type': 'text/plain' }).done).status, 400);
    assert.equal((await post(`/api/sessions/${sessionId}/copilot-access`, author, input(firstId)).done).status, 400);
    assert.equal((await post('/api/logout', author, input(firstId)).done).status, 400);
    assert.equal((await post(reconcile, author, input(missing)).done).text, '{"error":{"code":"request_unknown"}}');
    await query('ALTER TABLE public.c4_oauth_validation RENAME TO c4_validation_unreadable');
    assert.equal((await post(reconcile, author, input(missing)).done).text, '{"error":{"code":"storage_unavailable"}}');
    await query('ALTER TABLE public.c4_validation_unreadable RENAME TO c4_oauth_validation');
    await query('DELETE FROM public.c4_membership WHERE actor = $1', [oauthAccountActor(bob)]);
    assert.equal((await get(path, peer)).status, 401);
    assert.equal((await post(path, peer, input(secondId)).done).status, 401);
    assert.equal((await post(reconcile, peer, input(secondId)).done).status, 401);
    await query('INSERT INTO public.c4_membership(workspace_id, actor) VALUES (1, $1)', [oauthAccountActor(bob)]);
    offset = 5 * 60_000;
    outage = true;
    assert.equal((await post(path, author, input(firstId)).done).text, '{"error":{"code":"identity_unavailable"}}');
    outage = false;
    assert.deepEqual(await rows(), []);
    assert.deepEqual(sent, []);

    const lost = post(path, author, input(firstId));
    const noAcknowledgment = assert.rejects(lost.done);
    await Promise.race([acknowledgedAtServer.promise, lost.done.then(() => assert.fail('Expected a committed submission'))]);
    assert.equal((await rows()).length, 1);
    lost.disconnect();
    await noAcknowledgment;
    releaseAcknowledgment.resolve();
    for (let i = 0; i < 80 && !sent.length; i++) await delay(25);
    await Promise.race([sendStarted.promise, delay(2_000).then(() => assert.fail('No queued SDK send'))]);
    assert.equal((await get(path, peer)).text, '{"validations":[{"status":"send_unconfirmed"}]}');
    assert.equal((await post(reconcile, author, input(firstId)).done).text, '{"status":"send_unconfirmed"}');
    assert.equal((await post(reconcile, peer, input(firstId)).done).status, 404);
    assert.equal((await post(reconcile, author, input(firstId, 'copilot-validation-v2')).done).status, 409);
    assert.equal((await post(path, author, input(firstId, 'copilot-validation-v2')).done).status, 409);
    assert.equal((await post(path, author, input(firstId)).done).status, 202);
    assert.equal((await post('/api/logout', author).done).status, 200);
    assert.equal((await get(path, author)).status, 401);
    assert.equal((await post(reconcile, author, input(firstId)).done).status, 401);
    assert.equal((await post(path, author, input(missing)).done).status, 401);
    allowReply.resolve();
    const posted = await post(path, peer, input(secondId)).done;
    assert.equal(posted.status, 202);
    let shared = '';
    for (let i = 0; i < 100; i++) {
      shared = (await get(path, peer)).text;
      if (shared === '{"validations":[{"status":"complete"},{"status":"complete"}]}') break;
      await delay(25);
    }
    assert.equal(shared, '{"validations":[{"status":"complete"},{"status":"complete"}]}');
    assert.deepEqual(sent, [alice, bob]);
    assert.equal((await post(reconcile, peer, input(secondId)).done).text, '{"status":"complete"}');
    assert.deepEqual(await rows(), [
      { account_id: String(alice), request_id: firstId, session_id: sessionId, generation: first.generation,
        repository_id: '1504639944', repository: 'dunalduck0/archon-lite-arena', content: fixedValidationContent },
      { account_id: String(bob), request_id: secondId, session_id: sessionId, generation: second.generation,
        repository_id: '1504658988', repository: 'dunalduck2/archon-lite-arena-bob', content: fixedValidationContent },
    ]);
    offset += 8 * 60 * 60_000;
    assert.equal((await get(path, peer)).status, 401);
    assert.deepEqual(await inspectWorkspace(settings), workspace);
    assert.equal(unexpected, 0);
  } finally {
    allowReply.resolve();
    releaseAcknowledgment.resolve();
    try { await app?.close(); } finally {
      try { await queue?.close(); } finally {
        try { await owner?.close(); } finally { await db.close(); }
      }
    }
    await assertFree('0.0.0.0', 4434);
    await assertFree('127.0.0.1', 4435);
  }
});
