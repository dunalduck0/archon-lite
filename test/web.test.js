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

async function launch(factory, options = {}) {
  const stop = await start(shared({ ...process.env, ...options }, () => factory));
  try { current = await login(); }
  catch (error) { await stop(); throw error; }
  return stop;
}

test('checked tools across handoff, continuations and Stop', async t => {
  const db = new pg.Client();
  await db.connect();
  t.after(() => db.end());
  const outputs = [];
  const clean = value => assert.ok(!/canaryFirst|canaryOther|canaryLiteral/.test(JSON.stringify(value)), 'Leak');
  assert.throws(() => clean('canaryFirst'), /Leak/);
  for (const method of ['error', 'warn', 'log']) t.mock.method(console, method, (...args) => outputs.push(args));
  const calls = [];
  const stop = await launch(fake((input, emit, invoke) => {
    const gate = Promise.withResolvers();
    calls.push({ input, invoke, ...gate });
    return gate.promise;
  }), { C2_TOOLS: 'fixture', C2_QUESTIONS: 'fixture', C2_LITERALS: '["canaryLiteral"]' });
  t.after(async () => { await stop(); for (const call of calls) call.resolve('cleanup'); });
  current = await login();
  const peer = await login('member-2');
  const request = { requestId: 'tools', text: 'Topic token=canaryFirst' };
  const rejected = await post({ requestId: 'withheld', text: 'canaryFirst\ud800' });
  assert.equal(rejected.status, 422);
  assert.equal(await rejected.json(), 'Content withheld');
  assert.equal((await db.query("SELECT 1 FROM runs WHERE request_id='withheld'")).rowCount, 0);
  const { sessionId } = await (await post(request)).json();
  const history = () => read('/' + sessionId);
  const state = async status => {
    await t.waitFor(async () => assert.equal((await history())[0].status, status));
    return (await history())[0];
  };
  const control = async (action, run, extra = {}) => {
    const res = await post({ requestId: request.requestId, action, version: run.version, ...extra }, origin, current, '/control');
    assert.equal(res.status, 200);
    const saved = await res.json();
    clean(saved);
    return saved;
  };
  await t.waitFor(() => assert.equal(calls.length, 1));
  assert.equal((await post({ sessionId }, origin, peer, '/claim')).status, 200);
  clean(await (await post(request)).json());
  assert.equal((await post({ ...request, text: 'Topic token=canaryOther' })).status, 409);
  assert.equal((await post({ ...request, operation: 'note.append' })).status, 400);
  assert.equal((await post({}, origin, current, '/tools')).status, 404);
  const { invoke } = calls[0];
  const note = { text: 'Topic token=canaryFirst' };
  const first = await invoke('n', 'note.append', note);
  assert.equal(first.items[0].author, '101');
  assert.equal(first.items[0].sessionId, sessionId);
  assert.deepEqual(await invoke('n', 'note.append', note), first);
  assert.equal((await invoke('n', 'note.append', { text: 'Topic token=canaryOther' })).error, 'Conflict');
  assert.equal((await invoke('n', 'memory.create', note)).error, 'Conflict');
  for (const [operation, args] of [['sql', {}], ['note.append', { ...note, sessionId }],
    ['memory.create', { ...note, author: '102' }], ['memory.read', {}], ['note.append', { text: 'x'.repeat(4096) }]]) {
    assert.equal((await invoke('invalid', operation, args)).error, 'Invalid');
  }
  assert.equal((await invoke('bad', 'note.append', { text: '\ud800' })).error, 'Content withheld');
  const [entry] = (await invoke('c', 'memory.create', note)).items;
  const update = { id: entry.id, version: 1, text: 'Blue canaryLiteral' };
  assert.equal((await invoke('u', 'memory.update', update)).items[0].version, 2);
  assert.equal((await invoke('stale', 'memory.update', update)).error, 'Conflict');
  const [saved] = (await invoke('r', 'memory.read', { id: entry.id })).items;
  assert.equal(saved.text, 'Blue [redacted]');
  assert.equal(saved.author, '101');
  assert.equal(saved.runId, 'tools');
  assert.deepEqual((await invoke('m', 'memory.search', { text: 'Blue' })).items, [saved]);
  assert.ok((await invoke('sessions', 'sessions.search', { text: 'Topic' })).items.some(row => row.id === sessionId));
  const passages = await invoke('p', 'passages.search', { text: 'Topic' });
  assert.ok(passages.items.some(row => row.kind === 'note'));
  assert.equal((await invoke('h', 'sessions.read', { id: sessionId })).items.length, 2);
  const stopped = await control('stop', await state('running'));
  await control('resume', stopped);
  await t.waitFor(() => assert.equal(calls.length, 2));
  for (const args of [['n', 'note.append', note], ['late', 'memory.search', {}], ['w', 'memory.create', note]]) {
    await assert.rejects(invoke(...args));
  }
  calls[0].resolve('late');
  assert.deepEqual(await calls[1].invoke('n', 'note.append', note), first);
  calls[1].resolve({ question: 'Which password=canaryOther' });
  const waiting = await state('waiting');
  await control('answer', waiting, { questionId: waiting.questions[0].id, answer: 'canaryLiteral' });
  await t.waitFor(() => assert.equal(calls.length, 3));
  const next = calls[2].invoke;
  await db.query(`INSERT INTO memory(id, author, request_id, text)
    SELECT '000-'||n, '102', 'tools', repeat('x', 600) FROM generate_series(1,25) n`);
  assert.ok((await next('filter', 'memory.search', { author: '101' })).items.some(row => row.id === saved.id));
  const big = await next('big', 'memory.search', {});
  assert.ok(big.incomplete && Buffer.byteLength(JSON.stringify(big)) <= 8192);
  assert.deepEqual(big.items.map(x => x.id), big.items.map(x => x.id).sort());
  await db.query(`WITH extra AS (
    INSERT INTO sessions(session_id,creator,holder) SELECT '000-'||n,'102','102' FROM generate_series(1,25) n
    RETURNING session_id)
    INSERT INTO runs(request_id,session_id,text,author,status)
      SELECT session_id,session_id,'old','102','finished' FROM extra`);
  const query = await next('running', 'sessions.search', { status: 'running' });
  assert.deepEqual(query.items.map(x => x.id), [sessionId]);
  const many = await next('many', 'sessions.search', {});
  assert.ok(many.incomplete);
  assert.equal(many.items.length, 20);
  assert.deepEqual(many.items.map(x => x.id), many.items.map(x => x.id).sort());
  for (let i = 0; i < 3; i++) assert.ok((await next(`q${i}`, 'memory.read', { id: saved.id })).items);
  assert.equal((await next('over', 'memory.search', {})).error, 'Limit');
  calls[2].resolve('Authorization: Bearer canaryOther');
  assert.equal((await state('finished')).notes.length, 1);
  const { rows } = await db.query(`SELECT m.author, m.version, m.text, s.holder, n.author AS writer
    FROM memory m JOIN runs r USING(request_id) JOIN sessions s USING(session_id)
    JOIN notes n ON n.request_id=r.request_id WHERE m.id=$1`, [entry.id]);
  assert.deepEqual(rows, [{ author: '101', version: 2, text: 'Blue [redacted]', holder: '102', writer: '101' }]);
  assert.equal((await db.query("SELECT 1 FROM receipts WHERE request_id='tools'")).rowCount, 16);
  assert.equal((await db.query("SELECT 1 FROM receipts WHERE request_id='tools' AND call_id='bad'")).rowCount, 0);
  clean([await read(), await history(), calls.map(c => c.input), outputs, first, entry, passages]);
  for (const table of ['sessions', 'runs', 'notes', 'memory', 'receipts']) {
    clean((await db.query(`SELECT * FROM ${table}`)).rows);
  }
});

