import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { APPROVED_TOOLBOX_SQL_TEMPLATES as sql, ConfigError, KeyProviderError, parseGithubRepoId, type SecretKeyProvider } from '../../../src/shared/index.js';
import { bootstrapRolesAndSchema, PG16_IMAGE, runMigrations } from '../../../src/storage/index.js';
import { actor, cluster, docker, epoch, generation, repo, roles, seedSession } from './fixture.js';

let db: Awaited<ReturnType<typeof cluster>>;
beforeAll(async () => {
  db = await cluster();
  // Seed the DB fence directly; this suite has no lease or store-port dependency.
  const seed = await db.connect();
  await seed.query('SELECT pg_advisory_lock(74004)');
  await seed.query('UPDATE system_state SET instance_epoch=$1,recovery_mode=false', [epoch]);
  await seed.query(`INSERT INTO instance_leases(host_id,restore_epoch,instance_epoch,backend_pid)
    SELECT 'fixture',restore_epoch,instance_epoch,pg_backend_pid() FROM system_state`);
});
afterAll(async () => { await db?.dispose(); });

it('A-05: all four SCRAM roles lack admin access and privileged role dumps', async () => {
  const admin = await db.connect();
  await expect(db.runtimeConfig.keys.getAdminBootstrapCredential()).rejects.toBeInstanceOf(KeyProviderError);
  await runMigrations(db.runtimeConfig);
  expect((await admin.query(`SELECT FROM pg_hba_file_rules WHERE error IS NOT NULL
    OR auth_method IS DISTINCT FROM 'scram-sha-256'`)).rowCount).toBe(0);
  expect((await admin.query(`SELECT count(*)::int AS n FROM pg_authid
    WHERE rolname=ANY($1) AND rolpassword LIKE 'SCRAM-SHA-256$%'`, [roles])).rows[0].n).toBe(4);
  for (const role of roles) {
    await expect(db.connect(role, '')).rejects.toThrow();
    await expect(db.connect(role, randomBytes(16).toString('hex'))).rejects.toMatchObject({ code: '28P01' });
    const c = await db.connect(role);
    for (const owner of ['archon_admin', 'archon_owner', 'archon_memory_owner']) {
      expect((await c.query(`SELECT pg_has_role(current_user,$1::name,'MEMBER') AS member`, [owner])).rows)
        .toEqual([{ member: false }]);
      await expect(c.query(`SET ROLE ${owner}`)).rejects.toMatchObject({ code: '42501' });
    }
    for (const database of ['postgres', 'template1']) {
      expect((await c.query(`SELECT has_database_privilege(current_user,$1::name,'CONNECT,TEMP') AS allowed`,
        [database])).rows).toEqual([{ allowed: false }]);
      await expect(db.connect(role, undefined, database)).rejects.toMatchObject({ code: '42501' });
    }
    await c.query('SET default_transaction_read_only=off');
    await expect(c.query('ALTER VIEW v_sessions SET (security_barrier=true)')).rejects.toMatchObject({ code: '42501' });
    await expect(c.query(`CREATE OR REPLACE FUNCTION public.append_only() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RETURN NULL; END $$`)).rejects.toMatchObject({ code: '42501' });
    for (const table of ['audit_log', 'memory_revisions']) {
      for (const stmt of [`DELETE FROM ${table}`, `UPDATE ${table} SET created_at=now()`, `TRUNCATE ${table}`]) {
        await expect(c.query(stmt)).rejects.toMatchObject({ code: '42501' });
      }
    }
    await expect(c.query('SELECT * FROM pg_authid')).rejects.toMatchObject({ code: '42501' });
    const dump = spawnSync('docker', ['exec', '-i', db.name, 'sh', '-ec',
      `umask 077; export PGPASSFILE=$(mktemp /dev/shm/pass.XXXXXX); trap 'rm "$PGPASSFILE"' EXIT
       cat >"$PGPASSFILE"; pg_dumpall --roles-only --no-password -l "$2" -h 127.0.0.1 -U "$1"`,
      'dump', role, db.config.postgres.database],
    { input: `*:*:*:${role}:${db.runtime[role].password}\n`, encoding: 'utf8' });
    expect(dump.status).not.toBe(0);
    expect(/permission denied.*pg_authid/i.test(dump.stderr)).toBe(true);
  }
  const hba = '/var/lib/postgresql/data/data/pg_hba.conf';
  const originalHba = docker(['exec', db.name, 'cat', hba]);
  try {
    for (const badRule of [
      'local all all trust',
      'host all all 10.0.0.0/8 scram-sha-256',
      'hostnogssenc all all 10.0.0.0/8 scram-sha-256',
    ]) {
      docker(['exec', '-i', db.name, 'sh', '-ec', `cat >"${hba}"`], `${originalHba}\n${badRule}\n`);
      await admin.query('SELECT pg_reload_conf()');
      await expect(bootstrapRolesAndSchema(db.config)).rejects.toThrow(/SQLSTATE P0001/);
    }
    // Active trust rule removed on disk without manual reload is deactivated by bootstrap reload.
    docker(['exec', '-i', db.name, 'sh', '-ec', `cat >"${hba}"`],
      `hostssl all archon_migrator,archon_app samenet trust\n${originalHba}\n`);
    await admin.query('SELECT pg_reload_conf()');
    await expect(runMigrations(db.runtimeConfig)).rejects.toThrow(/SCRAM-SHA-256/);
    docker(['exec', '-i', db.name, 'sh', '-ec', `cat >"${hba}"`], `${originalHba}\n`);
    await bootstrapRolesAndSchema(db.config);
    await expect(db.connect('archon_app', randomBytes(16).toString('hex'))).rejects.toMatchObject({ code: '28P01' });
  } finally {
    docker(['exec', '-i', db.name, 'sh', '-ec', `cat >"${hba}"`], `${originalHba}\n`);
    await admin.query('SELECT pg_reload_conf()');
  }
  // Reject passwords shared across roles (including SASLprep-equivalent variants).
  const sharedKeys: SecretKeyProvider = {
    getAdminBootstrapCredential: () => db.config.keys.getAdminBootstrapCredential(),
    getRuntimeDbCredentials: async () => ({
      ...db.runtime,
      archon_search_mcp_ro: { username: 'archon_search_mcp_ro' as const, password: `${db.admin.password}\u00ad` },
    }),
    getMasterKey: () => db.config.keys.getMasterKey(),
    getEmbeddingFallbackApiKey: () => db.config.keys.getEmbeddingFallbackApiKey(),
    exportEscrow: pass => db.config.keys.exportEscrow(pass),
    importEscrow: (bundle, pass) => db.config.keys.importEscrow(bundle, pass),
  };
  await expect(bootstrapRolesAndSchema({ ...db.config, keys: sharedKeys })).rejects.toBeInstanceOf(KeyProviderError);
  // Unicode passwords with B.1/C.1.2/combining marks authenticate consistently via libpq and runtime pools.
  const unicodePw = ` uni\u00ad\u200b\u00a0e\u0301-${randomBytes(8).toString('hex')} `;
  const unicodeKeys: SecretKeyProvider = {
    ...sharedKeys,
    getRuntimeDbCredentials: async () => ({
      ...db.runtime,
      archon_migrator: { username: 'archon_migrator' as const, password: unicodePw },
    }),
  };
  try {
    await bootstrapRolesAndSchema({ ...db.config, keys: unicodeKeys });
    await runMigrations({ ...db.runtimeConfig, keys: unicodeKeys });
    const libpq = spawnSync('docker', ['exec', '-i', db.name, 'sh', '-ec',
      `umask 077; export PGPASSFILE=$(mktemp /dev/shm/pass.XXXXXX); trap 'rm "$PGPASSFILE"' EXIT
       cat >"$PGPASSFILE"; psql -X --no-password -h 127.0.0.1 -U archon_migrator -d "$1" -c 'SELECT 1'`,
      'libpq', db.config.postgres.database],
    { input: `*:*:*:archon_migrator:${unicodePw.replace(/[:\\]/g, '\\$&')}\n`, encoding: 'utf8' });
    expect(libpq.status).toBe(0);
  } finally {
    await bootstrapRolesAndSchema(db.config);
  }
  // Bootstrap must verify role invariants before COMMIT so a poisoned role rolls back.
  await admin.query('ALTER ROLE archon_migrator NOLOGIN; GRANT archon_admin TO archon_migrator');
  try {
    await expect(bootstrapRolesAndSchema(db.config)).rejects.toThrow(/SQLSTATE P0001/);
    expect((await admin.query(`SELECT rolcanlogin FROM pg_roles WHERE rolname='archon_migrator'`)).rows)
      .toEqual([{ rolcanlogin: false }]);
  } finally {
    await admin.query('REVOKE archon_admin FROM archon_migrator; ALTER ROLE archon_migrator LOGIN');
  }
});

