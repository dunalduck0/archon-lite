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
  const versions = await c.query('SELECT version,checksum FROM public.schema_migrations');
  if (versions.rows.length !== 1 || versions.rows[0].version !== 1 || versions.rows[0].checksum !== checksum) {
    throw new ConfigError('Storage migration checksum mismatch');
  }
  const result = await c.query(`WITH runtime AS (
      SELECT * FROM pg_roles WHERE rolname=ANY($1)
    ), relations AS (
      SELECT oid,relname,reloptions FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','v','m')
    ), views AS (
      SELECT * FROM relations WHERE relname IN ('v_sessions','v_session_events','v_searchable_messages',
        'v_memories','v_review_runs','v_pr_watches') AND reloptions @> ARRAY['security_barrier=true']
    ), functions AS (
      SELECT * FROM pg_proc WHERE pronamespace='public'::regnamespace
        AND proname IN ('save_candidate_memory','edit_candidate_memory','archive_memory')
    )
    SELECT (SELECT count(*) FROM runtime)=4 AND (SELECT count(*) FROM views)=6
      AND (SELECT count(*) FROM functions WHERE prosecdef AND proowner='archon_memory_owner'::regrole
        AND proconfig @> ARRAY['search_path=pg_catalog, public, pg_temp'])=3
      AND (SELECT count(*) FROM pg_roles WHERE rolname IN ('archon_owner','archon_memory_owner')
        AND NOT (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication))=2
      AND NOT EXISTS (SELECT FROM pg_auth_members a JOIN runtime r ON a.member=r.oid)
      AND NOT EXISTS (SELECT FROM runtime r CROSS JOIN pg_database d WHERE d.datallowconn
        AND d.datname<>current_database() AND has_database_privilege(r.oid,d.oid,'CONNECT'))
      AND NOT EXISTS (SELECT FROM runtime r WHERE rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication
        OR rolbypassrls OR NOT rolcanlogin OR pg_has_role(r.oid,'archon_admin','MEMBER')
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
        WHERE (rolname IN ('archon_memory_mcp','archon_search_mcp_ro') AND
          (has_table_privilege(r.oid,t.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
          OR has_any_column_privilege(r.oid,t.oid,'INSERT,UPDATE,REFERENCES')
          OR has_any_column_privilege(r.oid,t.oid,'SELECT') <>
             (r.rolname='archon_search_mcp_ro' AND t.oid IN (SELECT oid FROM views))))
        OR (t.relname IN ('memory_revisions','audit_log') AND has_table_privilege(r.oid,t.oid,'UPDATE,DELETE,TRUNCATE')))
      AND NOT EXISTS (SELECT FROM functions f CROSS JOIN runtime r
        WHERE has_function_privilege(r.oid,f.oid,'EXECUTE') <> (r.rolname='archon_memory_mcp'))
      AND NOT has_any_column_privilege('archon_memory_owner','public.user_credentials','SELECT,INSERT,UPDATE')
      AND NOT has_table_privilege('archon_memory_owner','public.user_credentials','DELETE,TRUNCATE')
      AND (SELECT count(*) FROM pg_trigger WHERE tgname IN ('audit_append_only','revisions_append_only',
        'version_memory','record_memory') AND tgenabled IN ('O','A'))=4
      AND (SELECT count(*) FROM pg_attribute WHERE attrelid IN ('public.memories'::regclass,
        'public.searchable_messages'::regclass) AND attname='embedding' AND format_type(atttypid,atttypmod)='vector(1024)')=2 AS ok`,
  [roles]);
  if (!result.rows[0].ok) throw new ConfigError('Storage schema or role privilege drift');
}

export async function runMigrations(config: StorageConfig): Promise<void> {
  const pool = new Pool(connection(config.postgres, await config.keys.getRuntimeDbCredentials(), 'archon_migrator'));
  try {
    await transaction(pool, async c => {
      await c.query('SELECT pg_advisory_xact_lock(74005)');
      // Version 1 includes privileged roles, extensions and ownership. Only the
      // offline bootstrap may install it; runtime migrations require that base.
      const installed = await c.query("SELECT to_regclass('public.schema_migrations') AS ledger");
      if (!installed.rows[0].ledger) throw new ConfigError('Initial storage bootstrap required');
      await verifySchema(c);
    });
  } finally { await pool.end(); }
}
