import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { request, type RequestOptions } from 'node:https';
import { createConnection, createServer, type Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { checkServerIdentity } from 'node:tls';
import test from 'node:test';
import pg from 'pg';
import { openOAuthGrantStore } from '../src/conversation/oauth-grant-store.ts';
import { oauthAccountActor, openOAuthWorkspaceReads } from '../src/conversation/workspace-store.ts';
import { createCopilotAccessRunner } from '../src/model/copilot-access.ts';
import { oauthAdmission } from '../src/server/oauth-admission.ts';
import { requireOAuthControlsSchema } from '../src/server/oauth-pending-requests.ts';
import { observePullRequest } from '../src/server/oauth-pr-observation.ts';
import { checkRepositoryMetadata } from '../src/server/oauth-repository-metadata.ts';
import { listenOAuth, oauthOrigin } from '../src/server/oauth-http.ts';
import { githubOAuth } from '../src/server/oauth-provider.ts';
import { createOAuthValidationQueue } from '../src/server/oauth-validation-queue.ts';
import { createOAuthValidationSlot } from '../src/server/oauth-validation-slot.ts';
import { createOAuthValidationStore, fixedValidationContent } from '../src/server/oauth-validation-store.ts';
import { oauthMetadataOptions, oauthRepositoryBinding, oauthValidationRoutes } from '../src/server/start-oauth.ts';
import { assertFree, disposablePostgres, inspectWorkspace, sql } from './c4-postgres.ts';
import { withWriterAckFault } from './c4-postgres-ack.ts';

const alice = 51274745;
const bob = 371530974;
const expectedRepository = { id: 1506026676, full_name: 'dunalduck0/archon-lite-arena-c4' };
const login = 'fixture-author';
const token = (id: number) => `synthetic_${id}`;
const cookie = (kind: string, value: string) => `__Host-c4-oauth-${kind}=${value}`;
const input = (requestId: string, content = fixedValidationContent) => JSON.stringify({ requestId, content });

test('cutover observes the exact shared target with separate synthetic author credentials', async () => {
  const expected = [[alice, 41, 'open', 'Open'], [bob, 42, 'closed', 'Closed']] as const;
  const root = `https://api.github.com/repos/${expectedRepository.full_name}`;
  const calls: [number, string][] = [];
  const options = oauthMetadataOptions(async (url, init) => {
    const author = expected.find(([id]) => new Headers(init?.headers).get('authorization') === `Bearer ${token(id)}`);
    assert.ok(author && init?.method === 'GET' && init.redirect === 'error' && init.cache === 'no-store');
    const [id, number, state] = author;
    calls.push([id, String(url)]);
    if (url === root) return Response.json({ ...expectedRepository, permissions: { pull: id === alice } });
    assert.equal(url, `${root}/pulls/${number}`);
    return Response.json({ number, state, merged: false, base: { repo: expectedRepository } });
  });
  const signal = new AbortController().signal;
  for (const [id, number, , status] of expected) {
    const binding = options.binding(id);
    assert.ok(binding);
    assert.equal(await checkRepositoryMetadata(binding, token(id), signal, options.request),
      id === alice ? 'Matching metadata visible; GitHub reports pull permission' : 'Matching metadata visible');
    assert.deepEqual(await observePullRequest(binding, number, token(id), signal, options.request, async () => () => true),
      { status, url: `https://github.com/${expectedRepository.full_name}/pull/${number}` });
  }
  assert.deepEqual(calls, [[alice, root], [alice, `${root}/pulls/41`], [bob, root], [bob, `${root}/pulls/42`]]);
});

function client(cert: Buffer) {
  return (path: string, headers: RequestOptions['headers'] = {}, method = 'GET', body?: string | Buffer) => {
    const response = Promise.withResolvers<{ status: number | undefined; text: string; cookies: string[]; cache?: string }>();
    const url = new URL(path, oauthOrigin);
    // Keep TLS identity tied to the direct destination even for an invalid HTTP Host.
    const req = request(url, { ca: cert, agent: false, method, headers,
      checkServerIdentity: (_hostname, peer) => checkServerIdentity(url.hostname, peer) }, res => {
      res.setEncoding('utf8');
      let text = '';
      res.on('data', chunk => { text += chunk; });
      res.on('error', response.reject);
      res.on('end', () => response.resolve({ status: res.statusCode, text, cookies: res.headers['set-cookie'] ?? [],
        cache: res.headers['cache-control'] }));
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

test('real HTTPS protects search, submission, author lookup and shared durable state', { timeout: 90_000 }, async t => {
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
    const provisionOptions = {
      env: { ...process.env, C4_DATABASE_FILE: settingsFile, C4_OAUTH_KEY_FILE: keyFile }, timeout: 12_000, stdio: 'pipe',
    } as const;
    execFileSync(process.execPath, ['src/server/oauth-provision.ts'], provisionOptions);
    execFileSync(process.execPath, ['src/server/oauth-provision.ts', '--upgrade-pending'], provisionOptions);
    execFileSync(process.execPath, ['src/server/oauth-provision.ts', '--upgrade-controls'], provisionOptions);
    for (const flag of ['--install-memory', '--upgrade-memory', '--install-artifacts'])
      execFileSync(process.execPath, ['src/server/oauth-provision.ts', flag], provisionOptions);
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
    const post = (url: string, cookies = '', body?: string | Buffer, extra?: Record<string, string>) => https(url, {
      Cookie: cookies, Origin: oauthOrigin, ...(body ? {
        'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)),
      } : {}), ...extra,
    }, 'POST', body);
    let unexpected = 0, outage = false, offset = 0;
    let accountReply: ((id: number) => Response | Promise<Response>) | undefined;
    let repositoryReply: ((id: number) => Response | Promise<Response>) | undefined;
    const calls: string[] = [];
    const transport: typeof fetch = async (url, init) => {
      const id = [alice, bob].find(id => new Headers(init?.headers).get('authorization') === `Bearer ${token(id)}`);
      if (id && init?.method === 'GET' && init.redirect === 'error') {
        if (url === 'https://api.github.com/user') {
          calls.push(`account:${id}`);
          return accountReply ? accountReply(id) : outage ? new Response(null, { status: 503 }) : Response.json({ id, login });
        }
        if (url === `https://api.github.com/repos/${expectedRepository.full_name}`) {
          calls.push(`repository:${id}`);
          return repositoryReply ? repositoryReply(id) : Response.json({
            ...expectedRepository, permissions: { pull: id === alice, admin: true }, description: 'private sentinel',
          });
        }
      }
      unexpected++;
      return new Response(null, { status: 500 });
    };
    const provider = githubOAuth('C4SyntheticClient01', transport);
    const fault = await withWriterAckFault(() => openOAuthGrantStore(settings, key, requireOAuthControlsSchema));
    const grants = owner = fault.value;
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
    }), store);
    queue = createOAuthValidationQueue({ store, grants, slot, account: provider.account,
      isAllowed: async (id, session) => !!await reads.read(oauthAccountActor(id), session) });
    const routes = oauthValidationRoutes(queue, store);
    const firstId = randomUUID(), secondId = randomUUID(), missing = randomUUID();
    const clock = Date.now;
    const timing = { now: () => clock() + offset, pause: (ms: number, signal: AbortSignal) =>
      delay(ms, undefined, { signal }) };
    app = await listenOAuth(reads, oauthAdmission(provider, grants, [alice, bob], reads.isMember, timing, { slot },
      oauthMetadataOptions(transport), oauthRepositoryBinding),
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
    const artifactList = (binding = a.join('; '), target = sessionId) =>
      post('/api/oauth/artifacts/list', binding, JSON.stringify({ sessionId: target }));
    const artifactDetail = (binding = a.join('; '), target = sessionId, id = randomUUID()) =>
      post('/api/oauth/artifacts/detail', binding, JSON.stringify({ sessionId: target, id }));
    const artifactFailure = async (result: ReturnType<typeof post>, status: number, code: string) => {
      const { status: actual, text, cache, cookies } = await result.done;
      assert.deepEqual([actual, text, cache, cookies],
        [status, JSON.stringify({ error: { code } }), 'private, no-store', []]);
    };
    const lockArtifact = async (start: () => ReturnType<typeof post>,
      act: (pending: ReturnType<typeof post>, pid: number, lock: pg.Client) => Promise<void>) =>
      sql(settings, async lock => {
        await lock.query('BEGIN; LOCK TABLE c4_oauth_artifacts.c4_artifact IN ACCESS EXCLUSIVE MODE');
        const { rows: [{ pid }] } = await lock.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        const pending = start();
        void pending.done.catch(() => {});
        try {
          const signal = AbortSignal.timeout(1_750);
          for (;;) {
            const { rows: readers } = await query(`SELECT pid,
              query LIKE '%OFFSET 1000 LIMIT 1%' OR query LIKE '%jsonb_agg(jsonb_build_array(c.relname%' AS post_authority,
              backend_xid IS NULL AS no_write FROM pg_stat_activity WHERE
              application_name = 'c4-oauth-workspace-reader' AND wait_event_type = 'Lock'
              AND $1::integer = ANY(pg_blocking_pids(pg_stat_activity.pid))`, [pid]);
            if (readers.length) {
              assert.equal(readers.length, 1);
              assert.ok(readers[0].post_authority && readers[0].no_write);
              await act(pending, readers[0].pid, lock);
              break;
            }
            await delay(15, undefined, { signal });
          }
          await lock.query('COMMIT');
          return pending;
        } catch (error) {
          pending.disconnect();
          await lock.query('ROLLBACK');
          throw error;
        }
      });
    await t.test('both current members may explicitly list verified empty artifacts', async () => {
      for (const binding of [a, b]) {
        const answer = await post('/api/oauth/artifacts/list', binding.join('; '), JSON.stringify({ sessionId })).done;
        assert.equal(answer.status, 200, 'authorized artifact route must disclose verified empty storage');
        assert.equal(answer.cache, 'private, no-store');
        assert.deepEqual(JSON.parse(answer.text), { items: [], next: null });
      }
    });
    await t.test('artifact framing, source bounds and Session scoping never disclose partial rows', async () => {
      const base = '/api/oauth/artifacts';
      const ids = Array.from({ length: 22 }, () => randomUUID());
      const anon = '';
      const primary = a.join('; '), peer = b.join('; ');
      const listRequest = JSON.stringify({ sessionId });
      const readArtifact = (kind: 'list' | 'detail', body: unknown, binding = peer) =>
        post(`${base}/${kind}`, binding, JSON.stringify(body)).done;
      const expect = async (result: ReturnType<typeof readArtifact>, status: number) => {
        const answer = await result;
        assert.equal(answer.status, status);
        assert.equal(answer.cache, 'private, no-store');
        return JSON.parse(answer.text);
      };
      await expect(readArtifact('list', { sessionId }, anon), 401);
      await expect(readArtifact('list', { sessionId }, [...a, ...b].join('; ')), 401);
      await expect(readArtifact('list', { sessionId }, [a[0], b[1], a[2]].join('; ')), 403);
      await expect(get(`${base}/list`, primary), 404);
      await expect(post(`${base}/list?x=1`, primary, listRequest).done, 404);
      for (const [name, value] of [['Origin', 'https://other.invalid'], ['Host', 'wrong.invalid'], ['Forwarded', 'for=test']])
        await expect(post(`${base}/list`, primary, listRequest, { [name]: value }).done, 403);
      for (const [name, value] of [['Content-Type', 'text/plain'], ['Content-Encoding', 'gzip']])
        await expect(post(`${base}/list`, primary, listRequest, { [name]: value }).done, 400);
      for (const bad of [listRequest.padEnd(257), Buffer.from([0xc3, 0x28]),
        `{"sessionId":"${sessionId}","sess\\u0069onId":"${sessionId}"}`, JSON.stringify({ sessionId, before: 12 })])
        await expect(post(`${base}/list`, primary, bad).done, 400);
      await expect(post(`${base}/list`, primary, listRequest.padEnd(256)).done, 200);
      const extraSession = 'f'.repeat(24);
      const capacitySessions = Array.from({ length: 19 }, (_, i) => `capacity${String(i).padStart(16, '0')}`);
      const title = '🐈'.repeat(30);
      const body = '🐈'.repeat(2047) + '\n\txy';
      const table = 'c4_oauth_artifacts.c4_artifact';
      const seed = (id: string, target: string, heading: string, text: string) => query(`INSERT INTO ${table}
        (workspace_id, session_id, id, author, title, body) VALUES (1,$1,$2,$3,$4,$5)`,
      [target, id, oauthAccountActor(alice), heading, text]);
      try {
        await query('INSERT INTO public.c4_session VALUES ($1,1,$2,$3)', [extraSession, 'Isolated artifact Session', oauthAccountActor(alice)]);
        await seed(ids[0], extraSession, 'Other title', 'Other body');
        for (const id of ids.slice(1)) await seed(id, sessionId, title, body);
        const state = async () => (await query(`SELECT to_jsonb(t) FROM ${table} t ORDER BY ordinal`)).rows;
        const saved = await state();
        const callsBefore = [...calls], sentBefore = [...sent];
        const firstPage = await expect(readArtifact('list', { sessionId }), 200);
        assert.deepEqual(firstPage, {
          items: ids.slice(2).reverse().map(id => ({ id, title, author: oauthAccountActor(alice) })), next: ids[2],
        });
        assert.deepEqual(await expect(readArtifact('list', { sessionId, before: firstPage.next }), 200),
          { items: [{ id: ids[1], title, author: oauthAccountActor(alice) }], next: null });
        assert.deepEqual(await expect(readArtifact('detail', { sessionId, id: ids[21] }), 200),
          { id: ids[21], author: oauthAccountActor(alice), title, body });
        assert.deepEqual(await expect(readArtifact('detail', { sessionId, id: ids[0] }), 404),
          await expect(readArtifact('detail', { sessionId, id: randomUUID() }), 404));
        await expect(readArtifact('list', { sessionId, before: ids[0] }), 400);
        assert.deepEqual(await state(), saved);
        assert.deepEqual(calls, callsBefore);
        assert.deepEqual(sent, sentBefore);
        const syntheticShape = 'ghp_' + 'a'.repeat(24);
        await query(`UPDATE ${table} SET title = $1 WHERE id = $2`, [syntheticShape, ids[1]]);
        assert.deepEqual(await expect(readArtifact('list', { sessionId }), 503), { error: { code: 'artifacts_unavailable' } });
        await query(`UPDATE ${table} SET title = $1, body = $2 WHERE id = $3`, [title, syntheticShape, ids[1]]);
        await expect(readArtifact('list', { sessionId }), 200);
        assert.deepEqual(await expect(readArtifact('detail', { sessionId, id: ids[1] }), 503),
          { error: { code: 'artifacts_unavailable' } });
        await assert.rejects(seed(randomUUID(), sessionId, title + 'x', body));
        await assert.rejects(seed(randomUUID(), sessionId, title, body + 'x'));
        await assert.rejects(seed(randomUUID(), sessionId, ' \t ', body));
        await query(`UPDATE ${table} SET body = $1 WHERE id = $2`, ['Unsafe\rbody', ids[1]]);
        await expect(readArtifact('detail', { sessionId, id: ids[1] }), 503);
        await query(`INSERT INTO ${table} (workspace_id, session_id, id, author, title, body)
          SELECT 1, $1, gen_random_uuid(), $2, 'Bound', 'Body' FROM generate_series(1,29)`,
        [sessionId, oauthAccountActor(alice)]);
        await expect(readArtifact('list', { sessionId }), 200);
        await seed(randomUUID(), sessionId, 'Overflow', 'Body');
        await expect(readArtifact('list', { sessionId }), 503);
        await query(`INSERT INTO public.c4_session (id, workspace_id, title, claimant)
          SELECT id, 1, 'Capacity fixture', $2 FROM unnest($1::text[]) AS id`,
        [capacitySessions, oauthAccountActor(alice)]);
        await query(`INSERT INTO ${table} (workspace_id, session_id, id, author, title, body)
          SELECT 1, s.id, gen_random_uuid(), $2, 'Capacity', 'Body'
          FROM unnest($1::text[]) WITH ORDINALITY AS s(id, n)
          CROSS JOIN LATERAL generate_series(1, CASE WHEN s.n = 19 THEN 48 ELSE 50 END)`,
        [capacitySessions, oauthAccountActor(alice)]);
        await expect(readArtifact('list', { sessionId: extraSession }), 200);
        await seed(randomUUID(), extraSession, 'Overflow', 'Body');
        await expect(readArtifact('list', { sessionId: extraSession }), 503);
      } finally {
        await query(`DELETE FROM ${table}`);
        await query('DELETE FROM public.c4_session WHERE id = ANY($1::text[])', [[extraSession, ...capacitySessions]]);
      }
    });
    await t.test('artifact disclosure requires fresh recovery, membership, proof and target Session', async () => {
      const denied = (pending: ReturnType<typeof post>) => artifactFailure(pending, 403, 'artifacts_denied');
      const removeRecovery = async () => (await query(`DELETE FROM public.c4_oauth_recovery WHERE account_id = $1
        RETURNING digest, account_id, expires_ms, verifier`, [alice])).rows;
      const restoreRecovery = async (removed: Record<string, unknown>[]) => {
        assert.equal(removed.length, 1);
        for (const row of removed) await query('INSERT INTO public.c4_oauth_recovery VALUES ($1,$2,$3,$4)',
          [row.digest, row.account_id, row.expires_ms, row.verifier]);
      };
      for (const start of [artifactList, artifactDetail]) {
        let removed: Record<string, unknown>[] = [];
        try {
          await denied(await lockArtifact(start, async () => { removed = await removeRecovery(); }));
        } finally { await restoreRecovery(removed); }
      }
      const actor = oauthAccountActor(bob);
      const removeMember = async (_pending: ReturnType<typeof post>, _pid: number, lock: pg.Client) => {
        assert.equal((await lock.query('DELETE FROM public.c4_membership WHERE actor = $1', [actor])).rowCount, 1);
      };
      const restoreMember = () => query('INSERT INTO public.c4_membership VALUES (1,$1) ON CONFLICT DO NOTHING', [actor]);
      const peerDetail = () => artifactDetail(b.join('; '));
      try {
        await denied(await lockArtifact(peerDetail, removeMember));
        await sql(settings, async lock => {
          await lock.query('BEGIN; LOCK TABLE c4_oauth_artifacts.c4_artifact IN ACCESS EXCLUSIVE MODE');
          await denied(peerDetail()); // Projection would block instead of denying.
        });
      } finally { await restoreMember(); }
      try {
        await denied(await lockArtifact(artifactList, async () => { offset = 5 * 60_000; }));
        await denied(artifactList());
      } finally { offset = 0; }
      const target = 'z'.repeat(24);
      await query('INSERT INTO public.c4_session VALUES ($1,1,$2,$3)', [target, 'Disposable target', oauthAccountActor(alice)]);
      try {
        const readMissing = () => artifactDetail(a.join('; '), target);
        await artifactFailure(readMissing(), 404, 'artifacts_missing');
        await denied(await lockArtifact(readMissing, async (_pending, _pid, lock) => {
          assert.equal((await lock.query('DELETE FROM public.c4_session WHERE id = $1', [target])).rowCount, 1);
        }));
        await denied(readMissing());
      } finally { await query('DELETE FROM public.c4_session WHERE id = $1', [target]); }
      assert.deepEqual(calls, [`account:${alice}`, `account:${bob}`]);
      assert.deepEqual(sent, []);
    });
    await t.test('artifact read activity is read-only and disconnect and deadlines fail closed', async () => {
      const since = new Date().toISOString();
      const id = randomUUID();
      const title = 'Controlled artifact diagnostic sentinel';
      const body = 'Controlled private preview sentinel';
      const table = 'c4_oauth_artifacts.c4_artifact';
      await query(`INSERT INTO ${table} (workspace_id, session_id, id, author, title, body)
        VALUES (1,$1,$2,$3,$4,$5)`, [sessionId, id, oauthAccountActor(alice), title, body]);
      const observe = () => sql(settings, async connection => {
        await connection.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const state = [];
        for (const table of ['c4_oauth_artifacts.c4_artifact', 'public.c4_oauth_recovery', 'public.c4_oauth_grant',
          'public.c4_oauth_validation', 'public.c4_oauth_pending']) {
          state.push((await connection.query(`SELECT to_jsonb(t) FROM ${table} t ORDER BY 1`)).rows);
        }
        state.push((await connection.query('SELECT last_value, is_called FROM c4_oauth_artifacts.c4_artifact_ordinal_seq')).rows);
        await connection.query('COMMIT');
        return JSON.stringify(state);
      });
      const state = await observe();
      const queryMethod = pg.Client.prototype.query;
      const activity = { snapshots: 0, target: 0, projection: 0, commits: 0, writers: 0 };
      pg.Client.prototype.query = new Proxy(queryMethod, {
        apply(method, connection: { connectionParameters: { application_name?: string } }, args) {
          const name = connection.connectionParameters.application_name;
          if (name === 'c4-transcript-writer') activity.writers++;
          const statement = args[0];
          if (name === 'c4-oauth-workspace-reader' && typeof statement === 'string') {
            if (statement === 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY') activity.snapshots++;
            if (statement.includes('SELECT 1 FROM public.c4_session WHERE workspace_id = 1 AND id = $1')) activity.target++;
            if (statement.includes('OFFSET 1000 LIMIT 1')) activity.projection++;
            if (statement === 'COMMIT') activity.commits++;
          }
          return Reflect.apply(method, connection, args);
        },
      });
      try {
        const answer = await artifactDetail(a.join('; '), sessionId, id).done;
        assert.ok(answer.status === 200 && answer.cache === 'private, no-store' && JSON.parse(answer.text).body === body);
        await artifactFailure(artifactDetail(), 404, 'artifacts_missing');
        await artifactFailure(artifactList(''), 401, 'unauthorized');
        assert.deepEqual(activity, { snapshots: 4, target: 4, projection: 2, commits: 4, writers: 0 });
        let reader = 0;
        const disconnected = await lockArtifact(artifactList, async (pending, pid) => {
          reader = pid;
          pending.disconnect();
          await assert.rejects(pending.done, { code: 'ECONNRESET' });
          await delay(50); // Leave the reader blocked while the server receives the close.
        });
        await assert.rejects(disconnected.done);
        const drain = AbortSignal.timeout(3_500);
        while ((await query('SELECT 1 FROM pg_stat_activity WHERE pid = $1', [reader])).rowCount)
          await delay(15, undefined, { signal: drain });
        assert.deepEqual(activity, { snapshots: 5, target: 5, projection: 2, commits: 4, writers: 0 });
        const start = performance.now();
        await lockArtifact(artifactDetail, async pending => {
          await artifactFailure(pending, 503, 'artifacts_unavailable');
          const elapsed = performance.now() - start;
          assert.ok(elapsed >= 2_400 && elapsed < 3_500, 'locked statement was not bounded by PostgreSQL');
        });
        const partial = '{"sessionId":';
        const upload = performance.now();
        await artifactFailure(post('/api/oauth/artifacts/list', a.join('; '), partial,
          { 'Content-Length': String(partial.length + 26) }), 503, 'artifacts_unavailable');
        assert.ok(performance.now() - upload >= 9_900 && performance.now() - upload < 11_500);
        assert.deepEqual(activity, { snapshots: 6, target: 6, projection: 2, commits: 4, writers: 0 });
        assert.ok(await observe() === state, 'artifact read changed durable rows or sequence');
        assert.deepEqual(calls, [`account:${alice}`, `account:${bob}`]);
        assert.deepEqual(sent, []);
        const diagnostics = db.diagnostics(since);
        assert.match(diagnostics, /canceling statement due to statement timeout/);
        assert.ok([title, body, id, first.secret, token(alice), settings.password].every(value => !diagnostics.includes(value)),
          'bounded PostgreSQL diagnostic disclosed synthetic material');
        assert.ok(!/\b(?:STATEMENT|DETAIL|CONTEXT):/.test(diagnostics), 'PostgreSQL printed raw query or error context');
      } finally {
        pg.Client.prototype.query = queryMethod;
        await query(`DELETE FROM ${table} WHERE id = $1`, [id]);
      }
    });
    const author = a.join('; '), peer = b.join('; ');
    const metadata = `/api/sessions/${sessionId}/repository-metadata`;
    let cursor = 0;
    const called = (...expected: string[]) => {
      assert.deepEqual(calls.slice(cursor), expected);
      cursor = calls.length;
    };
    called(`account:${alice}`, `account:${bob}`);
    const sessionsQueryPath = '/api/oauth/sessions/query';
    const querySessions = (cookies = author, body: string | Buffer = '{"holder":"all"}',
      extra?: Record<string, string>, url = sessionsQueryPath) => https(url, {
      Cookie: cookies, Origin: oauthOrigin, 'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body), ...extra,
    }, 'POST', body);
    await t.test('protected Sessions query returns only the authorized minimal projection', async () => {
      const observed = await querySessions().done;
      assert.equal(observed.status, 200);
      assert.equal(observed.cache, 'private, no-store');
      assert.deepEqual(observed.cookies, []);
      assert.deepEqual(JSON.parse(observed.text), { results: [
        { title: workspace.sessions[0].title, href: `/sessions/${sessionId}` },
      ] });
      assert.equal((await querySessions(peer, '{"holder":"me"}').done).text, '{"results":[]}');
      called();
    });
    await t.test('Sessions query refuses invalid transport, bodies and binding without reads', async () => {
      const body = '{"holder":"all"}';
      const refused = async (result: ReturnType<typeof querySessions>, status: number, code: string) => {
        const observed = await result.done;
        assert.deepEqual([observed.status, observed.cache, observed.text, observed.cookies],
          [status, 'private, no-store', JSON.stringify({ error: { code } }), []]);
      };
      for (const action of [
        https(sessionsQueryPath, { Cookie: author }),
        querySessions(author, body, {}, `${sessionsQueryPath}?holder=all`),
      ]) await refused(action, 404, 'invalid_request');
      const forbiddenHeaders: Record<string, string>[] = [
        { Host: 'wrong.invalid' }, { Origin: 'https://wrong.invalid' }, { Forwarded: 'for=synthetic' },
        { 'X-Forwarded-Host': 'synthetic' },
      ];
      for (const headers of forbiddenHeaders) await refused(querySessions(author, body, headers), 403, 'forbidden');
      await refused(https(sessionsQueryPath, { Cookie: author }, 'POST'), 403, 'forbidden');
      for (const action of [
        https(sessionsQueryPath, { Cookie: author, Origin: oauthOrigin, 'Content-Type': 'application/json' }, 'POST'),
        https(sessionsQueryPath, { Cookie: author, Origin: oauthOrigin, 'Content-Type': 'application/json',
          'Transfer-Encoding': 'chunked' }, 'POST', body),
        querySessions(author, body, { 'Content-Encoding': 'gzip' }),
        querySessions(author, body, { 'Content-Type': 'application/json; charset=utf-8' }),
      ]) await refused(action, 400, 'invalid_request');
      const ambiguousLength = await https(sessionsQueryPath, [
        'Host', new URL(oauthOrigin).host, 'Origin', oauthOrigin, 'Cookie', author,
        'Content-Type', 'application/json', 'Content-Length', '16', 'Content-Length', '16',
      ], 'POST', body).done;
      assert.equal(ambiguousLength.status, 400); // Rejected by the HTTP parser before routing.
      for (const input of ['', body.padEnd(129), Buffer.from([0xc3, 0x28]), '{"holder":', '{"holder":"other"}',
        '{"holder":"me","other":null}', '{"holder":"all","ho\\u006cder":"me"}', '{}'])
        await refused(querySessions(author, input), 400, 'invalid_request');
      await refused(querySessions(''), 401, 'unauthorized');
      await refused(querySessions(`${author}; ${a[2]}`), 401, 'unauthorized');
      await refused(querySessions([a[0], b[1], b[2]].join('; ')), 403, 'session_query_denied');
      assert.equal((await querySessions(author, body.padEnd(128)).done).status, 200);
      called();
    });
    await t.test('Sessions query screens the entire bounded snapshot without writer or provider effects', async () => {
      const actor = oauthAccountActor(alice);
      const since = new Date().toISOString();
      const title = '🐈'.repeat(120), sentinel = 'm25-private <b>literal</b>';
      const safeIds = ['0', 'A', '_', 'a', ...Array.from({ length: 27 }, (_, i) => `z${i.toString().padStart(2, '0')}`)]
        .map(prefix => prefix.padEnd(24, 'X'));
      const insert = (id: string, value: string, claimant = actor) =>
        query('INSERT INTO public.c4_session VALUES ($1,1,$2,$3)', [id, value, claimant]);
      const remove = (id: string) => query('DELETE FROM public.c4_session WHERE id = $1', [id]);
      const durableState = () => sql(settings, async connection => {
        const tables = (await connection.query<{ name: string }>(`SELECT relname AS name FROM pg_class
          WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname LIKE 'c4_%' ORDER BY relname`)).rows;
        const state = [(await connection.query(`SELECT relname, oid, relkind FROM pg_class
          WHERE relnamespace = 'public'::regnamespace ORDER BY relname`)).rows];
        for (const { name } of tables) {
          assert.match(name, /^c4_[a-z_]+$/);
          state.push((await connection.query(`SELECT to_jsonb(t) FROM public.${name} t ORDER BY 1`)).rows);
        }
        for (const name of ['oauth_validation', 'oauth_pending']) {
          state.push((await connection.query(`SELECT last_value, is_called FROM public.c4_${name}_ordinal_seq`)).rows);
        }
        return JSON.stringify(state);
      });
      type WireClient = { connectionParameters: { application_name?: string } };
      const queryMethod = pg.Client.prototype.query;
      const observedRead = async (verify: () => Promise<void>, expectedRows: number, snapshots: number) => {
        const before = await durableState();
        const projections: number[] = [];
        let readerSnapshots = 0, writerCalls = 0;
        pg.Client.prototype.query = new Proxy(queryMethod, {
          apply(target, connection: WireClient, args) {
            const name = connection.connectionParameters.application_name;
            const result = Reflect.apply(target, connection, args);
            if (name === 'c4-transcript-writer') writerCalls++;
            if (name === 'c4-oauth-workspace-reader' && typeof args[0] === 'string') {
              if (args[0] === 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY') readerSnapshots++;
              if (args[0].includes('AS admitted') && args[0].includes('FROM public.c4_session'))
                return Promise.resolve(result).then(value => {
                  projections.push(value.rows.length);
                  return value;
                });
            }
            return result;
          },
        });
        try { await verify(); } finally { pg.Client.prototype.query = queryMethod; }
        assert.deepEqual(projections, [expectedRows, expectedRows]);
        assert.equal(readerSnapshots, snapshots);
        assert.equal(writerCalls, 0);
        assert.ok(await durableState() === before, 'a Sessions query changed durable state');
        assert.deepEqual(sent, []);
        called();
      };
      const unavailable = async (cookies: string, holder: 'all' | 'me') => {
        const observed = await querySessions(cookies, JSON.stringify({ holder })).done;
        assert.deepEqual([observed.status, observed.text], [503, '{"error":{"code":"session_query_unavailable"}}']);
      };
      const refuseBoth = async () => {
        await unavailable(author, 'all');
        await unavailable(peer, 'me');
      };
      for (const id of safeIds) await insert(id, id === safeIds[0] ? title : sentinel);
      await observedRead(async () => {
        const result = await querySessions(peer).done;
        assert.equal(result.status, 200);
        const expected = [...safeIds, sessionId].sort().map(id => ({
          title: id === sessionId ? workspace.sessions[0].title : id === safeIds[0] ? title : sentinel,
          href: `/sessions/${id}`,
        }));
        assert.deepEqual(JSON.parse(result.text), { results: expected });
        assert.equal((await querySessions(peer, '{"holder":"me"}').done).text, '{"results":[]}');
      }, 32, 4);
      const overflow = ['o'.repeat(24), 'p'.repeat(24)];
      for (const id of overflow) await insert(id, sentinel);
      await observedRead(refuseBoth, 33, 2);
      for (const id of [...overflow, ...safeIds]) await remove(id);
      const bad = 'v'.repeat(24);
      for (const [id, value] of [[bad, '\t'], [bad, 'sk-' + 'k'.repeat(24)], ['ghp_' + 'k'.repeat(20), sentinel]]) {
        await insert(id, value);
        await observedRead(refuseBoth, 2, 2);
        await remove(id);
      }
      await query(`INSERT INTO public.c4_membership VALUES (1,'github-01'),(1,'github-9007199254740992')`);
      for (const claimant of ['github-01', 'github-9007199254740992']) {
        await insert(bad, sentinel, claimant);
        await observedRead(refuseBoth, 2, 2);
        await remove(bad);
      }
      await query(`DELETE FROM public.c4_membership WHERE actor IN ('github-01','github-9007199254740992')`);
      await sql(settings, async connection => {
        await connection.query('BEGIN; SET LOCAL session_replication_role = replica');
        await connection.query('INSERT INTO public.c4_session VALUES ($1,1,$2,$3)', [bad, sentinel, 'github-61']);
        await connection.query('COMMIT');
      });
      await observedRead(refuseBoth, 2, 2);
      await remove(bad);
      await query(`ALTER TABLE public.c4_session DROP CONSTRAINT c4_session_title_check,
        DROP CONSTRAINT c4_session_id_check`);
      try {
        for (const [id, value] of [['invalid-session-id', sentinel], [bad, '🐈'.repeat(121)], [bad, 'X'.repeat(121)]]) {
          await insert(id, value);
          await observedRead(refuseBoth, 2, 2);
          await remove(id);
        }
      } finally {
        await query(`ALTER TABLE public.c4_session ADD CONSTRAINT c4_session_title_check
          CHECK (char_length(title) BETWEEN 1 AND 120 AND btrim(title) <> ''),
          ADD CONSTRAINT c4_session_id_check CHECK (id ~ '^[A-Za-z0-9_-]{24}$')`);
      }
      const diagnostics = db.diagnostics(since);
      assert.ok([sentinel, 'invalid-session-id', 'github-9007199254740992', 'sk-' + 'k'.repeat(24)]
        .every(value => !diagnostics.includes(value)), 'database diagnostics disclosed a Sessions field');
    });
    const duringSessionsQuery = async (
      action: () => ReturnType<typeof querySessions>,
      change: (lock: pg.Client, pending: ReturnType<typeof querySessions>) => Promise<void>,
    ) => sql(settings, async lock => {
      await lock.query('BEGIN; LOCK TABLE public.c4_session IN ACCESS EXCLUSIVE MODE');
      const pending = action();
      void pending.done.catch(() => {});
      try {
        const signal = AbortSignal.timeout(1_750);
        for (;;) {
          const result = await query(`SELECT EXISTS (
            SELECT FROM pg_stat_activity a JOIN pg_locks l ON l.pid = a.pid
            WHERE a.application_name = 'c4-oauth-workspace-reader' AND l.relation = 'public.c4_session'::regclass
            AND NOT l.granted AND l.mode = 'AccessShareLock') AS waiting`);
          if (result.rows[0].waiting === true) break;
          await delay(20, undefined, { signal });
        }
        await change(lock, pending);
      } finally {
        await lock.query('COMMIT');
      }
      return pending;
    });
    const refusedSessions = async (result: ReturnType<typeof querySessions>, status: number, code: string) => {
      const observed = await result.done;
      assert.deepEqual([observed.status, observed.text, observed.cache, observed.cookies],
        [status, JSON.stringify({ error: { code } }), 'private, no-store', []]);
    };
    await t.test('Sessions authority is checked before projection and again even for empty results', async () => {
      const since = new Date().toISOString();
      const actor = oauthAccountActor(bob);
      const readPeer = (holder: 'all' | 'me' = 'me') => querySessions(peer, JSON.stringify({ holder }));
      const denied = (result: ReturnType<typeof querySessions>) => refusedSessions(result, 403, 'session_query_denied');
      const unavailable = (result: ReturnType<typeof querySessions>) => refusedSessions(result, 503, 'session_query_unavailable');
      const removeMember = async (lock: pg.Client) => {
        await lock.query('DELETE FROM public.c4_membership WHERE actor = $1', [actor]);
      };
      const resetMember = () => query('INSERT INTO public.c4_membership VALUES (1,$1)', [actor]);
      // Bad data would report unavailable if inspected. Static denial wins instead.
      await query('INSERT INTO public.c4_session VALUES ($1,1,$2,$3)',
        ['e'.repeat(24), 'sk-' + 'x'.repeat(22), oauthAccountActor(alice)]);
      await query('DELETE FROM public.c4_membership WHERE actor = $1', [actor]);
      try { await denied(readPeer()); } finally { await resetMember(); }
      await query('DELETE FROM public.c4_session WHERE id = $1', ['e'.repeat(24)]);
      for (const holder of ['all', 'me'] as const) {
        await denied(await duringSessionsQuery(() => readPeer(holder), removeMember));
        await resetMember();
      }
      const saved = (await query(`SELECT digest, account_id, expires_ms, verifier FROM public.c4_oauth_recovery
        WHERE account_id = $1`, [bob])).rows;
      assert.equal(saved.length, 1);
      await denied(await duringSessionsQuery(readPeer, async () => {
        await query('DELETE FROM public.c4_oauth_recovery WHERE account_id = $1', [bob]);
      }));
      for (const row of saved) await query('INSERT INTO public.c4_oauth_recovery VALUES ($1,$2,$3,$4)',
        [row.digest, row.account_id, row.expires_ms, row.verifier]);
      await denied(await duringSessionsQuery(() => readPeer('all'), async () => {
        await query('UPDATE public.c4_oauth_grant SET generation = $1 WHERE account_id = $2', [randomUUID(), bob]);
      }));
      await query('UPDATE public.c4_oauth_grant SET generation = $1 WHERE account_id = $2', [second.generation, bob]);
      await denied(await duringSessionsQuery(readPeer, async () => { offset = 300_001; }));
      await denied(readPeer());
      offset = 0;
      const disconnected = await duringSessionsQuery(readPeer, async (_lock, pending) => {
        pending.disconnect();
        await assert.rejects(pending.done);
      });
      await assert.rejects(disconnected.done);
      await duringSessionsQuery(readPeer, async (_lock, pending) => { await unavailable(pending); });
      await query('ALTER TABLE public.c4_oauth_key_check RENAME TO c4_oauth_key_unreadable');
      try { await unavailable(readPeer()); } finally {
        await query('ALTER TABLE public.c4_oauth_key_unreadable RENAME TO c4_oauth_key_check');
      }
      await unavailable(querySessions(author, '{"holder":"me"}', { 'Content-Length': '128' }));
      assert.equal((await readPeer().done).text, '{"results":[]}');
      const diagnostics = db.diagnostics(since);
      assert.ok(diagnostics.includes('canceling statement due to statement timeout'), 'real statement timeout must be observed');
      assert.ok(!diagnostics.includes('sk-' + 'x'.repeat(22)) && !diagnostics.includes('{"holder":"me"}'));
      called();
    });
    const claim = `/api/sessions/${sessionId}/oauth-claim`;
    const holder = `/api/sessions/${sessionId}/oauth-holder`;
    const expectHolder = async (result: ReturnType<typeof get>, account: number) => {
      const observed = await result;
      assert.equal(observed.status, 200, 'authorized request must expose the current holder');
      assert.equal(observed.cache, 'private, no-store');
      assert.equal(observed.text, JSON.stringify({ claimant: oauthAccountActor(account) }));
      assert.deepEqual(observed.cookies, []);
    };
    await expectHolder(get(holder, peer), alice);
    const pendingPath = `/api/sessions/${sessionId}/pending-requests`;
    const pendingLookup = `${pendingPath}/reconcile`;
    const control = (kind: 'stop' | 'resume' | 'status', cookies: string, id: string, version?: string) =>
      post(`${pendingPath}/${kind}`, cookies, JSON.stringify({ requestId: id, version }));
    const pendingControl = (...args: Parameters<typeof control>) => control(...args).done;
    const pendingRows = async () => (await query(`SELECT account_id::text, request_id, session_id,
      repository_id::text, repository, content, state, ordinal::text, version::text
      FROM public.c4_oauth_pending p ORDER BY p.ordinal`)).rows;
    const requestId = randomUUID();
    const pendingContent = 'Synthetic pending <b>literal</b> 🐈\r\n ';
    const pendingInput = input(requestId, pendingContent);
    await t.test('only the authorized holder can record pending text', async () => {
      assert.equal((await post(pendingPath, author, pendingInput).done).status, 201);
      assert.equal((await post(pendingPath, peer, input(randomUUID(), pendingContent)).done).status, 409);
      const observed = await get(pendingPath, peer);
      assert.equal(observed.cache, 'private, no-store');
      assert.deepEqual(JSON.parse(observed.text), {
        requests: [{ author: oauthAccountActor(alice), content: pendingContent, status: 'pending' }],
      });
      assert.equal((await post(pendingLookup, peer, pendingInput).done).status, 404);
      for (const body of [pendingInput, input(requestId, 'changed')])
        assert.equal((await post(pendingPath, author, body).done).status, 409);
      const invalid = ['', 'a'.repeat(513), '🐈'.repeat(128) + 'a', '\ud800', '\0',
        '-----BEGIN PRIVATE KEY-----', 'https://fixture:password@example.invalid/'];
      for (const text of invalid) {
        const observed = await post(pendingPath, author, input(randomUUID(), text)).done;
        assert.equal(observed.status, 400);
        assert.equal(observed.text, '{"error":{"code":"invalid_request"}}');
      }
      const malformed = Buffer.from(input(randomUUID(), 'X'));
      malformed[malformed.lastIndexOf('X')] = 0xff;
      const selectors = [
        input('not-a-uuid', 'valid'), pendingInput.replace(/}$/, ',"accountId":371530974}'),
        pendingInput.replace(/}$/, ',"repository":"other/repo"}'), pendingInput.replace(/}$/, ',"content":"last"}'),
      ];
      for (const [status, response] of [
        ...selectors.map(body => [400, post(pendingPath, author, body).done] as const),
        [400, https(pendingPath, { Cookie: author, Origin: oauthOrigin, 'Content-Type': 'application/json',
          'Content-Length': String(malformed.length) }, 'POST', malformed).done],
        [400, post(pendingPath, author, pendingInput, { 'Content-Encoding': 'gzip' }).done],
        [400, https(pendingPath, { Cookie: author, Origin: oauthOrigin, 'Transfer-Encoding': 'chunked' }, 'POST', pendingInput).done],
        [403, post(pendingPath, author, pendingInput, { Origin: 'https://wrong.invalid' }).done],
        [404, post(`${pendingPath}?author=${alice}`, author, pendingInput).done],
        [401, post(pendingPath, '', pendingInput).done],
        [401, post(pendingPath, `${author}; ${a[2]}`, pendingInput).done],
        [403, get(pendingPath, [a[0], b[1], b[2]].join('; '))],
      ] as const) {
        const denied = await response;
        assert.equal(denied.status, status);
        assert.equal(denied.cache, 'private, no-store');
        assert.ok(!denied.text.includes(requestId) && !denied.text.includes('Synthetic pending'));
      }
      assert.equal((await pendingRows()).length, 1);
    });
    await t.test('protected Stop and Resume require the current author version', async () => {
      assert.equal((await pendingControl('stop', author, requestId, '1')).status, 200);
      assert.equal((await pendingControl('status', author, requestId)).text, '{"status":"stopped","version":"2"}');
      assert.equal((await pendingControl('stop', peer, requestId, '1')).status, 409);
      assert.equal((await pendingControl('status', peer, requestId)).status, 404);
      assert.equal((await post(pendingLookup, author, pendingInput).done).text, '{"status":"stopped"}');
      assert.equal((await pendingControl('resume', author, requestId, '1')).status, 409);
      assert.equal((await pendingControl('resume', author, requestId, '2')).status, 200);
      assert.equal((await pendingControl('stop', author, requestId, '1')).status, 409);
      assert.equal((await pendingControl('status', author, requestId)).text, '{"status":"pending","version":"3"}');
      const observed = await get(pendingPath, author);
      assert.deepEqual(JSON.parse(observed.text), { requests: [
        { author: oauthAccountActor(alice), content: pendingContent, status: 'pending', requestId, version: '3' },
      ] });
      for (const body of [JSON.stringify({ requestId, version: 3 }), ...['0', '-1', '03', '9223372036854775808']
        .map(version => JSON.stringify({ requestId, version })),
      `{"requestId":"${requestId}","version":"3","version":"3"}`,
      `{"requestId":"${requestId}","version":"3","actor":"github-${bob}"}`]) {
        const denied = await post(`${pendingPath}/stop`, author, body).done;
        assert.equal(denied.status, 400);
        assert.equal(denied.cache, 'private, no-store');
        assert.ok(!denied.text.includes(requestId));
      }
      const payload = JSON.stringify({ requestId, version: '3' });
      for (const [status, response] of [
        [403, post(`${pendingPath}/stop`, author, payload, { Origin: 'https://other.invalid' }).done],
        [400, post(`${pendingPath}/stop`, author, payload, { 'Content-Encoding': 'gzip' }).done],
        [401, post(`${pendingPath}/stop`, `${author}; ${a[2]}`, payload).done],
        [403, post(`${pendingPath}/stop`, [a[0], b[1], b[2]].join('; '), payload).done],
        [404, get(`${pendingPath}/status`, author)],
        [404, post(`${pendingPath}/status?requestId=${requestId}`, author, JSON.stringify({ requestId })).done],
      ] as const) {
        const denied = await response;
        assert.equal(denied.status, status);
        assert.equal(denied.cache, 'private, no-store');
        assert.ok(!denied.text.includes(requestId));
      }
      assert.equal((await pendingControl('status', author, requestId)).text, '{"status":"pending","version":"3"}');
      called();
    });
    const version = async () => (await query(`SELECT xmin::text AS version FROM public.c4_session WHERE id = $1`,
      [sessionId])).rows[0].version;
    const unchanged = await version();
    await expectHolder(post(claim, author).done, alice);
    assert.equal(await version(), unchanged, 'same-holder Claim must not UPDATE');
    const untouched = 's'.repeat(24);
    await query('INSERT INTO public.c4_session VALUES ($1,1,$2,$3)', [untouched, 'Another Session', oauthAccountActor(alice)]);
    await expectHolder(post(claim, peer).done, bob);
    await expectHolder(get(holder, author), bob);
    assert.equal((await post(pendingLookup, author, pendingInput).done).text, '{"status":"pending"}');
    assert.equal((await post(pendingLookup, author, input(requestId, 'changed')).done).status, 409);
    assert.equal((await post(`/api/sessions/${untouched}/pending-requests/reconcile`, author, pendingInput).done).status, 409);
    for (const [action, expected] of [['stop', 409], ['status', 404]] as const) {
      assert.equal((await post(`/api/sessions/${untouched}/pending-requests/${action}`, author,
        JSON.stringify({ requestId, ...(action === 'stop' ? { version: '3' } : {}) })).done).status, expected);
    }
    assert.equal((await post(pendingPath, peer, pendingInput).done).status, 201, 'the same UUID belongs independently to Bob');
    assert.deepEqual((await pendingRows()).map(row => [row.account_id, row.repository_id, row.repository]), [
      [String(alice), '1506026676', 'dunalduck0/archon-lite-arena-c4'],
      [String(bob), '1506026676', 'dunalduck0/archon-lite-arena-c4'],
    ]);
    await expectHolder(get(`/api/sessions/${untouched}/oauth-holder`, peer), alice);
    await expectHolder(post(claim, author).done, alice);
    await query('DELETE FROM public.c4_session WHERE id = $1', [untouched]);

    type ResponseResult = Awaited<ReturnType<typeof get>>;
    function claimRefused(observed: ResponseResult, ...status: number[]) {
      assert.ok(observed.status !== undefined && status.includes(observed.status), `unexpected HTTP status ${observed.status}`);
      assert.match(observed.text, /^\{"error":\{"code":"(?:invalid_request|unauthorized|forbidden|claim_denied|storage_unavailable)"\}\}$/);
      assert.deepEqual(observed.cookies, []);
      assert.ok(observed.cache?.includes('no-store'));
    }
    const unchangedAfterTransfer = await version();
    for (const [status, response] of [
      [404, get(claim, peer)],
      [404, post(holder, peer).done],
      [404, post(`${claim}?actor=${bob}`, peer).done],
      [404, get(`${holder}?actor=${bob}`, peer)],
      [404, post('/api/sessions/not-a-session/oauth-claim', peer).done],
      [403, post(`/api/sessions/${'z'.repeat(24)}/oauth-claim`, peer).done],
      [403, get(`/api/sessions/${'z'.repeat(24)}/oauth-holder`, peer)],
      [400, post(claim, peer, '{"actor":"another"}').done],
      [400, post(claim, peer, undefined, { 'Content-Encoding': 'gzip' }).done],
      [400, https(claim, { Cookie: peer, Origin: oauthOrigin, 'Transfer-Encoding': 'chunked' }, 'POST', 'x').done],
      [403, post(claim, peer, undefined, { Host: 'wrong.invalid' }).done],
      [403, post(claim, peer, undefined, { Origin: 'https://wrong.invalid' }).done],
      [403, https(claim, { Cookie: peer }, 'POST').done],
      [403, post(claim, peer, undefined, { 'X-Forwarded-Host': new URL(oauthOrigin).host }).done],
      [403, https(holder, { Cookie: peer, Forwarded: 'proto=https' }).done],
      [401, post(claim).done],
      [401, get(holder, b.slice(0, 2).join('; '))],
      [401, post(claim, `${peer}; ${b[2]}`).done],
      [403, post(claim, [a[0], b[1], b[2]].join('; ')).done],
      [403, get(holder, [b[0], b[1], a[2]].join('; '))],
    ] as const) claimRefused(await response, status);
    assert.equal(await version(), unchangedAfterTransfer);

    const actorBob = oauthAccountActor(bob);
    const holdSession = `SELECT 1 FROM public.c4_session WHERE id = $1 FOR UPDATE`;
    type SqlClient = Parameters<Parameters<typeof sql>[1]>[0];
    async function blockedClaim(statement: string, values: unknown[], waitingFor: string,
      act: (pending: ReturnType<typeof post>, connection: SqlClient) => Promise<void>, cookies = peer,
      operation = () => post(claim, cookies)) {
      let pending: ReturnType<typeof post> | undefined;
      await sql(settings, async connection => {
        await connection.query('BEGIN');
        await connection.query(statement, values);
        pending = operation();
        void pending.done.catch(() => {}); // The disconnect case checks the rejection below.
        try {
          for (let i = 0; i < 50; i++) {
            const { rowCount } = await connection.query(`SELECT 1 FROM pg_stat_activity
              WHERE application_name = 'c4-transcript-writer' AND wait_event_type = 'Lock' AND query LIKE $1`, [waitingFor]);
            if (rowCount === 1) return await act(pending, connection);
            await connection.query('SELECT pg_stat_clear_snapshot()');
            await delay(20);
          }
          assert.fail('Operation never entered the expected PostgreSQL lock wait');
        } finally { await connection.query('COMMIT'); }
      });
      assert.ok(pending);
      return pending;
    }
    let last: ReturnType<typeof post> | undefined;
    const firstClaim = await blockedClaim(holdSession, [sessionId], '%SELECT claimant FROM public.c4_session%',
      async () => { last = post(claim, author); await delay(50); });
    assert.ok(last);
    assert.equal((await firstClaim.done).status, 200);
    await expectHolder(last.done, alice);
    await expectHolder(get(holder, peer), alice);
    const beforeRaces = await version();
    claimRefused(await (await blockedClaim(holdSession, [sessionId], '%SELECT claimant FROM public.c4_session%',
      async () => { offset = 5 * 60_000; })).done, 403);
    offset = 0;
    claimRefused(await (await blockedClaim('LOCK TABLE public.c4_session IN SHARE MODE', [],
      '%UPDATE public.c4_session SET claimant%', async () => { offset = 5 * 60_000; })).done, 403);
    offset = 0;
    await assert.rejects((await blockedClaim(holdSession, [sessionId], '%SELECT claimant FROM public.c4_session%',
      async pending => { pending.disconnect(); await delay(50); })).done);
    claimRefused(await (await blockedClaim(holdSession, [sessionId], '%SELECT claimant FROM public.c4_session%',
      async (_pending, connection) => {
        await connection.query('DELETE FROM public.c4_membership WHERE actor = $1', [actorBob]);
      })).done, 403, 503);
    claimRefused(await get(holder, peer), 403);
    await query('INSERT INTO public.c4_membership VALUES (1,$1)', [actorBob]);
    claimRefused(await (await blockedClaim('SELECT 1 FROM public.c4_oauth_recovery WHERE account_id = $1 FOR UPDATE',
      [bob], '%FROM public.c4_oauth_recovery%FOR UPDATE%', async () => {
        t.mock.method(Date, 'now', () => second.expiresAt);
      })).done, 403);
    t.mock.restoreAll();
    claimRefused(await (await blockedClaim('SELECT 1 FROM public.c4_oauth_grant WHERE account_id = $1 FOR UPDATE',
      [bob], '%FROM public.c4_oauth_grant%FOR UPDATE%', async (_pending, connection) => {
        await connection.query('UPDATE public.c4_oauth_grant SET disabled = true WHERE account_id = $1', [bob]);
      })).done, 503);
    await query('UPDATE public.c4_oauth_grant SET disabled = false WHERE account_id = $1', [bob]);
    assert.equal(await version(), beforeRaces);
    await t.test('pending admission serializes with Claim and fences authority during lock waits', async () => {
      let contender: ReturnType<typeof post> | undefined;
      const claimFirst = await blockedClaim(holdSession, [sessionId], '%SELECT claimant FROM public.c4_session%',
        async () => { contender = post(pendingPath, author, input(randomUUID(), 'denied old holder')); });
      assert.equal((await claimFirst.done).status, 200);
      assert.ok(contender);
      assert.equal((await contender.done).status, 409);
      await expectHolder(post(claim, author).done, alice);
      const beforeHandoff = input(randomUUID(), '🐈'.repeat(128));
      const pendingFirst = await blockedClaim('LOCK TABLE public.c4_oauth_pending IN SHARE MODE', [],
        '%INSERT INTO public.c4_oauth_pending%', async () => { contender = post(claim, peer); },
        author, () => post(pendingPath, author, beforeHandoff));
      assert.ok(contender);
      assert.equal((await pendingFirst.done).status, 201);
      await expectHolder(contender.done, bob);
      assert.equal((await post(pendingLookup, author, beforeHandoff).done).status, 200);
      await expectHolder(post(claim, author).done, alice);
      const unchanged = await pendingRows();
      const revoked = input(randomUUID(), 'not committed');
      await expectHolder(post(claim, peer).done, bob);
      try {
        const expiredRecovery = await blockedClaim('SELECT 1 FROM public.c4_oauth_recovery WHERE account_id = $1 FOR UPDATE',
          [bob], '%FROM public.c4_oauth_recovery%FOR UPDATE%', async () => {
            t.mock.method(Date, 'now', () => second.expiresAt);
          }, peer, () => post(pendingPath, peer, revoked));
        assert.equal((await expiredRecovery.done).status, 403);
      } finally { t.mock.restoreAll(); }
      await expectHolder(post(claim, author).done, alice);
      const blockedInsert = (act: Parameters<typeof blockedClaim>[3]) =>
        blockedClaim('LOCK TABLE public.c4_oauth_pending IN SHARE MODE', [], '%INSERT INTO public.c4_oauth_pending%',
          act, author, () => post(pendingPath, author, revoked));
      try {
        assert.equal((await (await blockedInsert(async () => { offset = 5 * 60_000; })).done).status, 403);
      } finally { offset = 0; }
      await assert.rejects((await blockedInsert(async pending => { pending.disconnect(); await delay(50); })).done);
      await expectHolder(post(claim, peer).done, bob);
      const lostMember = await blockedClaim(holdSession, [sessionId], '%SELECT claimant FROM public.c4_session%',
        async (_, connection) => {
          await connection.query('UPDATE public.c4_session SET claimant = $1 WHERE id = $2', [oauthAccountActor(alice), sessionId]);
          await connection.query('DELETE FROM public.c4_membership WHERE actor = $1', [actorBob]);
        }, peer, () => post(pendingPath, peer, revoked));
      const { status } = await lostMember.done;
      assert.ok(status === 403 || status === 503);
      await query('INSERT INTO public.c4_membership VALUES (1,$1)', [actorBob]);
      const hidden = await blockedClaim('LOCK TABLE public.c4_oauth_pending IN ACCESS EXCLUSIVE MODE', [],
        '%SELECT account_id, content, state%', async (_, connection) => {
          await connection.query('DELETE FROM public.c4_membership WHERE actor = $1', [actorBob]);
        }, peer, () => https(pendingPath, { Cookie: peer }));
      const withheld = await hidden.done;
      assert.equal(withheld.status, 403);
      assert.equal(withheld.text, '{"error":{"code":"pending_denied"}}');
      await query('INSERT INTO public.c4_membership VALUES (1,$1)', [actorBob]);
      assert.deepEqual(await pendingRows(), unchanged);
      for (let i = 0; i < 21; ++i)
        assert.equal((await post(pendingPath, author, input(randomUUID(), 'x')).done).status, 201);
      const listing = await get(pendingPath, peer);
      assert.equal(listing.status, 200);
      assert.deepEqual(JSON.parse(listing.text), {
        requests: Array.from({ length: 20 }, () => ({ author: oauthAccountActor(alice), content: 'x', status: 'pending' })),
      });
      assert.equal((await post(pendingLookup, author, pendingInput).done).status, 200, 'lookup is independent of truncation');
      assert.deepEqual(await rows(), []);
      assert.deepEqual(sent, []);
      called();
    });
    await t.test('controls serialize with Claim and competing versions; stale authority cannot mutate', async () => {
      const before = await pendingRows();
      const blockControl = (act: Parameters<typeof blockedClaim>[3]) =>
        blockedClaim('LOCK TABLE public.c4_oauth_pending IN SHARE MODE', [],
          '%UPDATE public.c4_oauth_pending SET state%', act, author, () => control('stop', author, requestId, '3'));
      try {
        assert.equal((await (await blockControl(async () => { offset = 5 * 60_000; })).done).status, 403);
      } finally { offset = 0; }
      await assert.rejects((await blockControl(async pending => { pending.disconnect(); await delay(50); })).done);
      const expired = await blockedClaim('SELECT 1 FROM public.c4_oauth_recovery WHERE account_id = $1 FOR UPDATE',
        [alice], '%FROM public.c4_oauth_recovery%FOR UPDATE%', async () => {
          t.mock.method(Date, 'now', () => first.expiresAt);
        }, author, () => control('stop', author, requestId, '3'));
      try { assert.equal((await expired.done).status, 403); } finally { t.mock.restoreAll(); }
      const memberGone = await blockedClaim(holdSession, [sessionId], '%SELECT claimant FROM public.c4_session%',
        async (_, connection) => {
          await connection.query('DELETE FROM public.c4_membership WHERE actor = $1', [actorBob]);
        }, peer, () => control('stop', peer, requestId, '1'));
      assert.ok([403, 503].includes((await memberGone.done).status ?? 0));
      await query('INSERT INTO public.c4_membership VALUES (1,$1)', [actorBob]);
      const readWithheld = await blockedClaim('LOCK TABLE public.c4_oauth_pending IN ACCESS EXCLUSIVE MODE', [],
        '%SELECT state, version::text FROM public.c4_oauth_pending%', async (_, connection) => {
          await connection.query('DELETE FROM public.c4_membership WHERE actor = $1', [actorBob]);
        }, peer, () => control('status', peer, requestId));
      assert.equal((await readWithheld.done).text, '{"error":{"code":"pending_denied"}}');
      await query('INSERT INTO public.c4_membership VALUES (1,$1)', [actorBob]);
      for (const column of ['disabled', 'generation']) {
        const grantGone = await blockedClaim('SELECT 1 FROM public.c4_oauth_grant WHERE account_id = $1 FOR UPDATE',
          [alice], '%FROM public.c4_oauth_grant%FOR UPDATE%', async (_, connection) => {
            await connection.query(`UPDATE public.c4_oauth_grant SET ${column} = $2 WHERE account_id = $1`,
              [alice, column === 'disabled' ? true : randomUUID()]);
          }, author, () => control('stop', author, requestId, '3'));
        assert.equal((await grantGone.done).status, 503);
        await query(`UPDATE public.c4_oauth_grant SET ${column} = $2 WHERE account_id = $1`,
          [alice, column === 'disabled' ? false : first.generation]);
      }
      assert.deepEqual(await pendingRows(), before);
      let contender: Promise<ResponseResult> | undefined;
      let handoff: ReturnType<typeof post> | undefined;
      const winner = await blockControl(async () => {
        handoff = post(claim, peer);
        contender = pendingControl('stop', author, requestId, '3');
      });
      assert.equal((await winner.done).text, '{"status":"stopped","version":"4"}');
      assert.ok(handoff && contender);
      await expectHolder(handoff.done, bob);
      assert.equal((await contender).status, 409);
      assert.deepEqual(await pendingRows(), before.map(row => row.request_id === requestId && row.account_id === String(alice)
        ? { ...row, state: 'stopped', version: '4' } : row));
      assert.equal((await pendingControl('status', author, requestId)).text, '{"status":"stopped","version":"4"}');
      assert.equal((await pendingControl('status', peer, requestId)).text, '{"status":"pending","version":"1"}');
      assert.equal((await pendingControl('stop', peer, requestId, '1')).text, '{"status":"stopped","version":"2"}');
      assert.equal((await pendingControl('resume', author, requestId, '2')).status, 409);
      assert.equal((await pendingControl('resume', author, requestId, '4')).text, '{"status":"pending","version":"5"}');
      assert.equal((await pendingControl('stop', author, requestId, '5')).text, '{"status":"stopped","version":"6"}');
      assert.equal((await pendingControl('resume', author, requestId, '4')).status, 409);
      assert.equal((await pendingControl('status', author, requestId)).text, '{"status":"stopped","version":"6"}');
      await expectHolder(post(claim, author).done, alice);
      assert.deepEqual(await rows(), []);
      assert.deepEqual(sent, []);
      called();
    });
    called();
    const searchPath = '/api/sessions/search';
    const search = (cookies = author, body: string | Buffer = 'Shared Session', extra?: Record<string, string>,
      url = searchPath) => https(url, {
      Cookie: cookies, Origin: oauthOrigin, 'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(body)), ...extra,
    }, 'POST', body);
    for (const cookies of [author, peer]) {
      const observed = await search(cookies).done;
      assert.equal(observed.status, 200, 'authorized members can explicitly search retained Sessions');
      assert.deepEqual(JSON.parse(observed.text), { results: [{ href: `/sessions/${sessionId}`, excerpt: 'Shared Session' }] });
      assert.equal(observed.cache, 'private, no-store');
      assert.deepEqual(observed.cookies, []);
    }
    called();
    for (const [label, status, response] of [
      ['GET', 404, () => get(metadata, author)],
      ['query selector', 404, () => post(`${metadata}?account=${bob}`, author).done],
      ['body selector', 400, () => post(metadata, author, '{"repository":"other/repo"}').done],
      ['encoded body', 400, () => post(metadata, author, undefined, { 'Content-Encoding': 'gzip' }).done],
      ['chunked body', 400, () => https(metadata, {
        Cookie: author, Origin: oauthOrigin, 'Transfer-Encoding': 'chunked',
      }, 'POST', 'x').done],
      ['wrong Host', 403, () => post(metadata, author, undefined, { Host: 'wrong.invalid' }).done],
      ['wrong Origin', 403, () => post(metadata, author, undefined, { Origin: 'https://wrong.invalid' }).done],
      ['missing Origin', 403, () => https(metadata, { Cookie: author }, 'POST').done],
      ['forwarded Host', 403, () => post(metadata, author, undefined, { 'X-Forwarded-Host': new URL(oauthOrigin).host }).done],
      ['missing cookies', 401, () => post(metadata).done],
      ['ambiguous cookie', 401, () => post(metadata, `${author}; ${a[1]}`).done],
      ['wrong browser', 403, () => post(metadata, `${a[0]}; ${b[1]}`).done],
      ['unreadable detail', 403, () => post(`/api/sessions/${'z'.repeat(24)}/repository-metadata`, peer).done],
    ] as const) assert.equal((await response()).status, status, label);
    await get('/', author);
    await get(`/api/sessions/${sessionId}`, author);
    await get(path, author);
    called();
    const removeBob = () => query('DELETE FROM public.c4_membership WHERE actor = $1', [oauthAccountActor(bob)]);
    const addBob = () => query('INSERT INTO public.c4_membership(workspace_id, actor) VALUES (1, $1)', [oauthAccountActor(bob)]);
    const refusedSearch = async (response: ReturnType<typeof search>['done'], status: number) => {
      const observed = await response;
      assert.equal(observed.status, status);
      assert.equal(observed.cache, 'private, no-store');
      assert.deepEqual(observed.cookies, []);
      assert.match(observed.text, /^\{"error":\{"code":"(?:invalid_request|unauthorized|forbidden|search_denied|storage_unavailable)"\}\}$/);
    };
    for (const [status, response] of [
      [404, get(searchPath, author)],
      [404, search(author, 'needle', {}, `${searchPath}?q=needle`).done],
      [403, search(author, 'needle', { Origin: 'https://wrong.invalid' }).done],
      [403, search(author, 'needle', { Host: 'wrong.invalid' }).done],
      [403, search(author, 'needle', { 'X-Forwarded-Host': new URL(oauthOrigin).host }).done],
      [403, https(searchPath, { Cookie: author }, 'POST').done],
      [400, search(author, 'needle', { 'Content-Encoding': 'gzip' }).done],
      [400, search(author, 'needle', { 'Content-Type': 'application/json' }).done],
      [400, https(searchPath, { Cookie: author, Origin: oauthOrigin, 'Transfer-Encoding': 'chunked' }, 'POST', 'needle').done],
      [400, search(author, '').done],
      [400, search(author, ' \t ').done],
      [400, search(author, '\0').done],
      [400, search(author, Buffer.from([0xc3, 0x28])).done],
      [400, search(author, `${'🐈'.repeat(256)}x`).done],
      [401, search('').done],
      [401, search(a.slice(0, 2).join('; ')).done],
      [401, search(`${author}; ${a[2]}`).done],
      [403, search([a[0], b[1], b[2]].join('; ')).done],
      [403, search([a[0], a[1], b[2]].join('; ')).done],
    ] as const) await refusedSearch(response, status);

    const hits = async (value: string, cookies = author) => {
      const response = await search(cookies, value).done;
      assert.equal(response.status, 200);
      assert.equal(response.cache, 'private, no-store');
      assert.deepEqual(response.cookies, []);
      return JSON.parse(response.text);
    };
    assert.deepEqual(await hits('🐈'.repeat(256)), { results: [] });
    const low = '0'.repeat(24), high = 'z'.repeat(24);
    const link = (id: string, excerpt: string) => ({ href: `/sessions/${id}`, excerpt });
    const insertTurn = (id: string, position: number, prompt: string, reply: string | null = null) =>
      query(`INSERT INTO public.c4_turn VALUES (1,$1,$2,$3,$4,$5,
        CASE WHEN $5::text IS NULL THEN 'legacy_unanswered' ELSE 'complete' END,NULL,NULL,$5 IS NULL)`,
      [id, position, oauthAccountActor(alice), prompt, reply]);
    const needle = '[.*] <b>literal</b>';
    const querySentinel = 'synthetic-search-query-not-retained';
    const excerptSentinel = 'synthetic-search-excerpt-not-logged';
    const exactField = `byte-limit${'🐈'.repeat(2045)}xx`;
    assert.equal(Buffer.byteLength(exactField), 8192);
    await query('INSERT INTO public.c4_session VALUES ($1,1,$3,$4),($2,1,$3,$4)',
      [low, high, `${needle} title`, oauthAccountActor(alice)]);
    await insertTurn(high, 1, `${needle} high`);
    await insertTurn(low, 10, `${needle} tenth`);
    await insertTurn(low, 2, `${needle} ${excerptSentinel}`, `${needle} reply`);
    await insertTurn(low, 11, exactField);
    const ordered = { results: [link(low, `${needle} title`), link(low, `${needle} ${excerptSentinel}`),
      link(low, `${needle} reply`), link(low, `${needle} tenth`), link(high, `${needle} title`), link(high, `${needle} high`)] };
    assert.deepEqual(await hits(needle), ordered);
    await insertTurn(low, 12, `${needle} ${'🐈'.repeat(180)} -----BEGIN PRIVATE KEY-----`, `${exactField}x ${needle}`);
    assert.deepEqual(await hits(needle, peer), ordered, 'withheld fields add no observable matches');
    assert.deepEqual(await hits('byte-limit'), { results: [link(low, `byte-limit${'🐈'.repeat(150)}`)] });
    assert.deepEqual(await hits('<b>LITERAL</b>'), { results: [] });
    assert.deepEqual(await hits(querySentinel), { results: [] });

    await query(`INSERT INTO public.c4_session SELECT lpad(n::text,24,'a'),1,'No title hit',$1
      FROM generate_series(1,29) n`, [oauthAccountActor(alice)]);
    await query(`INSERT INTO public.c4_turn SELECT 1,$1,n,$2,'cap-hit ' || n,NULL,'legacy_unanswered',NULL,NULL,true
      FROM generate_series(20,526) n`, [low, oauthAccountActor(alice)]);
    assert.equal((await query('SELECT count(*)::int AS n FROM public.c4_turn')).rows[0].n, 512);
    assert.deepEqual(await hits('cap-hit 52'), { results: [52, 520, 521, 522, 523, 524, 525, 526]
      .map(n => link(low, `cap-hit ${n}`)) });
    const capped = { results: Array.from({ length: 20 }, (_, i) => link(low, `cap-hit ${i + 20}`)) };
    await query('UPDATE public.c4_turn SET prompt = $2 WHERE session_id = $1 AND position > 39', [low, 'no hit']);
    assert.deepEqual(await hits('cap-hit'), capped);
    await query('UPDATE public.c4_turn SET prompt = $2 WHERE session_id = $1 AND position = 40', [low, 'cap-hit 40']);
    assert.deepEqual(await hits('cap-hit'), capped);
    await insertTurn(low, 527, 'overflow turn');
    await refusedSearch(search(author, 'cap-hit').done, 403);
    await query('DELETE FROM public.c4_turn WHERE session_id = $1 AND position = 527', [low]);
    await query('INSERT INTO public.c4_session VALUES ($1,1,$2,$3)', ['y'.repeat(24), 'Overflow', oauthAccountActor(alice)]);
    await refusedSearch(search(author, 'cap-hit').done, 403);
    await query('DELETE FROM public.c4_session WHERE id = $1', ['y'.repeat(24)]);
    await query('DELETE FROM public.c4_turn');
    await query('DELETE FROM public.c4_session WHERE id <> $1', [sessionId]);
    assert.deepEqual(await inspectWorkspace(settings), workspace);
    db.assertQuiet([querySentinel, excerptSentinel]);

    const duringRead = async (request: () => ReturnType<typeof search>,
      change: (lock: SqlClient, pending: ReturnType<typeof search>) => Promise<unknown>) => {
      let pending: ReturnType<typeof search> | undefined;
      await sql(settings, async lock => {
        await lock.query('BEGIN');
        await lock.query('LOCK TABLE public.c4_turn IN ACCESS EXCLUSIVE MODE');
        pending = request();
        const early = pending.done.then(() => assert.fail('Did not enter the real workspace read'));
        const entered = async () => {
          for (let i = 0; i < 60; i++) {
            const result = await lock.query<{ waiting: boolean }>(`SELECT EXISTS (SELECT FROM pg_locks
              WHERE relation = 'public.c4_turn'::regclass AND mode = 'AccessShareLock' AND NOT granted) AS waiting`);
            if (result.rows[0].waiting) return;
            await delay(25);
          }
          assert.fail('Timed out waiting for the real corpus read');
        };
        try {
          await Promise.race([early, entered()]);
          await change(lock, pending);
        } finally {
          await lock.query('COMMIT');
        }
      });
      assert.ok(pending);
      return pending;
    };
    const duringSearch = async (cookies: string, change: (lock: SqlClient,
      pending: ReturnType<typeof search>) => Promise<unknown>, status: number | 'disconnect' = 403) => {
      const pending = await duringRead(() => search(cookies), change);
      if (status === 'disconnect') await assert.rejects(pending.done);
      else await refusedSearch(pending.done, status);
    };
    const readHolder = (cookies: string) => https(holder, { Cookie: cookies });
    const authorizationRows = async () => (await query(`SELECT jsonb_build_array(
      (SELECT jsonb_agg(g ORDER BY account_id) FROM public.c4_oauth_grant g),
      (SELECT jsonb_agg(r ORDER BY digest) FROM public.c4_oauth_recovery r))::text AS state`)).rows[0].state;
    const authorityBefore = await authorizationRows();
    // The membership DELETE checks the turn FK. Run it in the lock owner so
    // the reader remains blocked until both the deletion and unlock commit.
    await duringSearch(peer, lock => lock.query('DELETE FROM public.c4_membership WHERE actor = $1', [oauthAccountActor(bob)]));
    await refusedSearch(search(peer).done, 403);
    await addBob();
    claimRefused(await (await duringRead(() => readHolder(peer), lock =>
      lock.query('DELETE FROM public.c4_membership WHERE actor = $1', [actorBob]))).done, 403);
    await addBob();
    claimRefused(await (await duringRead(() => readHolder(peer), async () => { offset = 5 * 60_000; })).done, 403);
    offset = 0;
    claimRefused(await (await duringRead(() => post(claim, peer), async () => { offset = 5 * 60_000; })).done, 403);
    offset = 0;
    await expectHolder(get(holder, author), bob);
    await expectHolder(post(claim, author).done, alice);
    await duringSearch(peer, async () => { offset = 5 * 60_000; });
    await refusedSearch(search(peer).done, 403);
    offset = 0;
    await duringSearch(peer, async (_lock, pending) => { pending.disconnect(); }, 'disconnect');
    await query('ALTER TABLE public.c4_membership RENAME TO c4_membership_unreadable');
    await refusedSearch(search(peer).done, 503);
    await query('ALTER TABLE public.c4_membership_unreadable RENAME TO c4_membership');
    await duringSearch(peer, () => query('UPDATE public.c4_oauth_recovery SET expires_ms = expires_ms + 1 WHERE account_id = $1', [bob]), 503);
    await query('UPDATE public.c4_oauth_recovery SET expires_ms = expires_ms - 1 WHERE account_id = $1', [bob]);
    await query('ALTER TABLE public.c4_turn RENAME TO c4_turn_unreadable');
    await refusedSearch(search(peer).done, 503);
    await query('ALTER TABLE public.c4_turn_unreadable RENAME TO c4_turn');
    assert.deepEqual(await authorizationRows(), authorityBefore, 'search never mutates grant or recovery state');
    assert.deepEqual(await rows(), []);
    assert.deepEqual(sent, []);
    called();
    await removeBob();
    assert.equal((await post(metadata, peer).done).status, 403);
    await addBob();
    called();
    for (const response of [
      () => new Response(null, { status: 401 }),
      () => new Response(null, { status: 429 }),
      () => Response.json({ id: String(bob), login }),
      () => Response.json({ id: alice, login }),
      () => { offset = 5 * 60_000; return Response.json({ id: bob, login }); },
      async () => { await removeBob(); return Response.json({ id: bob, login }); },
    ]) {
      accountReply = response;
      assert.equal((await post(metadata, peer).done).status, 403);
      called(`account:${bob}`);
      offset = 0;
    }
    accountReply = undefined;
    await addBob();
    for (const [id, cookies, suffix] of [[alice, author, '; GitHub reports pull permission'], [bob, peer, '']] as const) {
      const observed = await post(metadata, cookies).done;
      assert.equal(observed.status, 200, 'authorized empty metadata action');
      assert.equal(observed.cache, 'private, no-store');
      assert.equal(observed.text, JSON.stringify({ status: `Matching metadata visible${suffix}` }));
      called(`account:${id}`, `repository:${id}`);
    }
    const race = async (cookies: string, change: () => Promise<unknown>, status = 200) => {
      const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
      repositoryReply = async () => {
        entered.resolve();
        await release.promise;
        return status === 200 ? Response.json(expectedRepository) : new Response('private sentinel', { status });
      };
      const response = post(metadata, cookies).done;
      try {
        await Promise.race([entered.promise, response.then(() => assert.fail('Expected a pending repository GET'))]);
        await change();
      } finally { release.resolve(); }
      const observed = await response;
      repositoryReply = undefined;
      assert.ok(observed.status === 403 || observed.status === 503);
      assert.match(observed.text, /^\{"error":\{"code":"(?:metadata_denied|storage_unavailable)"\}\}$/);
      assert.equal(observed.cache, 'private, no-store');
      called(`account:${bob}`, `repository:${bob}`);
    };
    await race(peer, removeBob, 404);
    await addBob();
    await race(peer, async () => { offset = 8 * 60 * 60_000; });
    offset = 0;
    await race(peer, () => query('ALTER TABLE public.c4_membership RENAME TO c4_membership_unreadable'), 503);
    await query('ALTER TABLE public.c4_membership_unreadable RENAME TO c4_membership');
    assert.deepEqual(await rows(), []);
    assert.deepEqual(sent, []);
    const beforeQueue = calls.filter(value => value.startsWith('repository:')).length;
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
    claimRefused(await get(holder, author), 403);
    claimRefused(await post(claim, author).done, 403);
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
        repository_id: '1506026676', repository: 'dunalduck0/archon-lite-arena-c4', content: fixedValidationContent },
      { account_id: String(bob), request_id: secondId, session_id: sessionId, generation: second.generation,
        repository_id: '1506026676', repository: 'dunalduck0/archon-lite-arena-c4', content: fixedValidationContent },
    ]);
    assert.equal(calls.filter(value => value.startsWith('repository:')).length, beforeQueue);
    cursor = calls.length;
    await race(peer, () => grants.commit(bob, token(bob)), 503);
    assert.equal((await post(metadata, peer).done).status, 403);
    called();
    const replacement = await grants.commit(bob, token(bob));
    const recovered = (await recover(replacement.secret)).join('; ');
    called(`account:${bob}`);
    await race(recovered, () => post('/api/logout', recovered).done);
    const disabled = await grants.commit(bob, token(bob));
    const disabledCookies = (await recover(disabled.secret)).join('; ');
    await grants.disable(bob, disabled.generation);
    called(`account:${bob}`);
    assert.equal((await post(metadata, disabledCookies).done).status, 403);
    claimRefused(await post(claim, disabledCookies).done, 403);
    claimRefused(await get(holder, disabledCookies), 403);
    assert.equal((await get(pendingPath, disabledCookies)).text, '{"error":{"code":"pending_denied"}}');
    called();
    await t.test('artifact disclosure withholds missing and empty results on logout and grant replacement', async () => {
      const { secret } = await grants.commit(bob, token(bob));
      const binding = (await recover(secret)).join('; ');
      called(`account:${bob}`);
      const replaced = await lockArtifact(() => artifactDetail(binding), async () => {
        await grants.commit(bob, token(bob));
      });
      await artifactFailure(replaced, 403, 'artifacts_denied');
      const fresh = await grants.commit(bob, token(bob));
      const signedIn = (await recover(fresh.secret)).join('; ');
      called(`account:${bob}`);
      const loggedOut = await lockArtifact(() => artifactList(signedIn), async () => {
        assert.equal((await post('/api/logout', signedIn).done).status, 200);
      });
      await artifactFailure(loggedOut, 403, 'artifacts_denied');
      called();
    });
    const searchGrant = await grants.commit(bob, token(bob));
    const searchCookies = (await recover(searchGrant.secret)).join('; ');
    called(`account:${bob}`);
    await duringSearch(searchCookies, () => post('/api/logout', searchCookies).done);
    await refusedSearch(search(searchCookies).done, 403);
    assert.equal((await get(pendingPath, searchCookies)).status, 403);
    called();
    const filterGrant = await grants.commit(bob, token(bob));
    const filterCookies = (await recover(filterGrant.secret)).join('; ');
    called(`account:${bob}`);
    await refusedSessions(await duringSessionsQuery(() => querySessions(filterCookies), async () => {
      assert.equal((await post('/api/logout', filterCookies).done).status, 200);
    }), 403, 'session_query_denied');
    called();
    const active = await grants.commit(bob, token(bob));
    const activeCookies = await recover(active.secret);
    called(`account:${bob}`);
    let replaced = '';
    const replaceSession = async () => {
      const signedIn = await post('/auth/device/recover', activeCookies.join('; ')).done;
      assert.equal(signedIn.text, '{"status":"signed_in"}');
      replaced = [activeCookies[0], ...signedIn.cookies.map(value => value.split(';')[0])].join('; ');
    };
    await duringSearch(activeCookies.join('; '), replaceSession);
    assert.equal((await get(pendingPath, activeCookies.join('; '))).status, 403);
    called(`account:${bob}`);
    claimRefused(await (await duringRead(() => readHolder(replaced), replaceSession)).done, 403);
    called(`account:${bob}`);
    await duringSearch(replaced, () => grants.commit(bob, token(bob)));
    assert.equal((await post(pendingLookup, replaced, pendingInput).done).status, 403);
    called();
    const expiringAt = clock() + 60_000;
    const expiring = await grants.commit(bob, token(bob), expiringAt);
    const expiringCookies = (await recover(expiring.secret)).join('; ');
    called(`account:${bob}`);
    const beforeExpiry = await authorizationRows();
    try {
      await duringSearch(expiringCookies, async () => { t.mock.method(Date, 'now', () => expiringAt); });
      await refusedSearch(search(expiringCookies).done, 403);
      claimRefused(await post(claim, expiringCookies).done, 403);
      claimRefused(await get(holder, expiringCookies), 403);
      assert.equal((await get(pendingPath, expiringCookies)).status, 403);
      assert.deepEqual(await authorizationRows(), beforeExpiry, 'expired search does not disable a grant');
    } finally { t.mock.restoreAll(); }
    await duringSearch(expiringCookies, () => grants.disable(bob, expiring.generation));
    called();
    offset += 8 * 60 * 60_000;
    assert.equal((await get(path, peer)).status, 401);
    await app.close();
    app = await listenOAuth(reads, oauthAdmission(provider, grants, [alice], reads.isMember, timing, {},
      oauthMetadataOptions(transport), oauthRepositoryBinding), cert, tlsKey);
    offset = 0;
    const outsider = await grants.commit(bob, token(bob));
    const home = await get('/');
    const cookieHeader = `${home.cookies[0].split(';')[0]}; ${cookie('recovery', outsider.secret)}`;
    assert.equal((await post('/auth/device/recover', cookieHeader).done).text, '{"status":"denied"}');
    assert.equal((await post(metadata, cookieHeader).done).status, 401);
    await refusedSearch(search(cookieHeader).done, 401);
    await refusedSessions(querySessions(cookieHeader), 401, 'unauthorized');
    await artifactFailure(artifactList(cookieHeader), 401, 'unauthorized');
    await artifactFailure(artifactDetail(replaced), 403, 'artifacts_denied');
    claimRefused(await post(claim, cookieHeader).done, 401);
    claimRefused(await get(holder, cookieHeader), 401);
    assert.equal((await get(pendingPath, cookieHeader)).status, 401);
    called();
    assert.deepEqual(await inspectWorkspace(settings), workspace);
    await queue.close();
    await app.close();
    const listenClaims = (writer: NonNullable<typeof owner>) =>
      listenOAuth(reads, oauthAdmission(provider, writer, [alice, bob], reads.isMember, timing), cert, tlsKey);
    app = await listenClaims(grants);
    const signedOut = (await recover(outsider.secret)).join('; ');
    called(`account:${bob}`);
    const invalidating = Promise.withResolvers<void>();
    const invalidate = grants.invalidate;
    const observeLogout = t.mock.method(grants, 'invalidate', (secret: string) => {
      invalidating.resolve(); // Local session was revoked before the writer wait.
      return invalidate(secret);
    });
    const beforeLogout = await version();
    let logout: ReturnType<typeof post> | undefined;
    try {
      const blocked = await blockedClaim('LOCK TABLE public.c4_session IN SHARE MODE', [],
        '%UPDATE public.c4_session SET claimant%', async () => {
          logout = post('/api/logout', signedOut);
          await Promise.race([invalidating.promise, delay(1_000).then(() => assert.fail('Logout did not revoke locally'))]);
        }, signedOut);
      claimRefused(await blocked.done, 403);
      assert.ok(logout);
      assert.equal((await logout.done).status, 200);
      claimRefused(await get(holder, signedOut), 403);
      assert.equal(await version(), beforeLogout);
    } finally { observeLogout.mock.restore(); }
    const replacementForAck = await grants.commit(bob, token(bob));
    const claimant = (await recover(replacementForAck.secret)).join('; ');
    called(`account:${bob}`);
    const persistedBefore = await rows();
    const grantsBefore = await authorizationRows();
    fault.arm();
    claimRefused(await post(claim, claimant).done, 503);
    assert.ok(fault.dropped(), 'real COMMIT acknowledgment was dropped');
    const changedOnce = await version();
    claimRefused(await get(holder, claimant), 503);
    claimRefused(await post(claim, claimant).done, 503);
    assert.equal(await version(), changedOnce, 'a lost writer cannot replay');
    await app.close();
    await owner?.close();
    const reopened = owner = await openOAuthGrantStore(settings, key);
    app = await listenClaims(reopened);
    claimRefused(await get(holder, claimant), 403);
    const reauthorized = (await recover(replacementForAck.secret)).join('; ');
    await expectHolder(get(holder, reauthorized), bob);
    assert.equal(await version(), changedOnce, 'readback never rewrites the claimant');
    assert.deepEqual(await authorizationRows(), grantsBefore);
    assert.deepEqual(await rows(), persistedBefore);
    assert.deepEqual(sent, [alice, bob]);
    assert.deepEqual(await inspectWorkspace(settings), {
      ...workspace, sessions: [{ ...workspace.sessions[0], claimant: oauthAccountActor(bob) }],
    });
    called(`account:${bob}`);
    await t.test('uncertain pending COMMIT fences the writer and reconciles only after restart', async () => {
      await app?.close();
      await owner?.close();
      const pendingFault = await withWriterAckFault(() => openOAuthGrantStore(settings, key, requireOAuthControlsSchema));
      owner = pendingFault.value;
      const listenPending = (writer: NonNullable<typeof owner>, roster = [alice, bob]) =>
        listenOAuth(reads, oauthAdmission(provider, writer, roster, reads.isMember, timing, {}, undefined,
          oauthRepositoryBinding), cert, tlsKey);
      app = await listenPending(owner);
      const cookies = (await recover(replacementForAck.secret)).join('; ');
      called(`account:${bob}`);
      const uncertainId = randomUUID();
      const body = input(uncertainId, 'Pending after lost COMMIT acknowledgment');
      const before = await pendingRows();
      pendingFault.arm();
      const uncertain = await post(pendingPath, cookies, body).done;
      assert.equal(uncertain.status, 503);
      assert.ok(pendingFault.dropped());
      assert.equal((await post(pendingLookup, cookies, body).done).status, 503);
      assert.equal((await post(pendingPath, cookies, body).done).status, 503);
      const durable = await pendingRows();
      assert.deepEqual(durable.slice(0, -1), before);
      assert.equal(durable.at(-1)?.request_id, uncertainId);
      await app.close();
      await owner.close();
      await db.restart();
      owner = await openOAuthGrantStore(settings, key, requireOAuthControlsSchema);
      app = await listenPending(owner);
      assert.equal((await post(pendingLookup, cookies, body).done).status, 403);
      const recovered = (await recover(replacementForAck.secret)).join('; ');
      called(`account:${bob}`);
      assert.equal((await post(pendingLookup, recovered, body).done).text, '{"status":"pending"}');
      assert.equal((await post(pendingLookup, recovered, input(uncertainId, 'different')).done).status, 409);
      assert.equal((await post(pendingLookup, recovered, input(randomUUID(), 'missing')).done).status, 404);
      assert.deepEqual(await pendingRows(), durable);
      assert.deepEqual(await rows(), persistedBefore);
      assert.deepEqual(await authorizationRows(), grantsBefore);
      assert.deepEqual(sent, [alice, bob]);
      called();
      const invalidating = Promise.withResolvers<void>();
      const invalidate = owner.invalidate;
      const observeLogout = t.mock.method(owner, 'invalidate', (secret: string) => {
        invalidating.resolve();
        return invalidate(secret);
      });
      let logout: ReturnType<typeof post> | undefined;
      try {
        const blocked = await blockedClaim('LOCK TABLE public.c4_oauth_pending IN SHARE MODE', [],
          '%INSERT INTO public.c4_oauth_pending%', async () => {
            logout = post('/api/logout', recovered);
            await Promise.race([invalidating.promise, delay(1_000).then(() => assert.fail('Logout did not revoke locally'))]);
          }, recovered, () => post(pendingPath, recovered, input(randomUUID(), 'cancelled pending request')));
        assert.equal((await blocked.done).status, 403);
        assert.ok(logout);
        assert.equal((await logout.done).status, 200);
        assert.equal((await post(pendingLookup, recovered, body).done).status, 403);
        assert.deepEqual(await pendingRows(), durable);
      } finally { observeLogout.mock.restore(); }
      const controlBinding = await owner.commit(bob, token(bob));
      const updatedGrants = await authorizationRows();
      await app.close();
      await owner.close();
      const controlFault = await withWriterAckFault(() => openOAuthGrantStore(settings, key, requireOAuthControlsSchema));
      owner = controlFault.value;
      app = await listenPending(owner);
      const fresh = (await recover(controlBinding.secret)).join('; ');
      called(`account:${bob}`);
      controlFault.arm();
      assert.equal((await pendingControl('stop', fresh, uncertainId, '1')).status, 503);
      assert.ok(controlFault.dropped(), 'real controls COMMIT acknowledgment was dropped');
      assert.equal((await pendingControl('status', fresh, uncertainId)).status, 503);
      assert.equal((await pendingControl('stop', fresh, uncertainId, '1')).status, 503);
      const stopped = durable.map(row => row.request_id === uncertainId ? { ...row, state: 'stopped', version: '2' } : row);
      assert.deepEqual(await pendingRows(), stopped);
      await app.close();
      await owner.close();
      await db.restart();
      owner = await openOAuthGrantStore(settings, key, requireOAuthControlsSchema);
      app = await listenPending(owner, [alice]);
      assert.equal((await pendingControl('status', fresh, uncertainId)).status, 403);
      const home = await get('/');
      const newBrowser = home.cookies[0].split(';')[0];
      assert.equal((await post('/auth/device/recover', `${newBrowser}; ${cookie('recovery', controlBinding.secret)}`).done).text,
        '{"status":"denied"}');
      called();
      await app.close();
      app = await listenPending(owner);
      const resumedBrowser = await recover(controlBinding.secret);
      called(`account:${bob}`);
      const active = resumedBrowser.join('; ');
      assert.equal((await pendingControl('status', active, uncertainId)).text, '{"status":"stopped","version":"2"}');
      assert.equal((await pendingControl('status', active, randomUUID())).status, 404);
      assert.equal((await post(pendingLookup, active, body).done).text, '{"status":"stopped"}');
      assert.deepEqual(await pendingRows(), stopped, 'readback and replay denial never write');
      assert.deepEqual(await authorizationRows(), updatedGrants);
      const transact = owner.sessionTransaction;
      type Authority = Parameters<typeof transact>[0];
      type Transaction = Parameters<Parameters<typeof transact>[2]>[0];
      let replacement: string | undefined;
      const replaceBeforeDisclosure = t.mock.method(owner, 'sessionTransaction', async <T>(
        authority: Authority, readOnly: boolean, action: (context: Transaction) => Promise<T>,
      ) => {
        const result = await transact(authority, readOnly, action);
        if (!readOnly && result) {
          const replaced = await post('/auth/device/recover', [resumedBrowser[0], resumedBrowser[2]].join('; ')).done;
          assert.equal(replaced.text, '{"status":"signed_in"}');
          replacement = [resumedBrowser[0], ...replaced.cookies.map(value => value.split(';')[0])].join('; ');
        }
        return result;
      });
      try {
        assert.equal((await pendingControl('resume', active, uncertainId, '2')).status, 403);
      } finally { replaceBeforeDisclosure.mock.restore(); }
      called(`account:${bob}`);
      assert.ok(replacement);
      assert.equal((await pendingControl('status', active, uncertainId)).status, 403);
      assert.equal((await pendingControl('status', replacement, uncertainId)).text, '{"status":"pending","version":"3"}');
      const afterReplacement = durable.map(row => row.request_id === uncertainId ? { ...row, version: '3' } : row);
      assert.deepEqual(await pendingRows(), afterReplacement);
      assert.deepEqual(await authorizationRows(), updatedGrants);
      const invalidatingControl = Promise.withResolvers<void>();
      const invalidation = owner.invalidate;
      const controlLogout = t.mock.method(owner, 'invalidate', (secret: string) => {
        invalidatingControl.resolve();
        return invalidation(secret);
      });
      let logoutDuringControl: ReturnType<typeof post> | undefined;
      const replaced = replacement;
      try {
        const blocked = await blockedClaim('LOCK TABLE public.c4_oauth_pending IN SHARE MODE', [],
          '%UPDATE public.c4_oauth_pending SET state%', async () => {
            logoutDuringControl = post('/api/logout', replaced);
            await Promise.race([invalidatingControl.promise, delay(1_000).then(() => assert.fail('Logout did not revoke locally'))]);
          }, replaced, () => control('stop', replaced, uncertainId, '3'));
        assert.equal((await blocked.done).status, 403);
        assert.equal((await logoutDuringControl?.done)?.status, 200);
      } finally { controlLogout.mock.restore(); }
      assert.deepEqual(await pendingRows(), afterReplacement);
      assert.deepEqual(await rows(), persistedBefore);
      assert.deepEqual(sent, [alice, bob]);
      called();
    });
    await t.test('artifact connection and query deadlines withhold data on stalled PostgreSQL transport', async () => {
      await app?.close();
      const sockets = new Set<Socket>(), incoming = new Set<Socket>();
      let mode: 'startup' | 'query' | undefined, accepted = 0, queryStalls = 0;
      let stalledConnection = 0, observeDisconnect = false;
      let latestUpstream: Socket;
      const disclosure = Promise.withResolvers<Socket>();
      const relay = createServer(browser => {
        accepted++;
        const upstream = createConnection({ host: '127.0.0.1', port: settings.port });
        latestUpstream = upstream;
        incoming.add(upstream);
        for (const [socket, other] of [[browser, upstream], [upstream, browser]]) {
          sockets.add(socket);
          socket.on('error', () => socket.destroy());
          socket.once('close', () => { sockets.delete(socket); incoming.delete(socket); other.destroy(); });
        }
        browser.pipe(upstream);
        upstream.pipe(browser);
        if (mode === 'startup' && accepted === stalledConnection) {
          upstream.pause();
          if (observeDisconnect) disclosure.resolve(upstream);
        }
      });
      await new Promise<void>((resolve, reject) => {
        relay.once('error', reject);
        relay.listen(4436, '127.0.0.1', resolve);
      });
      const queryMethod = pg.Client.prototype.query;
      try {
        const relayedReads = await openOAuthWorkspaceReads({ ...settings, port: 4436 });
        assert.ok(owner);
        app = await listenOAuth(relayedReads, oauthAdmission(provider, owner, [alice, bob], reads.isMember, timing),
          cert, tlsKey);
        const fresh = await owner.commit(bob, token(bob));
        const binding = (await recover(fresh.secret)).join('; ');
        called(`account:${bob}`);
        const originalConnections = accepted;
        const unavailable = async () => {
          const start = performance.now();
          await artifactFailure(artifactList(binding), 503, 'artifacts_unavailable');
          const elapsed = performance.now() - start;
          assert.ok(elapsed >= 2_900 && elapsed < 4_500, 'client did not enforce its three-second deadline');
        };
        mode = 'startup';
        stalledConnection = originalConnections + 1;
        await unavailable();
        assert.equal(accepted, originalConnections + 1);
        const drain = async () => {
          const closed = AbortSignal.timeout(1_000);
          while (incoming.size) await delay(15, undefined, { signal: closed });
        };
        await drain();
        pg.Client.prototype.query = new Proxy(queryMethod, {
          apply(method, connection: { connectionParameters: { port?: number } }, args) {
            if (mode === 'query' && accepted === stalledConnection && connection.connectionParameters.port === 4436 &&
                args[0] === 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY') {
              assert.ok(incoming.has(latestUpstream));
              latestUpstream.pause();
              queryStalls++;
            }
            return Reflect.apply(method, connection, args);
          },
        });
        mode = 'query';
        stalledConnection = accepted + 2;
        await unavailable();
        assert.equal(accepted, stalledConnection);
        assert.equal(queryStalls, 1);
        await drain();
        mode = 'startup';
        stalledConnection = accepted + 2;
        observeDisconnect = true;
        const pending = artifactDetail(binding);
        void pending.done.catch(() => {});
        try {
          const upstream = await Promise.race([disclosure.promise, delay(2_000, undefined, { ref: false })
            .then(() => assert.fail('Independent disclosure connection was not reached'))]);
          assert.equal(accepted, stalledConnection);
          pending.disconnect();
          await assert.rejects(pending.done, { code: 'ECONNRESET' });
          await delay(50); // Deliver the client close before the disclosure connection can finish startup.
          upstream.resume();
          await drain();
        } finally { pending.disconnect(); }
        mode = undefined;
        assert.equal((await artifactList(binding).done).text, '{"items":[],"next":null}');
        called();
      } finally {
        pg.Client.prototype.query = queryMethod;
        for (const socket of sockets) socket.destroy();
        await new Promise<void>(resolve => relay.close(() => resolve()));
        await assertFree('127.0.0.1', 4436);
      }
    });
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