const views = ['v_memories', 'v_pr_watches', 'v_review_runs', 'v_searchable_messages', 'v_session_events', 'v_sessions'];

it('A-05: runtime roles own nothing; migrator reads only the ledger and the writer only executes candidate functions', async () => {
  const admin = await db.connect();
  expect((await admin.query(`SELECT FROM (
    SELECT nspowner AS owner FROM pg_namespace UNION ALL SELECT relowner FROM pg_class
    UNION ALL SELECT proowner FROM pg_proc) objects JOIN pg_roles r ON r.oid=objects.owner
    WHERE r.rolname=ANY($1)`, [roles])).rowCount).toBe(0);
  expect((await admin.query(`SELECT FROM pg_roles WHERE rolname IN ('archon_owner','archon_memory_owner')
    AND NOT rolcanlogin AND NOT rolsuper`)).rowCount).toBe(2);
  expect((await admin.query(`SELECT has_table_privilege('archon_memory_owner','user_credentials',
    'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(
    'archon_memory_owner','user_credentials','SELECT,INSERT,UPDATE,REFERENCES') AS allowed`)).rows)
    .toEqual([{ allowed: false }]);
  const functions = await admin.query(`SELECT proname FROM pg_proc WHERE pronamespace='public'::regnamespace
    AND prosecdef AND proowner='archon_memory_owner'::regrole
    AND proconfig @> ARRAY['search_path=pg_catalog, public, pg_temp'] ORDER BY proname`);
  const candidates = ['archive_memory', 'edit_candidate_memory', 'save_candidate_memory'];
  expect(functions.rows.map(row => row.proname)).toEqual(candidates);
  for (const role of roles) {
    const grants = await admin.query(`SELECT relname, has_table_privilege($1::name,oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      OR has_any_column_privilege($1::name,oid,'INSERT,UPDATE,REFERENCES') AS writable FROM pg_class
      WHERE relnamespace='public'::regnamespace AND relkind IN ('r','v','m','p')
      AND (has_any_column_privilege($1::name,oid,'SELECT,INSERT,UPDATE,REFERENCES')
        OR has_table_privilege($1::name,oid,'DELETE,TRUNCATE,TRIGGER')) ORDER BY relname`, [role]);
    if (role !== 'archon_app') {
      const allowed = role === 'archon_search_mcp_ro' ? views : role === 'archon_migrator' ? ['schema_migrations'] : [];
      expect(grants.rows).toEqual(allowed.map(relname => ({ relname, writable: false })));
    }
    const execute = await admin.query(`SELECT proname FROM pg_proc WHERE pronamespace='public'::regnamespace
      AND proowner IN ('archon_owner'::regrole,'archon_memory_owner'::regrole)
      AND has_function_privilege($1::name,oid,'EXECUTE') ORDER BY proname`, [role]);
    expect(execute.rows.map(row => row.proname)).toEqual(role === 'archon_memory_mcp' ? candidates : []);
  }
  const migrator = await db.connect('archon_migrator');
  expect((await migrator.query('SELECT checksum FROM schema_migrations')).rowCount).toBe(1);
  await expect(migrator.query('CREATE TABLE forbidden(id int)')).rejects.toMatchObject({ code: '42501' });
});

