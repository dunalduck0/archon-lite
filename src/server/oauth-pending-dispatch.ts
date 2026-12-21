import { setTimeout as delay } from 'node:timers/promises';
import type { openOAuthGrantStore } from '../conversation/oauth-grant-store.ts';
import type { createAuthorRunner } from '../model/runner/index.ts';
import { validPendingContent, type PendingBinding } from './oauth-pending-requests.ts';
import type { OAuthProvider } from './oauth-provider.ts';
import { runtimeSafe, type createOAuthValidationSlot } from './oauth-validation-slot.ts';
import type { createOAuthValidationStore } from './oauth-validation-store.ts';

type Options = {
  store: Pick<ReturnType<typeof createOAuthValidationStore>, 'pendingReady' | 'claimPending'>;
  grants: Pick<Awaited<ReturnType<typeof openOAuthGrantStore>>, 'selectGeneration'>;
  slot: Pick<ReturnType<typeof createOAuthValidationSlot>, 'runPending'>;
  binding: PendingBinding;
  account: OAuthProvider['account'];
  isAllowed(accountId: number, sessionId: string): Promise<boolean>;
  run: ReturnType<typeof createAuthorRunner>;
};

export function createOAuthPendingDispatch({ store, grants, slot, binding, account, isAllowed, run }: Options) {
  const shutdown = new AbortController();
  const { signal } = shutdown;
  let running: Promise<void> | undefined;

  async function poll() {
    const lifetime = new AbortController();
    let claimed: Awaited<ReturnType<Options['store']['claimPending']>>;
    let claimFailed = false;
    let intent: Promise<boolean> | undefined;
    const check = (other: AbortSignal) => AbortSignal.any([signal, lifetime.signal, other]);
    return slot.runPending(signal, async () => {
      try { claimed = await store.claimPending(); } catch {
        claimFailed = true;
        return { status: 'fenced' };
      }
      if (!claimed || signal.aborted) return { status: 'denied' };
      const { accountId, sessionId, generation, content, repositoryId, repository } = claimed.claim;
      const matches = () => {
        const repo = binding(accountId);
        return repo?.repositoryId === repositoryId && repo.repository === repository;
      };
      async function exact(other: AbortSignal) {
        const current = check(other);
        if (current.aborted || !matches() || !await isAllowed(accountId, sessionId) || current.aborted) return;
        const grant = await grants.selectGeneration(accountId, generation);
        if (!current.aborted && matches()) return grant?.token;
      }
      if (!validPendingContent(content)) return { status: 'denied' };
      const token = await exact(signal);
      if (!token) return { status: 'denied' };
      const proof = await account(token, signal);
      if (proof.status !== 'verified' || proof.id !== accountId || !proof.login || signal.aborted) return { status: 'denied' };
      const login = proof.login;
      const provedAt = performance.now();
      const isCurrent = async (other: AbortSignal) => performance.now() - provedAt < 300_000 &&
        await exact(other) === token && performance.now() - provedAt < 300_000;
      const result = await run({
        prompt: content, token, login, signal, isCurrent,
        async confirmSendIntent(other) {
          if (!await isCurrent(other) || check(other).aborted || intent || !claimed) return false;
          intent = claimed.intent();
          // Attach a handler even if the bounded runner stops waiting.
          intent.catch(() => undefined);
          return await intent && !check(other).aborted;
        },
        async authorizeSend(other) {
          const current = check(other);
          if (!await isCurrent(current)) return false;
          const again = await account(token, current);
          return again.status === 'verified' && again.id === accountId && again.login === login &&
            await isCurrent(current) && !current.aborted;
        },
      });
      if (result.retirement === 'unconfirmed') return { status: 'retirement-unconfirmed' };
      if (result.status === 'fenced') return { status: 'fenced' };
      return result.status === 'completed' && result.retirement === 'confirmed'
        ? { status: 'completed', retirement: 'confirmed' } : { status: 'denied' };
    }, async result => {
      lifetime.abort();
      if (claimFailed) return false;
      const confirmed = await intent;
      if (!claimed) return !intent;
      const phase = !runtimeSafe(result) ? 'blocked' : result.status === 'completed' && !signal.aborted
        ? 'complete' : confirmed ? 'ambiguous' : 'refused';
      return claimed.settle(confirmed === true, phase);
    });
  }

  async function drain() {
    try {
      while (!signal.aborted) {
        if (await store.pendingReady() && !signal.aborted) {
          const result = await poll();
          if (result.status === 'fenced' || result.status === 'retirement-unconfirmed') return;
        }
        await delay(250, undefined, { signal });
      }
    } catch {
      // The persisted claim or intent is intentionally not reconstituted.
    }
  }
  return {
    start() { return running ??= drain(); },
    async close() {
      shutdown.abort();
      await running;
    },
  };
}
