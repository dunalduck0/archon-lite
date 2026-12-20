import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, rmSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import pg from 'pg';

const name = `c2-${randomUUID()}`;
const mode = process.argv[2];
const docker = (...args) => execFileSync('docker', args, {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000
}).trim();
let stage = 'rootless Docker', id, volume;

function checkPorts() {
  const listeners = execFileSync('ss', ['-Hlt', 'sport = :4201 or sport = :4202'], { encoding: 'utf8' });
  assert.ok(!listeners.trim());
}

async function connect() {
  for (let i = 0; i < 100; i++) {
    const db = new pg.Client({ connectionTimeoutMillis: 1000 });
    db.on('error', () => {});
    try {
      await db.connect();
      return db;
    } catch { await db.end(); }
    await wait(150);
  }
  throw Error('Database not ready');
}

async function probe() {
  stage = 'persistent marker';
  const first = await connect();
  try { await first.query('CREATE TABLE marker AS SELECT 42 AS n'); }
  finally { await first.end(); }
  docker('restart', id);
  const a = await connect();
  try {
    assert.equal((await a.query('SELECT n FROM marker')).rows[0].n, 42);
    stage = 'ownership';
    const lock = async db => (await db.query('SELECT pg_try_advisory_lock(4201) AS held')).rows[0].held;
    assert.equal(await lock(a), true);
    const b = await connect();
    try {
      assert.equal(await lock(b), false);
      await a.end();
      assert.equal(await lock(b), true);
    } finally { await b.end(); }
  } finally { await a.end(); }
  console.log('memory, restart, lock contention and release: pass');
}

function certificate(key, cert) {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=192.168.1.55', '-addext', 'subjectAltName=IP:192.168.1.55',
    '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const publicKey = new X509Certificate(readFileSync(cert)).publicKey;
  return createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
}