it('A-05: six barrier views join safely and hide candidate rows before predicate evaluation', async () => {
  const read = await db.connect('archon_search_mcp_ro');
  const admin = await db.connect();
  const id = await seedSession(admin);
  const barriers = await read.query(`SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace
    AND reloptions @> ARRAY['security_barrier=true'] ORDER BY relname`);
  expect(barriers.rows.map(row => row.relname)).toEqual(views);
  for (const view of views) {
    const columns = (await read.query(`SELECT * FROM ${view} LIMIT 0`)).fields.map(field => field.name);
    expect(columns).toContain('github_repo_id');
    expect(columns).not.toContain('payload_jsonb');
  }
  await admin.query(`INSERT INTO memories(session_id,github_repo_id,title,content,created_by_user_id,
    modified_by_user_id,write_source,status,approved_by_user_id)
    VALUES($1,$2,'hidden','invalid-int',$3,$3,'human_ui','candidate',NULL),
          ($1,$2,'visible','1',$3,$3,'human_ui','approved',$3)`, [id, repo, actor]);
  await admin.query(`INSERT INTO session_events(session_id,seq,event_type,redacted_text,source_repo_ids,payload_jsonb,candidate_derived,generation)
    VALUES($1,1,'message','visible',$2,'{}',false,$3),($1,2,'message','hidden',$2,'{}',true,$3)`, [id, [repo], generation]);
  await admin.query(`INSERT INTO searchable_messages(session_id,seq,content,source_repo_ids,content_hash,embedding_state)
    SELECT session_id,seq,redacted_text,source_repo_ids,repeat('a',64),'skipped_unattributed'
    FROM session_events WHERE session_id=$1`, [id]);
  expect((await read.query(`SELECT m.title FROM v_sessions s JOIN v_memories m USING(session_id)
    JOIN v_session_events e USING(session_id) JOIN v_searchable_messages t USING(session_id)
    LEFT JOIN v_review_runs r USING(session_id) LEFT JOIN v_pr_watches w USING(session_id)
    WHERE s.session_id=$1 AND m.content::int=1`, [id])).rows).toEqual([{ title: 'visible' }]);
  expect((await read.query(sql.list_sessions, [[repo], null, null, null, null, null, 100])).rows)
    .toContainEqual(expect.objectContaining({ session_id: id }));
  expect((await read.query(sql.get_session_events, [[repo], id, 0, 5])).rows)
    .toEqual([expect.objectContaining({ redacted_text: 'visible' })]);
  expect((await read.query(sql.search_sessions_lexical, [[repo], 'hidden', null, null, null, null, null, 1])).rows).toEqual([]);
  expect((await read.query(sql.search_memory_lexical, [[repo], 'hidden', null, null, null, 1])).rows).toEqual([]);
  // A session-independent approved memory still resolves its repository name for lexical filtering.
  await admin.query(`INSERT INTO memories(session_id,github_repo_id,title,content,created_by_user_id,
    modified_by_user_id,write_source,status,approved_by_user_id)
    VALUES(NULL,$1,'standalone','orphan-memory-token',$2,$2,'human_ui','approved',$2)`, [repo, actor]);
  expect((await read.query(`SELECT repo_full_name FROM v_memories WHERE title='standalone'`)).rows)
    .toEqual([{ repo_full_name: 'demo/storage' }]);
  expect((await read.query(sql.search_memory_lexical, [[repo], 'orphan-memory-token', 'demo/storage', null, null, 5])).rows)
    .toEqual([expect.objectContaining({ title: 'standalone' })]);
});

