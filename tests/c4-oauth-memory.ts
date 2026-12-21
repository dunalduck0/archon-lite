import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { request } from 'node:https';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { checkServerIdentity } from 'node:tls';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { openOAuthGrantStore } from '../src/conversation/oauth-grant-store.ts';
import { readOAuthMemory, requireOAuthMemory } from '../src/conversation/note-store.ts';
import { openOAuthWorkspaceReads } from '../src/conversation/workspace-store.ts';
import { oauthAdmission } from '../src/server/oauth-admission.ts';
import { listenOAuth, oauthOrigin } from '../src/server/oauth-http.ts';
import { requireOAuthControlsSchema } from '../src/server/oauth-pending-requests.ts';
import { githubOAuth } from '../src/server/oauth-provider.ts';
import { assertFree, disposablePostgres, sql } from './c4-postgres.ts';
import { withWriterAckFault } from './c4-postgres-ack.ts';

const alice = 51274745;
const bob = 371530974;
const offRoster = 314;
const baseline = '115 files: 1ec6b30e5b27bf2fb5703934c2c55e7f102823d8c2147a0aaee2109f77d59aac';
const memory = '/api/oauth/memory/';
const checkedCatalog = (settings: Parameters<typeof sql>[0]) => sql(settings, async client => {
  await client.query('SET search_path = pg_catalog');
  return requireOAuthMemory(client, 2);
});

function https(cert: Buffer, path: string, method: string, cookies = '', body?: string) {
  return call(cert, path, method, cookies, body);
}

function call(cert: Buffer, path: string, method: string, cookies: string, body?: string | Buffer,
  headers = {}, signal?: AbortSignal) {
  const url = new URL(path, oauthOrigin);
  return new Promise<{ status: number | undefined; text: string; cookies: string[]; cache?: string }>((resolve, reject) => {
    const req = request(url, { agent: false, ca: cert, method, signal,
      checkServerIdentity: (_, peer) => checkServerIdentity(url.hostname, peer),
      headers: { Cookie: cookies, Origin: oauthOrigin, ...(body === undefined ? {} : {
        'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
      }), ...headers },
    }, res => {
      let text = '';
      res.setEncoding('utf8').on('data', chunk => { text += chunk; }).on('error', reject).on('end', () =>
        resolve({ status: res.statusCode, text, cookies: res.headers['set-cookie'] ?? [], cache: res.headers['cache-control'] }));
    });
    req.once('error', reject);
    req.setTimeout(12_000, () => req.destroy(new Error('Controlled Memory HTTPS timeout')));
    req.end(body);
  });
}

async function frozenStage() {
  const input = process.env.C4_MEMORY_BASELINE;
  assert.ok(input && isAbsolute(input));
  const cwd = await realpath(input);
  const arena = await realpath(join(homedir(), 'arena/c4'));
  assert.ok(cwd.startsWith(`${arena}/`) && cwd !== await realpath('.'));
  assert.equal(execFileSync(process.execPath, ['tests/c4-candidate-id.ts'], { cwd, encoding: 'utf8' }).trim(), baseline);
  return cwd;
}

