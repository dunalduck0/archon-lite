import assert from 'node:assert/strict';
import { manage } from './manage.js';
import { readFileSync, renameSync, writeFileSync, lstatSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import pg from 'pg';
import { operator, sessions } from '../src/sessions/index.js';
import { openStore } from '../src/store/index.js';
import { isolation } from '../src/identity/index.js';

process.umask(0o077);
let app, db, stage = 'setup';
try {
  manage('prepare-test');
  Object.assign(process.env, JSON.parse(readFileSync('c2-env')));
  db = new pg.Client();
  await db.connect();
  const run = async () => (await db.query("SELECT * FROM runs WHERE request_id='rollback'")).rows[0];
  const until = async status => {
    for (let n = 0; n < 150; n++) {
      const row = await run();
      if (row.status === status) return row;
      await wait(100);
    }
    throw Error();
  };
  const config = operator(process.env);
  const ready = Promise.withResolvers();
  const release = Promise.withResolvers();
  config.effectHook = async (phase, step) => {
    if (phase === 'prepared' && step.operation === 'push') {
      ready.resolve();
      await release.promise;
    }
  };
  stage = 'prepare tested push';
  app = await sessions(config);
  const request = { requestId: 'rollback', text: 'deliver', repositoryId: 'sample', delivery: true };
  await app.submit('101', request);
  await Promise.race([ready.promise, wait(20000, null, { ref: false }).then(() => { throw Error(); })]);
  const checkpoint = await run();
  await app.close();
  release.resolve();
  stage = 'protected checkpoint';
  await db.query('SELECT pg_advisory_lock(4201)');
  assert.throws(() => manage('backup'));
  await db.query('SELECT pg_advisory_unlock(4201)');
  manage('backup');
  const dir = `checkpoint-${readFileSync('c2-seal','utf8')}`;
  for (const file of ['c2-env','c2-key',`c2-${checkpoint.target.workspace}/${checkpoint.target.revision}/value.txt`]) {
    renameSync(`${dir}/${file}`, 'absent');
    assert.throws(() => manage('restore'));
    renameSync('absent', `${dir}/${file}`);
  }
  const image = readFileSync(`${dir}/local.dump`);
  writeFileSync(`${dir}/local.dump`,'corrupted');
  assert.throws(() => manage('restore'));
  writeFileSync(`${dir}/local.dump`,image);
  console.log('Ownership conflict, missing keys/revision and corrupt image refused');
  app = await sessions(operator(process.env));
  const interrupted = await until('blocked');
  await app.control('101', { requestId: 'rollback', action: 'stop', version: interrupted.version });
  await app.control('101', { requestId: 'rollback', action: 'resume', version: interrupted.version + 1 });
  stage = 'advance current service';
  const { target } = await until('waiting');
  await assert.rejects(app.observe('rollback', { head: '0'.repeat(64), open: true, draft: false, rules: true,
    threads: [], ci: 'passed', review: 'approved' }), /Conflict/);
  await app.observe('rollback', { head: target.digest, open: true, draft: false, rules: true,
    threads: [], ci: 'passed', review: 'approved' });
  await until('finished');
  await app.close();
  stage = 'fresh storage rollback';
  await db.end();
  const workspace = `c2-${target.workspace}`;
  const oldRoot = lstatSync(workspace).ino;
  renameSync('c2-env','absent');
  manage('restore');
  assert.notEqual(lstatSync(workspace).ino, oldRoot);
  assert.ok(JSON.parse(readFileSync('c2-env')).C2_FINGERPRINT_KEY === process.env.C2_FINGERPRINT_KEY);
  db = new pg.Client();
  await db.connect();
  assert.equal((await db.query('SELECT count(*)::int AS n FROM intents')).rows[0].n, 1);
  stage = 'independent service, not a second PostgreSQL dump';
  assert.equal((await db.query("SELECT to_regclass('effects') AS mirror")).rows[0].mirror, null);
  stage = 'stale callback after cutover';
  assert.ok((await run()).version > checkpoint.version);
  stage = 'service unavailable, ambiguous or unauthorized';
  const service = readFileSync('c2-service');
  renameSync('c2-service','unavailable');
  await assert.rejects(sessions(operator(process.env)), /ENOENT|Service unavailable/);
  const { data } = JSON.parse(service);
  const altered = structuredClone(data);
  altered.states[0].state.evidence.head = '0'.repeat(64);
  const forged = config.policy.fingerprint(['simulator',altered]);
  writeFileSync('c2-service',JSON.stringify({data:altered,seal:forged}));
  stage = 'mismatched green service head';
  await assert.rejects(async () => { app = await sessions(operator(process.env)); }, /Conflicting service/);
  stage = 'ambiguous service';
  data.effects.push(data.effects.at(-1));
  const seal = config.policy.fingerprint(['simulator',data]);
  writeFileSync('c2-service',JSON.stringify({data,seal}));
  await assert.rejects(sessions(operator(process.env)), /Ambiguous effect|Conflicting service evidence/);
  renameSync('unavailable','c2-service');
  const denied = operator(process.env);
  denied.identity.repository.get('101').get('sample').delete('reconcile');
  await assert.rejects(sessions(denied), /Repository denied/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM intents WHERE outcome IS NOT NULL')).rows[0].n,0);
  console.log('Unavailable, ambiguous and denied service reconciliation refused without dispatch');
  stage = 'read post-checkpoint open and merge before Resume';
  app = await sessions(operator(process.env));
  const restored = await run();
  assert.equal((await app.submit('101',request)).sessionId, checkpoint.session_id);
  await assert.rejects(app.submit('101',{...request,text:'other'}), /Conflict/);
  assert.equal(restored.status, 'blocked');
  assert.equal(restored.target.delivery.confirmedMerge, target.digest);
  assert.equal(restored.target.delivery.pr.number, target.delivery.pr.number);
  assert.equal(restored.target.revision, checkpoint.target.revision);
  await assert.rejects(app.control('101',{requestId:'rollback',version:checkpoint.version,action:'stop'}), /Conflict/);
  await app.control('101',{requestId:'rollback',version:restored.version,action:'stop'});
  await app.control('101',{requestId:'rollback',version:restored.version+1,action:'resume'});
  await until('finished');
  assert.ok(readFileSync('c2-service').equals(service));
  assert.deepEqual((await db.query(`SELECT body->>'operation' AS op FROM effects ORDER BY position`)).rows.map(r => r.op),
    ['push','open','merge']);
  console.log('Rollback reconciled before Resume; stale head and control rejected; push/open/merge exactly once');
  await app.close();
  const worker = await openStore(undefined, { ...isolation(config), recovery: config.recovery });
  try {
    assert.equal(await worker.finish({requestId:'rollback',author:'101',version:checkpoint.version},
      {error:'late callback'}), false);
  } finally { await worker.close(); }
  stage = 'second protected backup and restore';
  await db.end();
  manage('backup');
  manage('restore');
  db = new pg.Client();
  await db.connect();
  app = await sessions(operator(process.env));
  assert.equal((await run()).status,'finished');
  await app.close();
  console.log('Retry identity and repeatable checkpoint/restore passed');
  stage = 'attribution mismatch';
  await db.query(`UPDATE sdk_sources SET author='102' WHERE request_id='rollback'`);
  await assert.rejects(async () => { app = await sessions(operator(process.env)); }, /Isolation failed/);
  assert.equal((await db.query('SELECT suspended FROM workspace_access')).rows[0].suspended, true);
  await assert.rejects(sessions(operator(process.env)), /Isolation failed/);
  console.log('Attribution failure suspended admission and writes through restart');
} catch (error) {
  console.error(`Restore proof failed: ${stage}. Inspect isolated fixture at ${error.stack.split('\n').find(s => s.includes('file:///'))?.split('/').at(-1)}.`);
  process.exitCode = 1;
} finally {
  await app?.close();
  await db?.end();
  manage('teardown');
}
