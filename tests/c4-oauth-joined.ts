import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { openOAuthGrantStore } from '../src/conversation/oauth-grant-store.ts';
import { openOAuthWorkspaceReads, oauthAccountActor } from '../src/conversation/workspace-store.ts';
import { attemptFrame, attemptReader } from '../src/model/runner/index.ts';
import { createOAuthPendingDispatch } from '../src/server/oauth-pending-dispatch.ts';
import { createOAuthPendingRequests, requireOAuthControlsSchema } from '../src/server/oauth-pending-requests.ts';
import { githubOAuth } from '../src/server/oauth-provider.ts';
import { createOAuthValidationSlot } from '../src/server/oauth-validation-slot.ts';
import { createOAuthValidationStore } from '../src/server/oauth-validation-store.ts';
import { oauthRepositoryBinding } from '../src/server/start-oauth.ts';
import { disposablePostgres, sql } from './c4-postgres.ts';
import { prepareJoinedContainer } from './runner/container.ts';

const attempt = '0123456789abcdef0123456789abcdef';
const other = 'fedcba9876543210fedcba9876543210';

test('joined frames carry exactly one bounded prompt for the expected attempt', async () => {
  const frame = attemptFrame(attempt, 'prompt', 'synthetic λ');
  const signal = () => AbortSignal.timeout(1_000);
  const reader = attemptReader(Readable.from([frame.subarray(0, 3), frame.subarray(3)]), attempt, signal());
  assert.equal(await reader.prompt(), 'synthetic λ');
  const wrongVersion = Buffer.from(frame);
  wrongVersion[0] = 2;
  const wrongType = Buffer.from(frame);
  wrongType[1] = 255;
  const wrongUtf8 = Buffer.from(frame);
  wrongUtf8[wrongUtf8.length - 1] = 255;
  const wrongLength = Buffer.from(frame);
  wrongLength.writeUInt16BE(513, 18);
  for (const invalid of [
    wrongVersion, wrongType, wrongUtf8, wrongLength, frame.subarray(0, -1), Buffer.concat([frame, frame]),
    attemptFrame(other, 'prompt', 'synthetic λ'), attemptFrame(attempt, 'prepared'),
  ]) {
    const channel = attemptReader(Readable.from([invalid]), attempt, signal());
    await assert.rejects(() => channel.prompt(), { message: 'invalid attempt channel' });
  }
  assert.throws(() => attemptFrame(attempt, 'prompt', 'λ'.repeat(257)), { message: 'invalid attempt channel' });
});

test('ready and verdict cannot be repeated or used out of order; a stalled prompt refuses', async () => {
  const stream = new PassThrough();
  const signal = AbortSignal.timeout(1_000);
  const reader = attemptReader(stream, attempt, signal);
  await assert.rejects(() => reader.verdict(), { message: 'invalid attempt channel' });
  stream.write(attemptFrame(attempt, 'prepared'));
  await reader.prepared();
  await assert.rejects(() => reader.prepared(), { message: 'invalid attempt channel' });
  stream.end(attemptFrame(attempt, 'ambiguous'));
  assert.equal(await reader.verdict(), 'ambiguous');
  await assert.rejects(() => reader.verdict(), { message: 'invalid attempt channel' });

  const stalled = new PassThrough();
  const cancel = new AbortController();
  const pending = attemptReader(stalled, attempt, cancel.signal).prompt();
  stalled.write(attemptFrame(attempt, 'prompt', 'synthetic λ')); // Missing EOF.
  setImmediate(() => cancel.abort());
  await assert.rejects(pending, { message: 'invalid attempt channel' });
});

async function dispatchStages(content: string) {
  const stages: string[] = [];
  const settled = Promise.withResolvers<void>();
  const token = 'synthetic_joined_token';
  const options = {
    store: {
      async pendingReady() { return stages.length === 0; },
      async claimPending() {
        stages.push('claim');
        return {
          attemptId: attempt,
          claim: { ordinal: '1', accountId: 1, sessionId: 'session', generation: 'generation',
            repositoryId: 2, repository: 'fixture/repo', content },
          async intent() { stages.push('intent'); return true; },
          async settle(intent: boolean, status: string) {
            stages.push(`settle:${intent}:${status}`);
            settled.resolve();
            return true;
          },
        };
      },
    },
    grants: { async selectGeneration() { return { token }; } },
    slot: {
      async runPending(...[, work, finish]: Parameters<Parameters<typeof createOAuthPendingDispatch>[0]['slot']['runPending']>) {
        const result = await work();
        await finish(result);
        return result;
      },
    },
    binding: () => ({ repositoryId: 2, repository: 'fixture/repo' }),
    async account(value: string) {
      assert.equal(value, token);
      stages.push('account');
      return { status: 'verified', id: 1, login: 'fixture' } as const;
    },
    async isAllowed() { return true; },
    async prepare(id: string) {
      assert.equal(id, attempt);
      stages.push('prepare');
      return {
        ready: true,
        async send(text: string) {
          assert.equal(text, 'synthetic λ');
          stages.push('prompt');
          return 'completed' as const;
        },
        async retire() { stages.push('retired'); return true; },
      };
    },
  };
  const worker = createOAuthPendingDispatch(options);
  void worker.start();
  try { await settled.promise; } finally { await worker.close(); }
  return stages;
}

