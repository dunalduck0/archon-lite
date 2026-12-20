import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createHostedWorkspace } from '../src/conversation/index.ts';
import { privateFile, readDatabaseSettings } from '../src/conversation/private-input.ts';
import { listenHosted } from '../src/server/http.ts';
import { provisionBrowserIdentity } from '../src/server/identity-gate.ts';
import { fixtureBlock, fixtureHold, fixtureQueued, offlineBrowserSecrets } from './c4-hosted-inputs.ts';
import { syntheticProvider } from './c4-hosted-model.ts';

let workspace;
try {
  const [tls] = process.argv.slice(2);
  process.env.C4_TLS_KEY_FILE = join(tls, 'key.pem');
  process.env.C4_TLS_CERT_FILE = join(tls, 'cert.pem');
  const [key, cert] = await Promise.all([privateFile('C4_TLS_KEY_FILE'), privateFile('C4_TLS_CERT_FILE')]);
  let held = false;
  const late = Promise.withResolvers<string>();
  const alice = syntheticProvider('alice', async (prompt, previous) => {
    if (prompt === fixtureQueued) throw new Error('Stopped queue entry reached the SDK');
    if (prompt === fixtureHold && !held) {
      held = true;
      return late.promise;
    }
    return previous === undefined ? 'alice accepted' : `alice remembered ${previous}`;
  }, async context => {
    if (context === 1 && held) {
      await delay(3_500);
      late.resolve('Late reply must not be published');
    }
  });
  let loseProof = false;
  const bobLate = Promise.withResolvers<string>();
  const bob = syntheticProvider('bob', async prompt => {
    if (prompt !== fixtureBlock) return 'bob accepted';
    loseProof = true;
    return bobLate.promise;
  }, async () => {
    if (loseProof) {
      bobLate.resolve('Late Bob reply must not be published');
      throw new Error('Controlled missing retirement proof');
    }
  });
  workspace = await createHostedWorkspace(await readDatabaseSettings(),
    new Map([['alice', alice.provider], ['bob', bob.provider]]));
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