it('A-05: candidate-writing turns quarantine earlier messages from safe views and allow app purge', async () => {
  const read = await db.connect('archon_search_mcp_ro');
  const app = await db.connect('archon_app');
  const write = await db.connect('archon_memory_mcp');
  const id = await seedSession(app);
  await app.query(`INSERT INTO session_events(session_id,seq,event_type,actor_user_id,redacted_text,
    source_repo_ids,payload_jsonb,candidate_derived,generation) VALUES($1,1,'message',$2,'pre-write',$3,'{}',false,$4)`,
  [id, actor, [repo], generation]);
  await app.query(`INSERT INTO searchable_messages(session_id,seq,content,source_repo_ids,content_hash,embedding_state)
    VALUES($1,1,'pre-write',$2,repeat('b',64),'skipped_unattributed')`, [id, [repo]]);
  expect((await read.query('SELECT FROM v_session_events WHERE session_id=$1', [id])).rowCount).toBe(1);
  expect((await read.query('SELECT FROM v_searchable_messages WHERE session_id=$1', [id])).rowCount).toBe(1);
  await write.query(sql.save_memory, [actor, repo, id, generation, epoch, 'quarantine', 'candidate body']);
  expect((await read.query('SELECT FROM v_session_events WHERE session_id=$1', [id])).rowCount).toBe(0);
  expect((await read.query('SELECT FROM v_searchable_messages WHERE session_id=$1', [id])).rowCount).toBe(0);
  expect((await app.query('DELETE FROM searchable_messages WHERE session_id=$1', [id])).rowCount).toBe(1);
});

