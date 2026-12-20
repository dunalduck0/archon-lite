import { start } from '../src/web/index.js';
import { fake } from './fake.js';
import { shared, singleUserSmoke } from '../src/sessions/index.js';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';

const release = Promise.withResolvers();
const fixture = author => fake(async ({ text, history, answers }) => {
  if (author === '104' || author === '106' || (mode === 'edge' && author === '101' && history.length === 2)) {
    if (!answers) return { question: 'Which detail?' };
    return `${author}: ${answers[0].answer}`;
  }
  if (text === 'pause') await new Promise(() => {});
  if (!history.length) {
    if (text.startsWith('<i>first')) await release.promise;
    return '<b>saved</b>';
  }
  if (history.some(turn => turn.text === 'pause' && !turn.questions?.[0]?.answer)) throw Error('Unexpected replay');
  return `${author} ${text}: ${history.length} after ${history.at(-1).reply}`;
});
const [{ mode, token, key, cert }] = await once(process, 'message');
const lan = mode === 'test' ? undefined : {
  token: Buffer.from(token), tls: { key: readFileSync(key), cert: readFileSync(cert) }
};
const close = await start(mode === 'live' ? singleUserSmoke() :
  shared({ ...process.env, C2_QUESTIONS: 'fixture' }, fixture), lan);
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
