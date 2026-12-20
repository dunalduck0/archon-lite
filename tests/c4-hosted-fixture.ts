import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createHostedWorkspace } from '../src/conversation/index.ts';
import { privateDir, privateFile, readDatabaseSettings } from '../src/conversation/private-input.ts';
import { listenHosted } from '../src/server/http.ts';
import { provisionBrowserIdentity, provisionFixtureIdentity } from '../src/server/identity-gate.ts';
import { selectHostedMode } from '../src/server/hosted-config.ts';
import { fixtureBlock, fixtureHold, fixtureQueued, offlineBrowserSecrets } from './c4-hosted-inputs.ts';
import { syntheticProvider } from './c4-hosted-model.ts';
import { scriptedProvider, type FixtureResult } from './c4-identity-provider.ts';
import { deliverySlots, scriptedDelivery } from './c4-delivery-fixture.ts';

let workspace;
try {
  const [tls, phase] = process.argv.slice(2);
  process.env.C4_TLS_KEY_FILE = join(tls, 'key.pem');
  process.env.C4_TLS_CERT_FILE = join(tls, 'cert.pem');
  const [key, cert] = await Promise.all([privateFile('C4_TLS_KEY_FILE'), privateFile('C4_TLS_CERT_FILE')]);
  if (phase === 'identity-before' || phase === 'identity-after') {
    if (selectHostedMode(process.env, true) !== 'fixture') throw new Error('Expected fixture mode');
    const control = await privateDir('C4_FIXTURE_CONTROL_DIR');
    let starts = 0;
    let offset = 0;
    const { provider } = scriptedProvider((): FixtureResult => {
      const step = starts++;
      if (phase === 'identity-after') return { subject: step === 2 ? 'fixture-bob' : 'fixture-alice' };
      if (step === 2) return { subject: 'fixture-bob' };
      if (step === 5) return { subject: 'unknown-synthetic-subject' };
      if (step === 7) setTimeout(() => { offset += 300_000; }, 350).unref();
      if (step === 8 || step === 9) return { subject: 'fixture-alice', pause: async signal => {
        console.log(step === 8 ? 'Fixture exchange entered.' : 'Fixture timeout entered.');
        signal.addEventListener('abort', () => {
          const name = signal.reason instanceof Error ? signal.reason.name : undefined;
          if (step === 8 && name === 'AbortError') console.log('Fixture exchange cancelled.');
          if (step === 9 && name === 'TimeoutError') console.log('Fixture timeout cancelled.');
        }, { once: true });
        if (step === 8) await writeFile(join(control, 'exchange'), '', { mode: 0o600, flag: 'wx' });
        await delay(2_250);
        console.log(step === 8 ? 'Fixture exchange completed late.' : 'Fixture timeout completed late.');
      } };
      return { subject: 'fixture-alice' };
    });
    workspace = await createHostedWorkspace(await readDatabaseSettings());
    const server = await listenHosted(workspace, { key, cert,
      identity: provisionFixtureIdentity(provider, () => Date.now() + offset),
      delivery: scriptedDelivery(phase === 'identity-before'), deliverySlots });
    console.log(server.origin);
    const stop = () => { void server.close().catch(() => { process.exitCode = 1; }); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } else {
  if (phase !== undefined || process.env.C4_HOSTED_MODE !== 'arena') throw new Error('Expected arena mode');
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
  }
} catch {
  await workspace?.close();
  process.exitCode = 1;
  process.disconnect?.();
}
