import { openOAuthGrantStore, readOAuthGrantKey } from '../conversation/oauth-grant-store.ts';
import { privateFile, readDatabaseSettings } from '../conversation/private-input.ts';
import { openOAuthWorkspaceReads } from '../conversation/workspace-store.ts';
import { oauthAdmission } from './oauth-admission.ts';
import { listenOAuth, oauthOrigin } from './oauth-http.ts';
import { githubOAuth } from './oauth-provider.ts';

export async function startOAuth() {
  if (process.platform !== 'linux') throw new Error('Hosted OAuth requires Linux');
  const [database, cert, key, grantKey] = await Promise.all([
    readDatabaseSettings(), privateFile('C4_TLS_CERT_FILE'), privateFile('C4_TLS_KEY_FILE'), readOAuthGrantKey(),
  ]);
  const reads = await openOAuthWorkspaceReads(database);
  const grants = await openOAuthGrantStore(database, grantKey);
  const identity = oauthAdmission(githubOAuth(), grants, [51274745, 371530974], reads.isMember);
  try {
    const server = await listenOAuth(reads, identity, cert, key);
    const stop = () => {
      void Promise.all([server.close(), grants.close()]).catch(() => {
        console.error('Hosted OAuth shutdown could not be confirmed.');
        process.exitCode = 1;
      });
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    console.log(oauthOrigin);
  } catch (error) {
    identity.close();
    await grants.close();
    throw error;
  }
}
