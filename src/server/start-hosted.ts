import { bindHostedModel, createHostedWorkspace } from '../conversation/index.ts';
import { listenHosted } from './http.ts';
import { hostedConfig } from './hosted-config.ts';

try {
  const { database, authSource, ...access } = await hostedConfig();
  const workspace = await createHostedWorkspace(database, bindHostedModel(authSource));
  try {
    const server = await listenHosted(workspace, access);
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
  console.error('Hosted chat could not start (private inputs, storage, TLS or fixed LAN bind).');
  process.exitCode = 1;
}
