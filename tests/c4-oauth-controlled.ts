import { AsyncLocalStorage } from 'node:async_hooks';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rmdir, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:https';
import type { Duplex } from 'node:stream';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openOAuthGrantStore, readOAuthGrantKey } from '../src/conversation/oauth-grant-store.ts';
import { privateDir, privateFile, readDatabaseSettings } from '../src/conversation/private-input.ts';
import { oauthAccountActor, openOAuthWorkspaceReads } from '../src/conversation/workspace-store.ts';
import { oauthAdmission } from '../src/server/oauth-admission.ts';
import { listenOAuth, oauthOrigin } from '../src/server/oauth-http.ts';
import { requireOAuthControlsSchema } from '../src/server/oauth-pending-requests.ts';
import { hostedAddress, hostedPort } from '../src/server/http.ts';
import { githubOAuth } from '../src/server/oauth-provider.ts';
import { createCopilotAccessRunner, createCopilotAccessRuntime } from '../src/model/copilot-access.ts';
import { createOAuthValidationQueue } from '../src/server/oauth-validation-queue.ts';
import { createOAuthValidationSlot } from '../src/server/oauth-validation-slot.ts';
import { createOAuthValidationStore } from '../src/server/oauth-validation-store.ts';
import { createOAuthPendingDispatch } from '../src/server/oauth-pending-dispatch.ts';
import { oauthMetadataOptions, oauthRepositoryBinding, oauthValidationRoutes } from '../src/server/start-oauth.ts';
import { sql } from './c4-postgres.ts';
import { hostedPrepare } from './runner/hosted.ts';

const accounts = [51274745, 371530974];
const marker = (account: number) => `c4_synthetic_oauth_placeholder_${account}`;
const login = (account: number) => `fixture-${account}`;

