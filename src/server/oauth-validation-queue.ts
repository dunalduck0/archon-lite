import { setTimeout as delay } from 'node:timers/promises';
import type { openOAuthGrantStore } from '../conversation/oauth-grant-store.ts';
import type { OAuthProvider } from './oauth-provider.ts';
import { runtimeSafe, type createOAuthValidationSlot } from './oauth-validation-slot.ts';
import { fixedValidationContent, type createOAuthValidationStore } from './oauth-validation-store.ts';

type Store = ReturnType<typeof createOAuthValidationStore>;
type Options = {
  store: Pick<Store, 'submit' | 'next' | 'intent' | 'reject'>;
  grants: Pick<Awaited<ReturnType<typeof openOAuthGrantStore>>, 'selectGeneration' | 'disable'>;
  account: OAuthProvider['account'];
  slot: Pick<ReturnType<typeof createOAuthValidationSlot>, 'runValidation'>;
  isAllowed(accountId: number, sessionId: string): Promise<boolean>;
  observe?(status: 'unavailable' | 'fenced'): void;
};

const repositories = new Map([
  [51274745, { id: 1504639944, name: 'dunalduck0/archon-lite-arena' }],
  [371530974, { id: 1504658988, name: 'dunalduck2/archon-lite-arena-bob' }],
]);
const proofLifetime = 5 * 60 * 1000;

export function createOAuthValidationQueue({ store, grants, account, slot, isAllowed, observe }: Options) {
  const shutdown = new AbortController();
  const { signal } = shutdown;
  let running: Promise<void> | undefined;
  let wake = false;

  async function dispatch(row: NonNullable<Awaited<ReturnType<Store['next']>>>) {
    const { ordinal, accountId, sessionId, generation } = row;
    const repo = repositories.get(accountId);
    async function reject() {
      return !signal.aborted && await store.reject(ordinal) ? 'continue' : 'stop';
    }

    if (!repo || repo.id !== row.repositoryId || repo.name !== row.repository ||
        row.content !== fixedValidationContent) return reject();

    async function exact(check: AbortSignal) {
      if (signal.aborted || check.aborted || !await isAllowed(accountId, sessionId) ||
          signal.aborted || check.aborted) return;
      const grant = await grants.selectGeneration(accountId, generation);
      if (!signal.aborted && !check.aborted) return grant;
    }

    const grant = await exact(signal);
    if (!grant) return reject();
    const provedAt = performance.now();
    const proof = await account(grant.token, signal);
    if (signal.aborted) return 'stop';
    if (proof.status === 'rejected' || (proof.status === 'verified' && proof.id !== accountId)) {
      await grants.disable(accountId, generation);
      return reject();
    }
    if (proof.status !== 'verified' || !proof.login) return 'unavailable';

    let outage = false;
    let authorityLost = false;
    const isCurrent = async (check: AbortSignal) => {
      try {
        if (performance.now() - provedAt >= proofLifetime) return false;
        const current = await exact(check);
        if (signal.aborted || check.aborted) return false;
        if (current?.token !== grant.token) {
          authorityLost = true;
          return false;
        }
        return performance.now() - provedAt < proofLifetime;
      } catch {
        outage = true;
        return false;
      }
    };
    if (!await isCurrent(signal)) return outage ? 'unavailable' : authorityLost ? reject() : 'stop';

    type Intent = Awaited<ReturnType<Store['intent']>>;
    let committing: Promise<{ intent: Intent } | 'unavailable'> | undefined;
    const attempt: Parameters<Options['slot']['runValidation']>[0] = {
      token: grant.token, login: proof.login, signal, isCurrent,
      async confirmSendIntent(check) {
        if (!await isCurrent(check) || committing || signal.aborted || check.aborted) return false;
        committing = store.intent(ordinal).then(intent => ({ intent }), () => 'unavailable');
        const confirmed = await committing;
        return confirmed !== 'unavailable' && !!confirmed.intent && !signal.aborted && !check.aborted;
      },
    };
    let settled = false;
    const finish: Parameters<Options['slot']['runValidation']>[1] = async result => {
      // The runner may time out before SQL returns. Join the original intent
      // under ownership; no readback can reconstruct its settlement capability.
      const confirmed = await committing;
      if (confirmed === 'unavailable') return false;
      if (!confirmed?.intent) return true;
      settled = await confirmed.intent.settle({
        replyReceived: result.status === 'completed' && result.retirement === 'confirmed',
        retirementConfirmed: runtimeSafe(result),
      });
      return settled;
    };
    let result = await slot.runValidation(attempt, finish);
    // Busy means the other path still owns the slot. Wait without polling
    // GitHub; the runner rechecks exact authority when it actually starts.
    while (result.status === 'busy' && !committing && !signal.aborted) {
      await delay(100, undefined, { signal });
      if (signal.aborted) return 'stop';
      result = await slot.runValidation(attempt, finish);
    }

    if (result.status !== 'busy' && !runtimeSafe(result)) return 'fenced';
    if (settled) return 'continue';
    if (signal.aborted) return 'stop';
    if (outage) return 'unavailable';
    if (committing || authorityLost || result.status === 'credential-source-unproven' ||
        result.status === 'unsafe-runtime' || result.status === 'runtime-unqualified') return reject();
    return 'unavailable';
  }

  async function drain() {
    try {
      while (!signal.aborted) {
        wake = false;
        const row = await store.next();
        if (signal.aborted) return;
        if (!row) {
          if (wake) continue;
          return;
        }
        const result = await dispatch(row);
        if (result !== 'continue') {
          if (result !== 'stop') observe?.(result);
          return;
        }
      }
    } catch {
      if (!signal.aborted) observe?.('unavailable');
    } finally {
      running = undefined;
    }
  }

  function start() {
    if (signal.aborted) return Promise.resolve();
    wake = true;
    return running ??= Promise.resolve().then(drain);
  }

  return {
    async submit(input: Parameters<Store['submit']>[0]) {
      signal.throwIfAborted();
      const accepted = await store.submit(input);
      if (typeof accepted !== 'string' && accepted.status === 'queued') void start();
      return accepted;
    },
    start,
    async close() {
      shutdown.abort();
      await running;
    },
  };
}
