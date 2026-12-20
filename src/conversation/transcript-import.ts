import { createHash } from 'node:crypto';
import { decode, privateFile, readDatabaseSettings } from './private-input.ts';
import { importSnapshot, validState } from './snapshot-store.ts';

try {
  const source = await privateFile('C4_IMPORT_SOURCE_FILE', Infinity);
  const state: unknown = JSON.parse(decode(source));
  if (!validState(state)) throw new Error('Invalid legacy transcript');
  const digest = createHash('sha256').update(source).digest('hex');
  const outcome = await importSnapshot(await readDatabaseSettings(), state, digest);
  console.log(`Hosted transcript ${outcome}; source SHA-256 ${digest}.`);
} catch {
  console.error('Hosted transcript import could not be confirmed (private inputs or destination).');
  process.exitCode = 1;
}
