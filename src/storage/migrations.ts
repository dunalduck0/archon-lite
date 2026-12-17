import { readFileSync } from 'node:fs';
import { Pool, type ClientBase } from 'pg';
import { ConfigError } from '../shared/index.js';
import { connection, hash, roles, transaction, type StorageConfig } from './database.js';

const migration = (name: string) => readFileSync(new URL(`../../db/migrations/${name}.sql`, import.meta.url), 'utf8');
export const schema = migration('001_storage');
export const privileges = migration('privileges');
export const candidates = migration('candidates');
export const checksum = hash(schema + privileges + candidates);

export const definitionsChecksumExpr = `encode(sha256(convert_to(concat_ws(E'\\n--\\n',
  (SELECT string_agg(c.relname || ':' || pg_get_viewdef(c.oid, true), E'\\n' ORDER BY c.relname)
   FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind='v'
     AND c.relname IN ('v_sessions','v_session_events','v_searchable_messages','v_memories','v_review_runs','v_pr_watches')),
  (SELECT string_agg(p.oid::regprocedure::text || ':' || pg_get_functiondef(p.oid), E'\\n' ORDER BY p.oid::regprocedure::text)
   FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
     AND p.proname IN ('save_candidate_memory','edit_candidate_memory','archive_memory',
       'check_candidate_fence','memory_version','record_memory','append_only')),
  (SELECT string_agg(concat_ws(':', c.relname::text, con.conname::text, con.contype::text, pg_get_constraintdef(con.oid, true)), E'\\n' ORDER BY c.relname, con.conname)
   FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid
   WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')),
  (SELECT string_agg(concat_ws(':', c.relname::text, t.tgname::text, t.tgenabled::text, pg_get_triggerdef(t.oid, true)), E'\\n' ORDER BY c.relname, t.tgname)
   FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
   WHERE c.relnamespace='public'::regnamespace AND NOT t.tgisinternal)
), 'UTF8')), 'hex')`;

const runtimeRolesSql = `ARRAY[${roles.map(role => `'${role}'`).join(',')}]::name[]`;

