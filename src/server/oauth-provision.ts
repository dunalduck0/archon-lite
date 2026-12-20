import { installOAuthGrantSchema, readOAuthGrantKey } from '../conversation/oauth-grant-store.ts';
import { readDatabaseSettings } from '../conversation/private-input.ts';
import { acquireWriter } from '../conversation/snapshot-store.ts';
import { requireOAuthWorkspace, requirePristineDatabase, seedOAuthWorkspace } from '../conversation/workspace-store.ts';

try {
  if (process.argv.length !== 2) throw new Error('Unexpected operands');
  const key = await readOAuthGrantKey();
  const writer = await acquireWriter(await readDatabaseSettings());
  try {
    await writer.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    await requirePristineDatabase(writer);
    await seedOAuthWorkspace(writer);
    await installOAuthGrantSchema(writer, key);
    await requireOAuthWorkspace(writer);
    if ((await writer.query('COMMIT')).command !== 'COMMIT') throw new Error('Unconfirmed provision');
  } finally {
    await writer.close();
  }
  console.log('Private OAuth provision confirmed.');
} catch {
  console.error('Private OAuth provision could not be confirmed.');
  process.exitCode = 1;
}
