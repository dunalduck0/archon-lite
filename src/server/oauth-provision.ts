import { installOAuthMemory, oauthMemoryCatalog, requireOAuthMemory, upgradeOAuthMemory } from '../conversation/note-store.ts';
import { installOAuthArtifacts, requireOAuthArtifacts } from '../conversation/oauth-artifact-store.ts';
import { installOAuthGrantSchema, readOAuthGrantKey, requireOAuthGrantSchema } from '../conversation/oauth-grant-store.ts';
import { readDatabaseSettings } from '../conversation/private-input.ts';
import { acquireWriter } from '../conversation/snapshot-store.ts';
import { oauthAccountActor, requireOAuthWorkspace, requirePristineDatabase, seedOAuthWorkspace } from '../conversation/workspace-store.ts';
import { installOAuthControlsSchema, installOAuthPendingSchema, requireOAuthControlsSchema, requireOAuthPendingSchema } from './oauth-pending-requests.ts';
import { installOAuthDispatch } from './oauth-pending-install.ts';
import { installOAuthValidationSchema } from './oauth-validation-store.ts';

try {
  const validation = process.argv.length === 3 && process.argv[2] === '--upgrade-validation';
  const pending = process.argv.length === 3 && process.argv[2] === '--upgrade-pending';
  const controls = process.argv.length === 3 && process.argv[2] === '--upgrade-controls';
  const memory = process.argv.length === 3 && process.argv[2] === '--install-memory';
  const memoryUpgrade = process.argv.length === 3 && process.argv[2] === '--upgrade-memory';
  const artifacts = process.argv.length === 3 && process.argv[2] === '--install-artifacts';
  const dispatch = process.argv.length === 3 && process.argv[2] === '--install-dispatch';
  if (!validation && !pending && !controls && !memory && !memoryUpgrade && !artifacts && !dispatch && process.argv.length !== 2)
    throw new Error('Unexpected operands');
  const key = await readOAuthGrantKey();
  const writer = await acquireWriter(await readDatabaseSettings());
  try {
    await writer.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    if (memory || memoryUpgrade || artifacts || dispatch) {
      await writer.query('LOCK TABLE ONLY public.c4_membership IN SHARE MODE');
      await requireOAuthWorkspace(writer);
      await requireOAuthGrantSchema(writer, key);
      const { fingerprint } = await oauthMemoryCatalog(writer, 'public');
      // Exact PostgreSQL 17 catalog after frozen provision, pending and controls.
      if (fingerprint !== '8a0fb4334bdbc64486ff1d34ba362aae7a6489b89ba7d40ee2c7ac7722c4088f') {
        throw new Error('Incompatible OAuth Memory baseline');
      }
      await requireOAuthControlsSchema(writer.query);
      const { rows } = await writer.query<{ valid: boolean }>(`SELECT
        count(*) = 2 AND bool_and(workspace_id = 1 AND actor = ANY($1::text[])) AS valid
        FROM public.c4_membership`, [[51274745, 371530974].map(oauthAccountActor)]);
      if (rows[0]?.valid !== true) throw new Error('Incompatible OAuth Memory membership');
      if (dispatch) {
        await requireOAuthMemory(writer, 2);
        await requireOAuthArtifacts(writer);
        await installOAuthDispatch(writer.query);
      } else if (artifacts) {
        await requireOAuthMemory(writer, 2);
        await installOAuthArtifacts(writer);
      } else if (memoryUpgrade) await upgradeOAuthMemory(writer);
      else await installOAuthMemory(writer);
    } else if (validation || pending || controls) {
      await requireOAuthWorkspace(writer);
      await requireOAuthGrantSchema(writer, key);
      const { rows } = await writer.query<{ name: string; permanent: boolean; columns: string | null }>(`SELECT relname AS name,
        (relkind = 'r' OR (relkind = 'S' AND relname IN ('c4_oauth_validation_ordinal_seq', 'c4_oauth_pending_ordinal_seq')))
          AND relpersistence = 'p' AND NOT relrowsecurity AND NOT relispartition AS permanent,
        (SELECT string_agg(attname || ':' || format_type(atttypid, atttypmod) || CASE WHEN attnotnull THEN '!' ELSE '' END,
          ' ' ORDER BY attnum) FROM pg_attribute WHERE c.relkind = 'r' AND attrelid = c.oid AND attnum > 0 AND NOT attisdropped) AS columns
        FROM pg_class c WHERE relnamespace = 'public'::regnamespace AND relkind NOT IN ('i', 'I')
        ORDER BY relname COLLATE "C"`);
      const released = new Map<string, string | null>([
        ['c4_cutover', 'workspace_id:integer! source_digest:text! owner:text! session_id:text!'],
        ['c4_membership', 'workspace_id:integer! actor:text!'],
        ['c4_oauth_grant', 'account_id:bigint! generation:uuid! disabled:boolean! expires_ms:bigint nonce:bytea! tag:bytea! ciphertext:bytea!'],
        ['c4_oauth_key_check', 'singleton:boolean! verifier:bytea!'],
        ['c4_oauth_provision', 'mode:text! version:integer!'],
        ['c4_oauth_recovery', 'digest:bytea! account_id:bigint! expires_ms:bigint! verifier:bytea!'],
        ['c4_session', 'id:text! workspace_id:integer! title:text! claimant:text!'],
        ['c4_turn', 'workspace_id:integer! session_id:text! position:integer! author:text! prompt:text! reply:text status:text! failure:text context_lost:boolean legacy:boolean!'],
        ['c4_workspace', 'id:integer! version:integer!'],
      ]);
      if (pending || controls) {
        released.set('c4_oauth_validation', 'ordinal:bigint! account_id:bigint! request_id:uuid! session_id:text! generation:uuid! repository_id:bigint! repository:text! content:text! state:text!');
        released.set('c4_oauth_validation_ordinal_seq', null);
      }
      if (controls) {
        released.set('c4_oauth_pending', 'ordinal:bigint! account_id:bigint! request_id:uuid! session_id:text! repository_id:bigint! repository:text! content:text! state:text!');
        released.set('c4_oauth_pending_ordinal_seq', null);
      }
      if (rows.length !== released.size || rows.some(row => !row.permanent || row.columns !== released.get(row.name))) {
        throw new Error('Not a released OAuth provision');
      }
      const state = await writer.query<{ valid: boolean }>(pending || controls ? `SELECT
        current_setting('server_encoding') = 'UTF8'
        AND NOT EXISTS (SELECT FROM pg_event_trigger)
        AND NOT EXISTS (SELECT FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
          WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal)
        AND NOT EXISTS (SELECT FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhparent
          WHERE c.relnamespace = 'public'::regnamespace)
        AND pg_get_serial_sequence('public.c4_oauth_validation', 'ordinal') = 'public.c4_oauth_validation_ordinal_seq'
        AND EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.c4_oauth_validation'::regclass
          AND attname = 'ordinal' AND attidentity = 'a')
        AND NOT EXISTS (
          SELECT FROM (VALUES
            ('c4_workspace', 'PRIMARY KEY (id)'),
            ('c4_membership', 'PRIMARY KEY (workspace_id, actor)'),
            ('c4_session', 'PRIMARY KEY (id)'),
            ('c4_turn', 'PRIMARY KEY (session_id, position)'),
            ('c4_oauth_provision', 'PRIMARY KEY (mode)'),
            ('c4_oauth_key_check', 'PRIMARY KEY (singleton)'),
            ('c4_oauth_grant', 'PRIMARY KEY (account_id)'),
            ('c4_oauth_recovery', 'PRIMARY KEY (digest)')
          ) AS expected(relation, definition)
          WHERE NOT EXISTS (SELECT FROM pg_constraint k JOIN pg_index i ON i.indexrelid = k.conindid
            WHERE k.conrelid = to_regclass('public.' || expected.relation) AND k.convalidated AND NOT k.condeferrable
            AND i.indisvalid AND i.indisready AND i.indislive AND i.indimmediate
            AND replace(pg_get_constraintdef(k.oid), '"', '') = expected.definition)
        )
        AND EXISTS (SELECT FROM pg_index WHERE indexrelid = to_regclass('public.c4_one_oauth_validation_fence')
          AND indrelid = 'public.c4_oauth_validation'::regclass AND indisunique AND indisvalid AND indisready AND indislive
          AND pg_get_indexdef(indexrelid) = $1)
        AND (SELECT count(*) = 2 AND bool_and(i.indisvalid AND i.indisready AND i.indislive AND i.indimmediate)
          FROM pg_constraint k JOIN pg_index i ON i.indexrelid = k.conindid
          WHERE k.conrelid = 'public.c4_oauth_validation'::regclass AND k.convalidated AND NOT k.condeferrable
          AND pg_get_constraintdef(k.oid) IN ('PRIMARY KEY (ordinal)', 'UNIQUE (account_id, request_id)'))
        AND EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'public.c4_oauth_validation'::regclass
          AND convalidated AND NOT condeferrable AND
          pg_get_constraintdef(oid) = 'FOREIGN KEY (session_id) REFERENCES public.c4_session(id)') AS valid` : `SELECT
        (SELECT count(*) = 1 AND bool_and(workspace_id = 1) FROM public.c4_session)
        AND NOT EXISTS (SELECT FROM public.c4_cutover)
        AND NOT EXISTS (SELECT FROM public.c4_turn)
        AND NOT EXISTS (SELECT FROM pg_event_trigger) AS valid`, pending || controls ? [
        "CREATE UNIQUE INDEX c4_one_oauth_validation_fence ON public.c4_oauth_validation USING btree ((true)) WHERE (state = ANY (ARRAY['send_intent'::text, 'retirement_unconfirmed'::text]))",
      ] : undefined);
      if (state.rows[0]?.valid !== true) throw new Error('Incomplete OAuth workspace');
    } else {
      await requirePristineDatabase(writer);
      await seedOAuthWorkspace(writer);
      await installOAuthGrantSchema(writer, key);
    }
    await requireOAuthWorkspace(writer);
    if (pending) {
      await installOAuthPendingSchema(writer.query);
      await requireOAuthPendingSchema(writer.query);
    } else if (controls) await installOAuthControlsSchema(writer.query);
    else if (!memory && !memoryUpgrade && !artifacts && !dispatch) await installOAuthValidationSchema(writer);
    if ((await writer.query('COMMIT')).command !== 'COMMIT') throw new Error('Unconfirmed provision');
  } finally {
    await writer.close();
  }
  console.log(dispatch ? 'Private OAuth pending dispatch installation confirmed.' :
    artifacts ? 'Private OAuth artifact installation confirmed.' :
    memoryUpgrade ? 'Private OAuth Memory receipt upgrade confirmed.' :
    memory ? 'Private OAuth Memory installation confirmed.' :
    controls ? 'Private OAuth controls upgrade confirmed.' : pending ? 'Private OAuth pending upgrade confirmed.' :
    validation ? 'Private OAuth validation upgrade confirmed.' : 'Private OAuth provision confirmed.');
} catch {
  console.error('Private OAuth provision could not be confirmed.');
  process.exitCode = 1;
}