async function prChecks(settings: Awaited<ReturnType<typeof readDatabaseSettings>>, grantKey: Buffer,
  cert: Buffer, tlsKey: Buffer, mark: (file: string, value?: string) => Promise<void>, marked: (file: string) => boolean) {
  const reads = await openOAuthWorkspaceReads(settings);
  const grants = await openOAuthGrantStore(settings, grantKey, requireOAuthControlsSchema);
  const stop = new AbortController();
  const actions = new AsyncLocalStorage<{ number: number; step: number }>();
  const sha = 'a'.repeat(40);
  const transport: typeof fetch = async (url, init) => {
    const bearer = new Headers(init?.headers).get('authorization');
    const account = accounts.find(value => bearer === `Bearer ${marker(value)}`);
    const action = actions.getStore();
    const binding = account && oauthRepositoryBinding(account);
    const refuse = () => {
      console.log('Unexpected PR checks fixture call.');
      return new Response(null, { status: 500 });
    };
    if (!account || !binding || init?.method !== 'GET' || init.redirect !== 'error' || init.body !== undefined) return refuse();
    if (!action) {
      if (url !== 'https://api.github.com/user') return refuse();
      console.log(`PR checks admission ${account}.`);
      return Response.json({ id: account, login: login(account) });
    }
    const { number } = action;
    if (number < 41 || number > 48 || account !== accounts[[43, 48].includes(number) ? 1 : 0]) return refuse();
    const repo = `https://api.github.com/repos/${binding.repository}`;
    const step = action.step++;
    const hold = async () => {
      await mark(`pr-hold-${number}`);
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(7_500), ...(init.signal ? [init.signal] : [])]);
      while (!marked(`pr-release-${number}`)) await delay(25, undefined, { signal });
      signal.throwIfAborted();
      await mark(`pr-released-${number}`);
    };
    if (step === 0 && url === 'https://api.github.com/user') {
      console.log(`PR checks ${number} proof ${account}.`);
      return Response.json({ id: account, login: login(account) });
    }
    if (init.cache !== 'no-store') return refuse();
    if (step === 1 && url === `${repo}/pulls/${number}`) {
      console.log(`PR checks ${number} PR ${account}.`);
      if (number === 47) await hold();
      return Response.json({ number, state: [43, 44].includes(number) ? 'closed' : 'open', merged: number === 44,
        base: { repo: { id: binding.repositoryId + Number(number === 45), full_name: binding.repository } },
        head: { sha: number === 44 ? sha.toUpperCase() : sha, repo: { full_name: 'synthetic/not-the-base' } },
        html_url: 'https://private.invalid/private-pr' });
    }
    if (step !== 2 || ![41, 42, 43, 46, 48].includes(number) ||
        url !== `${repo}/commits/${sha}/check-runs?filter=all&per_page=20`) return refuse();
    console.log(`PR checks ${number} checks ${account}.`);
    if (number === 48) await hold();
    if (number === 46) return new Response('private checks fixture', { status: 503 });
    const total = number === 43 ? 0 : number === 41 ? 21 : 1;
    return Response.json({ total_count: total, check_runs: Array.from({ length: Math.min(total, 20) }, (_, index) => ({
      id: index + 1, head_sha: number === 42 ? 'b'.repeat(40) : sha,
      status: index < 4 ? 'in_progress' : 'completed', conclusion: index < 4 ? null : index < 14 ? 'success' : 'failure',
      name: '<private checks fixture>', details_url: 'https://private.invalid/private-check',
    })) });
  };
  const identity = oauthAdmission(githubOAuth(transport), grants, accounts, reads.isMember, undefined,
    undefined, oauthMetadataOptions(transport), oauthRepositoryBinding);
  try {
    for (const [i, account] of accounts.entries()) {
      const { secret } = await grants.commit(account, marker(account));
      await mark(i === 0 ? 'alice-fixture' : 'bob-fixture', secret);
    }
    const app = await listenOAuth(reads, { ...identity,
      pullRequestObservation(...args) {
        return actions.run({ number: args[3], step: 0 }, () => identity.pullRequestObservation(...args));
      },
    }, cert, tlsKey);
    const close = () => {
      stop.abort();
      void app.close().finally(() => grants.close()).catch(() => {
        console.error('PR checks fixture shutdown failed.');
        process.exitCode = 1;
      });
    };
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
    console.log(oauthOrigin);
  } catch {
    await identity.close();
    await grants.close();
    throw new Error('PR checks fixture startup failed');
  }
}

