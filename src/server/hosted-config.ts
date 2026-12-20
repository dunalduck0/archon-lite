import { decode, privateDir, privateFile, readDatabaseSettings } from '../conversation/private-input.ts';
import { parseBrowserSecrets, provisionBrowserIdentity } from './identity-gate.ts';

export async function hostedConfig() {
  if (process.platform !== 'linux') throw new Error('Hosted mode requires Linux');
  const authSource = process.env.C4_COPILOT_AUTH_SOURCE;
  if ((authSource !== undefined && authSource !== 'arena-existing') || process.env.C4_COPILOT_LOGIN_DIR !== undefined) {
    throw new Error('Invalid hosted authentication selection');
  }
  const runtime = await privateDir('C4_RUNTIME_DIR');
  const dirs = [runtime];
  const [database, cert, key, operator] = await Promise.all([
    readDatabaseSettings(dirs), privateFile('C4_TLS_CERT_FILE', undefined, dirs),
    privateFile('C4_TLS_KEY_FILE', undefined, dirs), privateFile('C4_BROWSER_IDENTITIES_FILE', undefined, dirs),
  ]);
  const identity = provisionBrowserIdentity(parseBrowserSecrets(decode(operator)));
  return { database, authSource, cert, key, identity } as const;
}
