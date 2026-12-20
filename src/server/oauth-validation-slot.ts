import { lstat, mkdir, open, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { AccessAttempt, AccessResult } from '../model/copilot-access.ts';

type ProbeAttempt = Omit<AccessAttempt, 'confirmSendIntent'>;
type ValidationAttempt = ProbeAttempt & Required<Pick<AccessAttempt, 'confirmSendIntent'>>;
type SlotResult = AccessResult | { status: 'busy' };

// Keep this guard outside replaceable runtime scratch and independent of the DB
// writer connection. The runner still owns its per-attempt fence and group proof.
export function createOAuthValidationSlot(parent: string, run: (attempt: AccessAttempt) => Promise<AccessResult>) {
  const fence = join(parent, 'copilot-access-ownership');
  let occupied = false;

  async function syncParent() {
    if (process.platform !== 'linux') return; // Windows uses controlled SDK doubles only.
    const directory = await open(parent, 'r');
    try { await directory.sync(); } finally { await directory.close(); }
  }

  async function execute(attempt: AccessAttempt): Promise<SlotResult> {
    if (attempt.signal.aborted) return { status: 'denied' };
    if (occupied) return { status: 'busy' };
    occupied = true;
    try {
      try {
        const info = await lstat(parent);
        if (!info.isDirectory() || (process.platform === 'linux' &&
            (info.uid !== process.getuid?.() || (info.mode & 0o7777) !== 0o700))) return { status: 'unavailable' };
        await mkdir(fence, { mode: 0o700 });
      } catch (error) {
        return { status: error instanceof Error && 'code' in error && error.code === 'EEXIST' ? 'fenced' : 'unavailable' };
      }
      await syncParent();

      const result = await run(attempt);
      if (result.status !== 'retirement-unconfirmed' && result.status !== 'fenced') {
        await rmdir(fence);
        await syncParent();
      }
      return result;
    } catch {
      // An unknown runner failure is not retirement proof. Leave ownership fenced.
      return { status: 'retirement-unconfirmed' };
    } finally {
      occupied = false;
    }
  }

  return {
    runProbe({ token, login, signal, isCurrent }: ProbeAttempt) {
      return execute({ token, login, signal, isCurrent });
    },
    runValidation(attempt: ValidationAttempt): Promise<SlotResult> {
      if (typeof attempt.confirmSendIntent !== 'function') return Promise.resolve({ status: 'unavailable' });
      return execute(attempt);
    },
  };
}
