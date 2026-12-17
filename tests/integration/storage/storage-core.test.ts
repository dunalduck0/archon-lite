import { afterAll, beforeAll, expect, it } from 'vitest';
import { bootstrapRolesAndSchema, runMigrations } from '../../../src/storage/index.js';
import { actor, cluster, generation, repo, seedSession } from './fixture.js';

let db: Awaited<ReturnType<typeof cluster>>;
beforeAll(async () => {
  db = await cluster();
});
afterAll(async () => { await db?.dispose(); });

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

it('rejects auxiliary TEMP drift', async () => {
  const admin = await db.connect();
  await admin.query('GRANT TEMP ON DATABASE template1 TO archon_app');
  try {
    await expect(runMigrations(db.config)).rejects.toThrow(/privilege/i);
  } finally {
    await admin.query('REVOKE TEMP ON DATABASE template1 FROM archon_app');
  }
});

it('C-02: repeated offline bootstrap preserves the ledger, schema and application data', async () => {
  const admin = await db.connect();
  const id = await seedSession(admin);
  const ledger = 'SELECT version, checksum FROM schema_migrations ORDER BY version';
  const before = await admin.query(ledger);
  expect(before.rows).toEqual([{ version: 1, checksum: expect.stringMatching(/^[a-f0-9]{64}$/) }]);
  await bootstrapRolesAndSchema(db.config);
  await runMigrations(db.runtimeConfig);
  await runMigrations(db.runtimeConfig);
  expect((await admin.query(ledger)).rows).toEqual(before.rows);
  expect((await admin.query('SELECT FROM sessions WHERE session_id=$1', [id])).rowCount).toBe(1);
  const tables = await admin.query(`SELECT tablename FROM pg_tables WHERE schemaname='public'`);
  expect(tables.rows.map(row => row.tablename)).toEqual(expect.arrayContaining([
    'sessions', 'session_events', 'searchable_messages', 'memories', 'memory_revisions',
    'user_credentials', 'oauth_states', 'browser_sessions', 'broker_operations', 'audit_log',
    'system_state', 'instance_leases', 'pr_watches', 'pr_observations', 'pending_session_deliveries',
    'wake_timers', 'github_http_cache', 'review_runs',
  ]));
  await admin.query(`SELECT recovery_mode,restore_epoch,auth_epoch,instance_epoch FROM system_state`);
  await admin.query(`SELECT host_id,restore_epoch FROM instance_leases`);
  await admin.query(`SELECT embedding_quarantined,reauth_required FROM user_credentials`);
  await admin.query(`SELECT auth_epoch,revoked_at,expires_at FROM browser_sessions`);
});

