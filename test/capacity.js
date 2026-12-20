import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import pg from 'pg';
import { sessions, operator } from '../src/sessions/index.js';
import { operatorGrants } from '../src/identity/index.js';
import { manage } from './manage.js';

process.umask(0o077);
let app, db, stage = 'setup', clients = 0;
async function start(env, pause) {
  const config = operator(env);
  for (const [author, factory] of config.clients) {
    config.clients.set(author, options => {
      const client = factory(options);
      clients++;
      if (pause && author === '102') {
        const create = client.createSession.bind(client);
        client.createSession = async options => {
          const session = await create(options);
          const send = session.sendAndWait.bind(session);
          session.sendAndWait = async request => {
            pause.started = true;
            await pause.promise;
            return send(request);
          };
          return session;
        };
      }
      const stop = client.stop.bind(client);
      client.stop = async () => { await stop(); clients--; };
      return client;
    });
  }
  app = await sessions(config);
  return config;
}
async function until(check) {
  for (let n = 0; n < 600; n++) {
    const result = await check();
    if (result) return result;
    await wait(50);
  }
  throw Error('Timeout');
}
const row = async id => (await db.query('SELECT * FROM runs WHERE request_id=$1',[id])).rows[0];
const state = (id, status) => until(async () => {
  const run = await row(id);
  return run.status === status && run;
});
const available = () => Math.floor(Number(/^MemAvailable:\s+(\d+)/m.exec(readFileSync('/proc/meminfo','utf8'))[1])/1024);
function cpu() {
  const ticks = readFileSync('/proc/stat','utf8').split('\n')[0].split(/\s+/).slice(1,9).map(Number);
  return { total: ticks.reduce((a,b) => a+b), idle: ticks[3] };
}
async function batch(slots) {
  stage = `restored load ${slots}`;
  await start({ ...process.env, C2_CAPACITY: String(slots) });
  const before = cpu(), initial = available(), startTime = performance.now();
  let minimum = initial, peak = 0, overflow = false, failures = 0, interruptions = 0;
  const accepted = new Map(), delays = [];
  const prefix = `load-${slots}-`;
  for (let i = 0; i < 8; i++) {
    const author = i % 2 ? '101' : '102';
    const requestId = prefix+i;
    accepted.set(requestId, performance.now());
    const { sessionId } = await app.submit(author, { requestId, text: 'verify', repositoryId: 'sample' });
    await app.submit(author, { requestId: `after-${requestId}`, sessionId, text: 'follow' });
  }
  await until(async () => {
    const { rows } = await db.query(`SELECT request_id AS id,status,error,target FROM runs
      WHERE request_id LIKE $1 OR request_id LIKE $2`, [prefix+'%', 'after-'+prefix+'%']);
    assert.equal(rows.length, 16);
    failures = rows.filter(r => r.status === 'failed' || r.status === 'blocked').length;
    interruptions = rows.filter(r => ['interrupted','stopped'].includes(r.status)).length;
    if (failures || interruptions) {
      console.error({ slots, failures, interruptions });
      throw Error('Incomplete batch');
    }
    const active = rows.filter(r => r.status === 'running').length;
    peak = Math.max(active,peak);
    minimum = Math.min(minimum, available());
    const heads = rows.filter(r => r.id.startsWith(prefix));
    if (active === slots && heads.some(r => r.status === 'queued')) overflow = true;
    for (const r of heads) {
      if (r.status !== 'queued' && accepted.has(r.id)) {
        delays.push(performance.now()-accepted.get(r.id));
        accepted.delete(r.id);
      }
      if (r.status !== 'finished') assert.equal(rows.find(f => f.id === 'after-'+r.id).status, 'queued');
      else assert.equal(r.target.test, 'passed');
    }
    assert.ok(rows.every(r => !r.error));
    return rows.every(r => r.status === 'finished');
  });
  const after = cpu();
  const cpuPct = Math.round(100*(1-(after.idle-before.idle)/(after.total-before.total)));
  console.log({ slots, peak, overflow, cpuPct,
    availableMiB: initial, minimumMiB: minimum, verifiedPerSec: +(8000/(performance.now()-startTime)).toFixed(2),
    maxQueueMs: Math.round(Math.max(...delays)), failures, interruptions });
  assert.equal(peak,slots);
  assert.ok(overflow);
  if (slots === Number(process.env.C2_CAPACITY)) assert.ok(cpuPct < 80 && minimum > 4096);
  assert.equal(clients,0);
  for (const id of ['question','ci','review']) assert.equal((await row(id)).status,'waiting');
  assert.equal((await row('follower')).status,'queued');
  await app.close();
}
try {
  manage('prepare-test');
  Object.assign(process.env, JSON.parse(readFileSync('c2-env')));
  db = new pg.Client();
  await db.connect();
  const interrupted = Promise.withResolvers();
  await start(process.env, interrupted);
  stage = 'seed waits';
  const { sessionId } = await app.submit('101',{ requestId:'question',text:'/ask Choose?' });
  await state('question','waiting');
  await app.claim('102',{ sessionId });
  await app.submit('102',{ requestId:'follower',sessionId,text:'queued' });
  for (const requestId of ['ci','review']) {
    await app.submit('101',{ requestId,text:'deliver',repositoryId:'sample',delivery:true });
    await state(requestId,'waiting');
  }
  const approval = { head:(await row('review')).target.digest,open:true,draft:false,rules:true,
    threads:[],ci:'passed',review:'pending' };
  await app.observe('review',approval);
  await until(async () => (await row('review')).target.delivery.pr.evidence.ci === 'passed');
  await state('review','waiting');
  assert.equal(clients,0);
  stage = 'interrupt active client';
  await app.submit('102',{ requestId:'interrupt',text:'unconfirmed' });
  await until(() => interrupted.started);
  assert.equal((await row('interrupt')).status,'running');
  await app.close();
  await db.end();
  stage = 'cold restore';
  manage('backup');
  manage('restore');
  db = new pg.Client();
  await db.connect();
  await start(process.env);
  const unknown = await state('interrupt','blocked');
  assert.match(unknown.error,/interrupted; result unknown.*Stop.*Resume/);
  interrupted.resolve();
  await until(() => clients === 0);
  await app.close();
  assert.equal((await row('interrupt')).reply,null);
  console.log('One injected interruption after acceptance: result unknown; Stop then Resume. Late client returned without writing.');
  for (const slots of [2,3,4]) await batch(slots);
  assert.equal((await row('interrupt')).status,'blocked');
  stage = 'recovered Stop, queue and review';
  const pause = Promise.withResolvers();
  const config = await start(process.env, pause);
  assert.equal(config.capacity, 4);
  const stop = async requestId => app.control('101',{ requestId,action:'stop',version:(await row(requestId)).version });
  await stop('question');
  await until(() => pause.started);
  assert.equal((await row('follower')).status,'running');
  const grant = operatorGrants(config.identity);
  grant('copilot','101',false);
  await app.submit('101',{ requestId:'denied',text:'no fallback' });
  assert.match((await state('denied','blocked')).error,/Copilot denied/);
  assert.equal(clients,1);
  pause.resolve();
  assert.match((await state('follower','finished')).reply,/102: queued/);
  grant('copilot','101',true);
  await app.observe('review',{ ...approval,review:'approved' });
  assert.equal((await state('review','finished')).target.delivery.confirmedMerge,approval.head);
  await stop('ci');
  await app.observe('ci',{ ...approval,head:(await row('ci')).target.digest,review:'approved' });
  await wait(500);
  assert.equal((await row('ci')).status,'stopped');
  assert.equal((await row('question')).status,'stopped');
  console.log('Recovered question Stop released Bob; Alice denied while Bob finished. Approval merged tested head; late CI left Stop intact.');
  stage = 'isolation startup refused';
  const host = process.env.DOCKER_HOST;
  try {
    process.env.DOCKER_HOST = `unix://${process.cwd()}/absent.sock`;
    await app.submit('101',{ requestId:'no-runtime',text:'verify',repositoryId:'sample' });
    const blocked = await state('no-runtime','blocked');
    assert.match(blocked.error,/isolation unavailable.*Stop then Resume/);
    assert.equal(blocked.target.phase,'build');
    assert.equal(blocked.target.test,'not-run');
    assert.equal(blocked.reply,null);
  } finally {
    if (host === undefined) delete process.env.DOCKER_HOST;
    else process.env.DOCKER_HOST = host;
  }
  console.log('Isolation unavailable: build requested, no result or test. Restore runtime, Stop then Resume.');
} catch (error) {
  console.error(`Capacity proof failed: ${stage} at ${error.stack.split('\n').find(s => s.includes('file:///'))?.split('/').at(-1)}.`);
  process.exitCode = 1;
} finally {
  try { await Promise.all([app?.close(), db?.end()]); }
  finally { manage('teardown'); }
}
