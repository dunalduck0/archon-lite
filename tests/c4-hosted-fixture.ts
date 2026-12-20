import { readFile } from 'node:fs/promises';
import type { Deadline } from '../src/conversation/index.ts';
import { createHostedConversation } from '../src/conversation/index.ts';
import { readDatabaseSettings } from '../src/conversation/private-input.ts';
import { listenConversation } from '../src/server/http.ts';

const reply = Promise.withResolvers<string>();
const secret = 'offline-fixture-secret-not-for-deployment';
let expire: (() => void) | undefined;
const deadline: Deadline = callback => { expire = callback; return () => { expire = undefined; }; };
let chat;
try {
  const [tls] = process.argv.slice(2);
  chat = await createHostedConversation(await readDatabaseSettings(), {
    async open() {
      process.send?.({ event: 'open' });
      return {
        async send(prompt) {
          process.send?.({ event: 'send', prompt });
          return prompt.startsWith('hold') ? reply.promise : '<img src=x onerror=alert(1)>';
        },
        async retire() { process.send?.({ event: 'retire' }); },
      };
    },
  }, deadline);
  const server = await listenConversation(chat, {
    secret, key: await readFile(`${tls}/key.pem`), cert: await readFile(`${tls}/cert.pem`),
  });
  if (process.send) process.send({ event: 'bound', origin: server.origin });
  else console.log(server.origin);
  process.on('message', message => {
    if (message === 'expire') expire?.();
    if (message === 'reply') reply.resolve('synthetic late or unsaved reply');
  });
  process.once('SIGTERM', () => {
    void server.close().finally(() => process.disconnect?.());
  });
} catch {
  await chat?.close();
  process.exitCode = 1;
  process.disconnect?.();
}