export const verifySchemaSql = `WITH runtime AS (
      SELECT * FROM pg_roles WHERE rolname=ANY(${runtimeRolesSql})
    ), relations AS (
      SELECT oid,relname,reloptions,relkind,relowner FROM pg_class
        WHERE relnamespace='public'::regnamespace AND relkind IN ('r','v','m','p')
    ), app_matrix(table_name,can_select,can_insert,can_update,can_delete) AS (VALUES
      ('system_state',true,false,true,false),
      ('instance_leases',true,true,true,false),
      ('sessions',true,true,true,false),
      ('session_events',true,true,false,false),
      ('searchable_messages',true,true,true,true),
      ('memories',true,true,true,false),
      ('memory_revisions',true,true,false,false),
      ('audit_log',false,true,false,false),
      ('user_credentials',true,true,true,false),
      ('oauth_states',true,true,false,true),
      ('browser_sessions',true,true,true,true),
      ('broker_operations',true,true,true,false),
      ('publish_operations',true,true,true,false),
      ('review_runs',true,true,true,false),
      ('pr_watches',true,true,true,false),
      ('pr_observations',true,true,false,false),
      ('pending_session_deliveries',true,true,true,false),
      ('turn_admissions',true,true,false,false),
      ('wake_timers',true,true,true,false),
      ('github_http_cache',true,true,true,false)
    ), required(table_name,columns) AS (VALUES
      ('sessions','session_id github_repo_id generation holder_user_id github_login display_name repo_full_name status'),
      ('session_events','session_id generation seq source_repo_ids payload_jsonb candidate_derived'),
      ('searchable_messages','session_id seq source_repo_ids embedding_profile embedding_actor_user_id embedding_state content_hash'),
      ('memories','memory_id repo_full_name revision approval_digest content_hash embedding_profile embedding_actor_user_id embedding_state'),
      ('memory_revisions','memory_id version session_id generation'),('audit_log','session_id generation action'),
      ('system_state','recovery_mode restore_epoch auth_epoch instance_epoch'),('instance_leases','host_id restore_epoch instance_epoch'),
      ('browser_sessions','auth_epoch revoked_at expires_at'),('user_credentials','embedding_quarantined reauth_required'),
      ('oauth_states','state_hash'),('broker_operations','op_id'),('publish_operations','op_id'),
      ('review_runs','manifest_id'),('pr_watches','watch_id'),('pr_observations','observation_id'),
      ('pending_session_deliveries','delivery_key'),('turn_admissions','delivery_key'),
      ('wake_timers','timer_id'),('github_http_cache','cache_key')
    ), views AS (
      SELECT * FROM relations WHERE relkind='v' AND relname IN ('v_sessions','v_session_events','v_searchable_messages',
        'v_memories','v_review_runs','v_pr_watches') AND reloptions @> ARRAY['security_barrier=true']
    ), functions AS (
      SELECT * FROM pg_proc WHERE pronamespace='public'::regnamespace
        AND proname IN ('save_candidate_memory','edit_candidate_memory','archive_memory')
    ), ext_funcs AS (
      SELECT p.oid FROM pg_proc p
      JOIN pg_depend d ON d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e'
      JOIN pg_extension e ON d.refclassid='pg_extension'::regclass AND e.oid=d.refobjid
      WHERE p.pronamespace='public'::regnamespace AND e.extname IN ('vector','pg_trgm')
    )
    SELECT (SELECT count(*) FROM runtime)=4 AND (SELECT count(*) FROM views)=6
      AND (SELECT definitions_checksum FROM public.schema_migrations WHERE version=1)=(${definitionsChecksumExpr})
      AND pg_get_viewdef('public.v_memories'::regclass, true) ~* 'status\\s*=\\s*''approved'''
      AND pg_get_viewdef('public.v_session_events'::regclass, true) ~* 'memory_revisions'
      AND pg_get_viewdef('public.v_session_events'::regclass, true) ~* 'candidate_derived'
      AND pg_get_viewdef('public.v_searchable_messages'::regclass, true) ~* 'memory_revisions'
      AND pg_get_viewdef('public.v_searchable_messages'::regclass, true) ~* 'candidate_derived'
      AND pg_get_functiondef('public.check_candidate_fence(bigint,uuid,bigint,bigint,bigint)'::regprocedure) ~* 'recovery_mode'
      AND pg_get_functiondef('public.check_candidate_fence(bigint,uuid,bigint,bigint,bigint)'::regprocedure) ~* 'FOR SHARE'
      AND NOT EXISTS (SELECT FROM required q CROSS JOIN LATERAL unnest(string_to_array(q.columns,' ')) AS col(name)
        WHERE NOT EXISTS (SELECT FROM relations t JOIN pg_attribute a ON a.attrelid=t.oid
          WHERE t.relkind='r' AND t.relname=q.table_name AND a.attname=col.name AND NOT a.attisdropped))
      AND NOT EXISTS (SELECT FROM relations WHERE relowner<>'archon_owner'::regrole)
      AND NOT EXISTS (SELECT FROM views v JOIN pg_attribute a ON a.attrelid=v.oid WHERE a.attname='payload_jsonb')
      AND (SELECT count(*) FROM functions WHERE prosecdef AND proowner='archon_memory_owner'::regrole
        AND proconfig @> ARRAY['search_path=pg_catalog, public, pg_temp'])=3
      AND (SELECT count(*) FROM pg_roles WHERE rolname IN ('archon_owner','archon_memory_owner')
        AND NOT (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication))=2
      AND NOT EXISTS (SELECT FROM pg_auth_members a JOIN pg_roles r ON a.member=r.oid
        WHERE r.rolname=ANY(${runtimeRolesSql}) OR r.rolname IN ('archon_owner','archon_memory_owner'))
      AND NOT EXISTS (SELECT FROM pg_namespace WHERE nspowner IN (SELECT oid FROM runtime))
      AND NOT EXISTS (SELECT FROM pg_class WHERE relowner IN (SELECT oid FROM runtime))
      AND NOT EXISTS (SELECT FROM pg_proc WHERE proowner IN (SELECT oid FROM runtime))
      AND current_database() NOT IN ('postgres','template0','template1')
      AND NOT EXISTS (SELECT FROM runtime r CROSS JOIN pg_database d
        WHERE (d.datname IN ('postgres','template1') AND has_database_privilege(r.oid,d.oid,'CONNECT,TEMP,CREATE'))
           OR (d.datallowconn AND d.datname<>current_database() AND has_database_privilege(r.oid,d.oid,'CONNECT')))
      AND NOT EXISTS (SELECT FROM pg_db_role_setting s
        WHERE s.setdatabase=(SELECT oid FROM pg_database WHERE datname=current_database())
          AND (s.setrole=0 OR s.setrole IN (SELECT oid FROM runtime)))
      AND NOT EXISTS (SELECT FROM pg_namespace n CROSS JOIN runtime r
        WHERE has_schema_privilege(r.oid,n.oid,'CREATE'))
      AND NOT EXISTS (SELECT FROM runtime r WHERE rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication
        OR rolbypassrls OR rolinherit OR NOT rolcanlogin OR pg_has_role(r.oid,'archon_admin','MEMBER')
        OR NOT has_database_privilege(r.oid,current_database(),'CONNECT')
        OR has_database_privilege(r.oid,current_database(),'CREATE,TEMP')
        OR (rolname='archon_search_mcp_ro' AND NOT coalesce(rolconfig @> ARRAY['work_mem=4MB','default_transaction_read_only=on'],false))
        OR (rolname='archon_memory_mcp' AND NOT coalesce(rolconfig @> ARRAY['idle_in_transaction_session_timeout=5s'],false))
        OR (rolname IN ('archon_memory_mcp','archon_search_mcp_ro') AND
          (rolconnlimit NOT BETWEEN 1 AND 6 OR NOT coalesce(rolconfig @> ARRAY['statement_timeout=5s','lock_timeout=1s'],false))))
      AND NOT EXISTS (SELECT FROM pg_proc p CROSS JOIN runtime r
        WHERE p.pronamespace='pg_catalog'::regnamespace
          AND p.proname ~ '^(pg_(try_)?advisory_|pg_(notify|terminate_backend|cancel_backend|reload_conf|read_file|read_binary_file|ls_dir|stat_file|log_backend_memory_context|create_restore_point|switch_wal|export_snapshot|replication_origin_|logical_slot_|create_logical_replication_slot|create_physical_replication_slot)|lo_|loread|lowrite|dblink)'
          AND has_function_privilege(r.oid,p.oid,'EXECUTE')
          AND NOT (r.rolname='archon_app' AND p.oid::regprocedure::text='pg_try_advisory_lock(bigint)'))
      AND NOT EXISTS (SELECT FROM relations t CROSS JOIN runtime r
        WHERE (rolname IN ('archon_memory_mcp','archon_search_mcp_ro','archon_migrator') AND
          (has_table_privilege(r.oid,t.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
          OR has_any_column_privilege(r.oid,t.oid,'INSERT,UPDATE,REFERENCES')
          OR has_any_column_privilege(r.oid,t.oid,'SELECT') <>
             ((r.rolname='archon_search_mcp_ro' AND t.oid IN (SELECT oid FROM views))
              OR (r.rolname='archon_migrator' AND t.relname='schema_migrations'))))
        OR (t.relname IN ('memory_revisions','audit_log') AND has_table_privilege(r.oid,t.oid,'UPDATE,DELETE,TRUNCATE')))
      AND NOT EXISTS (SELECT FROM relations t LEFT JOIN app_matrix m ON m.table_name=t.relname
        WHERE has_table_privilege('archon_app',t.oid,'TRUNCATE,REFERENCES,TRIGGER')
          OR has_any_column_privilege('archon_app',t.oid,'REFERENCES')
          OR has_table_privilege('archon_app',t.oid,'SELECT') <> coalesce(m.can_select,false)
          OR has_any_column_privilege('archon_app',t.oid,'SELECT') <> coalesce(m.can_select,false)
          OR has_table_privilege('archon_app',t.oid,'INSERT') <> coalesce(m.can_insert,false)
          OR has_any_column_privilege('archon_app',t.oid,'INSERT') <> coalesce(m.can_insert,false)
          OR has_table_privilege('archon_app',t.oid,'UPDATE') <> coalesce(m.can_update,false)
          OR has_any_column_privilege('archon_app',t.oid,'UPDATE') <> coalesce(m.can_update,false)
          OR has_table_privilege('archon_app',t.oid,'DELETE') <> coalesce(m.can_delete,false))
      AND NOT EXISTS (SELECT FROM pg_proc f JOIN pg_namespace n ON n.oid=f.pronamespace CROSS JOIN runtime r
        WHERE n.nspname NOT IN ('pg_catalog','information_schema')
        AND has_function_privilege(r.oid,f.oid,'EXECUTE') <>
          ((r.rolname='archon_memory_mcp' AND f.oid IN (SELECT oid FROM functions))
           OR (r.rolname='archon_app' AND f.oid IN (SELECT oid FROM ext_funcs) AND NOT f.prosecdef)))
      AND NOT has_any_column_privilege('archon_memory_owner','public.user_credentials','SELECT,INSERT,UPDATE')
      AND NOT has_table_privilege('archon_memory_owner','public.user_credentials','DELETE,TRUNCATE')
      AND (SELECT count(*) FROM pg_trigger WHERE tgname IN ('audit_append_only','revisions_append_only',
        'version_memory','record_memory') AND tgenabled IN ('O','A'))=4
      AND (SELECT count(*) FROM pg_attribute WHERE attrelid IN ('public.memories'::regclass,
        'public.searchable_messages'::regclass) AND attname='embedding' AND format_type(atttypid,atttypmod)='vector(1024)')=2 AS ok`;

