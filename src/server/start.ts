import { listenConversation } from './http.ts';

try {
  const server = await listenConversation();
  const stop = () => {
    void server.close().catch(() => {
      console.error('Archon-Lite could not cleanly close its arena endpoint.');
      process.exitCode = 1;
    });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  console.log(server.origin);
} catch {
  console.error('Archon-Lite could not bind an arena loopback endpoint.');
  process.exitCode = 1;
}
