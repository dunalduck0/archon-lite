import { createHostedConversation } from '../conversation/index.ts';
import { listenConversation } from './http.ts';
import { hostedConfig } from './hosted-config.ts';

try {
  const { directory, ...access } = await hostedConfig();
  const chat = await createHostedConversation(directory);
  try {
    const server = await listenConversation(chat, access);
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
    await chat.close();
    throw error;
  }
} catch {
  console.error('Hosted chat could not start (private inputs, storage, TLS or fixed LAN bind).');
  process.exitCode = 1;
}
