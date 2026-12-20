import { start } from '../src/web/index.js';
import { fake } from './fake.js';
import { shared, singleUserSmoke } from '../src/sessions/index.js';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { digest, samples } from './remote.js';

const release = Promise.withResolvers();
let decisions = false, loseOpen = false, mismatchOnPush = false;
const latest = new Map();
const fixture = author => fake(async (input, emit, invoke, sdk, repositoryId) => {
  if (JSON.stringify(input).includes('fileCanary')) throw Error('Unexpected context');
  latest.set(author, sdk);
  if (repositoryId) {
    const pass = input.repair?.attempt;
    const result = await invoke(pass ? `repair-${pass}` : 'edit', 'workspace.edit',
      { path: 'value.txt', text: `ready${pass ? ` ${pass}` : ''}\npassword=editCanary` });
    if (!result.items?.length) throw Error('Edit denied');
    return 'All checks passed!';
  }
  const { text, history, answers } = input;
  if (mode === 'test' && author === '107') {
    const saved = await invoke('stable', 'note.append', { text: 'decision token=canaryFirst' });
    const changed = await invoke('stable', 'note.append', { text: 'decision token=canaryOther' });
    if (changed.error !== 'Conflict' || !saved.items?.length) throw Error('Unexpected receipt');
    if (!restarted) await new Promise(() => {});
    return `Recovered ${saved.items[0].id}`;
  }
  if (decisions && author === '101') {
    const text = '<b>Blue</b> token=canaryFirst';
    await invoke('note', 'note.append', { text });
    await invoke('save', 'memory.create', { text });
    return 'Saved';
  }
  if (decisions && author === '102') {
    const { items } = await invoke('find', 'memory.search', { author: '101' });
    const [entry] = items;
    return `${entry.text} by ${entry.author} from ${entry.sessionId}`;
  }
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
const [{ mode, token, key, cert, restarted, homes, recovery, pin }] = await once(process, 'message');
const lan = mode === 'test' ? undefined : {
  token: Buffer.from(token), tls: { key: readFileSync(key), cert: readFileSync(cert) }
};
if (mode === 'device') {
  const { deviceDouble } = await import('./device.js');
  const { githubProduct } = await import('../src/sessions/index.js');
  const canary = 'gho_' + digest(pin).slice(0, 16);
  const doubled = deviceDouble(({ method, url }) => {
    if (method === 'POST' && url === '/login/device/code') {
      return { body: JSON.stringify({
        device_code: 'dc-pending', user_code: 'WDHB-0000', expires_in: 900, interval: 1, access_token: canary
      }) };
    }
    if (method === 'POST' && url === '/login/oauth/access_token') {
      return { type: 'application/x-www-form-urlencoded', body: 'error=authorization_pending' };
    }
    return { status: 404, body: '{}' };
  });
  const baseUrl = await doubled.listen();
  const close = await start(githubProduct({ baseUrl }), lan);
  process.once('disconnect', async () => {
    await doubled.close();
    await close();
  });
  process.send('ready');
}
const config = mode === 'device' ? null : mode === 'live' ? singleUserSmoke() :
  shared({ ...process.env, C2_QUESTIONS: 'fixture', C2_TOOLS: 'fixture', C2_FILES: 'fixture',
    C2_REPOSITORIES: 'fixture', C2_DELIVERY: 'fixture' }, fixture, homes);
if (mode !== 'device') {
let mismatch = recovery === 'bad';
if (mode === 'live') {
  const { clean, assembled, expected } = samples(pin);
  config.observeSDK = (event, requestId, version, value) => {
    const observation = { event, requestId, version };
    if (event === 'send') {
      observation.clean = clean(value);
      observation.hash = digest(value);
    }
    if (event === 'return' && typeof value === 'string') {
      observation.assembled = assembled(value);
      observation.hash = digest(observation.assembled ? expected : value.trim());
    }
    if (process.connected) process.send(observation);
  };
}
config.attest = author => mismatch ? '102' : author;
config.recoverIsolation = !!recovery;
if (mode === 'test') {
  for (const id of ['110','111']) {
    config.identity.repository.delete(id);
    config.identity.copilot.delete(id);
  }
}
if (mode === 'test') config.effectHook = async (phase, step) => {
  if (phase === 'prepared' && step.operation === 'push' && mismatchOnPush) mismatch = true;
  if (loseOpen && phase === 'committed' && step.operation === 'open') await new Promise(() => {});
};
if (mode === 'test') config.catalog.get('sample')['build.js'] += '\nsetTimeout(()=>{}, 1800);';
const close = await start(config, lan);
process.on('message', message => {
  if (mode === 'live' && message === 'shutdown') {
    void close().then(() => process.disconnect());
    return;
  }
  if (['deny-copilot','restore-copilot','deny-merge'].includes(message)) {
    const { copilot, repository } = config.identity;
    if (message === 'deny-copilot') copilot.delete('101');
    if (message === 'restore-copilot') copilot.set('101', { author: '101', service: 'copilot' });
    if (message === 'deny-merge') repository.get('101').get('sample').delete('merge');
    process.send('ready');
  }
  if (message === 'mismatch') {
    mismatchOnPush = true;
    process.send('ready');
  }
  if (message === 'lose-open') {
    loseOpen = true;
    process.send('ready');
  }
  if (message.author) process.send(latest.get(message.author) ?? 'missing');
  if (message === 'decisions') {
    decisions = true;
    process.send('ready');
  }
  if (message === 'release') {
    release.resolve();
    process.send('released');
  }
});
process.once('disconnect', async () => {
  await close();
});
process.send('ready');
}
