import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { openWorkspaceStore } from '../src/conversation/workspace-store.ts';
import { assertFree, disposablePostgres, sql } from './c4-postgres.ts';

test('serialized workspace notes on actual PostgreSQL', { timeout: 60_000 }, async () => {
  const db = await disposablePostgres();
  let store: Awaited<ReturnType<typeof openWorkspaceStore>> | undefined;
  try {
    const init = spawnSync(process.execPath, ['src/conversation/transcript-import.ts', '--init'], {
      env: { ...process.env, C4_DATABASE_FILE: db.settingsFile }, timeout: 12_000,
    });
    assert.equal(init.status, 0, 'explicit notes schema initialization');
    store = await openWorkspaceStore(db.settings);
    const execute = store.notes.execute;
    const create = (actor: string, requestId: string, body = '  Literal %_ and <em>text</em>  ') =>
      execute(actor, 'create', { requestId, title: '  Example note  ', body }, () => true);
    const edit = (actor: string, id: number, prior: number, body: string) =>
      execute(actor, 'edit', { id, prior, title: 'Edited note', body }, () => true);
    const requestId = randomUUID();
    const [first, repeat, conflict, bob] = await Promise.all([
      create('alice', requestId), create('alice', requestId), create('alice', requestId, 'Different'),
      create('bob', requestId),
    ]);
    assert.deepEqual(repeat, first);
    assert.equal(conflict, 'note_conflict');
    assert.ok(typeof first === 'object' && 'id' in first && typeof bob === 'object' && 'id' in bob);
    assert.notEqual(first.id, bob.id);
    assert.equal(first.revision, 1);
    assert.equal(first.actor, 'alice');
    assert.equal(first.title, 'Example note');
    assert.equal(first.body, 'Literal %_ and <em>text</em>');
    assert.ok(Number.isFinite(Date.parse(first.savedAt)));
    assert.equal(await edit('bob', first.id, 1, 'Not permitted'), 'forbidden');
    const results = await Promise.all([edit('alice', first.id, 1, 'CaseSensitive'), edit('alice', first.id, 1, 'Stale')]);
    assert.equal(results[1], 'note_conflict');
    for (let prior = 2; prior < 50; ++prior) {
      assert.equal(typeof await edit('alice', first.id, prior, 'CaseSensitive'), 'object');
    }
    assert.equal(await edit('alice', first.id, 50, 'Too many'), 'revision_limit');
    const noteHistory = async (before?: number) => {
      const result = await execute('bob', 'history', { id: first.id, before }, () => true);
      assert.ok(typeof result === 'object' && 'items' in result);
      return result;
    };
    const rows = [];
    for (let before: number | null | undefined = undefined; before !== null;) {
      const page = await noteHistory(before);
      rows.push(...page.items);
      before = page.next;
    }
    assert.deepEqual(rows.map(row => row.revision), Array.from({ length: 50 }, (_, i) => 50 - i));
    assert.ok(rows.every(row => row.actor === 'alice' && Number.isFinite(Date.parse(row.savedAt))));
    const { id: _, ...original } = first;
    assert.deepEqual(rows.at(-1), original);
    const list = async (body: Record<string, unknown>) => {
      const result = await execute('bob', 'list', body, () => true);
      assert.ok(typeof result === 'object' && 'items' in result);
      return result;
    };
    assert.deepEqual((await list({ creator: 'alice', query: '%_' })).items, []);
    assert.equal((await list({ creator: 'bob', query: '%_' })).items.length, 1);
    assert.deepEqual((await list({ query: 'casesensitive' })).items, []);
    assert.equal((await list({ query: 'CaseSensitive' })).items.length, 1);
    await sql(db.settings, client => client.query(`WITH added AS (
      INSERT INTO public.c4_note (workspace_id, creator, request_id, revision)
      SELECT 1, 'alice', gen_random_uuid(), 1 FROM generate_series(1, 998) RETURNING id
    ) INSERT INTO public.c4_note_revision (note_id, revision, actor, title, body)
      SELECT id, 1, 'alice', 'Synthetic title', 'Synthetic body' FROM added`));
    assert.equal(await create('alice', randomUUID()), 'note_limit');
    assert.deepEqual(await create('alice', requestId), first);
    assert.equal(await create('alice', requestId, 'Different'), 'note_conflict');
    const ids: number[] = [];
    for (let before: number | null | undefined = undefined; before !== null;) {
      const page = await list({ creator: 'alice', before });
      assert.ok(page.items.length <= 20);
      for (const item of page.items) {
        assert.ok('id' in item && 'canEdit' in item && item.canEdit === false);
        ids.push(item.id);
      }
      before = page.next;
    }
    assert.equal(ids.length, 999);
    assert.ok(ids.every((id, index) => index === 0 || ids[index - 1] > id));
    assert.equal((await list({ creator: 'bob' })).items.length, 1, 'filter before limit');
    assert.equal(await execute('mallory', 'read', { id: first.id }, () => true), 'forbidden');
    await sql(db.settings, async client => {
      await client.query('BEGIN');
      await client.query('LOCK TABLE public.c4_note IN ACCESS EXCLUSIVE MODE');
      await assert.rejects(() => list({}), { message: 'Private workspace storage unavailable' });
    });
    await assert.rejects(() => list({}), { message: 'Private workspace storage unavailable' });
    db.assertQuiet(['Literal %_', 'CaseSensitive', 'Synthetic body']);
  } finally {
    try { await store?.close(); } finally { await db.close(); }
    await assertFree('127.0.0.1', 4435);
  }
});
