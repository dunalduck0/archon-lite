import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { openOAuthGrantStore, readOAuthGrantKey } from '../src/conversation/oauth-grant-store.ts';
import { openOAuthWorkspaceReads, openWorkspaceStore } from '../src/conversation/workspace-store.ts';
import { postgresAckFilter } from './c4-postgres-ack.ts';
import { arenaScratch, assertFree, disposablePostgres, inspectWorkspace, sql } from './c4-postgres.ts';

const offline = (settingsFile: string, args: string[], keyFile?: string) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, args, {
    encoding: 'utf8', timeout: 12_000, env: { ...process.env, C4_DATABASE_FILE: settingsFile, C4_OAUTH_KEY_FILE: keyFile },
  });
  return { status, stdout, stderr };
};
const provision = (file: string, keyFile?: string) => offline(file, ['src/server/oauth-provision.ts'], keyFile);
const legacy = (file: string, ...args: string[]) => offline(file, ['src/conversation/transcript-import.ts', ...args]);
const refused = { status: 1, stdout: '', stderr: 'Private OAuth provision could not be confirmed.\n' };
const grantUnavailable = { message: 'Private OAuth storage unavailable' };
const workspaceUnavailable = { message: 'Private workspace storage unavailable' };
const alice = 51274745;
const bob = 371530974;
const sample = () => `synthetic-${randomBytes(18).toString('hex')}`;

async function closeDatabase(db: Awaited<ReturnType<typeof disposablePostgres>>) {
  await db.close();
  for (const [command, format] of [['ps', '{{.Names}}'], ['volume', '{{.Name}}']]) {
    const args = command === 'ps' ? ['ps', '-a'] : ['volume', 'ls'];
    const names = execFileSync('docker', [...args, '--format', format], { encoding: 'utf8', timeout: 10_000 });
    assert.ok(!names.split(/\r?\n/).includes(db.settings.database), `owned ${command} removed`);
  }
  await assertFree('127.0.0.1', 4435);
  await assertFree('0.0.0.0', 4434);
}