async function main() {
  const [phase, runtime] = process.argv.slice(2);
  const liveExisting = phase === 'queue-existing';
  const joined = phase === 'joined' || phase === 'joined-ack';
  const profileReopen = phase === 'profile-sign-in' || phase === 'profile-reopened';
  if (process.platform !== 'linux' || (!joined && !profileReopen &&
      !['before', 'after', 'existing-seed', 'existing', 'queue-existing', 'pr-checks'].includes(phase)) ||
      !runtime || process.argv.length !== 4) {
    throw new Error('Invalid controlled invocation');
  }
  const control = liveExisting ? await privateDir('C4_OAUTH_EXISTING_CONTROL_DIR') : dirname(runtime);
  const marked = (name: string) => existsSync(join(control, name));
  const ownership = liveExisting ? join(homedir(), 'arena/c4') : control;
  const cli = process.env.C4_OAUTH_ACCESS_CLI;
  if (liveExisting) {
    assert.ok(marked('eligible') && !marked('abort') && cli && isAbsolute(cli));
    assert.equal(await privateDir('C4_OAUTH_ACCESS_DIR'), runtime);
    assert.deepEqual(await readdir(runtime), []);
    assert.ok(!existsSync(join(ownership, 'copilot-access-ownership')));
  }
  const [settings, key, cert, tlsKey] = await Promise.all([
    readDatabaseSettings(), readOAuthGrantKey(), privateFile('C4_TLS_CERT_FILE'), privateFile('C4_TLS_KEY_FILE'),
  ]);
  const mark = (name: string, value = '') => writeFile(join(control, name), value, { flag: 'wx', mode: 0o600 });
  if (phase === 'pr-checks') return prChecks(settings, key, cert, tlsKey, mark, marked);
  if (phase === 'existing-seed') {
    // Synthetic provisioning only. The one-use setup ticket is not a cookie or
    // grant. Only the pinned Alice profile receives a Set-Cookie; no cookie is exported.
    const ticket = randomBytes(32).toString('base64url');
    const grants = await openOAuthGrantStore(settings, key, requireOAuthControlsSchema);
    const { secret } = await grants.commit(accounts[0], marker(accounts[0])).finally(() => grants.close());
    await mark('seed-ticket', ticket);
    let available = true;
    const server = createServer({ cert, key: tlsKey }, (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      if (request.method === 'GET' && request.url === '/') response.writeHead(200).end();
      else if (available && request.method === 'POST' && request.url === '/fixture/retain' &&
          request.headers.origin === oauthOrigin && request.headers['x-c4-fixture'] === ticket) {
        available = false;
        response.writeHead(204, { 'Set-Cookie':
          `__Host-c4-oauth-recovery=${secret}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=604800` }).end();
      } else response.writeHead(404).end();
    });
    const connections = new Set<Duplex>();
    server.on('connection', socket => {
      connections.add(socket);
      socket.once('close', () => connections.delete(socket));
    });
    const close = () => {
      server.close();
      for (const socket of connections) socket.destroy();
    };
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
    server.listen(hostedPort, hostedAddress, () => console.log(oauthOrigin));
    return;
  }
  const stopping = new AbortController();
  const proofs = new Map<number, number>();
  const observation = new AsyncLocalStorage<{ number: number; proofs: number; verified?: { account: number; count: number } }>();
  const repositoryCalls = new Map<number, number>();
  const observationCalls = new Map<number, number>();
  const expectedRepositories = [
    { id: 1504639944, full_name: 'dunalduck0/archon-lite-arena' },
    { id: 1504658988, full_name: 'dunalduck2/archon-lite-arena-bob' },
  ];
  const metadataEnabled = phase === 'before' || phase === 'after';
  let active: number | undefined;
  let path: 'probe' | 'queue' | undefined;
  if (!liveExisting) await mkdir(runtime, { mode: 0o700 });
  const reads = await openOAuthWorkspaceReads(settings);
  const grants = await openOAuthGrantStore(settings, key, requireOAuthControlsSchema);
  const transport: typeof fetch = async (url, init) => {
    if (phase === 'profile-sign-in' && init?.method === 'POST' && init.redirect === 'error') {
      if (url === 'https://github.com/login/device/code') {
        console.log('Profile device started.');
        return Response.json({ device_code: 'c4-profile-device', user_code: 'C4SY-TEST', interval: 1,
          expires_in: 60, verification_uri: 'https://github.com/login/device' });
      }
      if (url === 'https://github.com/login/oauth/access_token' && init.body instanceof URLSearchParams &&
          init.body.get('device_code') === 'c4-profile-device') {
        if (!marked('profile-authorize')) return Response.json({ error: 'authorization_pending' });
        console.log('Profile device exchanged.');
        return Response.json({ access_token: marker(accounts[0]), token_type: 'bearer', scope: '' });
      }
    }
    if (init?.method === 'GET' && init.redirect === 'error') {
      const bearer = new Headers(init.headers).get('authorization');
      const account = accounts.find(value => bearer === `Bearer ${marker(value)}`);
      if (account && url === 'https://api.github.com/user') {
        const count = (proofs.get(account) ?? 0) + 1;
        proofs.set(account, count);
        console.log(`Controlled OAuth identity ${account} ${count}.`);
        const action = observation.getStore();
        if (action) action.proofs++;
        if (phase === 'before' && account === accounts[0]) {
          if (marked('pr-wrong-proof') && !marked('pr-wrong-proof-used')) {
            await mark('pr-wrong-proof-used');
            return Response.json({ id: accounts[1], login: login(accounts[1]) });
          }
          if (marked('pr-failed-proof') && !marked('pr-failed-proof-used')) {
            await mark('pr-failed-proof-used');
            return new Response('private account sentinel', { status: 429 });
          }
        }
        if (action) action.verified = { account, count };
        return Response.json({ id: account, login: login(account) });
      }
      if (account && metadataEnabled) {
        const repository = expectedRepositories[accounts.indexOf(account)];
        const pr = [41, 42, 43, 44, 45, 46].find(number =>
          url === `https://api.github.com/repos/${repository.full_name}/pulls/${number}`);
        if (phase === 'before' && pr !== undefined && ([42, 46].includes(pr) ? account === accounts[1] : account === accounts[0])) {
          assert.equal(init.body, undefined);
          assert.equal(init.cache, 'no-store');
          const count = (observationCalls.get(account) ?? 0) + 1;
          observationCalls.set(account, count);
          const action = observation.getStore();
          const proof = action?.number === pr && action.proofs === 1 && action.verified?.account === account
            ? action.verified.count : 0;
          console.log(`Controlled OAuth PR ${account} ${count} ${pr} proof ${proof}.`);
          if (pr === 44) return new Response('private PR sentinel', { status: 429 });
          if (pr === 46) {
            await mark('pr-sending');
            const signal = AbortSignal.any([stopping.signal, AbortSignal.timeout(7_500),
              ...(init.signal ? [init.signal] : [])]);
            while (!marked('release-pr')) await delay(50, undefined, { signal });
            signal.throwIfAborted();
            await mark('pr-released');
          }
          return Response.json({ number: pr, state: [42, 43].includes(pr) ? 'closed' : 'open', merged: pr === 43,
            base: { repo: repository }, html_url: 'https://other.invalid/private', url: 'javascript:privateSentinel()' });
        }
        if (url === `https://api.github.com/repos/${repository.full_name}`) {
          const count = (repositoryCalls.get(account) ?? 0) + 1;
          repositoryCalls.set(account, count);
          console.log(`Controlled OAuth repository ${account} ${count}.`);
          if (account === accounts[0] && count === 2) return new Response('private metadata sentinel', { status: 429 });
          if (account === accounts[1] && count === 2) {
            await mark('metadata-sending');
            const signal = AbortSignal.any([stopping.signal, AbortSignal.timeout(7_500),
              ...(init.signal ? [init.signal] : [])]);
            while (!marked('release-metadata')) await delay(50, undefined, { signal });
            signal.throwIfAborted();
            await mark('metadata-released');
          }
          return Response.json({ ...repository, permissions: { pull: account === accounts[0], push: true },
            description: 'private metadata sentinel' });
        }
      }
    }
    console.log('Unexpected controlled OAuth call.');
    return new Response(null, { status: 500 });
  };
  const provider = liveExisting ? githubOAuth() : githubOAuth(transport);
  const run = liveExisting && cli ? createCopilotAccessRuntime({ runtimeDirectory: runtime, cliExecutable: cli }) :
    createCopilotAccessRunner(async () => ({
    parent: runtime, sdkVersion: '2.0.13-preview.3',
    async supervise(_control, _root, args) {
      return { path: '/synthetic/not-executed', args, async retire() {
        assert.ok(active !== undefined && path);
        console.log(`Controlled SDK ${path} retired ${active}.`);
        active = undefined;
      } };
    },
  }), options => {
    const account = accounts.find(id => options.github?.token === marker(id));
    assert.ok(account && proofs.has(account) && active === undefined && path &&
      options.mode === 'empty' && options.github?.useLoggedInUser === false);
    active = account;
    const profile = { host: 'github.com', login: login(account) };
    return {
      async start() { console.log(`Controlled SDK ${path} started ${account}.`); },
      async stop() { console.log(`Controlled SDK ${path} disposed ${account}.`); return []; },
      async getStatus() { return { version: '1.0.129', protocolVersion: 4 }; },
      async getAuthStatus() {
        return { ...profile, authType: 'env', isAuthenticated: path !== 'probe' || account !== accounts[1] };
      },
      async createSession(session) {
        assert.ok(session.github?.token === marker(account) && active === account);
        return {
          permissionModeResult: { success: true, mode: 'manual' },
          rpc: {
            gitHubAuth: { getStatus: async () => ({ ...profile, authType: 'token', isAuthenticated: true, hasGitHubToken: true }) },
            account: { getActive: async () => ({ ...profile, kind: 'gitHub', accountId: 'fixture',
              authSource: 'token', supportsInference: true }) },
            tools: { initializeAndValidate: async () => ({}), getCurrentMetadata: async () => ({ tools: [] }) },
            mcp: { list: async () => ({ servers: [] }), listConfigured: async () => ({ servers: [] }) },
            permissions: { getMode: async () => ({ mode: 'manual' }),
              getAllowAll: async () => ({ active: false, autoApproval: false, storedAutoApproval: false,
                runtimeOverride: false, baseline: { tools: false, paths: false, urls: false } }) },
            metadata: {
              snapshot: async () => ({ workingDirectory: session.workingDirectory ?? '', isRemote: false,
                sessionId: 'fixture', startTime: '', modifiedTime: '', alreadyInUse: false,
                workspacePath: null, currentMode: 'interactive', sessionLimits: null }),
              getWorkingDirectoryContext: async ({ cwd }) => ({ cwd }),
            },
          },
          async sendAndWait({ prompt }) {
            assert.ok(prompt === 'Reply with the single word OK.' && active === account && path &&
              (phase === 'before' || (phase === 'existing' && path === 'queue' && account === accounts[0])));
            if (path === 'queue') {
              const { rows } = await sql(settings, connection => connection.query<{ state: string }>(
                'SELECT state FROM public.c4_oauth_validation WHERE account_id = $1', [account]));
              assert.deepEqual(rows, [{ state: 'send_intent' }]);
            }
            console.log(`Controlled SDK ${path} sent ${account}.`);
            if (path === 'probe' || account === accounts[0]) {
              const hold = path === 'probe' ? 'probe' : 'alice';
              await mark(`${hold}-sending`);
              const signal = AbortSignal.any([stopping.signal, AbortSignal.timeout(45_000)]);
              while (!marked(`release-${hold}`)) await delay(50, undefined, { signal });
            }
            return { id: 'fixture', timestamp: '', parentId: null, type: 'assistant.message',
              data: { messageId: 'fixture', content: 'synthetic pairing reply must not escape' } };
          },
        };
      },
    };
  });
  const store = createOAuthValidationStore(grants);
  const shared = createOAuthValidationSlot(ownership, async attempt => {
    assert.equal(path, undefined);
    path = attempt.confirmSendIntent ? 'queue' : 'probe';
    try {
      const result = await run(attempt);
      if (liveExisting) console.log(`Existing-state runtime ${result.status}.`);
      return result;
    } finally { path = undefined; }
  }, store);
  const fixedActivity = (event: 'queue select' | 'queue slot' | 'probe slot') => {
    if (phase === 'before') console.log(`Controlled fixed ${event}.`);
  };
  const slot: Pick<typeof shared, 'runProbe' | 'runValidation'> = {
    runProbe(attempt) { fixedActivity('probe slot'); return shared.runProbe(attempt); },
    runValidation(attempt, finish) { fixedActivity('queue slot'); return shared.runValidation(attempt, finish); },
  };
  const queue = createOAuthValidationQueue({
    store: { ...store, next() { fixedActivity('queue select'); return store.next(); } },
    grants, slot, account: provider.account,
    isAllowed: async (account, session) => accounts.includes(account) && !!await reads.read(oauthAccountActor(account), session),
    observe: stage => console.log(`Unexpected controlled queue outcome: ${stage}.`),
  });
  const hour = 60 * 60_000;
  const existing = phase === 'existing' || liveExisting;
  const dispatch = joined ? createOAuthPendingDispatch({
    store, grants, slot: shared, account: provider.account, binding: oauthRepositoryBinding,
    isAllowed: async (account, session) => accounts.includes(account) && !!await reads.read(oauthAccountActor(account), session),
    prepare: await hostedPrepare(),
  }) : undefined;
  const identity = oauthAdmission(existing ? {
    account: provider.account,
    async begin() { throw new Error('Existing-state device start refused'); },
    async exchange() { throw new Error('Existing-state device exchange refused'); },
  } : provider, grants, accounts, async actor => {
    const allowed = await reads.isMember(actor);
    if (profileReopen) console.log(allowed ? 'Profile membership allowed.' : 'Profile membership denied.');
    return allowed;
  }, {
    now: () => Date.now() + (marked('age-day') ? 24 * hour : marked('age-eight') ? 8 * hour + 60_000 : 0),
    pause: (ms, signal) => delay(ms, undefined, { signal }),
  }, {
    slot: existing ? undefined : slot, observe: stage => console.log(`OAuth Copilot access: ${stage}`),
  }, metadataEnabled ? oauthMetadataOptions(transport) : undefined, oauthRepositoryBinding, joined);
  try {
    if (existing) {
      // The gate is for the initial validation, never startup dispatch or replay.
      // Check with the same writer held for the rest of the child lifetime.
      await grants.validationTransaction(async ({ query }) => {
        const { rows } = await query('SELECT 1 FROM public.c4_oauth_validation LIMIT 1');
        assert.deepEqual(rows, []);
      });
    }
    if (phase === 'before' || phase === 'joined') {
      for (const [i, account] of accounts.entries()) {
        const { secret } = await grants.commit(account, marker(account));
        await mark(i === 0 ? 'alice-fixture' : 'bob-fixture', secret);
      }
      // Both bindings predate any browser session, so both recover against
      // Alice's final generation rather than invalidating a signed-in browser.
      const { secret } = await grants.commit(accounts[0], marker(accounts[0]));
      await mark('alice-independent-fixture', secret);
    }
    const routes = oauthValidationRoutes(queue, store);
    let submitted = false;
    const app = await listenOAuth(reads, {
      ...identity,
      pullRequestObservation(...args) {
        return observation.run({ number: args[3], proofs: 0 }, () => identity.pullRequestObservation(...args));
      },
    }, cert, tlsKey, existing ? {
      ...routes,
      async submit(input) {
        if (input.accountId !== accounts[0] || submitted || marked('abort') || !marked('existing-authorized')) return 'forbidden';
        submitted = true;
        return routes.submit(input);
      },
    } : routes);
    const stop = () => {
      stopping.abort();
      const drained = Promise.all([queue.close(), dispatch?.close()]);
      void app.close().finally(async () => {
        try { await drained; } finally { await grants.close(); }
      }).then(async () => {
        assert.ok(active === undefined && (await readdir(runtime)).length === 0);
        if (!liveExisting) await rmdir(runtime);
      }).catch(() => {
        console.error('Controlled OAuth shutdown failed.');
        process.exitCode = 1;
      });
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    if (!existing && !joined) void queue.start();
    void dispatch?.start();
    console.log(oauthOrigin);
  } catch {
    identity.close();
    await dispatch?.close();
    await queue.close();
    await grants.close();
    throw new Error('Controlled OAuth startup failed');
  }
}

try {
  await main();
} catch {
  console.error('Controlled OAuth startup failed.');
  process.exitCode = 1;
}
