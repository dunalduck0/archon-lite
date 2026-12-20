import { createHash } from 'node:crypto';
import { decode, privateFile, readDatabaseSettings } from './private-input.ts';
import { acquireWriter, readLegacySnapshot, type DatabaseSettings, type Writer } from './snapshot-store.ts';
import { admittedActors, initializeWorkspace, insertLegacySession, workspaceState,
  workspaceUnavailable, type LegacyTurn, type TurnFailure } from './workspace-store.ts';

async function source(writer: Writer) {
  // Also exclude out-of-protocol writes to the old table while hashing and copying.
  await writer.query('LOCK TABLE public.c4_transcript IN SHARE MODE');
  const snapshot = await readLegacySnapshot(writer);
  const digest = createHash('sha256').update(JSON.stringify([1, snapshot.digest, snapshot.state])).digest('hex');
  return { state: snapshot.state, digest };
}

function preservedTurns(state: Awaited<ReturnType<typeof source>>['state']) {
  const turns: LegacyTurn[] = [];
  for (const [index, message] of state.messages.entries()) {
    if (message.role !== 'user') continue;
    const next = state.messages[index + 1];
    const final = index === state.messages.length - 1;
    const reply = next?.role === 'assistant' ? next.text : null;
    const error = final ? state.error : null;
    // v0.3 stored only the current error. Don't invent failure details for an
    // earlier unanswered prompt once that error has been superseded.
    let failure: TurnFailure | null = null;
    if (error && error.code !== 'storage_failure') failure = error.code;
    turns.push({
      prompt: message.text, reply,
      status: reply !== null ? 'complete' : final && state.pending ? 'pending' : failure ? 'failed' : 'legacy_unanswered',
      failure, contextLost: error?.contextLost ?? null,
    });
  }
  return turns;
}

async function cutover(settings: DatabaseSettings, owner: string) {
  const writer = await acquireWriter(settings);
  try {
    await writer.query('BEGIN');
    const { state, digest } = await source(writer);
    const destination = await workspaceState(writer);
    if (destination.exists) {
      if (destination.marker?.sourceDigest === digest && destination.marker.owner === owner) return 'already imported';
      throw workspaceUnavailable();
    }
    await initializeWorkspace(writer);
    await insertLegacySession(writer, owner, digest, preservedTurns(state));
    try {
      const committed = await writer.query('COMMIT');
      if (committed.command !== 'COMMIT') throw workspaceUnavailable();
      return 'imported';
    } catch {
      // A lost response does not prove rollback. Confirm the original write
      // under reacquired ownership; never issue a second implicit write.
      await writer.close();
      const verifier = await acquireWriter(settings, true);
      try {
        await verifier.query('BEGIN');
        const current = await source(verifier);
        const { marker } = await workspaceState(verifier);
        if (current.digest === digest && marker?.sourceDigest === digest && marker.owner === owner) {
          return 'import confirmed';
        }
        throw workspaceUnavailable();
      } finally {
        await verifier.close();
      }
    }
  } finally {
    await writer.close();
  }
}

try {
  if (process.env.C4_IMPORT_SOURCE_FILE !== undefined) throw workspaceUnavailable();
  const supplied = decode(await privateFile('C4_IMPORT_OWNER_FILE', 64)).replace(/\r?\n$/, '');
  const owner = admittedActors.find(actor => actor === supplied);
  if (!owner) throw workspaceUnavailable();
  console.log(`Hosted transcript ${await cutover(await readDatabaseSettings(), owner)}.`);
} catch {
  console.error('Hosted transcript import could not be confirmed (private inputs or destination).');
  process.exitCode = 1;
}