test('install and read OAuth Memory from the frozen note-free provision', { timeout: 120_000 }, async t => {
  const cwd = await frozenStage();
  await assertFree('0.0.0.0', 4434);
  const db = await disposablePostgres();
  try {
    const root = dirname(db.settingsFile);
    const keyFile = join(root, 'oauth.key'), key = randomBytes(32);
    await writeFile(keyFile, key, { flag: 'wx', mode: 0o600 });
    const env = { ...process.env, C4_DATABASE_FILE: db.settingsFile, C4_OAUTH_KEY_FILE: keyFile };
    const command = (root: string, args: string[], selectedKey = keyFile) => spawnSync(process.execPath,
      ['src/server/oauth-provision.ts', ...args], {
        cwd: root, env: { ...env, C4_OAUTH_KEY_FILE: selectedKey }, encoding: 'utf8', timeout: 12_000,
      });

    for (const args of [[], ['--upgrade-pending'], ['--upgrade-controls']]) {
      const result = command(cwd, args);
      assert.equal(result.status, 0, 'frozen OAuth provisioning must succeed');
      assert.equal(result.stderr, '');
    }
    const { rows } = await sql(db.settings, client => client.query(`SELECT relname FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relname LIKE 'c4_note%'`));
    assert.equal(rows.length, 0);
    const certFile = join(root, 'cert.pem'), tlsFile = join(root, 'key.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '1',
      '-subj', '/CN=controlled', '-addext', `subjectAltName=IP:${new URL(oauthOrigin).hostname}`,
      '-keyout', tlsFile, '-out', certFile], { timeout: 10_000, stdio: 'pipe' });
    const [cert, tlsKey] = await Promise.all([readFile(certFile), readFile(tlsFile)]);
    await t.test('a current member sees unavailable, not empty, before installation', async () => {
      const reads = await openOAuthWorkspaceReads(db.settings);
      const grants = await openOAuthGrantStore(db.settings, key, requireOAuthControlsSchema);
      try {
        const { secret } = await grants.commit(alice, 'synthetic_memory_grant');
        const provider = githubOAuth('C4SyntheticClient01', async (url, init) => {
          assert.ok(url === 'https://api.github.com/user' && init?.method === 'GET');
          return Response.json({ id: alice, login: 'synthetic' });
        });
        const app = await listenOAuth(reads, oauthAdmission(provider, grants, [alice, bob], reads.isMember), cert, tlsKey);
        try {
          const home = await https(cert, '/', 'GET');
          const browser = home.cookies[0].split(';')[0];
          const login = await https(cert, '/auth/device/recover', 'POST', `${browser}; __Host-c4-oauth-recovery=${secret}`);
          assert.equal(login.status, 200);
          const cookies = [browser, ...login.cookies.map(value => value.split(';')[0])].join('; ');
          const result = await https(cert, `${memory}list`, 'POST', cookies, '{}');
          assert.equal(result.status, 503, 'note-free Memory route must report unavailable');
          assert.equal(result.cache, 'private, no-store');
          assert.equal(result.text, '{"error":{"code":"memory_unavailable"}}');
        } finally {
          await app.close();
        }
      } finally {
        await grants.close();
      }
    });
    const query = (statement: string, values: unknown[] = []) =>
      sql(db.settings, client => client.query(statement, values));
    const install = (selectedKey?: string) => command(cwd, ['--install-memory'], selectedKey);
    const upgrade = (selectedKey?: string) => command('.', ['--upgrade-memory'], selectedKey);
    const refused = (result: ReturnType<typeof install>) => {
      assert.equal(result.status, 1);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, 'Private OAuth provision could not be confirmed.\n');
    };
    const actor = (id: number) => `github-${id}`;
    const snapshot = () => sql(db.settings, async client => {
      const content = [];
      for (const table of ['workspace', 'membership', 'session', 'turn', 'cutover', 'oauth_provision',
        'oauth_validation', 'oauth_pending', 'oauth_grant', 'oauth_recovery', 'oauth_key_check']) {
        content.push((await client.query(`SELECT to_jsonb(t) FROM public.c4_${table} t ORDER BY 1`)).rows);
      }
      for (const table of ['oauth_validation', 'oauth_pending']) {
        content.push((await client.query(`SELECT last_value, is_called FROM public.c4_${table}_ordinal_seq`)).rows);
      }
      content.push((await client.query(`SELECT c.relname, c.oid, c.relkind FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace ORDER BY c.relname`)).rows);
      return JSON.stringify(content);
    });
    await t.test('wrong key, active writer, drift and conflicting names refuse without adoption', async () => {
      const prior = await snapshot();
      const wrongKey = join(root, 'wrong.key');
      await writeFile(wrongKey, randomBytes(32), { flag: 'wx', mode: 0o600 });
      refused(install(wrongKey));
      const writer = await openOAuthGrantStore(db.settings, key, requireOAuthControlsSchema);
      try { refused(install()); } finally { await writer.close(); }
      await query('DELETE FROM public.c4_membership WHERE actor = $1', [actor(bob)]);
      refused(install());
      await query('INSERT INTO public.c4_membership VALUES (1,$1)', [actor(bob)]);
      await query('ALTER INDEX public.c4_one_pending_turn RENAME TO synthetic_drift');
      refused(install());
      await query('ALTER INDEX public.synthetic_drift RENAME TO c4_one_pending_turn');
      await query('CREATE SCHEMA c4_oauth_memory');
      refused(install());
      await query('DROP SCHEMA c4_oauth_memory');
      await query('CREATE TABLE public.c4_note (id int); INSERT INTO public.c4_note VALUES (1)');
      refused(install());
      assert.equal((await query('SELECT count(*)::int AS count FROM public.c4_note')).rows[0].count, 1);
      await query('DROP TABLE public.c4_note');
      assert.ok(await snapshot() === prior, 'refusals changed unrelated state');
      assert.equal((await query("SELECT to_regnamespace('c4_oauth_memory') AS ns")).rows[0].ns, null);
    });
    const prior = await snapshot();
    await t.test('operator explicitly installs empty Memory storage and never repeats', async () => {
      const result = install();
      assert.equal(result.status, 0, 'frozen provision must recognize the explicit offline installer');
      assert.equal(result.stdout, 'Private OAuth Memory installation confirmed.\n');
      assert.equal(result.stderr, '');
      refused(install());
      await db.restart();
      assert.deepEqual(await sql(db.settings, async client => {
        await client.query('BEGIN READ ONLY; SET LOCAL search_path = pg_catalog');
        return readOAuthMemory(client, { kind: 'list', before: null, creator: null }, actor(alice));
      }),
        { items: [], next: null });
      assert.deepEqual((await query(`SELECT last_value, is_called FROM c4_oauth_memory.c4_note_id_seq`)).rows,
        [{ last_value: '1', is_called: false }]);
      assert.ok(await snapshot() === prior, 'installer changed unrelated state');
    });
    await t.test('read-only pages, malformed input, authority loss and unsafe fields over real HTTPS', async readsTest => {
      await sql(db.settings, async client => {
        await client.query('BEGIN');
        for (let i = 1; i <= 21; i++) {
          const revision = i === 21 ? 21 : 1;
          const { rows } = await client.query(`INSERT INTO c4_oauth_memory.c4_note (workspace_id, creator, request_id, revision)
            VALUES (1,$1,$2,$3) RETURNING id`, [actor(alice), randomUUID(), revision]);
          assert.equal(rows[0].id, i);
          await client.query(`INSERT INTO c4_oauth_memory.c4_note_revision (note_id, revision, actor, title, body)
            SELECT $1, n, $2, 'Synthetic <b>literal</b> ' || n, $3 FROM generate_series(1,$4) n`,
          [i, actor(alice), '🐈'.repeat(i === 21 ? 4096 : 1), revision]);
        }
        await client.query('COMMIT');
      });
      await readsTest.test('upgrade preserves existing rows, identities and the sequence', async () => {
        const preserved = () => sql(db.settings, async client => JSON.stringify([
          (await client.query('SELECT to_jsonb(t) FROM c4_oauth_memory.c4_note t ORDER BY 1')).rows,
          (await client.query(`SELECT note_id, revision, actor, saved_at, encode(convert_to(title,'UTF8'),'hex') AS title,
            encode(convert_to(body,'UTF8'),'hex') AS body FROM c4_oauth_memory.c4_note_revision ORDER BY note_id, revision`)).rows,
          (await client.query('SELECT last_value, is_called FROM c4_oauth_memory.c4_note_id_seq')).rows,
          (await client.query(`SELECT relname, oid, relfilenode FROM pg_class WHERE relnamespace = 'c4_oauth_memory'::regnamespace
            AND relname <> 'c4_note_revision_author_request' ORDER BY relname`)).rows,
        ]));
        const original = await preserved();
        const other = await snapshot();
        refused(upgrade(join(root, 'wrong.key')));
        const writer = await openOAuthGrantStore(db.settings, key, requireOAuthControlsSchema);
        try { refused(upgrade()); } finally { await writer.close(); }
        await query('ALTER INDEX c4_oauth_memory.c4_note_pkey RENAME TO synthetic_drift');
        refused(upgrade());
        await query('ALTER INDEX c4_oauth_memory.synthetic_drift RENAME TO c4_note_pkey');
        await query('CREATE TABLE public.c4_note (id int); INSERT INTO public.c4_note VALUES (7)');
        refused(upgrade());
        assert.deepEqual((await query('SELECT id FROM public.c4_note')).rows, [{ id: 7 }]);
        await query('DROP TABLE public.c4_note');
        const marker = (await query(`SELECT obj_description('c4_oauth_memory'::regnamespace,'pg_namespace') AS marker`)).rows[0].marker;
        assert.ok(typeof marker === 'string' && /^OAuth Workspace Memory v1 [a-f0-9]{64}$/.test(marker));
        await query("COMMENT ON SCHEMA c4_oauth_memory IS 'substituted'");
        refused(upgrade());
        assert.equal((await query(`SELECT obj_description('c4_oauth_memory'::regnamespace,'pg_namespace') AS marker`)).rows[0].marker,
          'substituted');
        assert.ok(await snapshot() === other);
        // The fixture restores only its own deliberately substituted marker below.
        await query(`COMMENT ON SCHEMA c4_oauth_memory IS '${marker}'`);
        const result = upgrade();
        assert.equal(result.status, 0, 'candidate must recognize the explicit receipt upgrade');
        assert.equal(result.stdout, 'Private OAuth Memory receipt upgrade confirmed.\n');
        assert.equal(result.stderr, '');
        refused(upgrade());
        await db.restart();
        assert.equal(await checkedCatalog(db.settings), 2);
        assert.ok(await preserved() === original, 'receipt upgrade changed preexisting bytes or identities');
        assert.ok(await snapshot() === other, 'receipt upgrade changed unrelated data');
        assert.deepEqual((await query(`SELECT count(*)::int AS count FROM c4_oauth_memory.c4_note_revision
          WHERE request_id IS NOT NULL`)).rows, [{ count: 0 }]);
      });
      const reads = await openOAuthWorkspaceReads(db.settings);
      const openGrants = () => openOAuthGrantStore(db.settings, key, requireOAuthControlsSchema);
      let grantStore = await openGrants();
      const tokens = new Map<number, string>();
      const activity: number[] = [];
      let offset = 0;
      const provider = githubOAuth('C4SyntheticClient01', async (url, init) => {
        assert.ok(url === 'https://api.github.com/user' && init?.method === 'GET', 'unexpected provider request');
        const account = [alice, bob].find(id => new Headers(init.headers).get('authorization') === `Bearer synthetic_${id}`);
        assert.ok(account);
        activity.push(account);
        return Response.json({ id: account, login: 'synthetic' });
      });
      let app: Awaited<ReturnType<typeof listenOAuth>> | undefined;
      let delayValidation = false;
      const observedReads = { ...reads, memory(...[authority, operation, withinDeadline]: Parameters<typeof reads.memory>) {
        let checks = 0;
        return reads.memory(authority, operation, () => {
          if (delayValidation && ++checks === 3) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10_000);
          withinDeadline();
        });
      } };
      const serve = () => listenOAuth(observedReads, oauthAdmission(provider, grantStore, [alice, bob], reads.isMember, {
        now: () => Date.now() + offset,
        pause: (ms, signal) => delay(ms, undefined, { signal }),
      }), cert, tlsKey);
      const stopApp = async () => {
        try { await app?.close(); } finally { app = undefined; await grantStore.close(); }
      };
      try {
        for (const id of [alice, bob]) tokens.set(id, (await grantStore.commit(id, `synthetic_${id}`)).secret);
        const excluded = await grantStore.commit(offRoster, 'synthetic_excluded');
        await query('INSERT INTO public.c4_membership VALUES (1,$1)', [actor(offRoster)]);
        app = await serve();
        const signIn = async (id: number) => {
          const home = await https(cert, '/', 'GET');
          const browser = home.cookies[0].split(';')[0];
          const login = await https(cert, '/auth/device/recover', 'POST', `${browser}; __Host-c4-oauth-recovery=${tokens.get(id)}`);
          assert.equal(login.status, 200);
          return [browser, ...login.cookies.map(value => value.split(';')[0])].join('; ');
        };
        const a = await signIn(alice), b = await signIn(bob);
        const excludedBrowser = (await https(cert, '/', 'GET')).cookies[0].split(';')[0];
        const excludedCookies = `${excludedBrowser}; __Host-c4-oauth-recovery=${excluded.secret}`;
        const rejected = await https(cert, '/auth/device/recover', 'POST', excludedCookies);
        assert.ok(rejected.text === '{"status":"denied"}' && rejected.cookies.length === 0);
        const read = (action: string, cookies = a, body: string | Buffer = '{}', headers = {}, signal?: AbortSignal) =>
          call(cert, `${memory}${action}`, 'POST', cookies, body, headers, signal);
        const expect = async (response: ReturnType<typeof read>, status: number, code?: string) => {
          const observed = await response;
          assert.equal(observed.status, status);
          assert.deepEqual(observed.cookies, []);
          assert.equal(observed.cache, 'private, no-store');
          if (code) assert.ok(observed.text === JSON.stringify({ error: { code } }), 'private refusal must be generic');
          return observed.text;
        };
        const durable = await snapshot();
        const notes = () => sql(db.settings, async client => JSON.stringify([
          (await client.query('SELECT to_jsonb(t) FROM c4_oauth_memory.c4_note t ORDER BY 1')).rows,
          (await client.query('SELECT to_jsonb(t) FROM c4_oauth_memory.c4_note_revision t ORDER BY 1')).rows,
          (await client.query('SELECT last_value, is_called FROM c4_oauth_memory.c4_note_id_seq')).rows,
        ]));
        const saved = await notes();
        const draft = JSON.stringify({ requestId: randomUUID(), title: 'Denied while waiting', body: 'No note' });
        const writerWait = async (target: 'membership' | 'generation' | 'recovery') => {
          let saving: ReturnType<typeof read> | undefined;
          let restore: (() => Promise<unknown>) | undefined;
          try {
            await sql(db.settings, async client => {
              await client.query('BEGIN');
              const { rows: [{ pid }] } = await client.query('SELECT pg_backend_pid() AS pid');
              if (target === 'membership') {
                await client.query('SELECT 1 FROM public.c4_membership WHERE workspace_id = 1 AND actor = $1 FOR UPDATE', [actor(bob)]);
              } else {
                const table = target === 'generation' ? 'c4_oauth_grant' : 'c4_oauth_recovery';
                await client.query(`SELECT 1 FROM public.${table} WHERE account_id = $1 FOR UPDATE`, [bob]);
              }
              saving = read('create', b, draft);
              void saving.catch(() => {});
              const signal = AbortSignal.timeout(1_750);
              for (;;) {
                const { rows: [lock] } = await query(`SELECT EXISTS (SELECT FROM pg_stat_activity
                  WHERE application_name = 'c4-transcript-writer' AND $1::int = ANY(pg_blocking_pids(pid))) AS waiting`, [pid]);
                if (lock.waiting === true) break;
                await delay(20, undefined, { signal });
              }
              if (target === 'membership') {
                await client.query('DELETE FROM public.c4_membership WHERE workspace_id = 1 AND actor = $1', [actor(bob)]);
                restore = () => query('INSERT INTO public.c4_membership VALUES (1,$1)', [actor(bob)]);
              } else if (target === 'generation') {
                const { rows: [{ generation }] } = await client.query(
                  'SELECT generation FROM public.c4_oauth_grant WHERE account_id = $1', [bob]);
                await client.query('UPDATE public.c4_oauth_grant SET generation = gen_random_uuid() WHERE account_id = $1', [bob]);
                restore = () => query('UPDATE public.c4_oauth_grant SET generation = $2 WHERE account_id = $1', [bob, generation]);
              } else {
                const { rows: [{ digest, expires_ms, verifier }] } = await client.query(
                  'DELETE FROM public.c4_oauth_recovery WHERE account_id = $1 RETURNING digest, expires_ms, verifier', [bob]);
                restore = () => query('INSERT INTO public.c4_oauth_recovery VALUES ($1,$2,$3,$4)', [digest, bob, expires_ms, verifier]);
              }
              await client.query('COMMIT');
            });
            assert.ok(saving);
            const denied = await saving;
            assert.ok(denied.cache === 'private, no-store' && (
              denied.status === 403 && denied.text === '{"error":{"code":"memory_denied"}}' ||
              denied.status === 503 && denied.text === '{"error":{"code":"memory_unavailable"}}'),
            'a locked authority change must deny without disclosure');
            assert.ok(await notes() === saved);
          } finally {
            // Restore only the synthetic rows altered by this case.
            await restore?.();
          }
          assert.ok(await snapshot() === durable);
        };
        for (const target of ['membership', 'generation', 'recovery'] as const) await writerWait(target);
        const front = JSON.parse(await expect(read('list'), 200));
        assert.deepEqual(front.items.map((row: { id: number }) => row.id), Array.from({ length: 20 }, (_, i) => 21 - i));
        assert.equal(front.next, 2);
        assert.ok(await expect(read('list', b), 200) === JSON.stringify(front), 'member lists must match');
        const tail = JSON.parse(await expect(read('list', a, '{"before":2}'), 200));
        assert.deepEqual([tail.items.length, tail.items[0].id, tail.next], [1, 1, null]);
        assert.equal(await expect(read('list', b, '{"creator":"github-371530974"}'), 200), '{"items":[],"next":null}');
        for (const selector of [{ author: 'all' }, { author: 'me' }, { creator: null },
          { creator: actor(alice) }, { text: ' <b>literal</b> ' }, { author: 'me', text: ' <b>literal</b> ' }])
          assert.equal(await expect(read('list', a, JSON.stringify(selector)), 200), JSON.stringify(front));
        for (const selector of [{ author: 'me' }, { creator: 'github-9007199254740991' }, { text: 'LITERAL' },
          { text: ' <b>literal</b> 20' }, { author: 'me', text: 'literal' }]) {
          const cookies = 'author' in selector ? b : a;
          assert.equal(await expect(read('list', cookies, JSON.stringify(selector)), 200), '{"items":[],"next":null}');
        }
        assert.deepEqual(JSON.parse(await expect(read('list', a, JSON.stringify({ text: '🐈'.repeat(64) })), 200))
          .items.map((item: { id: number }) => item.id), [21]);
        assert.equal(await expect(read('list', a, '{}'.padEnd(2048)), 200), JSON.stringify(front));
        for (const invalid of ['{"author":"peer"}', '{"author":null}', '{"creator":null,"author":"all"}',
          '{"creator":"github-9007199254740992"}', '{"creator":"github-01"}', '{"text":null}', '{"text":5}',
          '{"text":" "}', '{"text":"\\u0000"}', '{"text":"\\ud800"}', '{"text":"a","text":"b"}',
          '{"text":"https://synthetic:private@example.invalid"}', '{"before":"1"}', '{"before":0}',
          '{"before":2147483648}', '{"before":1.0}', '{}'.padEnd(2049), JSON.stringify({ text: '🐈'.repeat(65) }),
          Buffer.concat([Buffer.from('{"text":"'), Buffer.from([0xc3, 0x28]), Buffer.from('"}')])])
          await expect(read('list', a, invalid), 400, 'invalid_request');
        await sql(db.settings, async client => {
          await client.query('BEGIN');
          await client.query(`INSERT INTO c4_oauth_memory.c4_note_revision (note_id,revision,actor,title,body)
            VALUES (1,2,$1,'New [.*] café','Projected after the first page')`, [actor(alice)]);
          await client.query('UPDATE c4_oauth_memory.c4_note SET revision = 2 WHERE id = 1');
          await client.query('COMMIT');
        });
        const filterPage = async (text: string) => JSON.parse(await expect(read('list', a,
          JSON.stringify({ text, before: front.next })), 200)).items.map((item: { id: number }) => item.id);
        assert.deepEqual(await filterPage(' [.*] café'), [1]);
        assert.deepEqual(await filterPage(' [.*] cafe\u0301'), []);
        assert.deepEqual(await filterPage('<b>literal</b>'), []);
        await query(`BEGIN; UPDATE c4_oauth_memory.c4_note SET revision = 1 WHERE id = 1;
          DELETE FROM c4_oauth_memory.c4_note_revision WHERE note_id = 1 AND revision = 2; COMMIT`);
        assert.deepEqual(await filterPage('<b>literal</b>'), [1]);
        const head = JSON.parse(await expect(read('detail', b, '{"id":21}'), 200)).note;
        assert.deepEqual(Object.keys(head).sort(), ['actor', 'body', 'canEdit', 'creator', 'id', 'revision', 'savedAt', 'title']);
        assert.equal(head.canEdit, false);
        assert.equal(JSON.parse(await expect(read('detail', a, '{"id":21}'), 200)).note.canEdit, true);
        const { rows: [{ request_id }] } = await query('SELECT request_id FROM c4_oauth_memory.c4_note WHERE id = 21');
        const originalInput = JSON.stringify({ operation: 'create', requestId: request_id,
          title: 'Synthetic <b>literal</b> 1', body: '🐈'.repeat(4096) });
        await expect(read('reconcile', b, originalInput), 404, 'memory_not_confirmed');
        assert.deepEqual(JSON.parse(await expect(read('reconcile', a, originalInput), 200)), { id: 21, revision: 1 });
        await expect(read('revise', b, JSON.stringify({
          requestId: randomUUID(), id: 21, prior: 21, title: 'Denied peer revision', body: 'No change',
        })), 404, 'memory_missing');
        assert.ok(head.revision === 21 && head.actor === actor(alice) && Array.from(head.body).length === 4096);
        const history = JSON.parse(await expect(read('history', b, '{"id":21}'), 200));
        assert.deepEqual(history.items.map((row: { revision: number }) => row.revision), Array.from({ length: 20 }, (_, i) => 21 - i));
        assert.equal(history.next, 2);
        const older = JSON.parse(await expect(read('history', b, '{"id":21,"before":2}'), 200));
        assert.deepEqual([older.items.length, older.items[0].revision, older.next], [1, 1, null]);
        await expect(read('detail', b, '{"id":2147483647}'), 404, 'memory_missing');
        await expect(read('history', b, '{"id":2147483647}'), 404, 'memory_missing');
        for (const invalid of ['{"id":0}', '{"id":2147483648}', '{"id":1.0}', '{"id":1,"id":2}', '{"id":1,"session":"synthetic"}',
          `{"id":1}${' '.repeat(256)}`]) await expect(read('detail', a, invalid), 400, 'invalid_request');
        await expect(read('list', a, '{"creator":"github-01"}'), 400, 'invalid_request');
        await expect(read('list', a, '{"query":"synthetic"}'), 400, 'invalid_request');
        await expect(read('list?note=1'), 404, 'invalid_request');
        await expect(https(cert, `${memory}list`, 'GET', a), 404, 'invalid_request');
        await expect(read('list', a, '{}', { 'X-Forwarded-Host': 'synthetic' }), 403, 'forbidden');
        await expect(read('list', a, '{}', { Origin: 'https://example.invalid' }), 403, 'forbidden');
        await expect(read('list', a, '{}', { Host: 'wrong.invalid:4434' }), 403, 'forbidden');
        await expect(read('list', `${a}; ${a.split('; ')[0]}`), 401, 'unauthorized');
        await expect(read('list', ''), 401, 'unauthorized');
        await expect(read('list', excludedCookies), 401, 'unauthorized');
        assert.ok(await snapshot() === durable && await notes() === saved, 'read paths changed durable state');
        assert.deepEqual(activity, [alice, bob]);

        const pending = async (action: () => ReturnType<typeof read>, mutate: () => Promise<unknown>,
          application = 'c4-oauth-workspace-reader', relation = 'c4_oauth_memory.c4_note_revision') => {
          let result: ReturnType<typeof read> | undefined;
          await sql(db.settings, async client => {
            await client.query('BEGIN');
            await client.query(`LOCK TABLE ${relation} IN ACCESS EXCLUSIVE MODE`);
            result = action();
            void result.catch(() => {});
            try {
              const signal = AbortSignal.timeout(1_750);
              for (;;) {
                const observed = await query(`SELECT EXISTS (SELECT FROM pg_stat_activity WHERE
                  application_name = $1 AND wait_event_type = 'Lock') AS waiting`, [application]);
                if (observed.rows[0].waiting === true) break;
                await delay(20, undefined, { signal });
              }
              await mutate();
            } finally {
              await client.query('ROLLBACK');
            }
          });
          assert.ok(result);
          return { result };
        };
        const blockedInput = JSON.stringify({ requestId: randomUUID(), title: 'Cancelled note', body: 'No write' });
        const expiredSave = await pending(() => read('create', a, blockedInput),
          async () => { offset = 300_001; }, 'c4-transcript-writer');
        await expect(expiredSave.result, 403, 'memory_denied');
        offset = 0;
        const cancelSave = new AbortController();
        const cancelledSave = await pending(() => read('create', a, blockedInput, {}, cancelSave.signal),
          async () => { cancelSave.abort(); }, 'c4-transcript-writer');
        await assert.rejects(cancelledSave.result, { name: 'AbortError' });
        await expect(read('list'), 200);
        assert.ok(await snapshot() === durable && await notes() === saved, 'authority loss must leave Memory unchanged');
        const lostBeforeSnapshot = await pending(() => read('list', b, '{"author":"me"}'),
          () => query('DELETE FROM public.c4_membership WHERE actor = $1', [actor(bob)]),
          'c4-oauth-workspace-reader', 'public.c4_oauth_provision');
        await expect(lostBeforeSnapshot.result, 403, 'memory_denied');
        await query('INSERT INTO public.c4_membership VALUES (1,$1)', [actor(bob)]);
        const removed = await pending(() => read('detail', b, '{"id":2147483647}'),
          () => query('DELETE FROM public.c4_membership WHERE actor = $1', [actor(bob)]));
        await expect(removed.result, 403, 'memory_denied');
        await expect(read('list', b), 403, 'memory_denied');
        await query('INSERT INTO public.c4_membership VALUES (1,$1)', [actor(bob)]);
        const expired = await pending(() => read('detail', a, '{"id":21}'), async () => { offset = 300_001; });
        await expect(expired.result, 403, 'memory_denied');
        await expect(read('list', a), 403, 'memory_denied');
        offset = 0;
        const disconnect = new AbortController();
        const abandoned = await pending(() => read('detail', a, '{"id":21}', {}, disconnect.signal),
          async () => { disconnect.abort(); });
        await assert.rejects(abandoned.result, { name: 'AbortError' });
        const recoveries = (await query(`SELECT digest,expires_ms,verifier FROM public.c4_oauth_recovery
          WHERE account_id = $1`, [bob])).rows;
        assert.ok(recoveries.length > 0);
        const recoveryLost = await pending(() => read('list', b, '{"author":"me","text":"absent"}'),
          () => query('DELETE FROM public.c4_oauth_recovery WHERE account_id = $1', [bob]));
        await expect(recoveryLost.result, 403, 'memory_denied');
        for (const { digest, expires_ms, verifier } of recoveries)
          await query('INSERT INTO public.c4_oauth_recovery VALUES ($1,$2,$3,$4)', [digest, bob, expires_ms, verifier]);
        const peerGeneration = (await query('SELECT generation FROM public.c4_oauth_grant WHERE account_id = $1', [bob])).rows[0].generation;
        const revoked = await pending(() => read('detail', b, '{"id":21}'), () => grantStore.disable(bob, peerGeneration));
        await expect(revoked.result, 403, 'memory_denied');
        assert.deepEqual(activity, [alice, bob]);

        await sql(db.settings, async client => {
          await client.query('BEGIN');
          await client.query(`INSERT INTO public.c4_membership VALUES (1,'legacy-test')`);
          await client.query(`INSERT INTO c4_oauth_memory.c4_note (workspace_id, creator, request_id, revision)
            VALUES (1,'legacy-test',$1,1)`, [randomUUID()]);
          await client.query(`INSERT INTO c4_oauth_memory.c4_note_revision (note_id, revision, actor, title, body)
            SELECT id, 1, creator, 'Synthetic attribution', 'literal' FROM c4_oauth_memory.c4_note WHERE creator = 'legacy-test'`);
          await client.query('COMMIT');
        });
        await expect(read('list'), 503, 'memory_unavailable');
        const frozen = await import(pathToFileURL(join(cwd, 'src/conversation/note-store.ts')).href) as
          typeof import('../src/conversation/note-store.ts');
        assert.equal(frozen.decodeMemoryInput('list', Buffer.from('{"author":"all"}'))?.kind, 'list');
        for (const selector of [{ author: 'me' }, { creator: actor(alice) }]) {
          const operation = frozen.decodeMemoryInput('list', Buffer.from(JSON.stringify(selector)));
          assert.ok(operation?.kind === 'list');
          await assert.rejects(sql(db.settings, async client => {
            await client.query('BEGIN READ ONLY; SET LOCAL search_path = pg_catalog');
            return frozen.readOAuthMemory(client, operation, actor(alice));
          }));
        }
        for (const selector of [{ author: 'me' }, { creator: actor(alice) }, { text: 'not present' }, { before: 2 }])
          await expect(read('list', a, JSON.stringify(selector)), 503, 'memory_unavailable');
        await query(`DELETE FROM c4_oauth_memory.c4_note_revision WHERE actor = 'legacy-test';
          DELETE FROM c4_oauth_memory.c4_note WHERE creator = 'legacy-test';
          DELETE FROM public.c4_membership WHERE actor = 'legacy-test'`);
        await query(`UPDATE c4_oauth_memory.c4_note_revision SET body = $1 WHERE note_id = 1`,
          ['github_pat_' + 's'.repeat(32)]);
        await expect(read('list'), 503, 'memory_unavailable'); // Refuse the lookahead row too.
        await query(`UPDATE c4_oauth_memory.c4_note_revision SET body = 'restored', title = $1 WHERE note_id = 1`,
          ['sk-' + 'k'.repeat(32)]);
        await expect(read('detail', a, '{"id":1}'), 503, 'memory_unavailable');
        await query(`UPDATE c4_oauth_memory.c4_note_revision SET title = 'Synthetic timestamp',
          saved_at = '10000-01-01 UTC' WHERE note_id = 1`);
        await expect(read('detail', a, '{"id":1}'), 503, 'memory_unavailable');
        await expect(read('list', a, '{"text":"absent"}'), 503, 'memory_unavailable');
        await query(`ALTER TABLE c4_oauth_memory.c4_note_revision DROP CONSTRAINT c4_note_revision_body_check;
          UPDATE c4_oauth_memory.c4_note_revision SET saved_at = now(), body = repeat('🐈',4097) WHERE note_id = 1`);
        await expect(read('list', a, '{"text":"absent"}'), 503, 'memory_unavailable');
        await query(`UPDATE c4_oauth_memory.c4_note_revision SET body = 'Restored fixture' WHERE note_id = 1;
          ALTER TABLE c4_oauth_memory.c4_note_revision ADD CONSTRAINT c4_note_revision_body_check
          CHECK (char_length(body) BETWEEN 1 AND 4096)`);
        assert.equal(await checkedCatalog(db.settings), 2);
        await query(`BEGIN; SET LOCAL session_replication_role = replica;
          DELETE FROM c4_oauth_memory.c4_note_revision WHERE note_id = 1; COMMIT`);
        await expect(read('list', a, '{"text":"absent"}'), 503, 'memory_unavailable');
        await query(`INSERT INTO c4_oauth_memory.c4_note_revision (note_id,revision,actor,title,body)
          SELECT id,1,creator,'Restored fixture','Current history' FROM c4_oauth_memory.c4_note WHERE id=1`);
        await query('ALTER INDEX c4_oauth_memory.c4_note_pkey RENAME TO synthetic_substitution');
        await expect(read('list'), 503, 'memory_unavailable');
        await query(`ALTER INDEX c4_oauth_memory.synthetic_substitution RENAME TO c4_note_pkey`);
        await sql(db.settings, async client => {
          await client.query('BEGIN');
          await client.query('LOCK TABLE c4_oauth_memory.c4_note_revision IN ACCESS EXCLUSIVE MODE');
          try { await expect(read('detail', a, '{"id":21}'), 503, 'memory_unavailable'); }
          finally { await client.query('ROLLBACK'); }
        });
        const create = { requestId: randomUUID(), title: '🐈'.repeat(120), body: '🐈'.repeat(4096) };
        const write = (op: string, value: object, cookies = a) => read(op, cookies, JSON.stringify(value));
        const beforeSaves = await snapshot();
        await expect(write('create', { ...create, unexpected: true }), 400, 'invalid_request');
        await expect(write('create', { ...create, body: 'x\ud800' }), 400, 'invalid_request');
        await expect(write('create', { ...create, body: 'sk-' + 'k'.repeat(32) }), 400, 'invalid_request');
        await expect(read('create', a, JSON.stringify(create).replace('"title":', '"body":"Duplicate","title":')),
          400, 'invalid_request');
        await expect(read('create', a, `${JSON.stringify(create)}${' '.repeat(32_768)}`), 400, 'invalid_request');
        const malformed = Buffer.concat([Buffer.from(JSON.stringify({ ...create, body: 'anchor' }).split('anchor')[0]),
          Buffer.from([0xc3, 0x28]), Buffer.from('"}')]);
        await expect(call(cert, `${memory}create`, 'POST', a, malformed), 400, 'invalid_request');
        await expect(write('create', create, ''), 401, 'unauthorized');
        const competingCreates = await Promise.all([write('create', create), write('create', create)]);
        assert.deepEqual(competingCreates.map(value => value.status).sort(), [200, 409]);
        const receipt = JSON.parse(competingCreates.find(value => value.status === 200)?.text ?? '');
        assert.deepEqual(Object.keys(receipt).sort(), ['id', 'revision']);
        assert.equal(receipt.revision, 1);
        const revise = { requestId: randomUUID(), id: receipt.id, prior: 1, title: '  Revision two  ', body: ' e\u0301\n' };
        const revised = { id: receipt.id, revision: 2 };
        const competingRevisions = await Promise.all([write('revise', revise), write('revise', revise)]);
        assert.deepEqual(competingRevisions.map(value => value.status).sort(), [200, 409]);
        assert.deepEqual(JSON.parse(competingRevisions.find(value => value.status === 200)?.text ?? ''), revised);
        await expect(write('revise', revise), 409, 'memory_conflict');
        await expect(write('revise', { ...revise, requestId: randomUUID() }), 409, 'memory_conflict');
        assert.deepEqual(JSON.parse(await expect(write('reconcile', { operation: 'create', ...create }), 200)), receipt);
        assert.deepEqual(JSON.parse(await expect(write('reconcile', { operation: 'revise', ...revise }), 200)), revised);
        await expect(write('reconcile', { operation: 'revise', ...revise, prior: 2 }), 409, 'memory_mismatch');
        await expect(write('reconcile', { operation: 'revise', ...revise, requestId: randomUUID() }), 404, 'memory_not_confirmed');
        const savedHistory = JSON.parse(await expect(write('history', { id: receipt.id }), 200));
        assert.equal(savedHistory.items[0].title, revise.title);
        assert.equal(savedHistory.items[0].body, revise.body);
        assert.equal(savedHistory.items[1].title, create.title);
        assert.equal(savedHistory.items[1].body, create.body);
        assert.ok(!JSON.stringify(savedHistory).includes('requestId') && await snapshot() === beforeSaves);

        const generation = (await query(`SELECT generation FROM public.c4_oauth_grant WHERE account_id = $1`, [alice])).rows[0].generation;
        const secret = tokens.get(alice);
        assert.ok(secret && typeof generation === 'string');
        const since = new Date().toISOString();
        const { rows: [backend] } = await query(`SELECT pid FROM pg_stat_activity WHERE datname = current_database()
          AND application_name = 'c4-transcript-writer'`);
        assert.ok(Number.isInteger(backend?.pid));
        const firstBody = `synthetic-diagnostic-body-${randomUUID()}`;
        const secondBody = `synthetic-diagnostic-other-${randomUUID()}`;
        const invalidWrites = [
          { title: 'a🐈', body: firstBody },
          { title: 'Diagnostic title', body: `${secondBody}${'x'.repeat(4096)}` },
        ];
        const appErrors: string[] = [];
        for (const text of invalidWrites) {
          await assert.rejects(grantStore.saveMemory({ secret, generation, accountId: alice, fresh: () => true },
            { kind: 'create', requestId: randomUUID(), ...text }), error => {
            if (error instanceof Error) appErrors.push(error.message);
            return error instanceof Error && error.message === 'Private OAuth storage unavailable';
          });
        }
        const pgDiagnostics = db.diagnostics(since);
        const failures = pgDiagnostics.split('\n').filter(line => line.includes(`[${backend.pid}]`) && line.includes('ERROR:'));
        assert.ok(failures.length === 2 && failures.some(line => line.includes('c4_note_revision_title_check')) &&
          failures.some(line => line.includes('c4_note_revision_body_check')), 'two correlated PostgreSQL failures required');
        assert.ok(appErrors.length === 2 && [firstBody, secondBody, 'Diagnostic title', 'a🐈'].every(sentinel =>
          !pgDiagnostics.includes(sentinel) && !appErrors.some(message => message.includes(sentinel))),
        'private diagnostics must not contain submitted values');

        await stopApp();
        const unsafe = await withWriterAckFault(openGrants, { async prepare(client) {
          await client.query('SET log_duration = on');
          const setting = await client.query("SELECT current_setting('log_duration') AS value");
          assert.equal(setting.rows[0].value, 'on');
        } });
        grantStore = unsafe.value;
        app = await serve();
        const unsafeCookies = await signIn(alice);
        const beforeUnsafe = await notes();
        await expect(write('create', { ...create, requestId: randomUUID() }, unsafeCookies), 503, 'memory_unavailable');
        assert.ok(await notes() === beforeUnsafe, 'unsafe writer must refuse without any mutation');
        assert.deepEqual((await query("SELECT current_setting('log_duration') AS value")).rows, [{ value: 'off' }]);
        await stopApp();

        async function loseAck(operation: 'create' | 'revise', payload: typeof create, after: 'INSERT 0 1' | 'UPDATE 1') {
          const fault = await withWriterAckFault(openGrants, { after });
          grantStore = fault.value;
          app = await serve();
          const current = await signIn(alice);
          fault.arm();
          await expect(write(operation, payload, current), 503, 'memory_unavailable');
          assert.ok(fault.dropped(), 'must drop actual committed response');
          await expect(write('reconcile', { operation, ...payload }, current), 503, 'memory_unavailable');
          await stopApp();
          await db.restart();
          grantStore = await openGrants();
          app = await serve();
          return signIn(alice);
        }
        const unknownCreate = { ...create, requestId: randomUUID(), title: 'Lost Create acknowledgment', body: 'Original bytes' };
        const afterCreate = await loseAck('create', unknownCreate, 'INSERT 0 1');
        const original = JSON.parse(await expect(write('reconcile', { operation: 'create', ...unknownCreate }, afterCreate), 200));
        assert.equal(original.revision, 1);
        await stopApp();
        const unknownRevise = { ...revise, id: original.id, requestId: randomUUID(), title: 'Lost Revise acknowledgment' };
        const afterRevise = await loseAck('revise', unknownRevise, 'UPDATE 1');
        const later = { ...unknownRevise, title: 'Later revision', prior: 2, requestId: randomUUID() };
        assert.deepEqual(JSON.parse(await expect(write('revise', later, afterRevise), 200)), { id: original.id, revision: 3 });
        assert.deepEqual(JSON.parse(await expect(write('reconcile', { operation: 'create', ...unknownCreate }, afterRevise), 200)),
          { id: original.id, revision: 1 });
        assert.deepEqual(JSON.parse(await expect(write('reconcile', { operation: 'revise', ...unknownRevise }, afterRevise), 200)),
          { id: original.id, revision: 2 });
        await expect(write('reconcile', { operation: 'revise', ...unknownRevise, id: receipt.id }, afterRevise), 409, 'memory_mismatch');
        await expect(write('reconcile', { operation: 'revise', ...unknownRevise, body: 'Changed bytes' }, afterRevise), 409, 'memory_mismatch');
        await expect(write('reconcile', { operation: 'create', ...unknownCreate, requestId: unknownRevise.requestId }, afterRevise),
          404, 'memory_not_confirmed');
        await sql(db.settings, async client => {
          await client.query('BEGIN');
          await client.query(`INSERT INTO c4_oauth_memory.c4_note_revision (note_id, revision, actor, title, body)
            SELECT $1, n, $2, 'Synthetic retained revision', 'Attribution fixture' FROM generate_series(4,50) n`,
          [original.id, actor(alice)]);
          await client.query('UPDATE c4_oauth_memory.c4_note SET revision = 50 WHERE id = $1', [original.id]);
          await client.query(`WITH new AS (INSERT INTO c4_oauth_memory.c4_note (workspace_id, creator, request_id, revision)
            SELECT 1, $1, gen_random_uuid(), 1 FROM generate_series(1, (1000 - (SELECT count(*) FROM c4_oauth_memory.c4_note))::int)
            RETURNING id)
            INSERT INTO c4_oauth_memory.c4_note_revision (note_id, revision, actor, title, body)
            SELECT id, 1, $1, 'Synthetic retained note', 'Attribution fixture' FROM new`, [actor(alice)]);
          await client.query('COMMIT');
        });
        const capacity = await notes();
        await expect(write('create', { ...unknownCreate, requestId: randomUUID() }, afterRevise), 409, 'memory_note_limit');
        await expect(write('revise', { ...later, requestId: randomUUID(), prior: 50 }, afterRevise), 409, 'memory_revision_limit');
        assert.ok(await notes() === capacity, 'capacity refusals must not alter stored rows or sequence');
        await sql(db.settings, async client => {
          await client.query('BEGIN');
          await client.query(`INSERT INTO c4_oauth_memory.c4_note_revision (note_id, revision, actor, title, body)
            SELECT n.id, r, n.creator, 'Synthetic retained history', 'History only'
            FROM c4_oauth_memory.c4_note n CROSS JOIN LATERAL generate_series(n.revision+1, 50) r`);
          await client.query(`UPDATE c4_oauth_memory.c4_note SET revision = 50;
            UPDATE c4_oauth_memory.c4_note_revision r SET
              title = repeat('🐈',119) || chr(128000 + r.note_id),
              body = repeat('🐈',4094) || chr(128000 + r.note_id) ||
                CASE WHEN r.note_id % 3 = 0 THEN '🧪' ELSE '💬' END
            WHERE revision = 50`);
          await client.query('COMMIT');
        });
        const footprint = () => sql(db.settings, async client => JSON.stringify((await client.query(`
          SELECT (SELECT count(*) FROM c4_oauth_memory.c4_note) AS heads,
                 (SELECT count(*) FROM c4_oauth_memory.c4_note_revision) AS revisions,
                 (SELECT last_value FROM c4_oauth_memory.c4_note_id_seq) AS sequence,
                 (SELECT md5(string_agg(md5(r::text),'' ORDER BY note_id, revision))
                   FROM c4_oauth_memory.c4_note_revision r) AS content`)).rows));
        const maximum = await footprint(), maxDurable = await snapshot(), maxActivity = [...activity];
        const elapsed: number[] = [];
        const maxRead = async (filter: object) => {
          const started = performance.now();
          const result = JSON.parse(await expect(write('list', filter, afterRevise), 200));
          elapsed.push(Math.round(performance.now() - started));
          return result;
        };
        assert.deepEqual(await maxRead({ text: '🐈'.repeat(63) + '🪵' }), { items: [], next: null });
        const first = await maxRead({ author: 'me', text: '🧪' });
        const second = await maxRead({ author: 'me', text: '🧪', before: first.next });
        for (const page of [first, second]) {
          assert.equal(page.items.length, 20);
          assert.equal(page.next, page.items.at(-1).id);
          assert.ok(page.items.every((item: { id: number; revision: number; title: string; body: string }) =>
            item.id % 3 === 0 && item.revision === 50 && Buffer.byteLength(item.title) === 480 && Buffer.byteLength(item.body) === 16384));
        }
        assert.ok(second.items[0].id < first.next);
        assert.ok(elapsed.every(ms => ms < 3000));
        let fetched = 0;
        const maxStore = () => sql(db.settings, async client => {
          await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
          await client.query("SET LOCAL statement_timeout = '2500ms'; SET LOCAL search_path = pg_catalog");
          return readOAuthMemory({ query: async <T extends Record<string, unknown>>(sql: string, values?: unknown[]) => {
            const result = await client.query<T>(sql, values);
            if (sql.includes('LEFT JOIN c4_oauth_memory.c4_note_revision')) {
              assert.equal(values, undefined);
              fetched = result.rowCount ?? 0;
            }
            return result;
          } }, { kind: 'list', before: null, creator: null, text: 'absent' }, actor(alice));
        });
        assert.deepEqual(await maxStore(), { items: [], next: null });
        assert.equal(fetched, 1000);
        const miss = { text: '🐈'.repeat(63) + '🪵' };
        delayValidation = true;
        try { await expect(write('list', miss, afterRevise), 503, 'memory_unavailable'); }
        finally { delayValidation = false; }
        assert.ok(await footprint() === maximum && await snapshot() === maxDurable, 'query changed stored state');
        await query(`WITH extra AS (INSERT INTO c4_oauth_memory.c4_note (workspace_id,creator,request_id,revision)
          VALUES (1,$1,gen_random_uuid(),1) RETURNING id)
          INSERT INTO c4_oauth_memory.c4_note_revision (note_id,revision,actor,title,body)
          SELECT id,1,$1,'Capacity overflow','Not a match' FROM extra`, [actor(alice)]);
        await expect(write('list', miss, afterRevise), 503, 'memory_unavailable');
        await assert.rejects(maxStore(), /Memory/);
        assert.equal(fetched, 1001);
        assert.deepEqual(activity, maxActivity);
        console.log(`Memory capacity: 1000 heads, 50 revisions each, miss/first/next ${elapsed.join('/')} ms; overflow fetched ${fetched}.`);
        await query('DROP TABLE c4_oauth_memory.c4_note_revision CASCADE');
        await expect(read('list', afterRevise), 503, 'memory_unavailable');
        db.assertQuiet(['Synthetic <b>literal</b>', 'github_pat_' + 's'.repeat(32), 'sk-' + 'k'.repeat(32),
          'synthetic_excluded', excluded.secret, ...tokens.values()]);
      } finally {
        try { await app?.close(); } finally { await grantStore.close(); }
      }
    });
  } finally {
    await db.close();
    await assertFree('192.168.1.55', 4434);
    await assertFree('127.0.0.1', 4435);
  }
});

