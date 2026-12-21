import { createHash } from 'node:crypto';
import type { Writer } from '../conversation/snapshot-store.ts';

const schema = 'c4_oauth_dispatch';
export const dispatchRows = `${schema}.attempt`;
export const dispatchFence = "phase IN ('claimed', 'send_intent', 'blocked')";
type Query = Writer['query'];
const unavailable = () => new Error('Private OAuth pending dispatch unavailable');

async function catalog(query: Query) {
  const result = await query<{ marker: string | null; identity: string; valid: boolean; constraints: string[] }>(`SELECT
    obj_description(n.oid, 'pg_namespace') AS marker,
    n.oid || ':' || c.oid || ':' || i.oid || ':' || p.oid AS identity,
    n.nspowner = p.relowner AND n.nspacl IS NULL
      AND c.relowner = n.nspowner AND c.relacl IS NULL AND c.relkind = 'r'
      AND c.relpersistence = 'p' AND NOT c.relispartition AND NOT c.relrowsecurity
      AND (SELECT count(*) FROM pg_class WHERE relnamespace = n.oid) = 2
      AND (SELECT count(*) FROM pg_index WHERE indrelid = c.oid) = 1
      AND EXISTS (SELECT FROM pg_index WHERE indexrelid = i.oid AND indrelid = c.oid
        AND indisunique AND indisprimary AND indisvalid AND indisready AND indislive AND indimmediate)
      AND NOT EXISTS (SELECT FROM pg_event_trigger)
      AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid = c.oid AND NOT tgisinternal)
      AND NOT EXISTS (SELECT FROM pg_rewrite WHERE ev_class = c.oid)
      AND NOT EXISTS (SELECT FROM pg_inherits WHERE inhparent = c.oid OR inhrelid = c.oid)
      AND NOT EXISTS (SELECT FROM pg_policy WHERE polrelid = c.oid)
      AND NOT EXISTS (SELECT FROM pg_depend WHERE refclassid = 'pg_namespace'::regclass
        AND refobjid = n.oid AND classid NOT IN ('pg_class'::regclass, 'pg_constraint'::regclass))
      AND NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = c.oid AND (NOT convalidated OR condeferrable))
      AND NOT EXISTS (SELECT FROM pg_attrdef WHERE adrelid = c.oid)
      AND (SELECT string_agg(attname || ':' || format_type(atttypid, atttypmod) ||
        CASE WHEN attnotnull THEN '!' ELSE '' END, ' ' ORDER BY attnum)
        FROM pg_attribute WHERE attrelid = c.oid AND attnum > 0 AND NOT attisdropped AND attacl IS NULL) =
        'ordinal:bigint! generation:uuid! phase:text! attempt_id:uuid'
      AND (SELECT count(*) FROM pg_attribute WHERE attrelid = c.oid AND attnum > 0) = 4 AS valid,
    ARRAY(SELECT regexp_replace(pg_get_constraintdef(oid), '[[:space:]()]', '', 'g')
      FROM pg_constraint WHERE conrelid = c.oid AND contype <> 'n') AS constraints
    FROM pg_namespace n
    LEFT JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = 'attempt'
    LEFT JOIN pg_class i ON i.relnamespace = n.oid AND i.relname = 'attempt_pkey'
    LEFT JOIN pg_class p ON p.oid = to_regclass('public.c4_oauth_provision')
    WHERE n.nspname = '${schema}'`);
  const row = result.rows[0];
  if (!row) return;
  const expected = [
    'PRIMARYKEYordinal', 'FOREIGNKEYordinalREFERENCESpublic.c4_oauth_pendingordinal',
    "CHECKphase=ANYARRAY['eligible'::text,'claimed'::text,'send_intent'::text,'complete'::text,'ambiguous'::text,'refused'::text,'blocked'::text]",
    "CHECKphase='eligible'::text=attempt_idISNULL",
  ];
  if (!row.valid || !/^\d+(?::\d+){3}$/.test(row.identity) ||
      row.constraints.length !== expected.length || !expected.every(value => row.constraints.includes(value))) throw unavailable();
  return row;
}

const marker = (id: string) => `OAuth pending dispatch v1 ${createHash('sha256').update(id).digest('hex')}`;

export async function dispatchInstalled(query: Query) {
  const row = await catalog(query);
  if (!row) return false;
  if (row.marker !== marker(row.identity)) throw unavailable();
  return true;
}

export async function requireDispatchDiagnostics(query: Query) {
  const expected = {
    log_destination: 'stderr', log_statement: 'none', log_min_error_statement: 'panic', log_error_verbosity: 'terse',
    log_parameter_max_length: '0', log_parameter_max_length_on_error: '0',
    log_duration: 'off', log_min_duration_statement: '-1', log_min_duration_sample: '-1', log_transaction_sample_rate: '0',
    debug_print_parse: 'off', debug_print_rewritten: 'off', debug_print_plan: 'off',
    log_statement_stats: 'off', log_parser_stats: 'off', log_planner_stats: 'off', log_executor_stats: 'off',
    shared_preload_libraries: '', session_preload_libraries: '', local_preload_libraries: '',
  };
  const { rows } = await query<{ name: string; setting: string }>(
    'SELECT name, setting FROM pg_settings WHERE name = ANY($1::text[])', [Object.keys(expected)]);
  const settings = new Map(rows.map(({ name, setting }) => [name, setting]));
  if (!Object.entries(expected).every(([name, value]) => settings.get(name) === value)) throw unavailable();
}

export async function installOAuthDispatch(query: Query) {
  await query(`CREATE SCHEMA ${schema};
    CREATE TABLE ${dispatchRows} (
      ordinal bigint PRIMARY KEY REFERENCES public.c4_oauth_pending(ordinal),
      generation uuid NOT NULL,
      phase text NOT NULL CHECK (phase IN ('eligible','claimed','send_intent','complete','ambiguous','refused','blocked')),
      attempt_id uuid,
      CHECK ((phase = 'eligible') = (attempt_id IS NULL))
    )`);
  const state = await catalog(query);
  if (!state || state.marker !== null) throw unavailable();
  await query(`COMMENT ON SCHEMA ${schema} IS '${marker(state.identity)}'`);
  if (!await dispatchInstalled(query)) throw unavailable();
}
