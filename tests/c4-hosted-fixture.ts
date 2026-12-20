import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createHostedWorkspace } from '../src/conversation/index.ts';
import { privateFile, readDatabaseSettings } from '../src/conversation/private-input.ts';
import { listenHosted } from '../src/server/http.ts';
import { provisionBrowserIdentity } from '../src/server/identity-gate.ts';
import { fixtureFirst, fixtureHold, offlineBrowserSecrets } from './c4-hosted-inputs.ts';
import { syntheticProvider } from './c4-hosted-model.ts';

let workspace;
try {
  const [tls] = process.argv.slice(2);
  process.env.C4_TLS_KEY_FILE = join(tls, 'key.pem');
  process.env.C4_TLS_CERT_FILE = join(tls, 'cert.pem');
  const [key, cert] = await Promise.all([privateFile('C4_TLS_KEY_FILE'), privateFile('C4_TLS_CERT_FILE')]);
  const alice = syntheticProvider('alice', async (prompt, previous) => {
    if (prompt === fixtureHold) return new Promise<never>(() => {});
    if (prompt === fixtureFirst) await delay(1_250);
    return previous === undefined ? 'alice accepted' : `alice remembered ${previous}`;
  });
  workspace = await createHostedWorkspace(await readDatabaseSettings(), new Map([['alice', alice.provider]]));
  const server = await listenHosted(workspace, { key, cert, identity: provisionBrowserIdentity(offlineBrowserSecrets) });
  if (process.send) process.send({ event: 'bound', origin: server.origin });
  else console.log(server.origin);
  const stop = () => {
    void server.close().catch(() => { process.exitCode = 1; }).finally(() => process.disconnect?.());
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} catch {
  await workspace?.close();
  process.exitCode = 1;
  process.disconnect?.();
}