it('A-05: search is view-only even in a read-write transaction; role limits stop long statements', async () => {
  const read = await db.connect('archon_search_mcp_ro');
  expect((await read.query(`SELECT current_setting('statement_timeout') AS statement,
    current_setting('lock_timeout') AS lock, current_setting('work_mem') AS work,
    rolconnlimit BETWEEN 1 AND 6 AS bounded FROM pg_roles WHERE rolname=current_user`)).rows)
    .toEqual([{ statement: '5s', lock: '1s', work: '4MB', bounded: true }]);
  await read.query('BEGIN; SET TRANSACTION READ WRITE');
  try {
    await expect(read.query('DELETE FROM memories')).rejects.toMatchObject({ code: '42501' });
  } finally {
    await read.query('ROLLBACK');
  }
  await read.query('SET default_transaction_read_only=off');
  for (const stmt of ['CREATE TEMP TABLE t(i int)', 'CREATE TABLE t(i int)', 'INSERT INTO sessions DEFAULT VALUES',
    'UPDATE memories SET title=null', 'SELECT * FROM user_credentials', 'SELECT * FROM audit_log',
    'SELECT * FROM broker_operations', 'SELECT * FROM session_events', 'SELECT * FROM oauth_states',
    'SELECT * FROM browser_sessions', 'SELECT pg_advisory_lock(1)']) {
    await expect(read.query(stmt)).rejects.toMatchObject({ code: '42501' });
  }
  const start = performance.now();
  await expect(read.query('SELECT pg_sleep(10)')).rejects.toMatchObject({ code: '57014' });
  expect(performance.now() - start).toBeGreaterThanOrEqual(4500);
  expect(performance.now() - start).toBeLessThan(8000);
});

it('A-05: memory role has no direct table access', async () => {
  const write = await db.connect('archon_memory_mcp');
  for (const table of ['memories', 'sessions', 'user_credentials', 'audit_log', 'broker_operations']) {
    for (const stmt of [`SELECT * FROM ${table}`, `DELETE FROM ${table}`, `INSERT INTO ${table} DEFAULT VALUES`,
      `UPDATE ${table} SET ${table === 'memories' ? 'title' : 'created_at'}=NULL`]) {
      await expect(write.query(stmt)).rejects.toMatchObject({ code: '42501' });
    }
  }
});

async function candidate() {
  const admin = await db.connect();
  const write = await db.connect('archon_memory_mcp');
  const session = await seedSession(admin);
  const save = [actor, repo, session, generation, epoch, 'title', 'text'];
  const saved = await write.query<{ memory_id: string; revision: number }>(sql.save_memory, save);
  const id = saved.rows[0]?.memory_id;
  if (!id || saved.rows[0]?.revision !== 1) throw new Error('Expected a new candidate at revision 1');
  const args = [actor, session, generation, epoch, [repo], id];
  const edit = [...args, 'changed', 'text', 'edit'];
  const archive = [...args, 'archive'];
  const snapshot = async () => (await admin.query(`SELECT
    (SELECT jsonb_agg(m ORDER BY memory_id) FROM memories m) AS memories,
    (SELECT jsonb_agg(r ORDER BY revision_id) FROM memory_revisions r) AS revisions,
    (SELECT jsonb_agg(a ORDER BY audit_id) FROM audit_log a) AS audit`)).rows;
  return { admin, write, session, save, id, edit, archive, snapshot };
}

