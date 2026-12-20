import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { start } from '../src/web/index.js';
import { fake } from './fake.js';

const origin = 'http://127.0.0.1:4201';
const api = origin + '/runs';
const post = (body, from = origin) => fetch(api, {
  method: 'POST', headers: { origin: from, 'content-type': 'application/json' },
  body: JSON.stringify(body)
});
const read = async (suffix = '') => (await fetch(api + suffix)).json();

test('Web rejects unsafe requests, commits once, serializes sessions and preserves context', async t => {
  const root = mkdtempSync(join(tmpdir(), 'c2-http-'));
  const path = join(root, 'data.db');
  const calls = [];
  const hold = Promise.withResolvers();
  const started = Promise.withResolvers();
  const stop = await start(path, fake(async input => {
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
    rmSync(root, { recursive: true, maxRetries: 5 });
  });
  await assert.rejects(start(path), { code: 'EADDRINUSE' });
  const status = await new Promise((resolve, reject) => {
    get(api, { headers: { host: 'foreign.example' } }, res => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  assert.equal(status, 403);
  const first = { requestId: 'one', text: '<img>' };
  assert.equal((await post(first, 'https://foreign.example')).status, 403);
  for (const invalid of [null, {}, { ...first, text: ' ' }, { ...first, text: 'bad\0text' }, { ...first, requestId: 5 }]) {
    assert.equal((await post(invalid)).status, 400);
  }
  assert.equal((await post({ ...first, sessionId: 'unknown' })).status, 404);
  assert.equal((await fetch(api + '/unknown')).status, 404);
  const db = new DatabaseSync(path);
  try {
    db.exec(`CREATE TRIGGER full AFTER INSERT ON runs BEGIN SELECT RAISE(ABORT,'private'); END`);
    const rejected = await post(first);
    assert.equal(rejected.status, 503);
    assert.doesNotMatch(await rejected.text(), /private/);
    assert.deepEqual(await read(), []);
    db.exec('DROP TRIGGER full');
  } finally { db.close(); }
  const accepted = await post(first);
  assert.equal(accepted.status, 202);
  const { sessionId } = await accepted.json();
  await started.promise;
  assert.equal((await (await post(first)).json()).sessionId, sessionId);
  assert.equal((await post({ ...first, text: 'different' })).status, 409);
  for (const body of [
    { requestId: 'two', text: 'other' },
    { requestId: 'three', sessionId, text: 'bad' },
    { requestId: 'four', sessionId, text: 'next' }
  ]) assert.equal((await post(body)).status, 202);
  assert.equal(calls.length, 1);
  assert.equal((await read('/' + sessionId))[0].status, 'running');
  hold.resolve();
  await t.waitFor(async () => (await read('/' + sessionId)).at(-1).status === 'finished');
  assert.deepEqual(calls.map(c => c.text), ['<img>', 'other', 'bad', 'next']);
  assert.deepEqual(calls[1].history, []);
  assert.deepEqual(calls[3].history, [{ text: '<img>', reply: 'answer' }]);
  const turns = await read('/' + sessionId);
  assert.deepEqual(turns.map(r => r.status), ['finished', 'failed', 'finished']);
  assert.doesNotMatch(JSON.stringify(turns), /private/);
  assert.equal((await read()).length, 2);
});
