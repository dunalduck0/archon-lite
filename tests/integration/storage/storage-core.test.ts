import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  EmbeddingValidationError, KeyProviderError, parseGithubRepoId, PublishConflictError, RecoveryModeBlockedError,
  type BrokerStorePort, type PrClockStorePort, type SearchMemoryStorePort, type SessionStorePort,
} from '../../../src/shared/index.js';
import {
  createEncryptedBackup, openStorage, restoreIntoRecoveryMode, runMigrations,
} from '../../../src/storage/index.js';
import { actor, cluster, repo, sessionInput } from './fixture.js';

let db: Awaited<ReturnType<typeof cluster>>;
let store: Awaited<ReturnType<typeof openStorage>>;
const lost = vi.fn();
const human = { mode: 'all_human_shared' } as const;
const agent = { mode: 'repo_filtered', allowedRepoIds: [repo] } as const;
const auth = { source: 'human_ui', actorUserId: actor } as const;
const now = () => new Date().toISOString();
beforeAll(async () => {
  db = await cluster();
  store = await openStorage(db.config, lost) satisfies
    SessionStorePort & BrokerStorePort & SearchMemoryStorePort & PrClockStorePort;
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

it('serializes, redacts and filters provenance across canonical events and bounded search materialization', async () => {
  const { sessionId } = await store.createSession(sessionInput);
  const secret = 'ghu_' + randomBytes(21).toString('hex');
  const sourceRepoIds = [repo, parseGithubRepoId(2)];
  const event = { sessionId, actorUserId: actor, eventType: 'message', sourceRepoIds,
    text: `provenance ${secret}`, metadata: { nested: [secret, { client_secret: 'opaque-value' }] }, indexForSearch: true };
  await Promise.all(Array.from({ length: 5 }, () => store.appendSessionEvent(event)));
  const rows = await store.readSessionEvents(sessionId, 0, 10, human);
  expect(rows.map(r => r.seq)).toEqual([1, 2, 3, 4, 5]);
  expect(JSON.stringify(rows)).not.toContain(secret);
  expect(rows[0]?.metadata.nested).toEqual(['[REDACTED]', { client_secret: '[REDACTED]' }]);
  await store.appendAuditLog({ actorUserId: actor, action: 'test.redact', details: { inner: { password: 'opaque-value' } } });
  const admin = await db.connect();
  expect((await admin.query("SELECT details FROM audit_log WHERE action='test.redact'")).rows[0].details)
    .toEqual({ inner: { password: '[REDACTED]' } });
  expect(await store.readSessionEvents(sessionId, 0, 10, agent)).toEqual([]);
  const filter = { queryText: 'provenance', limit: 10, repoAccessScope: agent };
  expect(await store.searchSearchableMessagesLexical(filter)).toEqual([]);
  expect(await store.searchSearchableMessagesLexical({ ...filter, repoAccessScope: { ...agent, allowedRepoIds: sourceRepoIds } })).toHaveLength(5);
  await store.appendSessionEvent({ ...event, sourceRepoIds: [repo], text: 'candidate echo', candidateDerived: true });
  await store.appendSessionEvent({ ...event, sourceRepoIds: [], text: 'uncertain provenance' });
  await store.appendSessionEvent({ ...event, sourceRepoIds: [repo], text: 'private payload',
    metadata: { tool: 'save_memory', content: 'private payload' } });
  const visible = await store.readSessionEvents(sessionId, 5, 5, human);
  expect(visible[0]?.redactedText).toBe('candidate echo');
  expect(JSON.stringify(visible)).not.toContain('private payload');
  expect(await store.readSessionEvents(sessionId, 5, 5, agent)).toEqual([]);
  expect(await store.searchSearchableMessagesLexical({ ...filter, queryText: 'echo' })).toEqual([]);
  expect(await store.listInstanceRepoIds()).toContain(repo);
});

it('binds approval to title, content, repository and revision; exact cosine, filters and stale writes on both corpora', async () => {
  const { sessionId } = await store.createSession(sessionInput);
  const input = { sessionId, githubRepoId: repo, title: 'original', content: 'needle', actorUserId: actor, writeAuthorization: auth };
  const first = await store.createMemory(input);
  const memoryId = first.memoryId;
  for (const change of [{ title: 'title only', content: 'needle' }, { content: 'needle changed' }]) {
    const old = (await store.getMemory(memoryId))!;
    await store.editMemory({ ...input, memoryId, ...change, title: change.title ?? old.title });
    await expect(store.approveMemory(memoryId, actor, old.approvalDigest)).rejects.toBeInstanceOf(PublishConflictError);
  }
  const candidate = (await store.getMemory(memoryId))!;
  const filter = { queryText: 'needle', limit: 5, repoAccessScope: agent, sessionId, actor: 'octo', repo: 'demo/storage' };
  expect(await store.searchMemoriesLexical({ ...filter, includeCandidates: true })).toEqual([]);
  expect(await store.approveMemory(memoryId, actor, candidate.approvalDigest)).toMatchObject({
    approvedByUserId: actor, embeddingActorUserId: actor, embeddingState: 'pending',
  });
  expect(await store.searchMemoriesLexical({ ...filter, status: 'approved' })).toHaveLength(1);
  expect(await store.searchMemoriesLexical({ ...filter, actor: 'other' })).toHaveLength(0);
  expect(await store.searchMemoriesLexical({ ...filter, until: '2000-01-01' })).toHaveLength(0);
  await store.appendSessionEvent({ sessionId, actorUserId: actor, sourceRepoIds: [repo],
    eventType: 'message', text: 'needle', indexForSearch: true });
  const activeEmbeddingProfile = db.config.embeddingProfile;
  const rows = await store.claimPendingEmbeddingRows(activeEmbeddingProfile, 64);
  const vector: number[] = Array(1024).fill(1);
  expect(new Set(rows.map(row => row.corpus)).size).toBe(2);
  for (const { corpus, id, contentHash } of rows) {
    const write = { corpus, id, embeddingProfile: activeEmbeddingProfile, expectedContentHash: contentHash, vector };
    for (const bad of [[], vector.map(() => 0), vector.with(0, NaN), vector.with(0, Infinity)]) {
      await expect(store.storeEmbeddingVector({ ...write, vector: bad })).rejects.toBeInstanceOf(EmbeddingValidationError);
    }
    expect(await store.storeEmbeddingVector({ ...write, expectedContentHash: 'stale' })).toBe(false);
    expect(await store.storeEmbeddingVector(write)).toBe(true);
  }
  for (const search of [store.searchMemoriesVector, store.searchSearchableMessagesVector]) {
    const query = { ...filter, queryVector: vector, activeEmbeddingProfile };
    expect((await search(query))[0]?.cosineSimilarity).toBeCloseTo(1);
    expect(await search({ ...query, activeEmbeddingProfile: 'other:v1' })).toEqual([]);
    expect(await search({ ...query, repoAccessScope: { ...agent, allowedRepoIds: [] } })).toEqual([]);
  }
  expect((await store.getEmbeddingCoverageStats(activeEmbeddingProfile)).embeddedCount).toBe(rows.length);
  const admin = await db.connect();
  await expect(admin.query("UPDATE memories SET embedding_state='invalid'")).rejects.toMatchObject({ code: '23514' });
});

it('CAS encrypts credentials, rejects tampered tags and isolates embedding quarantine, OAuth and browser revocation', async () => {
  const token = randomBytes(32).toString('hex');
  const version = await store.storeEncryptedCredential(actor, token);
  await store.quarantineEmbedding(actor);
  expect(await store.loadEncryptedCredential(actor)).toMatchObject({ token, embeddingQuarantined: true, reauthRequired: false });
  expect(await Promise.all([1, 2].map(() => store.casRefreshCredential(actor, version, 'refreshed'))))
    .toEqual(expect.arrayContaining([false, true]));
  expect(await store.loadEncryptedCredential(actor)).toMatchObject({ token: 'refreshed', embeddingQuarantined: false });
  await store.markCredentialReauthRequired(actor);
  expect(await store.loadEncryptedCredential(actor)).toMatchObject({ reauthRequired: true });
  const admin = await db.connect();
  await admin.query("UPDATE user_credentials SET ciphertext=set_byte(ciphertext,0,get_byte(ciphertext,0)#1)");
  await expect(store.loadEncryptedCredential(actor)).rejects.toBeInstanceOf(KeyProviderError);
  await store.storeEncryptedCredential(actor, token);
  const future = new Date(Date.now() + 60000).toISOString();
  await store.storeOAuthState('state', 'proof', future);
  expect((await Promise.all([1, 2].map(() => store.consumeOAuthState('state')))).sort()).toEqual(['proof', null].sort());
  await store.createBrowserSession('cookie', actor, 'octo', 'csrf', future);
  await store.invalidateBrowserSessions({ githubUserId: actor });
  expect(await store.readBrowserSession('cookie')).toBeNull();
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

it('recovery_mode: same-host restore into another PG16 cluster invalidates cookies and requires reconciliation', async () => {
  const source = await cluster();
  const target = await cluster(false);
  const pass = randomBytes(24).toString('hex');
  const original = await openStorage(source.config, lost);
  const dest = { ...target.config, keys: { ...source.config.keys,
    getAdminBootstrapCredential: target.config.keys.getAdminBootstrapCredential } };
  try {
    const before = await original.getRecoveryModeState();
    await original.createSession(sessionInput);
    await original.createBrowserSession('restore-cookie', actor, 'octo', 'csrf', new Date(Date.now() + 600000).toISOString());
    expect(await original.readBrowserSession('restore-cookie')).not.toBeNull();
    const backup = await createEncryptedBackup(source.config, pass);
    const stopped = async () => true;
    await expect(restoreIntoRecoveryMode(dest, backup, 'wrong-passphrase', stopped)).rejects.toBeInstanceOf(KeyProviderError);
    await expect(restoreIntoRecoveryMode(dest, { ...backup, roles: Buffer.alloc(0) }, pass, stopped)).rejects.toBeInstanceOf(KeyProviderError);
    await expect(restoreIntoRecoveryMode(dest, backup, pass, async () => false)).rejects.toThrow(/shutdown/);
    await expect(restoreIntoRecoveryMode(source.config, backup, pass, stopped)).rejects.toThrow(/lease|restore/i);
    expect(existsSync(join(source.config.stateDirectory, 'restore-in-progress'))).toBe(false);
    expect((await original.getRecoveryModeState()).recoveryMode).toBe(false);
    await original.createSession(sessionInput);
    await original.close();
    const targetAdmin = await target.connect();
    await targetAdmin.query('CREATE ROLE archon_app');
    await expect(restoreIntoRecoveryMode(dest, backup, pass, stopped)).rejects.toThrow(/42710/);
    expect(existsSync(join(dest.stateDirectory, 'restore-in-progress'))).toBe(true);
    expect((await targetAdmin.query("SELECT to_regclass('public.sessions') AS id")).rows[0].id).toBeNull();
    await targetAdmin.query('DROP ROLE archon_app');
    unlinkSync(join(dest.stateDirectory, 'restore-in-progress'));
    await restoreIntoRecoveryMode(dest, backup, pass, stopped);
    expect(existsSync(join(dest.stateDirectory, 'restore-in-progress'))).toBe(false);
    const restored = await openStorage(dest, lost);
    try {
      const state = await restored.getRecoveryModeState();
      expect(state.recoveryMode).toBe(true);
      expect(state.authEpoch).toBeGreaterThan(before.authEpoch);
      expect(state.restoreEpoch).toBeGreaterThan(before.restoreEpoch);
      expect(await restored.listSessions()).toHaveLength(1);
      expect(await restored.readBrowserSession('restore-cookie')).toBeNull();
      await expect(restored.createSession(sessionInput)).rejects.toBeInstanceOf(RecoveryModeBlockedError);
      await expect(restored.exitRecoveryMode(actor, '')).rejects.toBeInstanceOf(RecoveryModeBlockedError);
      await restored.confirmReconciliation({ priorInstanceStopped: true, githubReconciled: true, workspacesReady: true });
      await expect(restored.exitRecoveryMode(actor, 'reviewed')).rejects.toBeInstanceOf(RecoveryModeBlockedError);
      const expires = new Date(Date.now() + 60000).toISOString();
      await restored.storeOAuthState('fresh', 'proof', expires);
      expect(await restored.consumeOAuthState('fresh')).toBe('proof');
      await restored.storeEncryptedCredential(actor, randomUUID());
      await restored.createBrowserSession('new-cookie', actor, 'octo', 'csrf', expires);
      expect((await restored.readBrowserSession('new-cookie'))?.authEpoch).toBe(state.authEpoch);
      expect(await restored.readBrowserSession('restore-cookie')).toBeNull();
      expect((await restored.exitRecoveryMode(actor, 'human reviewed')).recoveryMode).toBe(false);
    } finally { await restored.close(); }
  } finally { await original.close(); await source.dispose(); await target.dispose(); }
});