it('C-02: save, title-only edit, content-only edit and archive bind hashes and atomic history to the writing turn', async () => {
  const { admin, write, session, id, edit, archive } = await candidate();
  const otherSession = await seedSession(admin);
  const check = async (revision: number, title: string, content: string, status: string) => {
    const result = await admin.query<{ approval_digest: string; content_hash: string }>(`SELECT *,
      approval_digest=encode(sha256(convert_to(jsonb_build_array(title,content,github_repo_id,revision)::text,
      'UTF8')),'hex') AS canonical FROM memories WHERE memory_id=$1`, [id]);
    expect(result.rows).toEqual([expect.objectContaining({
      title, content, status, revision, canonical: true, created_by_user_id: String(actor),
      approved_by_user_id: null, embedding_actor_user_id: null, embedding_state: 'skipped_unattributed',
      embedding: null, content_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
    })]);
    const revisions = await admin.query(`SELECT version,title,content,status,session_id,generation FROM memory_revisions
      WHERE memory_id=$1 ORDER BY version`, [id]);
    expect(revisions.rows).toHaveLength(revision);
    expect(revisions.rows.at(-1)).toEqual({ version: revision, title, content, status,
      session_id: revision === 1 ? session : otherSession, generation: String(generation) });
    const audit = await admin.query(`SELECT session_id,generation,actor_user_id FROM audit_log
      WHERE target_id=$1 AND target_type='memory'`, [id]);
    expect(audit.rows).toHaveLength(revision);
    expect(audit.rows.filter(row => row.session_id === session)).toHaveLength(1);
    for (const row of audit.rows) {
      expect([session, otherSession]).toContain(row.session_id);
      expect(row).toMatchObject({ generation: String(generation), actor_user_id: String(actor) });
    }
    return result.rows[0]!;
  };
  const saved = await check(1, 'title', 'text', 'candidate');
  await write.query(sql.update_memory, edit.with(1, otherSession));
  const renamed = await check(2, 'changed', 'text', 'candidate');
  await write.query(sql.update_memory, edit.with(1, otherSession).with(7, 'body'));
  const changed = await check(3, 'changed', 'body', 'candidate');
  expect(new Set([saved, renamed, changed].map(row => row.content_hash)).size).toBe(3);
  expect(new Set([saved, renamed, changed].map(row => row.approval_digest)).size).toBe(3);
  await write.query(sql.archive_memory, archive.with(1, otherSession));
  await check(4, 'changed', 'body', 'archived');
});

it('A-05: denied writes leave the candidate, revision history and audit unchanged', async () => {
  const { admin, write, save, edit, archive, id, snapshot } = await candidate();
  const before = await snapshot();
  for (const [query, args, generationIndex] of [
    [sql.save_memory, save, 3], [sql.update_memory, edit, 2], [sql.archive_memory, archive, 2],
  ] as const) {
    for (const [index, value, code] of [[0, 52, 'P0402'], [generationIndex, generation - 1, 'P0402'],
      [generationIndex + 1, epoch - 1, 'P0401']] as const) {
      await expect(write.query(query, args.with(index, value))).rejects.toMatchObject({ code });
    }
  }
  await expect(write.query(sql.save_memory, save.with(1, 88))).rejects.toMatchObject({ code: 'P0402' });
  await expect(write.query(sql.save_memory, save.with(5, 'a'.repeat(257)))).rejects.toMatchObject({ code: '23514' });
  await expect(write.query(sql.update_memory, edit.with(7, 'b'.repeat(8001)))).rejects.toMatchObject({ code: '23514' });
  await expect(write.query(sql.archive_memory, archive.with(6, 'c'.repeat(1001)))).rejects.toMatchObject({ code: '23514' });
  await expect(write.query(sql.save_memory, save.with(6, 'ghu_fixture'))).rejects.toMatchObject({ code: '22023' });
  await expect(write.query(sql.update_memory, edit.with(6, 'ghp_fixture'))).rejects.toMatchObject({ code: '22023' });
  await expect(write.query(sql.archive_memory, archive.with(6, 'github_pat_fixture'))).rejects.toMatchObject({ code: '22023' });
  const otherRepos = [parseGithubRepoId(9)];
  await expect(write.query(sql.update_memory, edit.with(4, otherRepos))).rejects.toMatchObject({ code: '42501' });
  await expect(write.query(sql.archive_memory, archive.with(4, otherRepos))).rejects.toMatchObject({ code: '42501' });
  await admin.query('UPDATE system_state SET recovery_mode=true');
  try {
    for (const [query, args] of [[sql.save_memory, save], [sql.update_memory, edit], [sql.archive_memory, archive]] as const) {
      await expect(write.query(query, args)).rejects.toMatchObject({ code: 'P0401' });
    }
  } finally {
    await admin.query('UPDATE system_state SET recovery_mode=false');
  }
  expect(await snapshot()).toEqual(before);
  for (const status of ['approved', 'remediated', 'archived']) {
    await admin.query('UPDATE memories SET status=$2,approved_by_user_id=$3 WHERE memory_id=$1', [id, status, actor]);
    const protectedState = await snapshot();
    await expect(write.query(sql.archive_memory, archive)).rejects.toMatchObject({ code: '42501' });
    await expect(write.query(sql.update_memory, edit)).rejects.toMatchObject({ code: '42501' });
    expect(await snapshot()).toEqual(protectedState);
  }
});

