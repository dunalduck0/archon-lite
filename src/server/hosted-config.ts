import { decode, privateDir, privateFile, readDatabaseSettings } from '../conversation/private-input.ts';
import { parseBrowserSecrets, provisionBrowserIdentity, provisionFixtureIdentity, type ProviderFixture } from './identity-gate.ts';

export function selectHostedMode(env: NodeJS.ProcessEnv, hasFixture: boolean) {
  const auth = env.C4_COPILOT_AUTH_SOURCE;
  if (env.C4_HOSTED_MODE === 'oauth' && !hasFixture && env.C4_OAUTH_KEY_FILE &&
      env.C4_BROWSER_IDENTITIES_FILE === undefined && auth === undefined &&
      env.C4_COPILOT_LOGIN_DIR === undefined && env.C4_FIXTURE_CONTROL_DIR === undefined) return 'oauth';
  if (env.C4_OAUTH_KEY_FILE !== undefined) throw new Error('Invalid hosted authentication selection');
  if (env.C4_COPILOT_LOGIN_DIR === undefined) {
    if (env.C4_HOSTED_MODE === 'fixture' && hasFixture && env.C4_BROWSER_IDENTITIES_FILE === undefined && auth === undefined) {
      return 'fixture';
    }
    if (env.C4_HOSTED_MODE === 'arena' && !hasFixture && env.C4_BROWSER_IDENTITIES_FILE &&
        (auth === undefined || auth === 'arena-existing')) return 'arena';
  }
  throw new Error('Invalid hosted authentication selection');
}

export async function hostedConfig(provider?: ProviderFixture) {
  if (process.platform !== 'linux') throw new Error('Hosted mode requires Linux');
  const mode = selectHostedMode(process.env, provider !== undefined);
  if (mode === 'oauth') throw new Error('OAuth requires read-only startup');
  const authSource = mode === 'arena' && process.env.C4_COPILOT_AUTH_SOURCE === 'arena-existing' ? 'arena-existing' : undefined;
  const runtime = await privateDir('C4_RUNTIME_DIR');
  const dirs = [runtime];
  const [database, cert, key] = await Promise.all([
    readDatabaseSettings(dirs), privateFile('C4_TLS_CERT_FILE', undefined, dirs),
    privateFile('C4_TLS_KEY_FILE', undefined, dirs),
  ]);
  const identity = provider ? provisionFixtureIdentity(provider) : provisionBrowserIdentity(parseBrowserSecrets(
    decode(await privateFile('C4_BROWSER_IDENTITIES_FILE', undefined, dirs))));
  return { database, authSource, cert, key, identity } as const;
}