test('dispatch prepares with only the confirmed attempt identity before intent and another account proof', async () => {
  assert.deepEqual(await dispatchStages('synthetic λ'),
    ['claim', 'account', 'prepare', 'intent', 'account', 'prompt', 'retired', 'settle:true:complete']);
});

test('a whitespace-only stored request is refused without preparing the runner or recording intent', async () => {
  assert.deepEqual(await dispatchStages(' \t\n'), ['claim', 'settle:false:refused']);
});

if (process.platform === 'linux') {
  test('real PostgreSQL confirms claim and intent before the exact isolated prompt', { timeout: 100_000 }, async () => {
    const db = await disposablePostgres();
    const accountId = 51274745;
    const token = 'c4_synthetic_joined_dispatch';
    const content = 'Synthetic joined request 🐈';
    const key = randomBytes(32);
    const parent = dirname(db.settingsFile);
    const keyFile = join(parent, 'oauth.key');
    let grants: Awaited<ReturnType<typeof openOAuthGrantStore>> | undefined;
    try {
      await writeFile(keyFile, key, { flag: 'wx', mode: 0o600 });
      for (const step of ['', '--upgrade-pending', '--upgrade-controls', '--install-memory',
        '--upgrade-memory', '--install-artifacts', '--install-dispatch']) {
        await promisify(execFile)(process.execPath, ['src/server/oauth-provision.ts', ...(step ? [step] : [])], {
          env: { PATH: process.env.PATH, HOME: process.env.HOME, C4_DATABASE_FILE: db.settingsFile, C4_OAUTH_KEY_FILE: keyFile },
          timeout: 10_000, maxBuffer: 8_192,
        }).catch(() => { throw new Error('disposable joined install failed'); });
      }
      const owner = grants = await openOAuthGrantStore(db.settings, key, requireOAuthControlsSchema);
      const read = await openOAuthWorkspaceReads(db.settings);
      const actor = oauthAccountActor(accountId);
      const [session] = await read.list(actor) ?? [];
      assert.ok(session);
      const { generation, secret } = await owner.commit(accountId, token);
      const authority = { accountId, generation, secret, id: session.id, fresh: () => true };
      assert.ok(await owner.claimSession(secret, accountId, generation, session.id, authority.fresh));
      const store = createOAuthValidationStore(owner);
      const slot = createOAuthValidationSlot(parent, async () => ({ status: 'denied' }), store);
      const pending = createOAuthPendingRequests(owner, oauthRepositoryBinding, true);
      const phase = async (id: string) => sql(db.settings, async client => (await client.query<{ phase: string }>(
        'SELECT phase FROM c4_oauth_dispatch.attempt WHERE attempt_id = $1', [id])).rows[0]?.phase);
      const provider = githubOAuth(async (url, init) => {
        assert.ok(String(url) === 'https://api.github.com/user' &&
          new Headers(init?.headers).get('authorization') === `Bearer ${token}`);
        return Response.json({ id: accountId, login: 'synthetic-alice' });
      });
      for (const mode of ['joined', 'joined-ack'] as const) {
        const requestId = randomUUID();
        assert.equal((await pending(authority, { kind: 'submit', input: { requestId, content } }))?.value, 'pending');
        const launch = prepareJoinedContainer(mode);
        const expect = mode === 'joined' ? 'complete' : 'ambiguous';
        let claims = 0, prepared = false, sends = 0, retired = false;
        const worker = createOAuthPendingDispatch({
          store, grants: owner, slot, binding: oauthRepositoryBinding, account: provider.account,
          isAllowed: async (account, sessionId) => account === accountId && !!await read.read(actor, sessionId),
          async prepare(id, signal) {
            assert.equal(await phase(id), 'claimed');
            claims++;
            const isolated = await launch(id, signal);
            prepared = isolated.ready;
            return {
              ready: isolated.ready,
              async send(text, check) {
                assert.equal(await phase(id), 'send_intent');
                assert.equal(text, content);
                sends++;
                return isolated.send(text, check);
              },
              async retire() { return retired = await isolated.retire(); },
            };
          },
        });
        void worker.start();
        try {
          const signal = AbortSignal.timeout(35_000);
          for (;;) {
            const value = (await pending(authority, { kind: 'status', requestId }))?.value;
            if (value && typeof value === 'object' && 'status' in value) {
              if (value.status === expect) break;
              if (['complete', 'ambiguous', 'refused', 'blocked'].includes(value.status)) throw new Error('terminal refusal');
            }
            await delay(50, undefined, { signal });
          }
          assert.equal(sends, 1);
          assert.equal(retired, true);
        } catch {
          const value = (await pending(authority, { kind: 'status', requestId }))?.value;
          const phase = value && typeof value === 'object' && 'status' in value ? value.status : 'unavailable';
          throw new Error(`joined settlement failure (${mode}; phase=${phase}; claims=${claims}; ready=${prepared}; sends=${sends}; retired=${retired})`);
        } finally { await worker.close(); }
      }
      assert.ok(await store.clearToStart());
    } finally {
      await grants?.close();
      await db.close();
      key.fill(0);
    }
  });
}