async function controller(run) {
  const key = `${name}.key`, cert = `${name}.crt`;
  const token = randomBytes(32).toString('hex');
  let child, exited, db;
  async function send(message) {
    const response = once(child, 'message');
    child.send(message);
    const [value] = await Promise.race([response, exited]);
    assert.equal(value, message === 'release' ? 'released' : 'ready');
  }
  async function launch(restarted = false) {
    db = await connect();
    child = fork('test/fixture.js', [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    exited = once(child, 'exit');
    await send({ mode, token, key, cert, restarted });
  }
  async function stop() {
    if (child?.connected) child.disconnect();
    await exited;
    await db?.end();
  }
  async function command(line) {
    stage = 'control';
    if (line === 'decisions') {
      await send(line);
      return 'ready';
    }
    if (line === 'sourced') {
      const { rows } = await db.query(`SELECT n.author, s.holder, m.text, b.author AS reader
        FROM notes n JOIN runs a USING(request_id) JOIN sessions s ON s.session_id=a.session_id
        JOIN memory m ON m.request_id=a.request_id AND m.author=n.author AND m.text=n.text
        JOIN runs b ON b.session_id<>a.session_id AND b.reply=m.text || ' by 101 from ' || a.session_id
        WHERE a.author=n.author AND a.text='Save decision' AND b.text='Recall decision'`);
      assert.deepEqual(rows, [{ author: '101', holder: '102', text: '<b>Blue</b> token=[redacted]', reader: '102' }]);
      return 'verified';
    }
    if (line === 'receipt') {
      const { rows } = await db.query(`SELECT n.id, n.author FROM notes n JOIN receipts r USING(request_id)
        WHERE n.author='107' AND r.result->'items'->0->>'id'=n.id AND r.author=n.author`);
      assert.equal(rows.length, 1);
      return rows[0].id;
    }
    if (['blocked', 'stopped', 'waiting', 'answered'].includes(line)) {
      const { rows: [run] } = await db.query(`SELECT status, version, questions, author, holder, reply
        FROM runs JOIN sessions USING(session_id) WHERE text='pause'`);
      assert.equal(run.author, '101');
      assert.equal(run.holder, '102');
      assert.equal(run.status, line === 'answered' ? 'finished' : line);
      assert.equal(run.version, { blocked: 2, stopped: 3, waiting: 6, answered: 9 }[line]);
      if (line === 'waiting' || line === 'answered') {
        assert.equal(run.questions.length, 1);
        assert.equal(run.questions[0].question, 'Which detail?');
        assert.equal(run.questions[0].answer, line === 'answered' ? '<u>blue</u>' : undefined);
      }
      if (line === 'answered') assert.equal(run.reply, '101: <u>blue</u>');
      return 'verified';
    }
    if (line === 'authors') {
      const { rows } = await db.query('SELECT text, author FROM runs ORDER BY seq');
      assert.deepEqual(rows.slice(1).map(row => [row.text, row.author]),
        [['Zulu', '102'], ['Alpha', '101'], ['Mike', '101'], ['pause', '101'], ['queued turn', '102']]);
      return 'verified';
    }
    if (line === 'release') {
      await send(line);
      return 'released';
    }
    if (line === 'restart') {
      stage = 'restart';
      await stop();
      docker('restart', id);
      await launch(true);
      return 'restarted';
    }
    if (line === 'finished') {
      stage = 'first completion';
      for (let i = 0; i < 1000; i++) {
        const { rows } = await db.query('SELECT status FROM runs ORDER BY seq LIMIT 1');
        if (rows[0]?.status === 'finished') return 'finished';
        assert.ok(!['failed', 'interrupted'].includes(rows[0]?.status));
        await wait(100);
      }
      throw Error('Timed out');
    }
    stage = 'nonce verification';
    assert.match(line, /^verify [a-f0-9-]{36}$/);
    const result = await db.query("SELECT 1 FROM runs WHERE text=$1 AND author='101'", [`<i>first</i> ${line.slice(7)}`]);
    assert.equal(result.rowCount, 1);
    return 'verified';
  }
  try {
    stage = 'certificate';
    const pin = mode === 'test' ? undefined : certificate(key, cert);
    stage = 'Sessions startup';
    await launch();
    if (run) return await run(command);
    console.log(`ready ${token} ${pin}`);
    for await (const line of createInterface({ input: process.stdin })) console.log(await command(line));
  } finally {
    try { await stop(); }
    finally {
      rmSync(key, { force: true });
      rmSync(cert, { force: true });
    }
  }
}

async function recovery(command) {
  const origin = 'http://127.0.0.1:4201';
  const api = origin + '/runs';
  async function login(account) {
    const response = await fetch(origin + '/login', { method: 'POST',
      headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ account }) });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  }
  assert.equal((await fetch(api)).status, 401);
  let cookie = await login('member-1');
  const submit = async body => {
    const response = await fetch(api, { method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body) });
    assert.equal(response.status, 202);
    return response.json();
  };
  const nonce = randomUUID();
  const first = { requestId: nonce, text: `<i>first</i> ${nonce}` };
  const { sessionId } = await submit(first);
  const metadata = async () => (await (await fetch(api, { headers: { cookie } })).json())[0];
  const initial = await metadata();
  assert.equal(initial.creator, '101');
  assert.equal(initial.holder, '101');
  const history = async (id = sessionId) => (await fetch(`${api}/${id}`, { headers: { cookie } })).json();
  async function until(index, status, id) {
    for (let i = 0; i < 100; i++) {
      const row = (await history(id))[index];
      if (row?.status === status) return row;
      await wait(50);
    }
    throw Error('Timed out');
  }
  assert.equal(await command(`verify ${nonce}`), 'verified');
  assert.equal(await command('release'), 'released');
  assert.equal(await command('finished'), 'finished');
  for (const text of ['pause', 'queued1']) {
    await submit({ sessionId, text, requestId: randomUUID() });
  }
  await until(1, 'running');
  cookie = await login('member-2');
  assert.equal((await fetch(origin + '/claim', { method: 'POST',
    headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ sessionId }) })).status, 200);
  await submit({ sessionId, text: 'queued2', requestId: randomUUID() });
  async function control({ requestId, version }, action, extra = {}) {
    const res = await fetch(origin + '/control', { method: 'POST',
      headers: { origin, cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ requestId, version, action, ...extra }) });
    assert.equal(res.status, 200);
    return res.json();
  }
  stage = 'two durable questions';
  const ask = async number => {
    cookie = await login(`member-${number}`);
    const run = await submit({ text: 'ordinary task', requestId: randomUUID() });
    return until(0, 'waiting', run.sessionId);
  };
  const pending = await ask(6);
  cookie = await login('member-7');
  const action = await submit({ requestId: randomUUID(), text: 'durable' });
  for (let i = 0; i < 100 && !(await history(action.sessionId))[0].notes?.length; i++) await wait(50);
  const effect = await command('receipt');
  await control(await until(0, 'running', action.sessionId), 'stop');
  await control(await until(0, 'stopped', action.sessionId), 'resume');
  await until(0, 'running', action.sessionId);
  // Leave both slots available for the original recovery scenario.
  await control(await until(0, 'running', action.sessionId), 'stop');
  const ready = await ask(4);
  cookie = await login('member-1');
  const other = await submit({ text: 'pause', requestId: randomUUID() });
  await until(0, 'running', other.sessionId);
  await fetch(origin + '/claim', { method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: ready.sessionId }) });
  await submit({ text: 'follower', sessionId: ready.sessionId, requestId: randomUUID() });
  cookie = await login('member-4');
  const answered = await control(ready, 'answer', { questionId: ready.questions[0].id, answer: 'blue' });
  assert.equal(answered.status, 'waiting');
  assert.equal(await command('restart'), 'restarted');
  cookie = await login('member-1');
  const blocked = await until(1, 'blocked');
  assert.equal((await history())[2].status, 'queued');
  assert.equal((await until(1, 'finished', ready.sessionId)).reply, '101 follower: 1 after 104: blue');
  const continued = (await history(ready.sessionId))[0];
  assert.equal(continued.version, answered.version + 2);
  assert.deepEqual(continued.questions, answered.questions);
  assert.deepEqual((await history(pending.sessionId))[0], pending);
  cookie = await login('member-7');
  await control(await until(0, 'stopped', action.sessionId), 'resume');
  assert.equal((await until(0, 'finished', action.sessionId)).reply, `Recovered ${effect}`);
  assert.equal(await command('receipt'), effect);
  cookie = await login('member-1');
  await control(blocked, 'stop');
  await until(3, 'finished');
  const saved = await history();
  assert.deepEqual(saved.map(row => row.status), ['finished', 'stopped', 'finished', 'finished']);
  assert.deepEqual(saved.map(row => row.author), ['101', '101', '101', '102']);
  assert.equal(saved[3].reply, '102 queued2: 2 after 101 queued1: 1 after <b>saved</b>');
  await command('restart');
  cookie = await login('member-1');
  assert.equal((await submit(first)).sessionId, sessionId);
  assert.deepEqual(await history(), saved);
  assert.deepEqual((await history(pending.sessionId))[0], pending);
  assert.deepEqual((await history(ready.sessionId))[0], continued);
  assert.equal((await history(other.sessionId))[0].version, 2);
  const restored = (await (await fetch(api, { headers: { cookie } })).json()).find(r => r.sessionId === sessionId);
  assert.equal(restored.creator, initial.creator);
  assert.equal(restored.created, initial.created);
  assert.equal(restored.holder, '102');
  assert.deepEqual(restored.participants, ['101', '102']);
  cookie = await login('member-2');
  await submit({ sessionId, text: 'fresh', requestId: randomUUID() });
  await until(4, 'finished');
  assert.equal((await history())[4].reply, `102 fresh: 3 after ${saved[3].reply}`);
  console.log('nonce, release, completion, two app/database restarts and ordered recovery: pass');
}

