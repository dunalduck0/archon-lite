import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { APPROVED_TOOLBOX_SQL_TEMPLATES as sql, ConfigError } from '../../../src/shared/index.js';
import { createEncryptedBackup, openStorage, runMigrations } from '../../../src/storage/index.js';
import { actor, cluster, docker, repo, roles, sessionInput } from './fixture.js';

let db: Awaited<ReturnType<typeof cluster>>;
let store: Awaited<ReturnType<typeof openStorage>>;
beforeAll(async () => {
  db = await cluster();
  store = await openStorage(db.config, () => { throw new Error('unexpected lock loss'); });
});
afterAll(async () => { await store?.close(); await db?.dispose(); });

it('A-05: all four SCRAM roles lack admin access and privileged role dumps', async () => {
  const admin = await db.connect();
  expect((await admin.query(`SELECT count(*)::int AS n FROM pg_authid
    WHERE rolname=ANY($1) AND rolpassword LIKE 'SCRAM-SHA-256$%'`, [roles])).rows[0].n).toBe(4);
  for (const role of roles) {
    await expect(db.connect(role, randomBytes(16).toString('hex'))).rejects.toMatchObject({ code: '28P01' });
    const c = await db.connect(role);
    await expect(c.query('SET ROLE archon_admin')).rejects.toMatchObject({ code: '42501' });
    await expect(c.query('SET ROLE archon_owner')).rejects.toMatchObject({ code: '42501' });
    await expect(db.connect(role, undefined, 'template1')).rejects.toMatchObject({ code: '42501' });
    await c.query('SET default_transaction_read_only=off');
    for (const table of ['audit_log', 'memory_revisions']) {
      for (const stmt of [`DELETE FROM ${table}`, `UPDATE ${table} SET created_at=now()`, `TRUNCATE ${table}`]) {
        await expect(c.query(stmt)).rejects.toMatchObject({ code: '42501' });
      }
    }
    await expect(c.query('SELECT * FROM pg_authid')).rejects.toMatchObject({ code: '42501' });
    const dump = spawnSync('docker', ['exec', '-i', db.name, 'sh', '-ec',
      `umask 077; export PGPASSFILE=$(mktemp /dev/shm/pass.XXXXXX); trap 'rm "$PGPASSFILE"' EXIT
       cat >"$PGPASSFILE"; pg_dumpall --roles-only -h 127.0.0.1 -U "$1"`, 'dump', role],
    { input: `*:*:*:${role}:${db.runtime[role].password}\n`, encoding: 'utf8' });
    expect(dump.status).not.toBe(0);
    expect(dump.stderr).toMatch(/permission denied.*pg_authid/i);
  }
});

it('A-05: six barrier views support fixed templates and joins without leaking candidate contents', async () => {
  const read = await db.connect('archon_search_mcp_ro');
  const views = ['v_sessions', 'v_session_events', 'v_searchable_messages', 'v_memories', 'v_review_runs', 'v_pr_watches'];
  const barriers = await read.query(`SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace
    AND reloptions @> ARRAY['security_barrier=true']`);
  expect(barriers.rows.map(row => row.relname).sort()).toEqual(views.sort());
  await read.query(`SELECT * FROM ${views.join(' CROSS JOIN ')} LIMIT 1`);
  const s = await store.createSession(sessionInput);
  await store.createMemory({ sessionId: s.sessionId, githubRepoId: repo, title: 'hidden', content: 'invalid-int',
    actorUserId: actor, writeAuthorization: { source: 'human_ui', actorUserId: actor } });
  expect((await read.query('SELECT * FROM v_memories WHERE content::int=1')).rows).toEqual([]);
  await read.query(sql.list_sessions, [[repo], null, null, null, null, null, 1]);
  await read.query(sql.get_session_events, [[repo], s.sessionId, 0, 1]);
  await read.query(sql.search_sessions_lexical, [[repo], 'x', null, null, null, null, null, 1]);
  await read.query(sql.search_memory_lexical, [[repo], 'x', null, null, null, 1]);
  await read.query('BEGIN; SET TRANSACTION READ WRITE');
  await expect(read.query('DELETE FROM memories')).rejects.toMatchObject({ code: '42501' });
  await read.query('ROLLBACK');
  await read.query('SET default_transaction_read_only=off');
  for (const stmt of ['CREATE TEMP TABLE t(i int)', 'CREATE TABLE t(i int)', 'INSERT INTO sessions DEFAULT VALUES',
    'UPDATE memories SET title=null', 'SELECT * FROM user_credentials', 'SELECT * FROM audit_log',
    'SELECT * FROM broker_operations', 'SELECT * FROM session_events', 'SELECT pg_advisory_lock(1)']) {
    await expect(read.query(stmt)).rejects.toMatchObject({ code: '42501' });
  }
  expect((await read.query('SHOW statement_timeout')).rows[0].statement_timeout).toBe('5s');
  await expect(read.query('SELECT pg_sleep(10)')).rejects.toMatchObject({ code: '57014' });
});

