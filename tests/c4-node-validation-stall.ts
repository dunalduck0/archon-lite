// Harness-only fixture. It has the same isolation gates and never performs a workload.
import { fileURLToPath } from 'node:url';
import { monitor } from './c4-node-validation.ts';
import { supervise } from './c4-node-validation-worker.ts';

if (import.meta.main) {
  process.exitCode = await (process.argv.length === 2 ? monitor(fileURLToPath(import.meta.url)) :
    process.argv.length === 3 && process.argv[2] ? supervise(process.argv[2], true) : Promise.resolve(1))
    .catch(() => 1);
}