export async function verifySchema(c: ClientBase) {
  await c.query('SET LOCAL search_path = pg_catalog, public, pg_temp');
  const versions = await c.query<{ version: number; checksum: string }>('SELECT version,checksum FROM public.schema_migrations');
  if (versions.rows.length !== 1 || versions.rows[0]?.version !== 1 || versions.rows[0].checksum !== checksum) {
    throw new ConfigError('Storage migration checksum mismatch');
  }
  const result = await c.query<{ ok: boolean }>(verifySchemaSql);
  if (result.rows[0]?.ok !== true) throw new ConfigError('Storage schema or role privilege drift');
}

export async function runMigrations(config: StorageConfig): Promise<void> {
  const pool = new Pool(connection(config.postgres, await config.keys.getRuntimeDbCredentials(), 'archon_migrator'));
  try {
    await transaction(pool, async c => {
      await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      // Version 1 includes privileged roles, extensions and ownership. Only the
      // offline bootstrap may install it; runtime migrations require that base.
      const installed = await c.query<{ ledger: string | null }>("SELECT to_regclass('public.schema_migrations') AS ledger");
      if (!installed.rows[0]?.ledger) throw new ConfigError('Initial storage bootstrap required');
      await verifySchema(c);
    });
  } finally { await pool.end(); }
}