it('A-05: contended candidate edits and archives hit the one-second DB lock timeout', async () => {
  const { admin, write, id, edit, archive, snapshot } = await candidate();
  expect((await write.query(`SELECT current_setting('statement_timeout') AS statement,
    current_setting('lock_timeout') AS lock`)).rows).toEqual([{ statement: '5s', lock: '1s' }]);
  const before = await snapshot();
  await admin.query('BEGIN');
  try {
    await admin.query('SELECT FROM memories WHERE memory_id=$1 FOR UPDATE', [id]);
    for (const [query, args] of [[sql.update_memory, edit], [sql.archive_memory, archive]] as const) {
      const start = performance.now();
      await expect(write.query(query, args)).rejects.toMatchObject({ code: '55P03' });
      expect(performance.now() - start).toBeGreaterThanOrEqual(900);
      expect(performance.now() - start).toBeLessThan(2500);
    }
  } finally {
    await admin.query('ROLLBACK');
  }
  expect(await snapshot()).toEqual(before);
});

function expectNoPasswords(output: string) {
  for (const entry of [db.admin, ...Object.values(db.runtime)]) {
    expect(output.includes(entry.password)).toBe(false);
  }
  expect(/PGPASSWORD=|postgres(?:ql)?:\/\/[^/\s]+:[^/\s]+@/i.test(output)).toBe(false);
}

it('A-05: TLS checks hostname even with a trusted CA, no maintenance passwords in Docker or logs', async () => {
  const admin = await db.connect();
  const postgres = { ...db.config.postgres, sslMode: 'verify-full' as const, sslRootCert: db.cert };
  try {
    docker(['exec', db.name, 'sh', '-ec',
      'cp /var/lib/postgresql/data/data/wrong.crt /var/lib/postgresql/data/data/server.crt && cp /var/lib/postgresql/data/data/wrong.key /var/lib/postgresql/data/data/server.key']);
    await admin.query('SELECT pg_reload_conf()');
    await expect(runMigrations({ ...db.config, postgres: { ...postgres, sslRootCert: db.wrongCert } }))
      .rejects.toThrow(/hostname/i);
  } finally {
    docker(['exec', db.name, 'sh', '-ec',
      'cp /var/lib/postgresql/data/data/orig.crt /var/lib/postgresql/data/data/server.crt && cp /var/lib/postgresql/data/data/orig.key /var/lib/postgresql/data/data/server.key']);
    await admin.query('SELECT pg_reload_conf()');
  }
  await expect(runMigrations({ ...db.config, postgres: { ...postgres, sslRootCert: undefined } })).rejects.toBeInstanceOf(ConfigError);
  await expect(runMigrations({
    ...db.runtimeConfig,
    postgres: { ...db.config.postgres, host: 'localhost', sslMode: 'disable', sslRootCert: undefined },
  })).rejects.toBeInstanceOf(ConfigError);
  await expect(runMigrations({
    ...db.runtimeConfig,
    postgres: { ...postgres, host: 'fd7a:115c:a1e0::1', sslRootCert: '/nonexistent/archon-ca.pem' },
  })).rejects.toThrow(/Cannot read PostgreSQL root certificate/);
  for (const forbidden of ['0.0.0.0', '::', '::0', '0:0:0:0:0:0:0:0', '::ffff:0.0.0.0', '0', '00.0.0.0', '0x0', 'fe80::1%eth0']) {
    await expect(runMigrations({ ...db.runtimeConfig, postgres: { ...postgres, host: forbidden } }))
      .rejects.toThrow(/Invalid PostgreSQL endpoint/);
  }
  expectNoPasswords(docker(['inspect', db.name]));
  const logs = spawnSync('docker', ['logs', db.name], { encoding: 'utf8' });
  expect(logs.status).toBe(0);
  expectNoPasswords(logs.stdout + logs.stderr);
});