test('frozen offline receipt upgrade still reports and verifies the exact catalog', { timeout: 45_000 }, async () => {
  const cwd = await frozenStage();
  const db = await disposablePostgres();
  try {
    const keyFile = join(dirname(db.settingsFile), 'oauth.key');
    await writeFile(keyFile, randomBytes(32), { flag: 'wx', mode: 0o600 });
    const env = { ...process.env, C4_DATABASE_FILE: db.settingsFile, C4_OAUTH_KEY_FILE: keyFile };
    const provision = (...args: string[]) => spawnSync(process.execPath, ['src/server/oauth-provision.ts', ...args],
      { cwd, env, encoding: 'utf8', timeout: 12_000 });
    for (const args of [[], ['--upgrade-pending'], ['--upgrade-controls'], ['--install-memory'], ['--upgrade-memory']]) {
      const result = provision(...args);
      assert.equal(result.status, 0);
      assert.equal(result.stderr, '');
      if (args[0] === '--upgrade-memory') assert.equal(result.stdout, 'Private OAuth Memory receipt upgrade confirmed.\n');
    }
    assert.equal(provision('--upgrade-memory').status, 1);
    assert.equal(await checkedCatalog(db.settings), 2);
  } finally {
    await db.close();
    await assertFree('127.0.0.1', 4435);
  }
});
