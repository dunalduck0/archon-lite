import { openOAuthGrantStore, readOAuthGrantKey } from '../src/conversation/oauth-grant-store.ts';
import { privateFile, readDatabaseSettings } from '../src/conversation/private-input.ts';
import { openOAuthWorkspaceReads } from '../src/conversation/workspace-store.ts';
import { oauthAdmission } from '../src/server/oauth-admission.ts';
import { listenOAuth, oauthOrigin } from '../src/server/oauth-http.ts';
import { githubOAuth, verificationUrl } from '../src/server/oauth-provider.ts';

const accounts = [51274745, 371530974];
const marker = (account: number) => `c4_synthetic_oauth_placeholder_${account}`;

async function main() {
  const phase = process.argv[2];
  if (process.platform !== 'linux' || !['before', 'after'].includes(phase) || process.argv.length !== 3) {
    throw new Error('Invalid controlled invocation');
  }
  const [settings, key, cert, tlsKey] = await Promise.all([
    readDatabaseSettings(), readOAuthGrantKey(), privateFile('C4_TLS_CERT_FILE'), privateFile('C4_TLS_KEY_FILE'),
  ]);
  let begins = 0, exchanges = 0;
  const proofs = new Set<number>();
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
    if (url === 'https://api.github.com/user' && init?.method === 'GET') {
      const bearer = new Headers(init.headers).get('authorization');
      const account = accounts.find(value => bearer === `Bearer ${marker(value)}`);
      if (account && !proofs.has(account)) {
        proofs.add(account);
        console.log(`Controlled OAuth identity ${proofs.size}.`);
        return response({ id: account });
      }
    }
    console.log('Unexpected controlled OAuth call.');
    return new Response(null, { status: 500 });
  });
  const identity = oauthAdmission(provider, grants, accounts, reads.isMember);
  try {
    const app = await listenOAuth(reads, identity, cert, tlsKey);
    const stop = () => {
      void Promise.all([app.close(), grants.close()]).catch(() => {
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
