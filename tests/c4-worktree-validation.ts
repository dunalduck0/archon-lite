import { fileURLToPath } from 'node:url';
import { monitor } from './c4-node-validation.ts';

if (import.meta.main) {
  process.exitCode = process.argv.length === 2 ?
    await monitor(fileURLToPath(new URL('./c4-worktree-validation-worker.ts', import.meta.url)), 180_000)
      .catch(() => { console.error('refused: worktree launcher failed'); return 1; }) : 1;
}