test('uncertain action commit blocks without acknowledgment or automatic replay', async t => {
  const gates = [];
  const client = fake((input, emit, invoke) => {
    const gate = Promise.withResolvers();
    gates.push({ invoke, ...gate });
    return gate.promise;
  });
  const options = { C2_TOOLS: 'fixture' };
  const stop = await launch(client, options);
  t.after(async () => { await stop(); for (const gate of gates) gate.resolve('cleanup'); });
  const requestId = 'uncertain-action';
  const { sessionId } = await (await post({ requestId, text: 'receipt' })).json();
  await t.waitFor(() => assert.equal(gates.length, 1));
  const query = pg.Client.prototype.query;
  const intercept = t.mock.method(pg.Client.prototype, 'query', async function (...args) {
    const result = await query.apply(this, args);
    if (args[0] === 'COMMIT') {
      intercept.mock.restore();
      throw Error('canaryFirst');
    }
    return result;
  });
  const write = gate => gate.invoke('once', 'note.append', { text: 'confirmed' });
  await assert.rejects(write(gates[0]), /Unavailable/);
  await stop();
  const restart = await launch(client, options);
  t.after(restart);
  const history = async () => (await read('/' + sessionId))[0];
  const blocked = await history();
  assert.equal(blocked.status, 'blocked');
  assert.equal(gates.length, 1);
  const control = async (action, version) =>
    (await post({ requestId, action, version }, origin, current, '/control')).json();
  await control('resume', (await control('stop', blocked.version)).version);
  await t.waitFor(() => assert.equal(gates.length, 2));
  assert.equal((await write(gates[1])).items[0].text, 'confirmed');
  gates[1].resolve('done');
  await t.waitFor(async () => assert.equal((await history()).status, 'finished'));
  assert.deepEqual((await history()).notes, ['confirmed']);
});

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
    const files = await fetch(`${origin}/sessions/${sessionId}/files`, { headers: { cookie: current } });
    assert.deepEqual(await files.json(), []);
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

