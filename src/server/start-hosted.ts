import { bindHostedModel, createHostedWorkspace } from '../conversation/index.ts';
import { privateDir, readRetirementConfirmation } from '../conversation/private-input.ts';
import { listenHosted } from './http.ts';
import { hostedConfig } from './hosted-config.ts';

try {
  const { database, authSource, ...access } = await hostedConfig();
  const confirmation = await readRetirementConfirmation(await privateDir('C4_RUNTIME_DIR'));
  const bindings = access.identity.mode === 'arena' ? bindHostedModel(authSource) : undefined;
  const workspace = await createHostedWorkspace(database, bindings, undefined, confirmation);
  try {
    const server = await listenHosted(workspace, access);
    if (!await workspace.ready) console.error('Hosted execution is blocked pending verified operator retirement.');
    const stop = () => {
      void server.close().catch(() => {
        console.error('Hosted shutdown did not finish cleanly.');
        process.exitCode = 1;
      });
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    console.log(server.origin);
  } catch (error) {
    await workspace.close();
    throw error;
  }
} catch {
  console.error('Hosted chat could not start (private inputs, storage, retirement confirmation, TLS or fixed LAN bind).');
  process.exitCode = 1;
}
