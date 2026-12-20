import { start } from '../src/web/index.js';
import { fake } from './fake.js';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';

const release = Promise.withResolvers();
const fixture = fake(async ({ text, history }) => {
  if (text === 'pause') await new Promise(() => {});
  if (!history.length) {
    await release.promise;
    return '<b>saved</b>';
  }
  if (history.some(turn => turn.text === 'pause')) throw Error('Unexpected replay');
  return `${text}: ${history.length} after ${history.at(-1).reply}`;
});
const [{ mode, token, key, cert }] = await once(process, 'message');
const lan = mode === 'test' ? undefined : {
  token: Buffer.from(token), tls: { key: readFileSync(key), cert: readFileSync(cert) }
};
const close = await start(mode === 'live' ? undefined : fixture, lan);
process.on('message', message => {
  if (message === 'release') {
    release.resolve();
    process.send('released');
  }
});
process.once('disconnect', async () => {
  await close();
});
process.send('ready');
