import { supervise } from './c4-node-validation-worker.ts';

if (import.meta.main) {
  process.exitCode = process.argv.length === 3 && process.argv[2] ?
    await supervise(process.argv[2], false, true).catch(() => 1) : 1;
}
