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
  async function launch() {
    db = await connect();
    child = fork('test/fixture.js', [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    exited = once(child, 'exit');
    await send({ mode, token, key, cert });
  }
  async function stop() {
    if (child?.connected) child.disconnect();
    await exited;
    await db?.end();
  }
  async function command(line) {
    stage = 'control';
    if (line === 'release') {
      await send(line);
      return 'released';
    }
    if (line === 'restart') {
      stage = 'restart';
      await stop();
      docker('restart', id);
      await launch();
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
    const result = await db.query('SELECT 1 FROM runs WHERE text=$1', [`<i>first</i> ${line.slice(7)}`]);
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
  const submit = async body => {
    const response = await fetch(api, { method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(body) });
    assert.equal(response.status, 202);
    return response.json();
  };
  const nonce = randomUUID();
  const first = { requestId: nonce, text: `<i>first</i> ${nonce}` };
  const { sessionId } = await submit(first);
  const history = async () => (await fetch(`${api}/${sessionId}`)).json();
  async function until(index, status) {
    for (let i = 0; i < 100; i++) {
      if ((await history())[index]?.status === status) return;
      await wait(50);
    }
    throw Error('Timed out');
  }
  assert.equal(await command(`verify ${nonce}`), 'verified');
  assert.equal(await command('release'), 'released');
  assert.equal(await command('finished'), 'finished');
  for (const text of ['pause', 'queued1', 'queued2']) {
    await submit({ sessionId, text, requestId: randomUUID() });
  }
  await until(1, 'running');
  assert.equal(await command('restart'), 'restarted');
  await until(3, 'finished');
  const saved = await history();
  assert.deepEqual(saved.map(row => row.status), ['finished', 'interrupted', 'finished', 'finished']);
  assert.equal(saved[3].reply, 'queued2: 2 after queued1: 1 after <b>saved</b>');
  await command('restart');
  assert.equal((await submit(first)).sessionId, sessionId);
  assert.deepEqual(await history(), saved);
  console.log('nonce, release, completion, two app/database restarts and ordered recovery: pass');
}

try {
  assert.equal(process.platform, 'linux');
  assert.ok(['test', 'edge', 'live'].includes(mode));
  assert.match(docker('info', '--format', '{{json .SecurityOptions}}'), /name=rootless/);
  Object.assign(process.env, {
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
  } catch {
    console.error('Disposable database cleanup failed');
    process.exitCode = 1;
  }
}
