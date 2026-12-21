import { setTimeout as delay } from 'node:timers/promises';
import type { openOAuthGrantStore } from '../conversation/oauth-grant-store.ts';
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
  prepare: PreparePendingAttempt;
};

export type PreparePendingAttempt = (attemptId: string, signal: AbortSignal) => Promise<{
  ready: boolean;
  send(prompt: string, signal: AbortSignal): Promise<'completed' | 'ambiguous' | 'refused'>;
  retire(): Promise<boolean>;
}>;

export function createOAuthPendingDispatch({ store, grants, slot, binding, account, isAllowed, prepare }: Options) {
  const shutdown = new AbortController();
  const { signal } = shutdown;
  let running: Promise<void> | undefined;

  async function poll() {
    const lifetime = new AbortController();
    let claimed: Awaited<ReturnType<Options['store']['claimPending']>>;
    let claimFailed = false;
    let intent: Promise<boolean> | undefined;
    return slot.runPending(signal, async () => {
      try { claimed = await store.claimPending(); } catch {
        claimFailed = true;
        return { status: 'fenced' };
      }
      if (!claimed || signal.aborted) return { status: 'denied' };
      const deadline = AbortSignal.any([signal, lifetime.signal, AbortSignal.timeout(60_000)]);
      const { accountId, sessionId, generation, content, repositoryId, repository } = claimed.claim;
      const matches = () => {
        const repo = binding(accountId);
        return repo?.repositoryId === repositoryId && repo.repository === repository;
      };
      async function exact() {
        if (deadline.aborted || !matches() || !await isAllowed(accountId, sessionId) || deadline.aborted) return;
        const grant = await grants.selectGeneration(accountId, generation);
        if (!deadline.aborted && matches()) return grant?.token;
      }
      if (!validPendingContent(content) || !content.trim()) return { status: 'denied' };
      const token = await exact();
      if (!token) return { status: 'denied' };
      const proof = await account(token, deadline);
      if (proof.status !== 'verified' || proof.id !== accountId || !proof.login || deadline.aborted) return { status: 'denied' };
      const login = proof.login;
      const channel = await prepare(claimed.attemptId, deadline);
      let completed = false;
      let retired = false;
      try {
        if (channel.ready && await exact() === token && !deadline.aborted) {
          intent = claimed.intent();
          if (await intent && !deadline.aborted) {
            const again = await account(token, deadline);
            if (again.status === 'verified' && again.id === accountId && again.login === login &&
                await exact() === token && !deadline.aborted) {
              completed = await channel.send(content, deadline) === 'completed' && !deadline.aborted;
            }
          }
        }
      } catch {
        // The persisted intent determines ambiguity; never retry the channel.
      } finally {
        retired = await channel.retire();
      }
      if (!retired) return { status: 'retirement-unconfirmed' };
      return completed ? { status: 'completed', retirement: 'confirmed' } : { status: 'denied' };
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
