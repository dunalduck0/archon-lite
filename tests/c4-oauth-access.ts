import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { request, type RequestOptions } from 'node:https';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { openOAuthGrantStore } from '../src/conversation/oauth-grant-store.ts';
import { openOAuthWorkspaceReads } from '../src/conversation/workspace-store.ts';
import { createCopilotAccessRunner, createCopilotAccessRuntime } from '../src/model/copilot-access.ts';
import { oauthAdmission } from '../src/server/oauth-admission.ts';
import { listenOAuth, oauthOrigin } from '../src/server/oauth-http.ts';
import { githubOAuth } from '../src/server/oauth-provider.ts';
import { createOAuthValidationSlot } from '../src/server/oauth-validation-slot.ts';
import { createOAuthValidationStore, fixedValidationContent } from '../src/server/oauth-validation-store.ts';
import { arenaScratch, assertFree, disposablePostgres, inspectWorkspace, sql } from './c4-postgres.ts';

const alice = { id: 51274745, login: 'test-alice', token: 'synthetic_author_first' };
const bob = { id: 371530974, login: 'test-bob', token: 'synthetic_author_peer' };
const actors = [alice, bob];
const reply = 'synthetic content must not leave the runtime';
const cookie = (kind: string, value: string) => `__Host-c4-oauth-${kind}=${value}`;

async function waitFor(check: () => boolean | Promise<boolean>, label: string) {
  for (let until = Date.now() + 8_000; Date.now() < until; await delay(15)) if (await check()) return;
  assert.fail(label);
}

