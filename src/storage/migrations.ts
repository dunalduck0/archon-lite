import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { PoolClient } from 'pg';
import { ConfigError, type PostgresConfig } from '../shared/index.js';
import { withDatabase } from './database.js';

function sql(file: string): string {
  return readFileSync(new URL(`../../db/migrations/${file}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
}

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

// Hash stable catalog definitions, not heap contents, statistics or relfilenodes.
// The app peer reads catalog metadata without access to role secrets.
async function catalogHash(client: PoolClient): Promise<string> {
  const { rows } = await client.query<{ definition: string }>(`
    WITH objects AS (SELECT * FROM pg_class WHERE relnamespace IN ('public'::regnamespace,'archon_guard'::regnamespace)),
    definitions(value) AS (
      SELECT jsonb_build_array('role',rolname,rolsuper,rolinherit,rolcreaterole,rolcreatedb,
        rolcanlogin,rolreplication,rolconnlimit,rolbypassrls,rolconfig)
        FROM pg_roles WHERE rolname LIKE 'archon\\_%'
      UNION ALL SELECT jsonb_build_array('membership',roleid::regrole,member::regrole,
        admin_option,inherit_option,set_option) FROM pg_auth_members
        WHERE member::regrole::text LIKE 'archon\\_%' OR roleid::regrole::text LIKE 'archon\\_%'
      UNION ALL SELECT jsonb_build_array('db',datname,datdba::regrole,datacl)
        FROM pg_database WHERE datname IN ('archon_lite','postgres','template1')
      UNION ALL SELECT jsonb_build_array('settings',setrole::regrole,setdatabase=0,setconfig)
        FROM pg_db_role_setting WHERE setdatabase=0 OR setdatabase=(SELECT oid FROM pg_database WHERE datname='archon_lite')
      UNION ALL SELECT jsonb_build_array('parameter',parname,paracl) FROM pg_parameter_acl
      UNION ALL SELECT jsonb_build_array('tablespace',spcname,spcacl) FROM pg_tablespace
      UNION ALL SELECT jsonb_build_array('catalog',relname,relowner::regrole,
        coalesce(relacl,acldefault('r',relowner)))
        FROM pg_class WHERE relnamespace='pg_catalog'::regnamespace
      UNION ALL SELECT jsonb_build_array('catalog-column',c.relname,a.attname,a.attacl)
        FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
        WHERE c.relnamespace='pg_catalog'::regnamespace AND cardinality(a.attacl)>0
      UNION ALL SELECT jsonb_build_array('schema',nspname,nspowner::regrole,nspacl)
        FROM pg_namespace WHERE nspname NOT LIKE 'pg_temp_%' AND nspname NOT LIKE 'pg_toast_temp_%'
      UNION ALL SELECT jsonb_build_array('extension',extname,extversion,extowner::regrole) FROM pg_extension
      UNION ALL SELECT jsonb_build_array('object',relname,relkind,relpersistence,relowner::regrole,relacl,
        relrowsecurity,relforcerowsecurity) FROM objects
      UNION ALL SELECT jsonb_build_array('column',c.relname,a.attname,a.attnum,format_type(a.atttypid,a.atttypmod),
        a.attnotnull,a.attacl,pg_get_expr(d.adbin,d.adrelid))
        FROM objects c JOIN pg_attribute a ON a.attrelid=c.oid
        LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
        WHERE a.attnum>0 AND NOT a.attisdropped
      UNION ALL SELECT jsonb_build_array('constraint',conrelid::regclass,conname,convalidated,pg_get_constraintdef(oid))
        FROM pg_constraint WHERE connamespace='public'::regnamespace
      UNION ALL SELECT jsonb_build_array('rule',ev_class::regclass,rulename,ev_enabled,pg_get_ruledef(oid))
        FROM pg_rewrite WHERE ev_class IN (SELECT oid FROM objects)
      UNION ALL SELECT jsonb_build_array('index',pg_get_indexdef(indexrelid),indisvalid)
        FROM pg_index WHERE indrelid IN (SELECT oid FROM objects)
      UNION ALL SELECT jsonb_build_array('trigger',pg_get_triggerdef(oid),tgenabled)
        FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN (SELECT oid FROM objects)
      UNION ALL SELECT jsonb_build_array('internal',t.tgrelid::regclass,c.conrelid::regclass,
        c.conname,t.tgfoid::regprocedure,t.tgtype,t.tgenabled)
        FROM pg_trigger t LEFT JOIN pg_constraint c ON c.oid=t.tgconstraint
        WHERE t.tgisinternal AND t.tgrelid IN (SELECT oid FROM objects)
      UNION ALL SELECT jsonb_build_array('function',oid::regprocedure,proowner::regrole,proacl,
        prosecdef,proconfig,prosrc) FROM pg_proc
        WHERE proacl IS NOT NULL OR has_schema_privilege('archon_app',pronamespace,'USAGE')
      UNION ALL SELECT jsonb_build_array('defaults',defaclrole::regrole,defaclobjtype,defaclacl)
        FROM pg_default_acl
    ) SELECT value::text AS definition FROM definitions ORDER BY value::text COLLATE "C"`);
  return digest(rows.map(row => row.definition).join('\n'));
}

export async function migrate(client: PoolClient, mode: 'bootstrap' | 'migrate' | 'daemon'): Promise<void> {
  const privileges = sql('privileges.sql');
  const schema = sql('001_storage.sql');
  const name = '001_storage';
  const checksum = digest(`${privileges}\0${schema}`);
  const candidates = sql('candidates.sql');
  const evidence = sql('session_evidence.sql');
  if (mode !== 'daemon') await client.query("SELECT pg_advisory_xact_lock(hashtext('archon.migrations'))");
  const { rows } = await client.query<{ installed: boolean }>(
    "SELECT to_regclass('public.schema_migrations') IS NOT NULL AS installed",
  );
  if (rows[0]?.installed === false) {
    if (mode !== 'bootstrap') throw new ConfigError('Offline PostgreSQL bootstrap required.');
    await client.query(privileges);
    await client.query('SET LOCAL ROLE archon_owner');
    await client.query(schema);
    await client.query(`INSERT INTO public.schema_migrations(name,checksum,catalog_hash)
      VALUES ($1,$2,$3)`, [name, checksum, await catalogHash(client)]);
  }
  if (mode === 'migrate') await client.query('SET LOCAL ROLE archon_owner');
  const applied = await client.query<{ name: string; checksum: string; catalog_hash: string }>(
    'SELECT name,checksum,catalog_hash FROM public.schema_migrations ORDER BY name',
  );
  const first = applied.rows[0];
  const second = applied.rows[1];
  const third = applied.rows[2];
  if (applied.rows.length > 3 || first?.name !== name || first.checksum !== checksum ||
      (second && (second.name !== 'candidates' || second.checksum !== digest(candidates))) ||
      (third && (third.name !== 'session_evidence' || third.checksum !== digest(evidence)))) {
    throw new ConfigError('PostgreSQL migration checksum mismatch.');
  }
  // Compare the installed tip *before* applying anything; never bless drift
  // during an upgrade or rewrite the original installation fingerprint.
  if ((third ?? second ?? first).catalog_hash !== await catalogHash(client)) {
    throw new ConfigError('PostgreSQL schema or privilege drift.');
  }
  const policy = await client.query<{ valid: boolean }>('SELECT archon_guard.peer_policy_valid() AS valid');
  if (policy.rows[0]?.valid !== true) throw new ConfigError('PostgreSQL peer policy drift.');
  if (!second) {
    if (mode === 'daemon') throw new ConfigError('Offline PostgreSQL migration required.');
    if (mode === 'bootstrap') await client.query('SET LOCAL ROLE archon_owner');
    await client.query(candidates);
    await client.query(`INSERT INTO public.schema_migrations(name,checksum,catalog_hash)
      VALUES ('candidates',$1,$2)`, [digest(candidates), await catalogHash(client)]);
  }
  if (!third) {
    if (mode === 'daemon') throw new ConfigError('Offline PostgreSQL migration required.');
    if (mode === 'bootstrap') await client.query('SET LOCAL ROLE archon_owner');
    try {
      await client.query(evidence);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'P0A01') {
        throw new ConfigError('Stop the daemon, reconcile legacy operations against GitHub and archive all rows before retrying the offline migration with empty tables.');
      }
      throw error;
    }
    await client.query(`INSERT INTO public.schema_migrations(name,checksum,catalog_hash)
      VALUES ('session_evidence',$1,$2)`, [digest(evidence), await catalogHash(client)]);
  }
}

export async function runMigrations(config: PostgresConfig): Promise<void> {
  await withDatabase(config, 'migrate', client => migrate(client, 'migrate'));
}

export async function validateMigrations(config: PostgresConfig): Promise<void> {
  await withDatabase(config, 'daemon', client => migrate(client, 'daemon'));
}