try {
  assert.equal(process.platform, 'linux');
  assert.ok(['test', 'edge', 'live'].includes(mode));
  assert.match(docker('info', '--format', '{{json .SecurityOptions}}'), /name=rootless/);
  stage = 'free ports';
  checkPorts();
  Object.assign(process.env, {
    C2_IDS: '101,102,103,104,105,106,107,108,109,110', C2_OAUTH: 'standin', C2_SDK: 'standin',
    C2_FINGERPRINT_KEY: randomBytes(32).toString('hex'),
    PGHOST: '127.0.0.1', PGPORT: '4202', PGDATABASE: name, PGUSER: name,
    PGPASSWORD: randomUUID(), PGSSLMODE: 'disable'
  });
  process.env.POSTGRES_PASSWORD = process.env.PGPASSWORD;
  stage = 'container';
  volume = docker('volume', 'create', `${name}-data`);
  id = docker('create', '--name', name, '--memory=512m', '--memory-swap=512m',
    '-v', `${volume}:/var/lib/postgresql/data`,
    '-p', '127.0.0.1:4202:5432', '-e', `POSTGRES_USER=${name}`, '-e', `POSTGRES_DB=${name}`,
    '-e', 'POSTGRES_PASSWORD', 'postgres:17-alpine');
  docker('start', id);
  stage = 'memory enforcement';
  assert.equal(docker('exec', id, 'cat', '/sys/fs/cgroup/memory.max'), '536870912');
  if (mode === 'test') {
    await probe();
    await controller(recovery);
    stage = 'integration';
    process.env.C2_DISPOSABLE = name;
    await (await connect()).end();
    execFileSync(process.execPath, ['--test', '--test-concurrency=1', 'test/platform.test.js',
      'test/store.test.js', 'test/web.test.js'], { stdio: 'inherit' });
  } else await controller();
} catch {
  console.error(`${stage}: failed`);
  process.exitCode = 1;
} finally {
  try {
    if (id) docker('rm', '-fv', id);
    if (volume) docker('volume', 'rm', volume);
    if (id) {
      checkPorts();
      console.error('Disposable database removed and ports released: pass');
    }
  } catch {
    console.error('Disposable database cleanup failed');
    process.exitCode = 1;
  }
}
