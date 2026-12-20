import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { installNotes } from '../src/conversation/note-store.ts';
import { acquireWriter } from '../src/conversation/snapshot-store.ts';
import { installQueueSchema, openWorkspaceStore } from '../src/conversation/workspace-store.ts';
import { arenaScratch, assertFree, disposablePostgres, sql } from './c4-postgres.ts';
import { nativeId, seedReleased } from './c4-upgrade-v04.ts';

const exec = promisify(execFile);
const runImport = (settingsFile: string, preload?: string) =>
  exec(process.execPath, [...(preload ? [`--import=${preload}`] : []), 'src/conversation/transcript-import.ts'], {
    timeout: 12_000,
    env: { ...process.env, C4_DATABASE_FILE: settingsFile, C4_IMPORT_OWNER_FILE: undefined, C4_IMPORT_SOURCE_FILE: undefined },
  });
const refused = { code: 1, stdout: '', stderr: 'Hosted workspace operation could not be confirmed (private inputs or destination).\n' };

test('explicit artifact upgrade preserves the populated released v3 schema', { timeout: 90_000 }, async t => {
  const db = await disposablePostgres();
  const { settings, settingsFile } = db;
  const query = (statement: string) => sql(settings, client => client.query(statement));
  try {
    await sql(settings, client => seedReleased(client, true));
    const writer = await acquireWriter(settings);
    try {
      await writer.query('BEGIN');
      const { rows: [cutover] } = await writer.query<{ source_digest: string }>('SELECT source_digest FROM public.c4_cutover');
      await installQueueSchema(writer, 'upgrade', randomUUID(), cutover.source_digest);
      await installNotes(writer, 'upgrade', randomUUID());
      await writer.query(`INSERT INTO public.c4_turn (workspace_id, session_id, position, author, prompt, status)
        VALUES (1, $1, 4, 'alice', 'synthetic running', 'pending'), (1, $1, 5, 'bob', 'synthetic waiting', 'pending')`, [nativeId]);
      await writer.query(`INSERT INTO public.c4_attempt (session_id, position, author, request_id, state, send_intent, fence)
        SELECT session_id, position, author, gen_random_uuid(), CASE WHEN position = 4 THEN 'running' ELSE 'queued' END,
          position = 4, CASE WHEN position = 4 THEN gen_random_uuid() END
        FROM public.c4_turn WHERE position >= 4;
        UPDATE public.c4_execution SET (attempt_id, fence, retirement_epoch) =
          (SELECT id, fence, gen_random_uuid() FROM public.c4_attempt WHERE state = 'running')`);
      await writer.query(`INSERT INTO public.c4_note (workspace_id, creator, request_id, revision)
        VALUES (1, 'alice', gen_random_uuid(), 2);
        INSERT INTO public.c4_note_revision (note_id, revision, actor, title, body)
        VALUES (1, 1, 'alice', 'First revision', E'synthetic\\tfirst\\n🦔'), (1, 2, 'alice', 'Second revision', E'synthetic\\nsecond');
        COMMIT`);
    } finally { await writer.close(); }
    const compareState = async () => sql(settings, async client => {
      await client.query('BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ');
      const rows = [];
      for (const table of ['c4_membership', 'c4_session', 'c4_turn', 'c4_cutover', 'c4_transcript', 'c4_queue_upgrade',
        'c4_attempt', 'c4_execution', 'c4_notes_upgrade', 'c4_note', 'c4_note_revision']) {
        rows.push((await client.query(`SELECT row_to_json(t)::text COLLATE "C" AS data FROM public.${table} t ORDER BY 1`)).rows);
      }
      return rows;
    });
    const before = await compareState();
    const refuse = () => assert.rejects(runImport(settingsFile), refused);
    await assert.rejects(openWorkspaceStore(settings), { message: 'Private workspace storage unavailable' });
    const busy = await acquireWriter(settings);
    try { await refuse(); } finally { await busy.close(); }
    await query(`CREATE FUNCTION public.c4_test_fail() RETURNS event_trigger LANGUAGE plpgsql AS $$
      BEGIN IF to_regclass('public.c4_artifact') IS NOT NULL THEN RAISE EXCEPTION 'synthetic DDL failure'; END IF; END $$;
      CREATE EVENT TRIGGER c4_test_fail ON ddl_command_end EXECUTE FUNCTION public.c4_test_fail()`);
    try { await refuse(); } finally { await query('DROP EVENT TRIGGER c4_test_fail; DROP FUNCTION public.c4_test_fail()'); }
    assert.equal((await query('SELECT version FROM public.c4_workspace')).rows[0].version, 3);
    assert.equal((await query(`SELECT to_regclass('public.c4_artifact_upgrade') IS NULL AS clean`)).rows[0].clean, true);
    db.backup();
    await t.test('lost acknowledgement cannot confirm a different valid marker', async () => {
      const clone = db.restoreBackup();
      const root = await arenaScratch('artifact-ack');
      try {
        const cloneInput = join(root, 'database.json');
        await writeFile(cloneInput, JSON.stringify(clone), { mode: 0o600, flag: 'wx' });
        const fault = new URL('./c4-artifacts-ack.ts', import.meta.url).href;
        await assert.rejects(runImport(cloneInput, fault), refused);
        assert.equal((await runImport(cloneInput)).stdout.trim(), 'Hosted workspace already at version 4.');
        await sql(clone, client => client.query('DROP INDEX public.c4_artifact_session_order'));
        await assert.rejects(runImport(cloneInput), refused);
        await assert.rejects(openWorkspaceStore(clone), { message: 'Private workspace storage unavailable' });
      } finally { await rm(root, { recursive: true, force: true }); }
    });
    const ackFault = new URL('./c4-postgres-ack-preload.ts', import.meta.url).href;
    assert.equal((await runImport(settingsFile, ackFault)).stdout.trim(), 'Hosted workspace change confirmed.');
    assert.equal((await query('SELECT version FROM public.c4_workspace')).rows[0].version, 4);
    assert.ok(JSON.stringify(await compareState()) === JSON.stringify(before), 'released rows and bytes preserved');
    const store = await openWorkspaceStore(settings);
    try {
      assert.ok(await store.read('alice', nativeId), 'released session is readable');
      const other = await store.create('alice');
      const cap = await store.create('alice');
      assert.ok(other && cap);
      const execute = (actor: string, action: 'create' | 'detail' | 'list', input: Record<string, unknown>) =>
        store.artifacts.execute(actor, action, input, () => true);
      const payload = { sessionId: nativeId, requestId: randomUUID(), title: ' Exact artifact ', body: ' \tsynthetic 🦔\n ' };
      const save = (actor: string, fields: Partial<typeof payload> = {}) => execute(actor, 'create', { ...payload, ...fields });
      let origin: string | undefined;
      await t.test('key races retain immutable bytes and original author', async () => {
        const [first, repeat, conflict, independent] = await Promise.all([
          save('alice'), save('alice'), save('alice', { sessionId: other.id }), save('bob'),
        ]);
        assert.ok(typeof first === 'object' && 'id' in first);
        assert.ok(typeof independent === 'object' && 'id' in independent);
        origin = first.id;
        assert.deepEqual(repeat, first);
        assert.equal(conflict, 'artifact_conflict');
        assert.equal(await save('alice', { body: `${payload.body} ` }), 'artifact_conflict');
        assert.notEqual(independent.id, first.id);
        assert.equal(first.author, 'alice');
        assert.equal(independent.author, 'bob');
        assert.equal(await execute('mallory', 'detail', { id: first.id, sessionId: nativeId }), 'forbidden');
        assert.equal(await execute('bob', 'detail', { id: first.id, sessionId: other.id }), 'not_found');
        assert.equal(await execute('bob', 'list', { before: first.id, sessionId: other.id }), 'invalid_request');
        assert.deepEqual(await execute('bob', 'detail', { id: first.id, sessionId: nativeId }), { ...first, body: payload.body });
      });
      const fill = (session: string, count: number) => sql(settings, client => client.query(`INSERT INTO public.c4_artifact
        (id, workspace_id, session_id, author, request_id, title, body)
        SELECT gen_random_uuid(), 1, $1, 'alice', gen_random_uuid(), 'Capacity fixture', 'Synthetic text'
        FROM generate_series(1, $2::int)`, [session, count]));
      await t.test('stable page anchors and final slots at both capacity bounds', async () => {
        assert.ok(origin);
        await fill(nativeId, 23);
        const list = (before?: string) => execute('bob', 'list', { sessionId: nativeId, ...(before ? { before } : {}) });
        const page = await list();
        assert.ok(typeof page === 'object' && 'items' in page && page.next);
        assert.equal(page.items.length, 20);
        assert.ok(page.items.every(item => !Object.hasOwn(item, 'body')));
        await fill(nativeId, 1);
        const earlier = await list(page.next);
        assert.ok(typeof earlier === 'object' && 'items' in earlier);
        const ordered = (await query(`SELECT id FROM public.c4_artifact ORDER BY ordinal DESC OFFSET 1`)).rows;
        assert.deepEqual([...page.items, ...earlier.items].map(item => item.id), ordered.map(row => row.id));
        await fill(nativeId, 23);
        const competing = (sessionId: string) => Promise.all([
          save('bob', { sessionId, requestId: randomUUID() }), save('alice', { sessionId, requestId: randomUUID() }),
        ]);
        const final = await competing(nativeId);
        assert.equal(final.filter(result => result === 'artifact_limit').length, 1);
        assert.equal((await query('SELECT count(*)::int AS count FROM public.c4_artifact')).rows[0].count, 50);
        for (let i = 0; i < 19; ++i) {
          const session = await store.create('alice');
          assert.ok(session);
          await fill(session.id, i === 18 ? 49 : 50);
        }
        const workspaceFinal = await Promise.all([
          save('alice', { sessionId: cap.id, requestId: randomUUID() }),
          save('bob', { sessionId: other.id, requestId: randomUUID() }),
        ]);
        assert.equal(workspaceFinal.filter(result => result === 'artifact_limit').length, 1);
        assert.equal((await query('SELECT count(*)::int AS count FROM public.c4_artifact')).rows[0].count, 1000);
        const retry = await save('alice');
        assert.ok(typeof retry === 'object' && 'id' in retry && retry.id === origin);
        assert.equal(await save('alice', { sessionId: other.id }), 'artifact_conflict');
      });
      await t.test('secret-shaped projections fail without partial results', async () => {
        await sql(settings, client => client.query('UPDATE public.c4_artifact SET title = $1 WHERE id = $2',
          ['ghp_' + 'S'.repeat(36), origin]));
        const anchor = (await query('SELECT id FROM public.c4_artifact WHERE ordinal = 3')).rows[0].id;
        assert.equal(await execute('bob', 'list', { sessionId: nativeId, before: anchor }), 'artifact_text_refused');
        assert.equal(await execute('bob', 'detail', { sessionId: nativeId, id: origin }), 'artifact_text_refused');
        assert.equal(await save('alice'), 'artifact_text_refused');
      });
    } finally { await store.close(); }
    const artifactRows = () => query('SELECT id, request_id FROM public.c4_artifact ORDER BY ordinal');
    const saved = (await artifactRows()).rows;
    assert.equal((await runImport(settingsFile)).stdout.trim(), 'Hosted workspace already at version 4.');
    assert.deepEqual((await artifactRows()).rows, saved);
    await query('DELETE FROM public.c4_artifact_upgrade');
    await refuse();
    await assert.rejects(openWorkspaceStore(settings), { message: 'Private workspace storage unavailable' });
    assert.deepEqual((await artifactRows()).rows, saved);
  } finally {
    await db.close();
    await assertFree('127.0.0.1', 4435);
  }
});
