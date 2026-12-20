import assert from 'node:assert/strict';
import { mkdir, readdir, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { openOAuthGrantStore, readOAuthGrantKey } from '../src/conversation/oauth-grant-store.ts';
import { privateFile, readDatabaseSettings } from '../src/conversation/private-input.ts';
import { openOAuthWorkspaceReads } from '../src/conversation/workspace-store.ts';
import { oauthAdmission } from '../src/server/oauth-admission.ts';
import { listenOAuth, oauthOrigin } from '../src/server/oauth-http.ts';
import { githubOAuth, verificationUrl } from '../src/server/oauth-provider.ts';
import { createCopilotAccessRunner } from '../src/model/copilot-access.ts';

const accounts = [51274745, 371530974];
const marker = (account: number) => `c4_synthetic_oauth_placeholder_${account}`;
const login = (account: number) => `fixture-${account}`;

async function main() {
  const [phase, runtime] = process.argv.slice(2);
  if (process.platform !== 'linux' || !['before', 'after'].includes(phase) || !runtime || process.argv.length !== 4) {
    throw new Error('Invalid controlled invocation');
  }
  const [settings, key, cert, tlsKey] = await Promise.all([
    readDatabaseSettings(), readOAuthGrantKey(), privateFile('C4_TLS_CERT_FILE'), privateFile('C4_TLS_KEY_FILE'),
  ]);
  let begins = 0, exchanges = 0;
  const proofs = new Map<number, number>();
  let proved: number | undefined;
  let active: number | undefined;
  await mkdir(runtime, { mode: 0o700 });
  const reads = await openOAuthWorkspaceReads(settings);
  const grants = await openOAuthGrantStore(settings, key);
  const response = (body: object) => Response.json(body);
  const provider = githubOAuth(async (url, init) => {
    const form = init?.body;
    if (url === 'https://github.com/login/device/code' && phase === 'before' && begins < 3 &&
        init?.method === 'POST' && form instanceof URLSearchParams && !form.has('scope')) {
      const step = ++begins;
      console.log(`Controlled OAuth begin ${step}.`);
      // The first attempt is explicitly cancelled before its first poll.
      return response({ user_code: `C4QA-000${step}`, device_code: `c4-controlled-${step}`,
        interval: step === 1 ? 60 : 1, expires_in: 120, verification_uri: verificationUrl });
    }
    if (url === 'https://github.com/login/oauth/access_token' && phase === 'before' && exchanges < 2 &&
        init?.method === 'POST' && form instanceof URLSearchParams &&
        form.get('device_code') === `c4-controlled-${exchanges + 2}` && begins === exchanges + 2) {
      const account = accounts[exchanges++];
      console.log(`Controlled OAuth exchange ${exchanges}.`);
      return response({ access_token: marker(account), scope: '', token_type: 'bearer' });
    }
    if (url === 'https://api.github.com/user' && init?.method === 'GET' && init.redirect === 'error') {
      const bearer = new Headers(init.headers).get('authorization');
      const account = accounts.find(value => bearer === `Bearer ${marker(value)}`);
      if (account) {
        proved = account;
        const count = (proofs.get(account) ?? 0) + 1;
        proofs.set(account, count);
        console.log(`Controlled OAuth identity ${account} ${count}.`);
        return response({ id: account, login: login(account) });
      }
    }
    console.log('Unexpected controlled OAuth call.');
    return new Response(null, { status: 500 });
  });
  const run = createCopilotAccessRunner(async () => ({
    parent: runtime, sdkVersion: '2.0.13-preview.3',
    async supervise(_control, _root, args) {
      return { path: '/synthetic/not-executed', args, async retire() {
        assert.ok(active === proved && active !== undefined);
        console.log(`Controlled SDK retired ${active}.`);
        active = undefined;
      } };
    },
  }), options => {
    const account = accounts.find(id => options.github?.token === marker(id));
    assert.ok(account && account === proved && active === undefined &&
      options.mode === 'empty' && options.github?.useLoggedInUser === false);
    active = account;
    const profile = { host: 'github.com', login: login(account) };
    return {
      async start() { console.log(`Controlled SDK started ${account}.`); },
      async stop() { console.log(`Controlled SDK disposed ${account}.`); return []; },
      async getStatus() { return { version: '1.0.129', protocolVersion: 4 }; },
      async getAuthStatus() { return { ...profile, authType: 'env', isAuthenticated: phase === 'after' }; },
      async createSession(session) {
        assert.ok(session.github?.token === marker(account) && proved === account && active === account);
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
            assert.ok(prompt === 'Reply with the single word OK.' && active === account && proved === account);
            console.log(`Controlled SDK sent ${account}.`);
            return { id: 'fixture', timestamp: '', parentId: null, type: 'assistant.message',
              data: { messageId: 'fixture', content: 'synthetic pairing reply must not escape' } };
          },
        };
      },
    };
  });
  const identity = oauthAdmission(provider, grants, accounts, reads.isMember, undefined, {
    run, observe: stage => console.log(`OAuth Copilot access: ${stage}`),
  });
  try {
    const app = await listenOAuth(reads, identity, cert, tlsKey);
    const stop = () => {
      void app.close().finally(() => grants.close()).then(async () => {
        assert.ok(active === undefined && (await readdir(runtime)).length === 0);
        await rmdir(runtime);
      }).catch(() => {
        console.error('Controlled OAuth shutdown failed.');
        process.exitCode = 1;
      });
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    console.log(oauthOrigin);
  } catch {
    identity.close();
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