function httpsClient(cert: Buffer) {
  return (path: string, options: RequestOptions = {}, body?: string) => {
    const response = Promise.withResolvers<{ status: number | undefined; text: string; cookies: string[] }>();
    const req = request(new URL(path, oauthOrigin), { ca: cert, agent: false, ...options }, res => {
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

test('real OAuth HTTPS and PostgreSQL fence the explicit, synthetic Copilot action', { timeout: 100_000 }, async () => {
  await assertFree('0.0.0.0', 4434);
  const root = await arenaScratch('oauth-access');
  let db: Awaited<ReturnType<typeof disposablePostgres>> | undefined;
  let grants: Awaited<ReturnType<typeof openOAuthGrantStore>> | undefined;
  let app: Awaited<ReturnType<typeof listenOAuth>> | undefined;
  let release = () => {};
  try {
    db = await disposablePostgres();
    const { settings, settingsFile } = db;
    const keyFile = join(dirname(settingsFile), 'oauth.key');
    const grantKey = randomBytes(32);
    await writeFile(keyFile, grantKey, { mode: 0o600, flag: 'wx' });
    execFileSync(process.execPath, ['src/server/oauth-provision.ts'], {
      env: { ...process.env, C4_DATABASE_FILE: settingsFile, C4_OAUTH_KEY_FILE: keyFile }, timeout: 12_000, stdio: 'pipe',
    });
    grants = await openOAuthGrantStore(settings, await readFile(keyFile));
    const store = grants;
    const validation = createOAuthValidationStore(grants);
    const reads = await openOAuthWorkspaceReads(settings);
    const workspace = await inspectWorkspace(settings);
    const workspaceId: string = workspace.sessions[0].id;
    const detail = `/api/sessions/${workspaceId}`;
    const action = `${detail}/copilot-access`;
    const query = (statement: string) => sql(settings, connection => connection.query(statement));
    const rows = async () => (await query(`SELECT jsonb_build_array(
      (SELECT jsonb_agg(g ORDER BY account_id) FROM public.c4_oauth_grant g),
      (SELECT jsonb_agg(r ORDER BY digest) FROM public.c4_oauth_recovery r)
    )::text AS state`)).rows[0].state;
    const certFile = join(root, 'cert.pem'), tlsFile = join(root, 'key.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=controlled', '-addext', `subjectAltName=IP:${new URL(oauthOrigin).hostname}`,
      '-keyout', tlsFile, '-out', certFile], { timeout: 10_000, stdio: 'pipe' });
    const [cert, tlsKey] = await Promise.all([readFile(certFile), readFile(tlsFile)]);
    const https = httpsClient(cert);
    const post = (path: string, cookies = '', extra: Record<string, string> = {}, body?: string) => https(path, {
      method: 'POST', headers: { Origin: oauthOrigin, Cookie: cookies, ...extra },
    }, body);
    const read = (cookies: string, path = detail) => https(path, { headers: { Cookie: cookies } }).done;
    const recover = async (recovery: string) => {
      const browser = cookie('browser', randomBytes(32).toString('base64url'));
      const result = await post('/auth/device/recover', `${browser}; ${cookie('recovery', recovery)}`).done;
      assert.equal(result.status, 200);
      assert.equal(result.text, '{"status":"signed_in"}');
      assert.equal(result.cookies.length, 2);
      return [browser, ...result.cookies.map(value => value.split(';')[0])].join('; ');
    };
    const seed = async (actor: typeof alice, expiry?: number) => (await store.commit(actor.id, actor.token, expiry)).secret;
    const [aliceRecovery, bobRecovery] = await Promise.all([seed(alice), seed(bob)]);
    const runtimeDirectory = join(root, 'runtime');
    await mkdir(runtimeDirectory, { mode: 0o700 });
    const stages: string[] = [];
    let proofToken: string | undefined;
    let proofs = 0, unexpected = 0;
    let proofMode: 'valid' | 'wrong-id' | 'bad-login' | 'outage' = 'valid';
    const provider = githubOAuth('C4SyntheticClient01', async (url, init) => {
      const actor = actors.find(person => new Headers(init?.headers).get('authorization') === `Bearer ${person.token}`);
      if (url !== 'https://api.github.com/user' || !actor || init?.method !== 'GET' || init.redirect !== 'error') {
        unexpected++;
        return new Response(null, { status: 500 });
      }
      proofs++;
      proofToken = actor.token;
      if (proofMode === 'outage') return new Response(null, { status: 503 });
      return Response.json({ id: proofMode === 'wrong-id' ? alice.id : actor.id,
        login: proofMode === 'bad-login' ? 'invalid/login' : actor.login });
    });
    assert.throws(() => oauthAdmission(provider, store, Array.from({ length: 11 }, (_, i) => i + 1), reads.isMember),
      { message: 'Invalid OAuth roster' });
    const observe = (stage: string) => stages.push(stage);
    let clockOffset = 0;
    const timing = { now: () => Date.now() + clockOffset, pause: (ms: number, signal: AbortSignal) =>
      delay(ms, undefined, { signal }) };

    // The production factory must reject a deliberately missing native executable. No SDK substitute here.
    app = await listenOAuth(reads, oauthAdmission(provider, store, [alice.id, bob.id], reads.isMember, timing, {
      slot: createOAuthValidationSlot(root, createCopilotAccessRuntime({
        runtimeDirectory, cliExecutable: join(root, 'missing-executable'),
      }), validation), observe,
    }), cert, tlsKey);
    const refusedBrowser = await recover(aliceRecovery);
    assert.equal((await read(refusedBrowser)).status, 200);
    assert.deepEqual(stages, []);
    assert.equal((await post(action, refusedBrowser).done).text, '{"error":{"code":"access_unavailable"}}');
    assert.deepEqual(stages.splice(0), ['account-verified', 'runtime-unavailable']);
    assert.deepEqual(await readdir(runtimeDirectory), []);
    assert.equal((await read(refusedBrowser)).status, 200);
    await app.close();

    let starts = 0, sends = 0, stops = 0, retires = 0;
    let exact = true, source = true;
    let beforeStart = async () => {};
    let beforeReply = async () => {};
    let beforeRetirement = async () => {};
    const run = createCopilotAccessRunner(async () => ({
      parent: runtimeDirectory, sdkVersion: '2.0.13-preview.3',
      async supervise(_control, _root, args) {
        return { path: '/synthetic/not-executed', args, async retire() { retires++; await beforeRetirement(); } };
      },
    }), config => {
      const selected = actors.find(actor => actor.token === config.github?.token);
      exact &&= !!selected && proofToken === selected.token && config.github?.useLoggedInUser === false;
      const account = { host: 'github.com', login: selected?.login ?? '' };
      return {
        async start() { starts++; await beforeStart(); },
        async stop() { stops++; return []; },
        async getStatus() { return { version: '1.0.129', protocolVersion: 4 }; },
        async getAuthStatus() { return { ...account, authType: 'env', isAuthenticated: source }; },
        async createSession(options) {
          exact &&= !!selected && options.github?.token === selected.token && proofToken === selected.token;
          const workingDirectory = options.workingDirectory ?? '';
          return {
            permissionModeResult: { success: true, mode: 'manual' },
            rpc: {
              gitHubAuth: { getStatus: async () => ({ ...account, authType: 'token', isAuthenticated: true, hasGitHubToken: true }) },
              account: { getActive: async () => ({ ...account, kind: 'gitHub', accountId: 'fixture',
                supportsInference: true, authSource: 'token' }) },
              tools: { initializeAndValidate: async () => ({}), getCurrentMetadata: async () => ({ tools: [] }) },
              mcp: { list: async () => ({ servers: [] }), listConfigured: async () => ({ servers: [] }) },
              permissions: { getMode: async () => ({ mode: 'manual' }),
                getAllowAll: async () => ({ active: false, autoApproval: false, storedAutoApproval: false,
                  runtimeOverride: false, baseline: { tools: false, paths: false, urls: false } }) },
              metadata: {
                snapshot: async () => ({ workingDirectory, isRemote: false, sessionId: 'fixture', startTime: '',
                  modifiedTime: '', alreadyInUse: false, workspacePath: null, currentMode: 'interactive', sessionLimits: null }),
                getWorkingDirectoryContext: async ({ cwd }) => ({ cwd }),
              },
            },
            async sendAndWait({ prompt }) {
              sends++;
              exact &&= prompt === 'Reply with the single word OK.';
              await beforeReply();
              return { id: 'fixture', timestamp: '', parentId: null, type: 'assistant.message',
                data: { messageId: 'fixture', content: reply } };
            },
          };
        },
      };
    });
    const slot = createOAuthValidationSlot(root, run, validation);
    app = await listenOAuth(reads, oauthAdmission(provider, store, [alice.id, bob.id], reads.isMember, timing, { slot, observe }),
      cert, tlsKey);
    let aliceBrowser = await recover(aliceRecovery);
    let bobBrowser = await recover(bobRecovery);
    const proofBaseline = proofs;
    assert.equal((await read(aliceBrowser)).status, 200);
    assert.equal((await read(bobBrowser, '/api/sessions')).status, 200);
    assert.equal((await post(action).done).status, 401);
    assert.equal((await post(action, refusedBrowser).done).status, 403);
    assert.equal((await post(action, `${aliceBrowser}; ${aliceBrowser}`).done).status, 401);
    assert.equal((await post(action, aliceBrowser, { Origin: 'https://example.invalid' }).done).status, 403);
    assert.equal((await post(action, aliceBrowser, { 'Content-Length': '2' }, '{}').done).status, 400);
    assert.equal((await post(`${action}?actor=other`, aliceBrowser).done).status, 404);
    assert.equal((await post('/api/sessions/abcdefghijklmnopqrstuvwx/copilot-access', aliceBrowser).done).status, 403);
    assert.equal((await read(aliceBrowser, action)).status, 404);
    const membership = `public.c4_membership WHERE actor = 'github-${bob.id}'`;
    const removeMember = () => query(`DELETE FROM ${membership}`);
    const restoreMember = () => query(`INSERT INTO public.c4_membership VALUES (1, 'github-${bob.id}')`);
    await removeMember();
    assert.equal((await post(action, bobBrowser).done).status, 403);
    await restoreMember();
    const removeMarker = () => query('DELETE FROM public.c4_oauth_provision');
    const restoreMarker = () => query("INSERT INTO public.c4_oauth_provision VALUES ('oauth-only', 1)");
    await removeMarker();
    assert.equal((await post(action, aliceBrowser).done).status, 503);
    await restoreMarker();
    assert.equal(proofs, proofBaseline);
    assert.equal(starts, 0);
    assert.deepEqual(stages, []);

    const unchanged = await rows();
    proofMode = 'bad-login';
    assert.equal((await post(action, aliceBrowser).done).status, 503);
    proofMode = 'outage';
    assert.equal((await post(action, aliceBrowser).done).status, 503);
    proofMode = 'valid';
    assert.equal(starts, 0);
    source = false;
    assert.equal((await post(action, aliceBrowser).done).status, 503);
    assert.equal(sends, 0);
    assert.equal((await read(aliceBrowser)).status, 200);
    assert.deepEqual(stages.splice(0), ['account-verified', 'runtime-credential-source-unproven']);
    source = true;

    const hold = () => {
      const pending = Promise.withResolvers<void>();
      const previous = release;
      release = () => { previous(); pending.resolve(); };
      return pending;
    };
    const retirement = hold();
    beforeRetirement = () => retirement.promise;
    const record = await store.recover(bobRecovery);
    assert.ok(record);
    const binding = { accountId: bob.id, generation: record.generation, requestId: randomUUID(), sessionId: workspaceId,
      repositoryId: 123, repository: 'controlled/fixed', content: fixedValidationContent };
    assert.deepEqual(await validation.submit(binding), { status: 'queued' });
    const queued = await validation.next();
    assert.ok(queued);
    let intent: Awaited<ReturnType<typeof validation.intent>>;
    const validationAttempt = {
      token: bob.token, login: bob.login, signal: new AbortController().signal, isCurrent: async () => true,
      async confirmSendIntent() {
        intent = await validation.intent(queued.ordinal);
        return !!intent;
      },
    };
    const settlement = hold();
    const settling = Promise.withResolvers<void>();
    const finish = async (result: { status: string }) => {
      assert.equal(result.status, 'completed');
      assert.ok(intent);
      settling.resolve();
      await settlement.promise;
      return intent.settle({ replyReceived: true, retirementConfirmed: true });
    };
    let completed = false;
    const first = post(action, aliceBrowser).done.then(result => { completed = true; return result; });
    await waitFor(() => retires === 2, 'successful SDK reply enters retirement');
    assert.equal(completed, false);
    assert.equal((await post(action, bobBrowser).done).status, 409);
    assert.deepEqual(await slot.runValidation(validationAttempt, finish), { status: 'busy' });
    assert.deepEqual(await validation.lookup(binding), { status: 'queued' });
    assert.equal((await read(bobBrowser)).status, 200);
    retirement.resolve();
    const result = await first;
    assert.equal(result.status, 200);
    assert.equal(result.text, '{"status":"completed"}');
    assert.deepEqual(stages.splice(0), ['account-verified', 'runtime-completed']);
    assert.ok(await rows() === unchanged, 'successful and model-failed attempts did not write grant or recovery rows');
    assert.deepEqual(await inspectWorkspace(settings), workspace);

    const queueRetirement = hold();
    beforeRetirement = () => queueRetirement.promise;
    beforeReply = async () => {
      // Separate PostgreSQL connection: an uncommitted write cannot pass.
      assert.equal((await query('SELECT state FROM public.c4_oauth_validation')).rows[0]?.state, 'send_intent');
    };
    assert.equal((await provider.account(bob.token, validationAttempt.signal)).status, 'verified');
    const queuedResult = slot.runValidation(validationAttempt, finish);
    await waitFor(() => retires === 3, 'queued synthetic send enters retirement');
    assert.equal((await post(action, aliceBrowser).done).status, 409);
    assert.equal(sends, 2);
    queueRetirement.resolve();
    await settling.promise;
    assert.equal((await post(action, aliceBrowser).done).status, 409);
    assert.deepEqual(await validation.lookup(binding), { status: 'send_unconfirmed' });
    settlement.resolve();
    assert.deepEqual(await queuedResult, { status: 'completed', retirement: 'confirmed' });
    assert.deepEqual(await validation.lookup(binding), { status: 'complete' });
    beforeReply = async () => {};
    stages.length = 0;
    beforeRetirement = async () => {};

    const opening = hold();
    beforeStart = () => opening.promise;
    const lostOpen = post(action, aliceBrowser).done;
    await waitFor(() => starts === 4, 'replacement during SDK open');
    const newAliceRecovery = await seed(alice);
    assert.equal((await lostOpen).status, 403);
    opening.resolve();
    beforeStart = async () => {};
    assert.equal(sends, 2);
    assert.equal((await post(action, aliceBrowser).done).status, 403);
    aliceBrowser = await recover(newAliceRecovery);

    const loseDuringReply = async (change: () => Promise<unknown>, code: number, description: string, browser = aliceBrowser) => {
      const pending = hold();
      beforeReply = () => pending.promise;
      const next = sends + 1;
      const request = post(action, browser);
      await waitFor(() => sends === next, description);
      await change();
      assert.equal((await request.done).status, code);
      pending.resolve();
      beforeReply = async () => {};
      await waitFor(async () => (await readdir(runtimeDirectory)).length === 0, 'owned attempt retired');
      assert.equal(sends, next);
    };
    await loseDuringReply(removeMember, 403, 'membership removed while SDK reply is pending', bobBrowser);
    await restoreMember();
    await loseDuringReply(removeMarker, 503, 'storage loss while SDK reply is pending');
    await restoreMarker();
    let replacement = '';
    await loseDuringReply(async () => { replacement = await seed(alice); }, 403, 'grant replaced during reply');
    aliceBrowser = await recover(replacement);
    await loseDuringReply(async () => { clockOffset += 8 * 60 * 60 * 1000; }, 403, 'browser expires during reply');
    clockOffset = 0;
    aliceBrowser = await recover(replacement);
    await loseDuringReply(async () => { assert.equal((await post('/api/logout', aliceBrowser).done).status, 200); },
      403, 'logout while SDK reply is pending');
    assert.equal((await post(action, aliceBrowser).done).status, 403);
    assert.equal((await read(bobBrowser)).status, 200);

    aliceBrowser = await recover(await seed(alice));
    const disconnected = hold();
    beforeReply = () => disconnected.promise;
    const next = sends + 1;
    const dropped = post(action, aliceBrowser);
    const failed = assert.rejects(dropped.done);
    await waitFor(() => sends === next, 'disconnect during SDK reply');
    dropped.disconnect();
    await failed;
    await waitFor(async () => (await readdir(runtimeDirectory)).length === 0, 'disconnect retires without waiting for reply');
    disconnected.resolve();
    beforeReply = async () => {};
    assert.equal(sends, next);
    assert.equal((await read(aliceBrowser)).status, 200);

    proofMode = 'wrong-id';
    assert.equal((await post(action, bobBrowser).done).status, 403);
    proofMode = 'valid';
    assert.equal((await read(bobBrowser)).status, 401);
    assert.equal((await read(aliceBrowser)).status, 200);
    bobBrowser = await recover(await seed(bob));
    assert.equal((await post(action, bobBrowser).done).text, '{"status":"completed"}');

    aliceBrowser = await recover(await seed(alice, Date.now() + 2_500));
    await loseDuringReply(async () => delay(2_500), 403, 'grant expires while SDK reply is pending');
    assert.equal((await read(aliceBrowser)).status, 401);
    assert.equal((await read(bobBrowser)).status, 200);

    const pendingReply = hold();
    const pendingRetirement = hold();
    const shutdownSend = sends + 1;
    const shutdownRetire = retires + 1;
    beforeReply = () => pendingReply.promise;
    beforeRetirement = () => pendingRetirement.promise;
    const shutdownRequest = assert.rejects(post(action, bobBrowser).done);
    await waitFor(() => sends === shutdownSend, 'shutdown while SDK reply is pending');
    let closed = false;
    const closing = app.close().then(() => { closed = true; });
    await shutdownRequest;
    await waitFor(() => retires === shutdownRetire, 'shutdown cancels and retires in-flight SDK');
    assert.equal(closed, false);
    pendingRetirement.resolve();
    await closing;
    pendingReply.resolve();

    assert.deepEqual(await inspectWorkspace(settings), workspace);
    assert.ok(exact, 'numeric proof and both SDK boundaries used the same synthetic author grant and fixed input');
    assert.equal(unexpected, 0);
    assert.equal(starts, retires);
    assert.equal(stops, retires);
    assert.deepEqual(await readdir(runtimeDirectory), []);
  } finally {
    release();
    try { await app?.close(); } finally {
      try { await grants?.close(); } finally {
        try { await db?.close(); } finally { await rm(root, { recursive: true, force: true }); }
      }
      assert.ok(db);
      const owned = db.settings.database;
      for (const [command, kind] of [[['ps', '-a'], '{{.Names}}'], [['volume', 'ls'], '{{.Name}}']] as const) {
        const names = execFileSync('docker', [...command, '--format', kind], { encoding: 'utf8', timeout: 10_000 });
        assert.ok(!names.split(/\r?\n/).includes(owned), 'owned PostgreSQL resources removed');
      }
    }
  }
  await assertFree('0.0.0.0', 4434);
  await assertFree('127.0.0.1', 4435);
});