it('A-05: bootstrap uses a private tmpfs passfile and unlinks it on success, error and SIGTERM', async () => {
  const admin = await db.connect();
  // Keep the observer outside the lock transaction so every poll sees fresh stats.
  const observer = await db.connect();
  const label = `archon.pg-tool=${createHash('sha256').update(db.config.stateDirectory).digest('hex')}`;
  const runner = () => docker(['ps', '-aq', '--filter', `label=${label}`]);
  await admin.query('BEGIN; LOCK TABLE schema_migrations IN ACCESS EXCLUSIVE MODE');
  const bootstrap = bootstrapRolesAndSchema(db.config).then(() => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }));
  let launch: string;
  let outcome: Awaited<typeof bootstrap>;
  try {
    await vi.waitFor(async () => {
      const blocked = await observer.query(`SELECT FROM pg_stat_activity WHERE application_name='psql'
        AND datname=current_database() AND wait_event_type='Lock'`);
      expect(blocked.rowCount).toBe(1);
    }, { timeout: 15000, interval: 100 });
    const id = runner();
    expect(id).toMatch(/^[0-9a-f]{12}$/);
    expectNoPasswords(docker(['inspect', id]));
    expectNoPasswords(docker(['top', id, '-eo', 'pid,args']));
    expect(docker(['inspect', '--format', '{{.HostConfig.LogConfig.Type}}', id])).toBe('none');
    expect(docker(['exec', id, 'stat', '-f', '-c', '%T', '/run/pg/pass'])).toBe('tmpfs');
    expect(docker(['exec', id, 'stat', '-c', '%u:%a', '/run/pg/pass'])).toBe('999:600');
    launch = docker(['inspect', '--format', '{{index .Config.Cmd 1}}', id]);
  } finally {
    await admin.query('ROLLBACK');
    outcome = await bootstrap;
  }
  if (!outcome.ok) throw outcome.error;
  await vi.waitFor(() => expect(runner()).toBe(''), { timeout: 5000 });

  // Replay the actual launcher with an inert tool, not a DB connection. The
  // parent checks unlink *before* Docker tears down the mount on container exit.
  const probe = `
    test "$PGPASSFILE" = /run/pg/pass
    test -s "$PGPASSFILE"
    test -z "\${PGPASSWORD+x}"
    touch /run/pg/started
    case "$1" in
      error) exit 17 ;;
      term) kill -TERM "$PPID" ;;
    esac`;
  const observe = `
    for mode in success error term; do
      rm -f /run/pg/started
      status=0
      printf 'fixture\\n\\n' | sh -ec "$1" pg-tool sh -ec "$2" probe "$mode" || status=$?
      test -f /run/pg/started
      test ! -e /run/pg/pass
      if [ "$mode" = success ]; then test "$status" = 0; else test "$status" != 0; fi
      echo "$mode"
    done
    mkdir -m 700 /tmp/pg
    test "$(stat -f -c %T /tmp/pg)" != tmpfs
    if printf 'fixture\\n\\n' | sh -ec "$3" pg-tool touch /tmp/started; then exit 1; fi
    test ! -e /tmp/started
    test ! -e /tmp/pg/pass
    echo rejected`;
  const result = docker(['run', '--rm', '--pull=never', '--network=none', '--user=999:999',
    '--tmpfs=/run/pg:rw,noexec,nosuid,nodev,uid=999,gid=999,mode=0700',
    '--entrypoint=sh', PG16_IMAGE, '-ec', observe, 'observer', launch, probe, launch.replaceAll('/run/pg', '/tmp/pg')]);
  expect(result.split('\n')).toEqual(['success', 'error', 'term', 'rejected']);
});
