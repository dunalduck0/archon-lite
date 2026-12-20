import { randomUUID } from 'node:crypto';
import { readDatabaseSettings } from './private-input.ts';
import { acquireWriter, type DatabaseSettings } from './snapshot-store.ts';
import { installNotes } from './note-store.ts';
import { installArtifacts } from './artifact-store.ts';
import { createWorkspaceBase, installQueueSchema, requirePristineDatabase, workspaceState,
  workspaceUnavailable } from './workspace-store.ts';

async function migrate(settings: DatabaseSettings, init: boolean) {
  const writer = await acquireWriter(settings);
  const origin = init ? 'init' : 'upgrade';
  const token = randomUUID();
  try {
    await writer.query('BEGIN');
    if (init) {
      await requirePristineDatabase(writer);
      await createWorkspaceBase(writer);
      await installQueueSchema(writer, origin, token, null);
      await installNotes(writer, origin, token);
    } else {
      const current = await workspaceState(writer, true);
      if (current.version === 4) return 'already at version 4';
      if (current.version === 1) await installQueueSchema(writer, origin, token, current.cutoverDigest);
      if (current.version < 3) await installNotes(writer, origin, token);
    }
    await installArtifacts(writer, origin, token);
    await workspaceState(writer, true);
    try {
      if ((await writer.query('COMMIT')).command !== 'COMMIT') throw workspaceUnavailable();
      return init ? 'initialized' : 'upgraded';
    } catch {
      // A lost response is not proof of rollback. Never issue another write:
      // verify this operation's marker and complete schema under the same lock.
      await writer.close();
      const verifier = await acquireWriter(settings, true);
      try {
        await verifier.query('BEGIN');
        const current = await workspaceState(verifier, true);
        if (current.version !== 4 || current.artifacts.token !== token || current.artifacts.origin !== origin) {
          throw workspaceUnavailable();
        }
        return 'change confirmed';
      } finally {
        await verifier.close();
      }
    }
  } finally {
    await writer.close();
  }
}

try {
  const args = process.argv.slice(2);
  const init = args.length === 1 && args[0] === '--init';
  if ((args.length && !init) || process.env.C4_IMPORT_OWNER_FILE !== undefined ||
      process.env.C4_IMPORT_SOURCE_FILE !== undefined) throw workspaceUnavailable();
  console.log(`Hosted workspace ${await migrate(await readDatabaseSettings(), init)}.`);
} catch {
  console.error('Hosted workspace operation could not be confirmed (private inputs or destination).');
  process.exitCode = 1;
}
