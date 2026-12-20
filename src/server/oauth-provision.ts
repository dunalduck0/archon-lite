import { installOAuthGrantSchema, readOAuthGrantKey, requireOAuthGrantSchema } from '../conversation/oauth-grant-store.ts';
import { readDatabaseSettings } from '../conversation/private-input.ts';
import { acquireWriter } from '../conversation/snapshot-store.ts';
import { requireOAuthWorkspace, requirePristineDatabase, seedOAuthWorkspace } from '../conversation/workspace-store.ts';
import { installOAuthValidationSchema } from './oauth-validation-store.ts';

try {
  const upgrade = process.argv.length === 3 && process.argv[2] === '--upgrade-validation';
  if (!upgrade && process.argv.length !== 2) throw new Error('Unexpected operands');
  const key = await readOAuthGrantKey();
  const writer = await acquireWriter(await readDatabaseSettings());
  try {
    await writer.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    if (upgrade) {
      await requireOAuthWorkspace(writer);
      await requireOAuthGrantSchema(writer, key);
      const { rows } = await writer.query<{ name: string; permanent: boolean; columns: string }>(`SELECT relname AS name,
        relkind = 'r' AND relpersistence = 'p' AND NOT relrowsecurity AND NOT relispartition AS permanent,
        (SELECT string_agg(attname || ':' || format_type(atttypid, atttypmod) || CASE WHEN attnotnull THEN '!' ELSE '' END,
          ' ' ORDER BY attnum) FROM pg_attribute WHERE attrelid = c.oid AND attnum > 0 AND NOT attisdropped) AS columns
        FROM pg_class c WHERE relnamespace = 'public'::regnamespace AND relkind NOT IN ('i', 'I')
        ORDER BY relname COLLATE "C"`);
      const released = new Map([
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
      if (rows.length !== released.size || rows.some(row => !row.permanent || row.columns !== released.get(row.name))) {
        throw new Error('Not a released OAuth provision');
      }
      const state = await writer.query<{ valid: boolean }>(`SELECT
        (SELECT count(*) = 1 AND bool_and(workspace_id = 1) FROM public.c4_session)
        AND NOT EXISTS (SELECT FROM public.c4_cutover)
        AND NOT EXISTS (SELECT FROM public.c4_turn)
        AND NOT EXISTS (SELECT FROM pg_event_trigger) AS valid`);
      if (state.rows[0]?.valid !== true) throw new Error('Incomplete OAuth workspace');
    } else {
      await requirePristineDatabase(writer);
      await seedOAuthWorkspace(writer);
      await installOAuthGrantSchema(writer, key);
    }
    await requireOAuthWorkspace(writer);
    await installOAuthValidationSchema(writer);
    if ((await writer.query('COMMIT')).command !== 'COMMIT') throw new Error('Unconfirmed provision');
  } finally {
    await writer.close();
  }
  console.log(upgrade ? 'Private OAuth validation upgrade confirmed.' : 'Private OAuth provision confirmed.');
} catch {
  console.error('Private OAuth provision could not be confirmed.');
  process.exitCode = 1;
}
