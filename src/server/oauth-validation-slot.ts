import { lstat, mkdir, open, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { AccessAttempt, AccessResult } from '../model/copilot-access.ts';
import type { createOAuthValidationStore } from './oauth-validation-store.ts';

type ProbeAttempt = Omit<AccessAttempt, 'confirmSendIntent'>;
type ValidationAttempt = ProbeAttempt & Required<Pick<AccessAttempt, 'confirmSendIntent'>>;
type SlotResult = AccessResult | { status: 'busy' };
type Finish = (result: AccessResult) => Promise<boolean>;
export type OAuthValidationRuntimeStatus = AccessResult['status'];
export const runtimeSafe = (result: AccessResult) =>
  result.status !== 'retirement-unconfirmed' && result.status !== 'fenced';

// Keep this guard outside replaceable runtime scratch and independent of the DB
// writer connection. The runner still owns its per-attempt fence and group proof.
export function createOAuthValidationSlot(parent: string, run: (attempt: AccessAttempt) => Promise<AccessResult>,
  store: Pick<ReturnType<typeof createOAuthValidationStore>, 'clearToStart'>) {
  const fence = join(parent, 'copilot-access-ownership');
  let occupied = false;

  async function syncParent() {
    if (process.platform !== 'linux') return; // Windows uses controlled SDK doubles only.
    const directory = await open(parent, 'r');
    try { await directory.sync(); } finally { await directory.close(); }
  }

  async function release() {
    await rmdir(fence);
    await syncParent();
  }

  async function execute(signal: AbortSignal, work: () => Promise<AccessResult>, finish?: Finish): Promise<SlotResult> {
    if (signal.aborted) return { status: 'denied' };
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

      // Positive clearance is separate from dequeue. Read only after taking
      // ownership, and do not hold a database transaction across runtime work.
      const clear = await store.clearToStart().catch(() => undefined);
      if (clear !== true || signal.aborted) {
        await release(); // Only this fresh, unused fence; never touch a predecessor.
        return { status: clear === false ? 'fenced' : clear !== true ? 'unavailable' : 'denied' };
      }

      let result: AccessResult;
      try { result = await work(); } catch { result = { status: 'retirement-unconfirmed' }; }
      // Even if retirement failed, the original writer may record a blocked
      // outcome. A failed or unacknowledged settlement cannot release ownership.
      const settled = !finish || await finish(result) === true;
      if (!runtimeSafe(result)) return result;
      if (!settled) return { status: 'fenced' };
      await release();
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
      return execute(signal, () => run({ token, login, signal, isCurrent }));
    },
    runValidation(attempt: ValidationAttempt, finish: Finish): Promise<SlotResult> {
      if (typeof attempt.confirmSendIntent !== 'function' || typeof finish !== 'function') {
        return Promise.resolve({ status: 'unavailable' });
      }
      const lifetime = new AbortController();
      return execute(attempt.signal, () => run({
        ...attempt,
        confirmSendIntent: check => attempt.confirmSendIntent(AbortSignal.any([check, lifetime.signal])),
      }), result => {
        lifetime.abort(); // No new intent may start after the runner returns.
        return finish(result);
      });
    },
    runPending(signal: AbortSignal, work: () => Promise<AccessResult>, finish: Finish) {
      return execute(signal, work, finish);
    },
  };
}
