import { supervise } from './c4-node-validation-worker.ts';
import { monitor } from './c4-node-validation.ts';
import { fileURLToPath } from 'node:url';

if (import.meta.main) {
  const action = process.argv.length === 2 ? monitor(fileURLToPath(import.meta.url), 120_000) :
    process.argv.length === 3 && process.argv[2] ? supervise(process.argv[2], true, true) : Promise.resolve(1);
  process.exitCode = await action.catch(() => 1);
}