it('C-02: rejects schema drift even with an unchanged migration checksum', async () => {
  const admin = await db.connect();
  await admin.query('ALTER VIEW v_sessions SET (security_barrier=false)');
  try {
    await expect(runMigrations(db.runtimeConfig)).rejects.toThrow(/schema|privilege/i);
  } finally {
    await admin.query('ALTER VIEW v_sessions SET (security_barrier=true)');
  }
  // Tampering with view predicates or function bodies without changing flags must fail closed.
  const originalView = (await admin.query<{ def: string }>(
    `SELECT pg_get_viewdef('public.v_memories'::regclass, true) AS def`,
  )).rows[0]!.def;
  await admin.query(`CREATE OR REPLACE VIEW public.v_memories WITH (security_barrier=true) AS
    SELECT m.memory_id,m.github_repo_id,m.session_id,
           coalesce(m.repo_full_name,s.repo_full_name,(
             SELECT s2.repo_full_name FROM public.sessions s2
             WHERE s2.github_repo_id=m.github_repo_id ORDER BY s2.updated_at DESC LIMIT 1
           )) AS repo_full_name,
           m.title,m.content,m.revision,m.search_tsv,m.created_at,m.updated_at,m.status
    FROM public.memories m LEFT JOIN public.sessions s USING(session_id)`);
  await admin.query('ALTER VIEW public.v_memories OWNER TO archon_owner');
  try {
    await expect(runMigrations(db.runtimeConfig)).rejects.toThrow(/schema|privilege/i);
  } finally {
    await admin.query(`CREATE OR REPLACE VIEW public.v_memories WITH (security_barrier=true) AS ${originalView}`);
    await admin.query('ALTER VIEW public.v_memories OWNER TO archon_owner');
  }

  const originalFn = (await admin.query<{ def: string }>(
    `SELECT pg_get_functiondef('public.save_candidate_memory(bigint,bigint,uuid,bigint,bigint,text,text)'::regprocedure) AS def`,
  )).rows[0]!.def;
  await admin.query(`CREATE OR REPLACE FUNCTION public.save_candidate_memory(
    p_actor_user_id bigint,p_github_repo_id bigint,p_session_id uuid,p_expected_generation bigint,
    p_instance_epoch bigint,p_title text,p_content text
  ) RETURNS TABLE(memory_id uuid,revision integer) LANGUAGE plpgsql SECURITY DEFINER
  SET search_path=pg_catalog,public,pg_temp AS $$
  BEGIN
    RETURN;
  END $$`);
  await admin.query('ALTER FUNCTION public.save_candidate_memory(bigint,bigint,uuid,bigint,bigint,text,text) OWNER TO archon_memory_owner');
  try {
    await expect(runMigrations(db.runtimeConfig)).rejects.toThrow(/schema|privilege/i);
  } finally {
    await admin.query(originalFn);
    await admin.query('ALTER FUNCTION public.save_candidate_memory(bigint,bigint,uuid,bigint,bigint,text,text) OWNER TO archon_memory_owner');
  }

  // Revoked dangerous functions, app grant matrix, per-DB overrides, and writer idle timeout must be verified.
  for (const role of ['archon_search_mcp_ro', 'archon_migrator']) {
    await admin.query(`GRANT EXECUTE ON FUNCTION pg_catalog.pg_advisory_xact_lock(bigint) TO ${role}`);
    try {
      await expect(runMigrations(db.runtimeConfig)).rejects.toThrow(/schema|privilege/i);
    } finally {
      await admin.query(`REVOKE EXECUTE ON FUNCTION pg_catalog.pg_advisory_xact_lock(bigint) FROM ${role}`);
    }
  }
  await admin.query('GRANT TRUNCATE ON public.user_credentials TO archon_app');
  try {
    await expect(runMigrations(db.runtimeConfig)).rejects.toThrow(/schema|privilege/i);
  } finally {
    await admin.query('REVOKE TRUNCATE ON public.user_credentials FROM archon_app');
  }
  await admin.query('REVOKE INSERT ON public.sessions FROM archon_app');
  try {
    await expect(runMigrations(db.runtimeConfig)).rejects.toThrow(/schema|privilege/i);
  } finally {
    await admin.query('GRANT INSERT ON public.sessions TO archon_app');
  }
  await admin.query('ALTER ROLE archon_search_mcp_ro IN DATABASE archon_test SET statement_timeout = 0');
  try {
    await expect(runMigrations(db.runtimeConfig)).rejects.toThrow(/schema|privilege/i);
  } finally {
    await admin.query('ALTER ROLE archon_search_mcp_ro IN DATABASE archon_test RESET ALL');
  }
  await admin.query('ALTER ROLE archon_memory_mcp SET idle_in_transaction_session_timeout TO DEFAULT');
  try {
    await expect(runMigrations(db.runtimeConfig)).rejects.toThrow(/schema|privilege/i);
  } finally {
    await admin.query("ALTER ROLE archon_memory_mcp SET idle_in_transaction_session_timeout='5s'");
  }

  // Dropped constraints, weakened trigger events, non-public CREATE grants, and unexpected app functions fail closed.
  const constraintDef = (await admin.query<{ def: string }>(
    `SELECT pg_get_constraintdef(oid, true) AS def FROM pg_constraint WHERE conname='searchable_messages_embedding_state_check'`,
  )).rows[0]!.def;
  await admin.query('ALTER TABLE public.searchable_messages DROP CONSTRAINT searchable_messages_embedding_state_check');
  try {
    await expect(runMigrations(db.runtimeConfig)).rejects.toThrow(/schema|privilege/i);
  } finally {
    await admin.query(`ALTER TABLE public.searchable_messages ADD CONSTRAINT searchable_messages_embedding_state_check ${constraintDef}`);
  }
  await admin.query(`CREATE OR REPLACE TRIGGER record_memory AFTER INSERT ON public.memories
    FOR EACH ROW EXECUTE FUNCTION public.record_memory()`);
  try {
    await expect(runMigrations(db.runtimeConfig)).rejects.toThrow(/schema|privilege/i);
  } finally {
    await admin.query(`CREATE OR REPLACE TRIGGER record_memory AFTER INSERT OR UPDATE OF title,content,github_repo_id,status ON public.memories
      FOR EACH ROW EXECUTE FUNCTION public.record_memory()`);
  }
  await admin.query('CREATE SCHEMA extra_ddl; GRANT USAGE, CREATE ON SCHEMA extra_ddl TO archon_search_mcp_ro');
  try {
    await expect(runMigrations(db.runtimeConfig)).rejects.toThrow(/schema|privilege/i);
  } finally {
    await admin.query('DROP SCHEMA extra_ddl');
  }
  await admin.query(`CREATE FUNCTION public.admin_helper() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1';
    GRANT EXECUTE ON FUNCTION public.admin_helper() TO archon_app`);
  try {
    await expect(runMigrations(db.runtimeConfig)).rejects.toThrow(/schema|privilege/i);
  } finally {
    await admin.query('DROP FUNCTION public.admin_helper()');
  }
  // Custom migrator search_path omitting public must not cause false checksum drift.
  await admin.query('ALTER ROLE archon_migrator SET search_path = pg_catalog');
  try {
    await runMigrations(db.runtimeConfig);
  } finally {
    await admin.query('ALTER ROLE archon_migrator RESET search_path');
  }
  await runMigrations(db.runtimeConfig);
});

