import { readFileSync } from 'node:fs';
import { Pool, type ClientBase } from 'pg';
import { ConfigError } from '../shared/index.js';
import { connection, hash, roles, transaction, type StorageConfig } from './database.js';

const migration = (name: string) => readFileSync(new URL(`../../db/migrations/${name}.sql`, import.meta.url), 'utf8');
export const schema = migration('001_storage');
export const privileges = migration('privileges');
export const candidates = migration('candidates');
export const checksum = hash(schema + privileges + candidates);

export async function verifySchema(c: ClientBase) {
  const versions = await c.query<{ version: number; checksum: string }>('SELECT version,checksum FROM public.schema_migrations');
  if (versions.rows.length !== 1 || versions.rows[0]?.version !== 1 || versions.rows[0].checksum !== checksum) {
    throw new ConfigError('Storage migration checksum mismatch');
  }
  const result = await c.query<{ ok: boolean }>(`WITH runtime AS (
      SELECT * FROM pg_roles WHERE rolname=ANY($1)
    ), relations AS (
      SELECT oid,relname,reloptions,relkind,relowner FROM pg_class
        WHERE relnamespace='public'::regnamespace AND relkind IN ('r','v','m','p')
    ), required(table_name,columns) AS (VALUES
      ('sessions','session_id github_repo_id generation holder_user_id github_login display_name repo_full_name status'),
      ('session_events','session_id generation seq source_repo_ids payload_jsonb candidate_derived'),
      ('searchable_messages','session_id seq source_repo_ids embedding_profile embedding_actor_user_id embedding_state content_hash'),
      ('memories','memory_id revision approval_digest content_hash embedding_profile embedding_actor_user_id embedding_state'),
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
    )
    SELECT (SELECT count(*) FROM runtime)=4 AND (SELECT count(*) FROM views)=6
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
        WHERE r.rolname=ANY($1) OR r.rolname IN ('archon_owner','archon_memory_owner'))
      AND NOT EXISTS (SELECT FROM pg_namespace WHERE nspowner IN (SELECT oid FROM runtime))
      AND NOT EXISTS (SELECT FROM pg_class WHERE relowner IN (SELECT oid FROM runtime))
      AND NOT EXISTS (SELECT FROM pg_proc WHERE proowner IN (SELECT oid FROM runtime))
      AND current_database() NOT IN ('postgres','template0','template1')
      AND NOT EXISTS (SELECT FROM runtime r CROSS JOIN pg_database d
        WHERE (d.datname IN ('postgres','template1') AND has_database_privilege(r.oid,d.oid,'CONNECT,TEMP,CREATE'))
           OR (d.datallowconn AND d.datname<>current_database() AND has_database_privilege(r.oid,d.oid,'CONNECT')))
      AND NOT EXISTS (SELECT FROM runtime r WHERE rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication
        OR rolbypassrls OR rolinherit OR NOT rolcanlogin OR pg_has_role(r.oid,'archon_admin','MEMBER')
        OR NOT has_database_privilege(r.oid,current_database(),'CONNECT')
        OR has_database_privilege(r.oid,current_database(),'CREATE,TEMP')
        OR has_schema_privilege(r.oid,'public','CREATE')
        OR (rolname='archon_search_mcp_ro' AND NOT coalesce(rolconfig @> ARRAY['work_mem=4MB','default_transaction_read_only=on'],false))
        OR (rolname IN ('archon_memory_mcp','archon_search_mcp_ro') AND
          (rolconnlimit NOT BETWEEN 1 AND 6 OR NOT coalesce(rolconfig @> ARRAY['statement_timeout=5s','lock_timeout=1s'],false))))
      AND NOT EXISTS (SELECT FROM pg_proc p WHERE p.pronamespace='pg_catalog'::regnamespace
        AND p.proname IN ('pg_try_advisory_lock','pg_advisory_lock','pg_notify','pg_terminate_backend','lo_create')
        AND (has_function_privilege('archon_search_mcp_ro',p.oid,'EXECUTE')
          OR has_function_privilege('archon_memory_mcp',p.oid,'EXECUTE')))
      AND NOT EXISTS (SELECT FROM relations t CROSS JOIN runtime r
        WHERE (rolname IN ('archon_memory_mcp','archon_search_mcp_ro','archon_migrator') AND
          (has_table_privilege(r.oid,t.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
          OR has_any_column_privilege(r.oid,t.oid,'INSERT,UPDATE,REFERENCES')
          OR has_any_column_privilege(r.oid,t.oid,'SELECT') <>
             ((r.rolname='archon_search_mcp_ro' AND t.oid IN (SELECT oid FROM views))
              OR (r.rolname='archon_migrator' AND t.relname='schema_migrations'))))
        OR (rolname='archon_app' AND (t.relkind='v' OR t.relname='schema_migrations')
          AND has_table_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
        OR (t.relname IN ('memory_revisions','audit_log') AND has_table_privilege(r.oid,t.oid,'UPDATE,DELETE,TRUNCATE')))
      AND NOT EXISTS (SELECT FROM pg_proc f CROSS JOIN runtime r WHERE f.pronamespace='public'::regnamespace
        AND (r.rolname<>'archon_app' OR f.proowner IN ('archon_owner'::regrole,'archon_memory_owner'::regrole))
        AND has_function_privilege(r.oid,f.oid,'EXECUTE') <>
          (r.rolname='archon_memory_mcp' AND f.oid IN (SELECT oid FROM functions)))
      AND NOT has_any_column_privilege('archon_memory_owner','public.user_credentials','SELECT,INSERT,UPDATE')
      AND NOT has_table_privilege('archon_memory_owner','public.user_credentials','DELETE,TRUNCATE')
      AND (SELECT count(*) FROM pg_trigger WHERE tgname IN ('audit_append_only','revisions_append_only',
        'version_memory','record_memory') AND tgenabled IN ('O','A'))=4
      AND (SELECT count(*) FROM pg_attribute WHERE attrelid IN ('public.memories'::regclass,
        'public.searchable_messages'::regclass) AND attname='embedding' AND format_type(atttypid,atttypmod)='vector(1024)')=2 AS ok`,
  [roles]);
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
