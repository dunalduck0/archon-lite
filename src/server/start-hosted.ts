import { selectHostedMode } from './hosted-config.ts';

async function startLegacy() {
  const [{ bindHostedModel, createHostedWorkspace }, { privateDir, readRetirementConfirmation },
    { listenHosted }, { hostedConfig }] = await Promise.all([
    import('../conversation/index.ts'), import('../conversation/private-input.ts'),
    import('./http.ts'), import('./hosted-config.ts'),
  ]);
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
}

try {
  if (selectHostedMode(process.env, false) === 'oauth') {
    await (await import('./start-oauth.ts')).startOAuth();
  } else await startLegacy();
} catch {
  console.error('Hosted chat could not start (private inputs, storage, retirement confirmation, TLS or fixed LAN bind).');
  process.exitCode = 1;
}