test('explicit provisioning seeds exactly one shared Session and refuses reinitialization', { timeout: 90_000 }, async t => {
  await assertFree('0.0.0.0', 4434);
  const db = await disposablePostgres();
  try {
    const { settings, settingsFile } = db;
    const key = randomBytes(32);
    const keyFile = join(settingsFile, '..', 'oauth.key');
    await writeFile(keyFile, key, { flag: 'wx', mode: 0o600 });
    const provisionHere = () => provision(settingsFile, keyFile);
    await assert.rejects(openOAuthWorkspaceReads(settings), workspaceUnavailable);
    await assert.rejects(openOAuthGrantStore(settings, key), grantUnavailable);
    assert.deepEqual(provision(settingsFile), refused);
    await chmod(settingsFile, 0o644);
    try { assert.deepEqual(provisionHere(), refused); }
    finally { await chmod(settingsFile, 0o600); }
    assert.deepEqual(provisionHere(), { status: 0, stdout: 'Private OAuth provision confirmed.\n', stderr: '' });
    const before = await inspectWorkspace(settings);
    assert.equal(before.sessions.length, 1);
    assert.deepEqual(before.turns, []);
    assert.deepEqual(provisionHere(), refused);
    assert.equal(legacy(settingsFile).status, 1);
    assert.equal(legacy(settingsFile, '--init').status, 1);
    await assert.rejects(openWorkspaceStore(settings), workspaceUnavailable);

    const query = (statement: string) => sql(settings, client => client.query(statement));
    const state = () => sql(settings, async client => (await client.query<{ state: string }>(`SELECT
      jsonb_build_array(
        (SELECT jsonb_agg(g ORDER BY account_id) FROM public.c4_oauth_grant g),
        (SELECT jsonb_agg(r ORDER BY digest) FROM public.c4_oauth_recovery r)
      )::text AS state`)).rows[0].state);
    const open = () => openOAuthGrantStore(settings, key);

    await t.test('both numeric actors read only the shared provision; current membership and marker are required', async () => {
      const workspace = await openOAuthWorkspaceReads(settings);
      assert.deepEqual(Object.keys(workspace).sort(), ['artifacts', 'isMember', 'list', 'memory', 'querySessions', 'read', 'search']);
      const id: string = before.sessions[0].id;
      for (const actor of [`github-${alice}`, `github-${bob}`]) {
        assert.equal(await workspace.isMember(actor), true);
        assert.deepEqual(await workspace.list(actor), before.sessions);
        assert.deepEqual(await workspace.read(actor, id), { ...before.sessions[0], turns: [] });
        assert.equal(await workspace.read(actor, 'abcdefghijklmnopqrstuvwx'), undefined);
        assert.deepEqual(await workspace.search(actor, 'shared'), []);
      }
      for (const actor of ['alice', 'bob', 'dunalduck0', 'dunalduck2', 'github-3', '']) {
        assert.equal(await workspace.isMember(actor), false);
        assert.equal(await workspace.list(actor), undefined);
        assert.equal(await workspace.read(actor, id), undefined);
        assert.equal(await workspace.search(actor, 'Shared'), undefined);
      }
      await query(`DELETE FROM public.c4_membership WHERE actor = 'github-${bob}'`);
      try { assert.equal(await workspace.read(`github-${bob}`, id), undefined); }
      finally { await query(`INSERT INTO public.c4_membership VALUES (1, 'github-${bob}')`); }

      for (const [breakMarker, restoreMarker] of [
        ['DELETE FROM public.c4_oauth_provision', "INSERT INTO public.c4_oauth_provision VALUES ('oauth-only', 1)"],
        [
          'ALTER TABLE public.c4_oauth_provision DROP CONSTRAINT c4_oauth_provision_version_check; UPDATE public.c4_oauth_provision SET version = 2',
          'UPDATE public.c4_oauth_provision SET version = 1; ALTER TABLE public.c4_oauth_provision ADD CHECK (version = 1)',
        ],
      ]) {
        await query(breakMarker);
        try {
          await assert.rejects(openOAuthWorkspaceReads(settings), workspaceUnavailable);
          await assert.rejects(workspace.list(`github-${alice}`), workspaceUnavailable);
          await assert.rejects(open(), grantUnavailable);
          assert.deepEqual(provisionHere(), refused);
          assert.ok(await state() === '[null, null]', 'marker refusal leaves storage empty');
        } finally { await query(restoreMarker); }
      }
    });

    await t.test('loads the key only from a protected input outside the checkout', async () => {
      const root = await arenaScratch('oauth-key');
      const file = join(root, 'key');
      const prior = process.env.C4_OAUTH_KEY_FILE;
      try {
        process.env.C4_OAUTH_KEY_FILE = file;
        await assert.rejects(readOAuthGrantKey(), grantUnavailable);
        await writeFile(file, key, { flag: 'wx', mode: 0o600 });
        assert.ok(key.equals(await readOAuthGrantKey()), 'private key matches in memory');
        await chmod(file, 0o644);
        await assert.rejects(readOAuthGrantKey(), grantUnavailable);
      } finally {
        if (prior === undefined) delete process.env.C4_OAUTH_KEY_FILE;
        else process.env.C4_OAUTH_KEY_FILE = prior;
        await rm(root, { recursive: true, force: true });
      }
    });

    await assert.rejects(openOAuthGrantStore(settings, randomBytes(32)), grantUnavailable);
    const firstToken = sample();
    const refreshToken = sample();
    const peerToken = sample();
    let store = await open();
    try {
      const first = await store.commit(alice, firstToken);
      const peer = await store.commit(bob, peerToken);
      const refreshed = await store.commit(alice, refreshToken);
      const confidential = [firstToken, refreshToken, peerToken, first.secret, refreshed.secret, peer.secret, key.toString('hex')];
      assert.ok(confidential.every(value => value && value.length > 16));
      const beforeRestart = await state();
      assert.ok(!confidential.some(value => beforeRestart.includes(value) ||
        beforeRestart.includes(Buffer.from(value).toString('hex'))), 'SQL contains no plaintext grant, key or browser secret');
      assert.equal((await query('SELECT count(*)::int AS n FROM public.c4_oauth_grant')).rows[0].n, 2);
      assert.equal((await query('SELECT count(*)::int AS n FROM public.c4_oauth_recovery')).rows[0].n, 3);

      await t.test('store and database restart preserve explicit recovery while expiry and loss deny access', async t => {
        await db.restart();
        await assert.rejects(store.recover(first.secret), grantUnavailable);
        await store.close();
        store = await open();
        assert.ok(await state() === beforeRestart, 'encrypted state unchanged on restart');
        assert.equal(await store.recover(sample()), undefined);
        assert.equal(await store.recover(randomBytes(32).toString('base64url')), undefined);
        const found = await store.recover(first.secret);
        assert.ok(found?.accountId === alice && found.token === refreshToken && found.generation === refreshed.generation);
        assert.equal(await store.searchValidUntil(first.secret, alice, refreshed.generation), first.expiresAt);
        assert.equal(await store.searchValidUntil(first.secret, bob, peer.generation), undefined);
        assert.equal(await store.searchValidUntil(first.secret, alice, first.generation), undefined);
        t.mock.method(Date, 'now', () => first.expiresAt);
        assert.equal(await store.searchValidUntil(first.secret, alice, refreshed.generation), undefined);
        assert.ok(await state() === beforeRestart);
        assert.equal(await store.recover(first.secret), undefined);
      });

      await t.test('wrong key or damaged data is unavailable, not revocation or replacement', async () => {
        await store.close();
        await assert.rejects(openOAuthGrantStore(settings, randomBytes(32)), grantUnavailable);
        assert.ok(await state() === beforeRestart, 'wrong key changed no state');
        store = await open();
        for (const expression of ['ciphertext = set_byte(ciphertext, 0, get_byte(ciphertext, 0) # 1)', 'disabled = NOT disabled']) {
          const flip = `UPDATE public.c4_oauth_grant SET ${expression} WHERE account_id = ${alice}`;
          await query(flip);
          const damaged = await state();
          try {
            await assert.rejects(store.recover(first.secret), grantUnavailable);
            await assert.rejects(store.searchValidUntil(first.secret, alice, refreshed.generation), grantUnavailable);
            await assert.rejects(store.commit(alice, sample()), grantUnavailable);
            await assert.rejects(store.disable(alice, refreshed.generation), grantUnavailable);
            assert.ok(await state() === damaged, 'unreadable rows are preserved');
            assert.ok((await store.recover(peer.secret))?.token === peerToken, 'peer remains readable');
          } finally { await query(flip); }
        }
        await query(`UPDATE public.c4_oauth_recovery SET expires_ms = expires_ms + 1 WHERE account_id = ${alice}`);
        const damaged = await state();
        await assert.rejects(store.recover(first.secret), grantUnavailable);
        await assert.rejects(store.searchValidUntil(first.secret, alice, refreshed.generation), grantUnavailable);
        await assert.rejects(store.invalidate(first.secret), grantUnavailable);
        assert.ok(await state() === damaged, 'unreadable recovery record is preserved');
        await query(`UPDATE public.c4_oauth_recovery SET expires_ms = expires_ms - 1 WHERE account_id = ${alice}`);
      });

      await t.test('grant generations and browser logout are fenced independently', async () => {
        assert.equal(await store.disable(alice, first.generation), false);
        await store.invalidate(first.secret);
        assert.equal(await store.recover(first.secret), undefined);
        assert.ok((await store.recover(refreshed.secret))?.token === refreshToken);
        assert.equal(await store.disable(alice, refreshed.generation), true);
        assert.equal(await store.recover(refreshed.secret), undefined);
        assert.ok((await store.recover(peer.secret))?.token === peerToken);
        const nextToken = sample();
        confidential.push(nextToken);
        const next = await store.commit(alice, nextToken);
        confidential.push(next.secret);
        assert.equal(await store.disable(alice, refreshed.generation), false);
        assert.ok((await store.recover(next.secret))?.token === nextToken);
      });

      await t.test('provider grant expiry disables only that generation', async t => {
        const now = Date.now();
        const record = await store.commit(779, sample(), now + 60_000);
        assert.ok(await store.recover(record.secret));
        t.mock.method(Date, 'now', () => now + 60_000);
        const beforeExpiry = await state();
        assert.equal(await store.searchValidUntil(record.secret, 779, record.generation), undefined);
        assert.equal(await state(), beforeExpiry);
        assert.equal(await store.recover(record.secret), undefined);
        const persisted = await query('SELECT disabled FROM public.c4_oauth_grant WHERE account_id = 779');
        assert.ok(persisted.rows[0]?.disabled);
      });

      await t.test('second insert failure rolls back the grant and recovery together', async () => {
        const prior = await state();
        await query(`ALTER TABLE public.c4_oauth_recovery ADD CHECK (account_id <> 777)`);
        try {
          await assert.rejects(store.commit(777, sample()), grantUnavailable);
          assert.ok(await state() === prior, 'failed second insert leaves no partial pair');
        } finally { await query('ALTER TABLE public.c4_oauth_recovery DROP CONSTRAINT c4_oauth_recovery_account_id_check'); }
      });

      await t.test('real lost COMMIT acknowledgment never returns authority or retries the write', async t => {
        await store.close();
        let armed = false;
        let dropped = false;
        const connect = pg.Client.prototype.connect;
        const mock = t.mock.method(pg.Client.prototype, 'connect', function(this: pg.Client, ...args: unknown[]) {
          const socket = this.connection.stream;
          const emit = socket.emit.bind(socket);
          const filter = postgresAckFilter(tag => armed && tag === 'COMMIT', frame => emit('data', frame), () => {
            dropped = true;
            socket.destroy();
          });
          socket.emit = (event: string | symbol, ...values: unknown[]) => {
            if (event !== 'data' || !Buffer.isBuffer(values[0])) return emit(event, ...values);
            filter(values[0]);
            return true;
          };
          return Reflect.apply(connect, this, args);
        });
        try { store = await open(); }
        finally { mock.mock.restore(); }
        const uncertainToken = sample();
        confidential.push(uncertainToken);
        armed = true;
        await assert.rejects(store.commit(888, uncertainToken), grantUnavailable);
        assert.ok(dropped, 'real COMMIT response was dropped');
        await assert.rejects(store.recover(peer.secret), grantUnavailable);
        const counts = await query(`SELECT (SELECT count(*)::int FROM public.c4_oauth_grant WHERE account_id = 888) AS grants,
          (SELECT count(*)::int FROM public.c4_oauth_recovery WHERE account_id = 888) AS recoveries`);
        assert.deepEqual(counts.rows, [{ grants: 1, recoveries: 1 }]);
      });

      db.assertQuiet(confidential);
    } finally { await store.close(); }
    assert.deepEqual(await inspectWorkspace(settings), before);
    assert.deepEqual((await query(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace
      AND relname IN ('c4_attempt', 'c4_execution', 'c4_queue_upgrade', 'c4_transcript')`)).rows, []);
  } finally { await closeDatabase(db); }
});

test('released workspace cannot be opened or reprovisioned as OAuth', { timeout: 90_000 }, async () => {
  const db = await disposablePostgres();
  try {
    const keyFile = join(db.settingsFile, '..', 'oauth.key');
    await writeFile(keyFile, randomBytes(32), { flag: 'wx', mode: 0o600 });
    assert.equal(legacy(db.settingsFile, '--init').status, 0);
    const before = await inspectWorkspace(db.settings);
    await assert.rejects(openOAuthWorkspaceReads(db.settings), workspaceUnavailable);
    await assert.rejects(openOAuthGrantStore(db.settings, randomBytes(32)), grantUnavailable);
    assert.deepEqual(provision(db.settingsFile, keyFile), refused);
    assert.deepEqual(offline(db.settingsFile, ['src/server/oauth-provision.ts', '--upgrade-validation'], keyFile), refused);
    assert.deepEqual(offline(db.settingsFile, ['src/server/oauth-provision.ts', '--install-memory'], keyFile), refused);
    assert.deepEqual(await inspectWorkspace(db.settings), before);
    await sql(db.settings, async client => {
      assert.equal((await client.query("SELECT to_regclass('public.c4_oauth_provision') AS marker")).rows[0].marker, null);
    });
  } finally { await closeDatabase(db); }
});
