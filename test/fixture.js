import { start } from '../src/web/index.js';
import { fake } from './fake.js';

const release = Promise.withResolvers();
const close = await start(process.argv[2], fake(async ({ text, history }) => {
  if (text === 'pause') await new Promise(() => {});
  if (!history.length) {
    await release.promise;
    return '<b>saved</b>';
  }
  if (history.some(turn => turn.text === 'pause')) throw Error('Unexpected replay');
  return `${text}: ${history.length} after ${history.at(-1).reply}`;
}));
process.on('message', message => {
  if (message === 'release') release.resolve();
});
process.once('disconnect', async () => {
  await close();
});
process.send('ready');