it('A-05: function-only writes fence actor, generation, epoch, recovery, scope and review status', async () => {
  const write = await db.connect('archon_memory_mcp');
  const admin = await db.connect();
  const { sessionId } = await store.createSession(sessionInput);
  const { generation, instanceEpoch } = await store.acquireGenerationLease(sessionId, actor);
  for (const table of ['memories', 'sessions', 'user_credentials', 'audit_log']) {
    for (const stmt of [`SELECT * FROM ${table}`, `DELETE FROM ${table}`, `INSERT INTO ${table} DEFAULT VALUES`,
      `UPDATE ${table} SET ${table === 'memories' ? 'title' : 'created_at'}=NULL`]) {
      await expect(write.query(stmt)).rejects.toMatchObject({ code: '42501' });
    }
  }
  const save = [actor, repo, sessionId, generation, instanceEpoch, 'title', 'text'];
  for (const [i, value] of [[0, 52], [1, 88], [3, 0], [4, 0], [5, 'a'.repeat(10000)], [6, 'ghu_token']] as const) {
    await expect(write.query(sql.save_memory, save.with(i, value))).rejects.toThrow();
  }
  const id = (await write.query(sql.save_memory, save)).rows[0].memory_id;
  expect(await store.getMemory(id)).toMatchObject({ status: 'candidate', embeddingActorUserId: null, revision: 1 });
  const args = [actor, sessionId, generation, instanceEpoch, [repo], id];
  const edit = [...args, 'new title', 'new text', 'edit'];
  await write.query(sql.update_memory, edit);
  await expect(write.query(sql.update_memory, edit.with(4, [9]))).rejects.toThrow();
  await admin.query('BEGIN');
  await admin.query('SELECT FROM memories WHERE memory_id=$1 FOR UPDATE', [id]);
  await expect(write.query(sql.update_memory, edit)).rejects.toMatchObject({ code: '55P03' });
  await admin.query('ROLLBACK');
  await admin.query('UPDATE system_state SET recovery_mode=true');
  await expect(write.query(sql.save_memory, save)).rejects.toThrow(/recovery/i);
  await admin.query('UPDATE system_state SET recovery_mode=false');
  const candidate = await store.getMemory(id);
  await store.approveMemory(id, actor, candidate!.approvalDigest);
  for (const status of ['approved', 'remediated']) {
    if (status === 'remediated') await store.remediateSecretMemory(id, actor, '[removed]', 'cleanup');
    const before = await admin.query('SELECT count(*) FROM audit_log');
    await expect(write.query(sql.archive_memory, [...args, 'archive'])).rejects.toThrow();
    await expect(write.query(sql.update_memory, edit)).rejects.toThrow();
    expect((await admin.query('SELECT count(*) FROM audit_log')).rows).toEqual(before.rows);
  }
  expect(await store.listMemoryRevisions(id)).toHaveLength(4);
  const second = (await write.query(sql.save_memory, save)).rows[0].memory_id;
  await write.query(sql.archive_memory, [...args.with(5, second), 'archive']);
  expect(await store.getMemory(second)).toMatchObject({ status: 'archived' });
  await store.serializeStopAgainstDispatch(sessionId, actor);
  await expect(write.query(sql.save_memory, save)).rejects.toThrow(/generation/i);
});

it('A-05: TLS checks hostname even with a trusted CA, no maintenance passwords in Docker or logs', async () => {
  const postgres = { ...db.config.postgres, sslMode: 'verify-full' as const, sslRootCert: db.cert };
  await expect(runMigrations({ ...db.config, postgres })).rejects.toThrow(/hostname/i);
  await expect(runMigrations({ ...db.config, postgres: { ...postgres, sslRootCert: undefined } })).rejects.toBeInstanceOf(ConfigError);
  for (const command of ['inspect', 'logs']) {
    const output = docker([command, db.name]);
    expect(output.includes(db.admin.password)).toBe(false);
  }
});

it('A-05: observes the actual pg_dump process with a private 0600 tmpfs passfile and no logged credentials', async () => {
  const admin = await db.connect();
  const label = `archon.pg-tool=${createHash('sha256').update(db.config.stateDirectory).digest('hex')}`;
  const runner = () => docker(['ps', '-aq', '--filter', `label=${label}`]);
  await admin.query('BEGIN; LOCK TABLE sessions IN ACCESS EXCLUSIVE MODE');
  const backup = createEncryptedBackup(db.config, randomBytes(24).toString('hex'));
  try {
    await vi.waitFor(async () => {
      const blocked = await admin.query(`SELECT FROM pg_locks WHERE relation='public.sessions'::regclass AND NOT granted`);
      expect(blocked.rowCount).toBe(1);
    }, { timeout: 15000, interval: 100 });
    const id = runner();
    expect(id).toMatch(/^[0-9a-f]{12}$/);
    const inspect = docker(['inspect', id]);
    expect(inspect.includes(db.admin.password)).toBe(false);
    expect(inspect.includes('PGPASSWORD=')).toBe(false);
    expect(docker(['inspect', '--format', '{{.HostConfig.LogConfig.Type}}', id])).toBe('none');
    expect(docker(['exec', id, 'stat', '-f', '-c', '%T', '/run/pg/pass'])).toBe('tmpfs');
    expect(docker(['exec', id, 'stat', '-c', '%u:%a', '/run/pg/pass'])).toBe('999:600');
    expect(docker(['top', id, '-eo', 'pid,args']).includes(db.admin.password)).toBe(false);
  } finally {
    await admin.query('ROLLBACK');
    await backup;
  }
  await vi.waitFor(() => expect(runner()).toBe(''), { timeout: 5000 });
});
