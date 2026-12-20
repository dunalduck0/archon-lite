import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import pg from 'pg';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { shared } from '../src/sessions/index.js';
import { setTimeout as wait } from 'node:timers/promises';
import { start } from '../src/web/index.js';
import { fake } from './fake.js';

assert.match(process.env.C2_DISPOSABLE, /^c2-[a-f0-9-]{36}$/);
assert.equal(process.env.PGDATABASE, process.env.C2_DISPOSABLE);

const origin = 'http://127.0.0.1:4201';
const api = origin + '/runs';
let current;
const post = (body, from = origin, cookie = current, path = '/runs') => fetch(origin + path, {
  method: 'POST', headers: { origin: from, cookie, 'content-type': 'application/json' },
  body: JSON.stringify(body)
});
const read = async (suffix = '') => (await fetch(api + suffix, { headers: { cookie: current } })).json();

async function login(account = 'member-1') {
  const response = await post({ account }, origin, '', '/login');
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

async function launch(factory) {
  const stop = await start(shared(process.env, () => factory));
  try { current = await login(); }
  catch (error) { await stop(); throw error; }
  return stop;
}

test('npm start rejects missing selections and serves only stand-in replies', async t => {
  for (const key of ['C2_OAUTH', 'C2_SDK']) {
    assert.throws(() => execFileSync('npm', ['start'], {
      env: { ...process.env, [key]: '' }, timeout: 5000, stdio: 'pipe'
    }), error => error.status === 1 && /stand-ins/.test(error.stderr));
  }
  const child = spawn('npm', ['start'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const done = once(child, 'exit');
  try {
    let output = '';
    for await (const chunk of child.stdout) {
      output += chunk;
      if (output.includes('Sessions:')) break;
    }
    assert.match(output, /Sessions:/);
    current = await login();
    const { sessionId } = await (await post({ requestId: 'startup', text: 'hello' })).json();
    await t.waitFor(async () => assert.match((await read('/' + sessionId))[0].reply, /Stand-in 101/));
  } finally {
    if (child.exitCode === null) process.kill(-child.pid, 'SIGTERM');
    await done;
  }
});

test('admission, racing handoff, revocation and saved clients', async t => {
  const hold = Promise.withResolvers();
  const calls = [];
  const stop = await start(shared(process.env, id => id === '103' ? undefined : fake(async ({ text }) => {
    calls.push([id, text]);
    await hold.promise;
    return id;
  })));
  t.after(async () => { hold.resolve(); await stop(); });
  assert.equal((await post({ account: 'unknown' }, origin, '', '/login')).status, 401);
  current = await login();
  const peer = await login('member-2');
  const first = { requestId: 'handoff', text: 'initial' };
  assert.equal((await post({ ...first, author: '102' })).status, 400);
  const { sessionId } = await (await post(first)).json();
  await t.waitFor(() => assert.equal(calls.length, 1));
  const claim = cookie => post({ sessionId }, origin, cookie, '/claim');
  assert.equal((await post({ sessionId: 'absent' }, origin, peer, '/claim')).status, 404);
  assert.equal((await post({ sessionId }, 'https://foreign.example', peer, '/claim')).status, 403);
  const stale = { requestId: 'race', sessionId, text: 'race' };
  const [transfer, race] = await Promise.all([claim(peer), post(stale)]);
  assert.equal(transfer.status, 200);
  assert.ok([202, 403].includes(race.status));
  assert.equal((await post({ ...stale, requestId: 'late' })).status, 403);
  assert.equal((await post(first)).status, 202);
  assert.equal((await post(first, origin, peer)).status, 409);
  assert.equal((await post({ ...stale, requestId: 'peer', text: 'peer' }, origin, peer)).status, 202);
  assert.equal((await post({}, origin, peer, '/logout')).status, 200);
  for (const url of [api, api + '/' + sessionId]) {
    assert.equal((await fetch(url, { headers: { cookie: peer } })).status, 401);
  }
  assert.equal((await claim(peer)).status, 401);
  assert.equal((await post(first, origin, peer)).status, 401);
  const missing = await login('member-3');
  await claim(missing);
  assert.equal((await post({ ...stale, requestId: 'missing' }, origin, missing)).status, 202);
  assert.equal(calls.length, 1);
  hold.resolve();
  await t.waitFor(async () => assert.match((await read('/' + sessionId)).at(-1).error, /author/));
  assert.deepEqual(calls, [['101', 'initial'], ...(race.ok ? [['101', 'race']] : []), ['102', 'peer']]);
});

test('concurrent new sessions drain once each without overlapping generation', async t => {
  let active = 0, peak = 0;
  const calls = [];
  const stop = await launch(fake(async ({ text }) => {
    calls.push(text);
    peak = Math.max(peak, ++active);
    await wait(10);
    active--;
    return text;
  }));
  t.after(stop);
  const texts = Array.from({ length: 8 }, (_, i) => `race-${i}`);
  const ids = await Promise.all(texts.map(async text => {
    const response = await post({ text, requestId: text });
    assert.equal(response.status, 202);
    return (await response.json()).sessionId;
  }));
  assert.equal(new Set(ids).size, texts.length);
  await t.waitFor(async () => {
    const finished = (await read()).filter(row => ids.includes(row.sessionId) && row.status === 'finished');
    assert.equal(finished.length, ids.length);
  });
  assert.equal(peak, 1);
  assert.deepEqual(calls.sort(), texts);
});

test('uncertain commit is not acknowledged and retry reconciles by ID', async t => {
  const stop = await launch(fake(() => 'answer'));
  t.after(stop);
  const request = { requestId: 'uncertain', text: 'check' };
  const query = pg.Client.prototype.query;
  const intercept = t.mock.method(pg.Client.prototype, 'query', async function (...args) {
    const result = await query.apply(this, args);
    if (args[0] === 'COMMIT') {
      intercept.mock.restore();
      throw Error('private confirmation lost');
    }
    return result;
  });
  const response = await post(request);
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /private/);
  const saved = (await read()).find(row => row.title === 'check');
  assert.equal((await (await post(request)).json()).sessionId, saved.sessionId);
  await t.waitFor(async () => assert.equal((await read('/' + saved.sessionId))[0].status, 'finished'));
  assert.equal((await read('/' + saved.sessionId)).length, 1);
});

test('connection loss stops Web; late generation cannot replace recovery', async t => {
  const db = new pg.Client();
  await db.connect();
  t.after(() => db.end());
  const hold = Promise.withResolvers();
  const started = Promise.withResolvers();
  const stop = await launch(fake(async () => {
    started.resolve();
    return hold.promise;
  }));
  t.after(async () => { hold.resolve('late'); await stop(); });
  const { sessionId } = await (await post({ requestId: 'lost', text: 'lose' })).json();
  await started.promise;
  const killed = await db.query(`SELECT pg_terminate_backend(pid) FROM pg_locks
    WHERE locktype='advisory' AND objid=4201 AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`);
  assert.equal(killed.rowCount, 1);
  await t.waitFor(() => assert.rejects(fetch(api)));
  const restart = await launch(fake(() => 'unexpected'));
  t.after(restart);
  hold.resolve('late');
  await stop();
  const [run] = await read('/' + sessionId);
  assert.equal(run.status, 'interrupted');
  assert.equal(run.reply, null);
});

test('Web rejects unsafe requests, commits once, serializes sessions and preserves context', async t => {
  const db = new pg.Client();
  await db.connect();
  t.after(() => db.end());
  const calls = [];
  const hold = Promise.withResolvers();
  const started = Promise.withResolvers();
  const stop = await launch(fake(async input => {
    calls.push(input);
    if (calls.length === 1) {
      started.resolve();
      await hold.promise;
    }
    if (input.text === 'bad') throw Error('private');
    return 'answer';
  }));
  t.after(async () => {
    hold.resolve();
    await stop();
  });
  await assert.rejects(start(), { code: 'EADDRINUSE' });
  const status = await new Promise((resolve, reject) => {
    get(api, { headers: { host: 'foreign.example' } }, res => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  assert.equal(status, 403);
  const first = { requestId: 'web-one', text: '<img>' };
  assert.equal((await post(first, 'https://foreign.example')).status, 403);
  for (const invalid of [null, {}, { ...first, text: ' ' }, { ...first, text: 'bad\0text' }, { ...first, requestId: 5 }]) {
    assert.equal((await post(invalid)).status, 400);
  }
  assert.equal((await post({ ...first, sessionId: 'unknown' })).status, 404);
  assert.equal((await fetch(api + '/unknown', { headers: { cookie: current } })).status, 404);
  const before = await read();
  await db.query(`ALTER TABLE runs ADD CONSTRAINT private CHECK (text <> '<img>')`);
  try {
    const rejected = await post(first);
    assert.equal(rejected.status, 503);
    assert.doesNotMatch(await rejected.text(), /private/);
    assert.deepEqual(await read(), before);
  } finally { await db.query('ALTER TABLE runs DROP CONSTRAINT private'); }
  const responses = await Promise.all(Array.from({ length: 8 }, () => post(first)));
  for (const response of responses) assert.equal(response.status, 202);
  const saved = await Promise.all(responses.map(response => response.json()));
  const { sessionId } = saved[0];
  assert.ok(saved.every(run => run.sessionId === sessionId));
  await started.promise;
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { sessions, shared } from './src/sessions/index.js';
    await assert.rejects(sessions(shared()), /already owned/);
  `], { timeout: 5000 });
  assert.equal((await (await post(first)).json()).sessionId, sessionId);
  assert.equal((await post({ ...first, text: 'different' })).status, 409);
  for (const body of [
    { requestId: 'web-two', text: 'other' },
    { requestId: 'three', sessionId, text: 'bad' },
    { requestId: 'four', sessionId, text: 'next' }
  ]) assert.equal((await post(body)).status, 202);
  assert.equal(calls.length, 1);
  assert.equal((await read('/' + sessionId))[0].status, 'running');
  hold.resolve();
  await t.waitFor(async () => assert.equal((await read('/' + sessionId)).at(-1).status, 'finished'));
  assert.deepEqual(calls.map(c => c.text), ['<img>', 'other', 'bad', 'next']);
  assert.deepEqual(calls[1].history, []);
  assert.deepEqual(calls[3].history, [{ text: '<img>', reply: 'answer' }]);
  const turns = await read('/' + sessionId);
  assert.deepEqual(turns.map(r => r.status), ['finished', 'failed', 'finished']);
  assert.doesNotMatch(JSON.stringify(turns), /private/);
  assert.equal((await read()).length, before.length + 2);
});
