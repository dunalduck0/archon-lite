import { randomUUID } from 'node:crypto';
import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  RecoveryModeBlockedError, type BrokerStorePort, type PrClockStorePort, type SessionStorePort,
} from '../../../src/shared/index.js';
import { openStorage, runMigrations } from '../../../src/storage/index.js';
import { actor, cluster, repo, sessionInput } from './fixture.js';

let db: Awaited<ReturnType<typeof cluster>>;
let store: Awaited<ReturnType<typeof openStorage>>;
const lost = vi.fn();
const now = () => new Date().toISOString();
beforeAll(async () => {
  db = await cluster();
  store = await openStorage(db.config, lost) satisfies
    SessionStorePort & BrokerStorePort & PrClockStorePort;
});
afterAll(async () => { await store?.close(); await db?.dispose(); });

it('rejects migration checksum and privilege drift', async () => {
  const admin = await db.connect();
  await runMigrations(db.config);
  const checksum = (await admin.query('SELECT checksum FROM schema_migrations')).rows[0].checksum;
  await admin.query(`UPDATE schema_migrations SET checksum=repeat('0',64)`);
  await expect(runMigrations(db.config)).rejects.toThrow(/checksum/i);
  await admin.query('UPDATE schema_migrations SET checksum=$1', [checksum]);
  await admin.query('GRANT SELECT ON user_credentials TO PUBLIC');
  await expect(runMigrations(db.config)).rejects.toThrow(/privilege/i);
  await admin.query('REVOKE SELECT ON user_credentials FROM PUBLIC');
  await admin.query('ALTER ROLE archon_search_mcp_ro SET work_mem TO DEFAULT');
  await expect(runMigrations(db.config)).rejects.toThrow(/privilege/i);
  await admin.query("ALTER ROLE archon_search_mcp_ro SET work_mem='4MB'");
});

it('charges budget once, fences dispatch against Stop and claims deliveries once', async () => {
  const { sessionId } = await store.createSession(sessionInput);
  const input = { sessionId, actorUserId: actor, deliveryKey: randomUUID(), maxCausalBudget: 1 };
  const admitted = await Promise.all([1, 2].map(() => store.admitAutonomousTurnWithBudget(input)));
  expect(admitted.filter(a => a.admitted)).toHaveLength(1);
  expect(admitted.some(a => a.duplicate)).toBe(true);
  expect((await store.admitAutonomousTurnWithBudget({ ...input, deliveryKey: randomUUID() })).admitted).toBe(false);
  expect(await store.readAutonomyBudget(sessionId)).toMatchObject({ consumed: 1, remaining: 0 });
  const generation = admitted.find(a => a.admitted)!.lease!.generation;
  const operation = { sessionId, generation, actorUserId: actor, opType: 'push', payload: {} };
  const ids = [randomUUID(), randomUUID()];
  for (const opId of ids) await store.recordBrokerOperation({ ...operation, opId, idempotencyKey: opId });
  await store.assertGenerationAndRecordDispatch(ids[0]!, sessionId, generation);
  expect(await store.serializeStopAgainstDispatch(sessionId, actor)).toMatchObject({
    revokedOpIds: [ids[1]], uncertainOpIds: [ids[0]],
  });
  await expect(store.assertGenerationAndRecordDispatch(ids[1]!, sessionId, generation)).rejects.toThrow();
  await store.enqueueDelivery({ ...input, payload: {}, kind: 'wake_timer', nextRetryAt: now() });
  const claims = (await Promise.all([1, 2].map(() => store.claimDueDeliveries(now(), 5)))).flat();
  expect(claims).toHaveLength(1);
  await store.markDeliveryResult(claims[0]!.deliveryId, { status: 'delivered' });
  const watch = await store.upsertPrWatch({ ...input, githubRepoId: repo, repoFullName: sessionInput.repoFullName,
    prNumber: 7, mode: 'notify_only', nextPollAt: now() });
  expect((await store.listDuePrWatches(now(), 5))[0]).toEqual(watch);
  await store.recordPrObservation({ sessionId, watchId: watch.watchId, readinessState: 'pending',
    headSha: 'a'.repeat(40), observedAt: now(), summary: 'waiting' });
  const timer = await store.scheduleWakeTimer({ ...input, runAt: now(), reason: 'retry' });
  expect((await store.claimDueWakeTimers(now(), 1))[0]?.timerId).toBe(timer.timerId);
  expect(await store.claimDueWakeTimers(now(), 1)).toEqual([]);
  await store.putHttpCacheEntry({ cacheKey: 'user:v1:page1', etag: 'tag', payloadJson: { count: 1 } });
  expect(await store.getHttpCacheEntry('user:v1:page1')).toMatchObject({ payloadJson: { count: 1 } });
});

it('recovery_mode: dedicated lock loss halts dispatch, same-host crash reclaims; marker or host mismatch blocks', async () => {
  const admin = await db.connect();
  const prior = await store.getRecoveryModeState();
  await expect(openStorage(db.config, lost)).rejects.toThrow(/lease/i);
  await admin.query("SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype='advisory' AND granted AND objid=74004");
  await vi.waitFor(() => expect(lost).toHaveBeenCalledOnce());
  await expect(store.createSession(sessionInput)).rejects.toThrow();
  await store.close();
  store = await openStorage(db.config, lost);
  expect(await store.getRecoveryModeState()).toMatchObject({ recoveryMode: false, instanceEpoch: prior.instanceEpoch + 1 });
  await store.close();
  const marker = join(db.config.stateDirectory, 'restore-in-progress');
  writeFileSync(marker, 'interrupted');
  store = await openStorage(db.config, lost);
  expect((await store.getRecoveryModeState()).recoveryMode).toBe(true);
  await expect(store.exitRecoveryMode(actor, 'reviewed')).rejects.toBeInstanceOf(RecoveryModeBlockedError);
  await store.close();
  const admin2 = await db.connect();
  await admin2.query('UPDATE system_state SET recovery_mode=false');
  unlinkSync(marker);
  store = await openStorage({ ...db.config, hostId: 'different' }, lost);
  expect((await store.getRecoveryModeState()).recoveryMode).toBe(true);
});
