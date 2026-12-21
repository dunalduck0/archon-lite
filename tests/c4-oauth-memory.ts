import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { request } from 'node:https';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { checkServerIdentity } from 'node:tls';
import test from 'node:test';
import { openOAuthGrantStore } from '../src/conversation/oauth-grant-store.ts';
import { openOAuthWorkspaceReads } from '../src/conversation/workspace-store.ts';
import { oauthAdmission } from '../src/server/oauth-admission.ts';
import { listenOAuth, oauthOrigin } from '../src/server/oauth-http.ts';
import { requireOAuthControlsSchema } from '../src/server/oauth-pending-requests.ts';
import { githubOAuth } from '../src/server/oauth-provider.ts';
import { assertFree, disposablePostgres, sql } from './c4-postgres.ts';

const alice = 51274745;
const bob = 371530974;
const offRoster = 314;
const baseline = '114 files: fb6bad6cf5eff5ed7530990a6ff34a25ea6c325f98ca976d559359ab5cbf5b65';
const memory = '/api/oauth/memory/';

function https(cert: Buffer, path: string, method: string, cookies = '', body?: string) {
  return call(cert, path, method, cookies, body);
}

function call(cert: Buffer, path: string, method: string, cookies: string, body?: string,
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

test('install and read OAuth Memory from the frozen note-free provision', { timeout: 90_000 }, async t => {
  const input = process.env.C4_MEMORY_BASELINE;
  assert.ok(input && isAbsolute(input));
  const cwd = await realpath(input);
  const arena = await realpath(join(homedir(), 'arena/c4'));
  assert.ok(cwd.startsWith(`${arena}/`) && cwd !== await realpath('.'));
  assert.equal(execFileSync(process.execPath, ['tests/c4-candidate-id.ts'], { cwd, encoding: 'utf8' }).trim(), baseline);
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
        const provider = githubOAuth(async (url, init) => {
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
    const install = (selectedKey?: string) => command('.', ['--install-memory'], selectedKey);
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
      assert.equal(result.status, 0, 'candidate must recognize the explicit offline installer');
      assert.equal(result.stdout, 'Private OAuth Memory installation confirmed.\n');
      assert.equal(result.stderr, '');
      refused(install());
      await db.restart();
      const reads = await openOAuthWorkspaceReads(db.settings);
      assert.deepEqual(await reads.memory(actor(alice), { kind: 'list', before: null, creator: null }),
        { items: [], next: null });
      assert.deepEqual((await query(`SELECT last_value, is_called FROM c4_oauth_memory.c4_note_id_seq`)).rows,
        [{ last_value: '1', is_called: false }]);
      assert.ok(await snapshot() === prior, 'installer changed unrelated state');
    });
    await t.test('read-only pages, malformed input, authority loss and unsafe fields over real HTTPS', async () => {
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
      const reads = await openOAuthWorkspaceReads(db.settings);
      const grantStore = await openOAuthGrantStore(db.settings, key, requireOAuthControlsSchema);
      const tokens = new Map<number, string>();
      const activity: number[] = [];
      let offset = 0;
      const provider = githubOAuth(async (url, init) => {
        assert.ok(url === 'https://api.github.com/user' && init?.method === 'GET', 'unexpected provider request');
        const account = [alice, bob].find(id => new Headers(init.headers).get('authorization') === `Bearer synthetic_${id}`);
        assert.ok(account);
        activity.push(account);
        return Response.json({ id: account, login: 'synthetic' });
      });
      let app: Awaited<ReturnType<typeof listenOAuth>> | undefined;
      try {
        for (const id of [alice, bob]) tokens.set(id, (await grantStore.commit(id, `synthetic_${id}`)).secret);
        const excluded = await grantStore.commit(offRoster, 'synthetic_excluded');
        await query('INSERT INTO public.c4_membership VALUES (1,$1)', [actor(offRoster)]);
        app = await listenOAuth(reads, oauthAdmission(provider, grantStore, [alice, bob], reads.isMember, {
          now: () => Date.now() + offset,
          pause: (ms, signal) => delay(ms, undefined, { signal }),
        }), cert, tlsKey);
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
        const read = (action: string, cookies = a, body = '{}', headers = {}, signal?: AbortSignal) =>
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
        const front = JSON.parse(await expect(read('list'), 200));
        assert.deepEqual(front.items.map((row: { id: number }) => row.id), Array.from({ length: 20 }, (_, i) => 21 - i));
        assert.equal(front.next, 2);
        assert.ok(await expect(read('list', b), 200) === JSON.stringify(front), 'member lists must match');
        const tail = JSON.parse(await expect(read('list', a, '{"before":2}'), 200));
        assert.deepEqual([tail.items.length, tail.items[0].id, tail.next], [1, 1, null]);
        assert.equal(await expect(read('list', b, '{"creator":"github-371530974"}'), 200), '{"items":[],"next":null}');
        const head = JSON.parse(await expect(read('detail', b, '{"id":21}'), 200)).note;
        assert.deepEqual(Object.keys(head).sort(), ['actor', 'body', 'creator', 'id', 'revision', 'savedAt', 'title']);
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

        const pending = async (action: () => ReturnType<typeof read>, mutate: () => Promise<unknown>) => {
          let result: ReturnType<typeof read> | undefined;
          await sql(db.settings, async client => {
            await client.query('BEGIN');
            await client.query('LOCK TABLE c4_oauth_memory.c4_note_revision IN ACCESS EXCLUSIVE MODE');
            result = action();
            void result.catch(() => {});
            try {
              const signal = AbortSignal.timeout(1_750);
              for (;;) {
                const observed = await query(`SELECT EXISTS (SELECT FROM pg_stat_activity WHERE
                  application_name = 'c4-oauth-workspace-reader' AND wait_event_type = 'Lock') AS waiting`);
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
        assert.ok(await expect(read('list', a, '{"creator":"github-51274745"}'), 200) === JSON.stringify(front),
          'creator filtering must precede the limit and projection');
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
        await query('ALTER INDEX c4_oauth_memory.c4_note_pkey RENAME TO synthetic_substitution');
        await expect(read('list'), 503, 'memory_unavailable');
        await query(`ALTER INDEX c4_oauth_memory.synthetic_substitution RENAME TO c4_note_pkey`);
        await sql(db.settings, async client => {
          await client.query('BEGIN');
          await client.query('LOCK TABLE c4_oauth_memory.c4_note_revision IN ACCESS EXCLUSIVE MODE');
          try { await expect(read('detail', a, '{"id":21}'), 503, 'memory_unavailable'); }
          finally { await client.query('ROLLBACK'); }
        });
        await query('DROP TABLE c4_oauth_memory.c4_note_revision CASCADE');
        await expect(read('list'), 503, 'memory_unavailable');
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