test('revoked grant retires overlapping client and prevents stale fixture writes without stopping Web', async t => {
  let late, stops = 0;
  const release = Promise.withResolvers();
  const config = shared({ ...process.env, C2_TOOLS: 'fixture' }, () => options => ({
    ...fake(async (_, emit, invoke) => {
      late = invoke;
      await release.promise;
      return 'late';
    })(options),
    async stop() { stops++; }
  }));
  const close = await start(config);
  t.after(async () => { release.resolve(); await close(); });
  current = await login();
  const { sessionId } = await (await post({ requestId: 'overlap', text: 'long' })).json();
  await t.waitFor(() => assert.ok(late));
  config.identity.copilot.delete('101');
  const denied = await (await post({ requestId: 'overlap-deny', text: 'another' })).json();
  await t.waitFor(async () => assert.equal((await read('/' + denied.sessionId))[0].status, 'blocked'));
  assert.equal(stops, 1);
  await assert.rejects(late('late', 'note.append', { text: 'too late' }));
  release.resolve();
  await t.waitFor(async () => assert.equal((await read('/' + sessionId))[0].status, 'blocked'));
  assert.deepEqual((await read('/' + sessionId))[0].notes, []);
});

test('Copilot rotation retires clients, denial preserves controls and cannot borrow the holder', async t => {
  const events = [];
  const config = shared({ ...process.env, C2_QUESTIONS: 'fixture' }, id => options => {
    events.push(`start ${id}`);
    return { ...fake(({ answers }) => answers ? 'continued' : { question: 'Detail?' })(options),
      async stop() { events.push(`stop ${id}`); } };
  });
  const close = await start(config);
  t.after(close);
  current = await login();
  const peer = await login('member-2');
  for (const action of ['rotate','deny']) {
    const { sessionId } = await (await post({ text: action, requestId: action })).json();
    const row = async () => (await read('/' + sessionId))[0];
    await t.waitFor(async () => assert.equal((await row()).status, 'waiting'));
    assert.equal((await post({ sessionId }, origin, peer, '/claim')).status, 200);
    const grant = config.identity.copilot.get('101');
    if (action === 'rotate') config.identity.copilot.set('101', { ...grant });
    else config.identity.copilot.delete('101');
    const control = async (actionName, extra) => post({ requestId: action, version: (await row()).version,
      action: actionName, ...extra }, origin, current, '/control');
    assert.equal((await control('answer', { questionId: (await row()).questions[0].id, answer: 'yes' })).status, 200);
    await t.waitFor(async () => assert.equal((await row()).status, action === 'rotate' ? 'finished' : 'blocked'));
    if (action === 'deny') {
      assert.match((await row()).error, /Copilot denied.*Restore/);
      assert.equal((await control('stop')).status, 200);
      assert.equal((await control('resume')).status, 200);
      await t.waitFor(async () => assert.equal((await row()).status, 'blocked'));
    }
  }
  assert.deepEqual(events, Array(3).fill(['start 101','stop 101']).flat());
});