it('C-02: both corpora enforce vector(1024), attribution, versioned profiles and valid embedding states', async () => {
  const app = await db.connect('archon_app');
  const id = await seedSession(app);
  await app.query(`INSERT INTO session_events(session_id,seq,event_type,actor_user_id,redacted_text,
    source_repo_ids,payload_jsonb,candidate_derived,generation) VALUES($1,1,'message',$2,'sample',$3,'{}',false,$4)`,
  [id, actor, [repo], generation]);
  await app.query(`INSERT INTO searchable_messages(session_id,seq,content,source_repo_ids,content_hash,embedding_state)
    VALUES($1,1,'sample',$2,repeat('a',64),'skipped_unattributed')`, [id, [repo]]);
  await app.query(`INSERT INTO memories(session_id,github_repo_id,title,content,created_by_user_id,
    modified_by_user_id,write_source) VALUES($1,$2,'sample','body',$3,$3,'human_ui')`, [id, repo, actor]);
  expect((await app.query("SELECT FROM pg_extension WHERE extname='vector'")).rowCount).toBe(1);
  for (const table of ['memories', 'searchable_messages']) {
    const fields = await app.query(`SELECT attname,format_type(atttypid,atttypmod) AS type,attnotnull
      FROM pg_attribute WHERE attrelid=$1::regclass AND NOT attisdropped`, [table]);
    expect(fields.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ attname: 'embedding', type: 'vector(1024)' }),
      { attname: 'embedding_actor_user_id', type: 'bigint', attnotnull: false },
      expect.objectContaining({ attname: 'content_hash', attnotnull: true }),
    ]));
    const initial = await app.query(`SELECT embedding,embedding_actor_user_id,embedding_state
      FROM ${table} WHERE session_id=$1`, [id]);
    expect(initial.rows).toEqual([{ embedding: null, embedding_actor_user_id: null, embedding_state: 'skipped_unattributed' }]);
    const update = `UPDATE ${table} SET embedding_actor_user_id=$2,embedding_state=$3,
      embedding_profile=$4,embedding=$5 WHERE session_id=$1 RETURNING embedding_profile,vector_dims(embedding) AS dims`;
    for (const state of ['pending', 'failed']) {
      expect((await app.query(update, [id, actor, state, 'fixture:v1', null])).rowCount).toBe(1);
    }
    await expect(app.query(update, [id, actor, 'invalid', 'fixture:v1', null])).rejects.toMatchObject({ code: '23514' });
    await expect(app.query(update, [id, actor, 'embedded', 'fixture:v1', '[1,2]'])).rejects.toMatchObject({ code: '22000' });
    const vector = JSON.stringify(Array(1024).fill(1));
    expect((await app.query(update, [id, actor, 'embedded', 'fixture:v2', vector])).rows)
      .toEqual([{ embedding_profile: 'fixture:v2', dims: 1024 }]);
  }
});

it('C-02: archon_app can revoke browser sessions via revoked_at', async () => {
  const app = await db.connect('archon_app');
  const cookieHash = 'a'.repeat(64);
  await app.query(`INSERT INTO browser_sessions(cookie_hash,github_user_id,github_login,csrf,auth_epoch,expires_at)
    VALUES($1,$2,'octo',$3,0,now() + interval '1 hour')`, [cookieHash, actor, Buffer.from('csrf')]);
  const revoked = await app.query<{ revoked_at: string | null }>(
    'UPDATE browser_sessions SET revoked_at=now() WHERE cookie_hash=$1 RETURNING revoked_at',
    [cookieHash],
  );
  expect(revoked.rows[0]?.revoked_at).toBeTruthy();
  await app.query('DELETE FROM browser_sessions WHERE cookie_hash=$1', [cookieHash]);
});