test('concurrent new sessions fill exactly two slots and drain once each', async t => {
  let active = 0, peak = 0;
  const gate = Promise.withResolvers();
  const calls = [];
  const stop = await launch(fake(async ({ text }) => {
    calls.push(text);
    peak = Math.max(peak, ++active);
    await gate.promise;
    active--;
    return text;
  }), { C2_CAPACITY: '2' });
  t.after(async () => { gate.resolve(); await stop(); });
  const texts = Array.from({ length: 8 }, (_, i) => `race-${i}`);
  const ids = await Promise.all(texts.map(async text => {
    const response = await post({ text, requestId: text });
    assert.equal(response.status, 202);
    return (await response.json()).sessionId;
  }));
  assert.equal(new Set(ids).size, texts.length);
  await t.waitFor(() => assert.equal(active, 2));
  gate.resolve();
  await t.waitFor(async () => {
    const finished = (await read()).filter(row => ids.includes(row.sessionId) && row.status === 'finished');
    assert.equal(finished.length, ids.length);
  });
  assert.equal(peak, 2);
  assert.deepEqual(calls.sort(), texts);
});

test.describe('author controls', () => {
  test('Stop cancels; old callback after same-run Resume cannot write or release a follower', async t => {
    const calls = [];
    let canceled = 0;
    const stop = await launch(fake(({ text }) => {
      const gate = Promise.withResolvers();
      calls.push({ text, ...gate });
      return gate.promise;
    }, [], () => canceled++));
    t.after(async () => { await stop(); for (const call of calls) call.resolve('cleanup'); });
    const { sessionId } = await (await post({ text: 'hold', requestId: 'fence' })).json();
    const history = () => read('/' + sessionId);
    await t.waitFor(() => assert.equal(calls.length, 1));
    const [run] = await history();
    const peer = await login('member-2');
    const control = (action, version, cookie) => post({ action, version, requestId: 'fence' }, origin, cookie, '/control');
    assert.equal((await control('stop', run.version, peer)).status, 403);
    assert.equal((await control('stop', run.version - 1)).status, 409);
    const stopped = await (await control('stop', run.version)).json();
    assert.equal(stopped.status, 'stopped');
    await t.waitFor(() => assert.equal(canceled, 1));
    assert.equal((await control('stop', run.version)).status, 409);
    assert.equal((await control('resume', stopped.version, peer)).status, 403);
    assert.equal((await control('resume', stopped.version)).status, 200);
    assert.equal((await control('resume', stopped.version)).status, 409);
    await t.waitFor(() => assert.equal(calls.length, 2));
    await post({ sessionId, text: 'next', requestId: 'after-fence' });
    const before = await history();
    calls[0].resolve('late');
    await wait(100);
    assert.deepEqual(await history(), before);
    assert.equal(calls.length, 2);
    calls[1].resolve('current');
    await t.waitFor(() => assert.equal(calls.length, 3));
    calls[2].resolve('done');
    await t.waitFor(async () => assert.deepEqual((await history()).map(row => row.reply), ['current', 'done']));
  });

  test('author answers once; fresh question after Stop; saturated slots preserve confirmed progress', async t => {
    const calls = [];
    const config = shared({ ...process.env, C2_CAPACITY: '2', C2_QUESTIONS: 'fixture' }, author => fake(input => {
      const gate = Promise.withResolvers();
      calls.push({ author, ...input, ...gate });
      return gate.promise;
    }));
    const stop = await start(config);
    t.after(async () => { await stop(); for (const call of calls) call.resolve('cleanup'); });
    current = await login();
    const peer = await login('member-2');
    const create = async (text, sessionId, cookie) =>
      (await post({ text, requestId: text, sessionId }, origin, cookie)).json();
    const first = await create('question');
    const state = async run => (await read('/' + run.sessionId))[0];
    const count = n => t.waitFor(() => assert.equal(calls.length, n));
    const control = (run, action, extra = {}, cookie) => post({
      requestId: run.requestId, version: run.version, action, ...extra
    }, origin, cookie, '/control');
    await count(1);
    await create('slot');
    await count(2);
    await create('oldest');
    await create('youngest');
    calls[0].resolve({ question: 'Which?' });
    await count(3);
    assert.equal(calls[2].text, 'oldest');
    const waiting = await state(first);
    assert.equal(waiting.status, 'waiting');
    assert.equal((await post({ sessionId: first.sessionId }, origin, peer, '/claim')).status, 200);
    const old = { questionId: waiting.questions[0].id, answer: 'red' };
    assert.equal((await control(waiting, 'answer', old, peer)).status, 403);
    assert.equal((await control(waiting, 'answer', old, '')).status, 401);
    assert.equal((await control(waiting, 'answer', { ...old, answer: '  ' })).status, 400);
    assert.equal((await control(waiting, 'answer', { ...old, author: '101' })).status, 400);
    const stopped = await (await control(waiting, 'stop')).json();
    assert.equal((await control(waiting, 'answer', old)).status, 409);
    const reissued = await (await control(stopped, 'resume')).json();
    assert.notEqual(reissued.questions[0].id, old.questionId);
    assert.equal((await control(reissued, 'answer', old)).status, 409);
    const valid = { questionId: reissued.questions[0].id, answer: 'blue' };
    const results = await Promise.all([control(reissued, 'answer', valid), control(reissued, 'answer', valid)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    const saved = await state(first);
    assert.equal(saved.status, 'waiting');
    assert.equal((await control(saved, 'answer', valid)).status, 409);
    const paused = await (await control(saved, 'stop')).json();
    assert.equal(paused.status, 'stopped');
    assert.equal((await control(paused, 'resume')).status, 200);
    await create('following', first.sessionId, peer);
    assert.equal(calls.length, 3);
    calls[2].reject(Error('private'));
    await count(4);
    assert.equal(calls[3].text, 'question');
    assert.equal(calls[3].author, '101');
    assert.deepEqual(calls[3].answers, saved.questions);
    calls[3].resolve('confirmed');
    await count(5);
    assert.equal(calls[4].text, 'youngest');
    calls[1].resolve('done');
    await count(6);
    assert.equal(calls[5].text, 'following');
    assert.equal(calls[5].author, '102');
    assert.deepEqual(calls[5].history, [{ text: 'question', reply: 'confirmed', questions: saved.questions }]);
    calls[4].resolve('done');
    calls[5].resolve('done');
    await t.waitFor(async () => assert.equal((await read()).filter(row => row.status === 'running').length, 0));
  });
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
  let started = 0, canceled = 0, late;
  const stop = await launch(fake(async (_, emit, invoke) => {
    late ??= invoke;
    started++;
    return hold.promise;
  }, [], () => canceled++), { C2_TOOLS: 'fixture' });
  t.after(async () => { hold.resolve('late'); await stop(); });
  const { sessionId } = await (await post({ requestId: 'lost', text: 'lose' })).json();
  const capacity = Number(process.env.C2_CAPACITY);
  for (let i = 1; i < capacity; i++)
    assert.equal((await post({ requestId: `lost-${i}`, text: 'also running' })).status, 202);
  const queued = await (await post({ requestId: 'lost-three', text: 'queued' })).json();
  await t.waitFor(() => assert.equal(started, capacity));
  const note = ['once', 'note.append', { text: 'before loss' }];
  assert.equal((await late(...note)).items[0].text, 'before loss');
  const killed = await db.query(`SELECT pg_terminate_backend(pid) FROM pg_locks
    WHERE locktype='advisory' AND objid=4201 AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`);
  assert.equal(killed.rowCount, 1);
  await t.waitFor(() => assert.rejects(fetch(api)));
  await t.waitFor(() => assert.equal(canceled, capacity));
  assert.equal((await db.query("SELECT status FROM runs WHERE request_id='lost-three'")).rows[0].status, 'queued');
  const restart = await launch(fake(() => 'fresh startup'));
  t.after(restart);
  await assert.rejects(late(...note));
  await assert.rejects(late('read', 'memory.search', {}));
  await assert.rejects(late('write', 'memory.create', { text: 'late' }));
  hold.resolve('late');
  await stop();
  const [run] = await read('/' + sessionId);
  assert.equal(run.status, 'blocked');
  assert.equal(run.reply, null);
  await t.waitFor(async () => assert.equal((await read('/' + queued.sessionId))[0].reply, 'fresh startup'));
  assert.equal(started, capacity);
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
  await t.waitFor(() => assert.equal(calls.length, 2));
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
