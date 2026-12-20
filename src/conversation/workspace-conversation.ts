import {
  ModelCleanupFailed, ModelUnavailable, type ModelOpening, type RetirableModelAdapter,
} from '../model/contract.ts';
import { createHostedBindings } from '../model/copilot.ts';
import type { ExecutionRight } from './queue-store.ts';
import { afterMinute } from './turn-deadline.ts';
import { validTranscriptText, type DatabaseSettings } from './snapshot-store.ts';
import { openWorkspaceStore, workspaceUnavailable, type TurnOutcome } from './workspace-store.ts';

type Store = Awaited<ReturnType<typeof openWorkspaceStore>>;
type Lease = { opening: ModelOpening; author: string; from: number; retirement?: Promise<void> };
const retirementLimit = () => performance.now() + 5_000;

function retire(lease: Lease, limit: number) {
  return lease.retirement ??= (async () => {
    const expired = Promise.withResolvers<never>();
    const remaining = Math.ceil(limit - performance.now());
    const timer = setTimeout(() => expired.reject(new ModelCleanupFailed('cleanup')), Math.max(0, remaining));
    try {
      await Promise.race([expired.promise, Promise.resolve().then(() => lease.opening.retire(limit))]);
      if (performance.now() >= limit) throw new ModelCleanupFailed('cleanup');
    } finally {
      clearTimeout(timer);
    }
  })();
}

export async function createHostedWorkspace(
  settings: DatabaseSettings, bindings: ReadonlyMap<string, RetirableModelAdapter> = new Map(), deadline = afterMinute,
  confirmation?: string,
) {
  const store = await openWorkspaceStore(settings);
  try {
    const workspace = createWorkspaceConversation(store, bindings, deadline, confirmation);
    await workspace.ready;
    return workspace;
  } catch (error) {
    await store.close();
    throw error;
  }
}

export function bindHostedModel(source: 'arena-existing' | undefined) {
  return createHostedBindings(source);
}

export function createWorkspaceConversation(
  store: Store, bindings: ReadonlyMap<string, RetirableModelAdapter>, deadline = afterMinute, confirmation?: string,
) {
  let safeStart = false;
  const queue = store.queue;
  const warm = new Map<string, Lease>();
  let runningWarm: { id: string; from: number } | undefined;
  let active: { right: ExecutionRight; cancel: () => number } | undefined;
  let worker: Promise<void> | undefined;
  let wakePending = false;
  let closing: Promise<void> | undefined;
  let storageLost = false;
  let cleanupFailed = false;
  let draining: Promise<void> | undefined;
  let sendGate: Promise<unknown> = Promise.resolve();
  const dispatchable = () => safeStart && !closing && !storageLost && !cleanupFailed;

  function serialize<T>(action: () => Promise<T>) {
    const work = sendGate.then(action);
    sendGate = work.catch(() => {});
    return work;
  }

  function drain(limit: number) {
    if (draining) return draining;
    const work = [...warm.values()].map(lease => retire(lease, limit));
    warm.clear();
    return draining = Promise.allSettled(work).then(results => {
      if (results.some(result => result.status === 'rejected')) cleanupFailed = true;
    });
  }

  function loseStorage() {
    if (storageLost) return;
    storageLost = true;
    void drain(active?.cancel() ?? retirementLimit());
  }
  store.onLoss(loseStorage);

  async function execute(right: ExecutionRight) {
    const control = new AbortController();
    const { signal } = control;
    let retireBy: number | undefined;
    const canceled = Promise.withResolvers<never>();
    const cancel = () => {
      retireBy ??= retirementLimit();
      control.abort();
      canceled.reject(signal.reason);
      return retireBy;
    };
    active = { right, cancel };
    let lease = warm.get(right.sessionId);
    warm.delete(right.sessionId);
    const reusable = right.predecessorId === null && lease?.author === right.author;
    if (reusable && lease) runningWarm = { id: right.sessionId, from: lease.from };

    async function attempt() {
      signal.throwIfAborted();
      const provider = bindings.get(right.author);
      if (!provider) throw new ModelUnavailable();
      if (!reusable && !lease && warm.size === 4) {
        const oldest = warm.entries().next().value;
        if (oldest) {
          warm.delete(oldest[0]);
          lease = oldest[1];
        }
      }
      if (!reusable && lease) {
        // Keep this lease reachable if cancellation wins while retiring it.
        await retire(lease, retireBy ??= retirementLimit());
        signal.throwIfAborted();
        retireBy = undefined;
        lease = undefined;
      }
      if (!lease) lease = { opening: provider.beginOpen(signal), author: right.author, from: right.position };
      const context = await lease.opening.ready;
      const sent = await serialize(async () => {
        signal.throwIfAborted();
        const intended = await queue.recordIntent(right);
        signal.throwIfAborted();
        if (!intended || !dispatchable()) throw new ModelUnavailable();
        // The gate covers the synchronous initiation, not the reply lifetime.
        const reply = context.send(right.prompt, signal);
        void reply.catch(() => {});
        return { reply };
      });
      const reply = await sent.reply;
      if (!validTranscriptText(reply)) throw new Error('Invalid model reply');
      return reply;
    }

    const expire = deadline(cancel);
    let outcome: TurnOutcome;
    let failedProof = false;
    try {
      if (!dispatchable()) cancel();
      const reply = await Promise.race([canceled.promise, attempt()]);
      signal.throwIfAborted();
      outcome = { reply };
    } catch (error) {
      failedProof = error instanceof ModelCleanupFailed;
      outcome = { failure: signal.aborted ? (closing ? 'interrupted' : 'timeout')
        : error instanceof ModelUnavailable ? 'model_unavailable' : 'model_failure', contextLost: !!lease };
    } finally {
      expire();
    }

    async function retireActive() {
      runningWarm = undefined;
      if (!lease) return;
      const entry = lease;
      lease = undefined;
      cancel();
      try { await retire(entry, retireBy ??= retirementLimit()); }
      catch { failedProof = true; }
    }

    try {
      const completing = 'reply' in outcome && dispatchable() && !signal.aborted;
      if (completing && await queue.settle(right, outcome)) {
        if (lease && dispatchable() && !signal.aborted) {
          warm.set(right.sessionId, lease);
          lease = undefined;
        }
        return;
      }
      await retireActive();
      if (storageLost) return;
      if (failedProof) {
        cleanupFailed = true;
        await queue.block(right);
        void drain(retireBy ??= retirementLimit());
        return;
      }
      const failure = 'failure' in outcome ? outcome : { failure: 'interrupted', contextLost: true } as const;
      if (completing || !await queue.settle(right, failure)) await queue.finishStop(right);
    } finally {
      await retireActive();
      if (failedProof) cleanupFailed = true;
      active = undefined;
    }
  }

  function wake() {
    if (!dispatchable()) return;
    wakePending = true;
    worker ??= Promise.resolve().then(async () => {
      while (dispatchable() && wakePending) {
        wakePending = false;
        const right = await queue.takeNext();
        if (right) {
          await execute(right);
          wakePending = true;
        }
      }
    }).catch(loseStorage).finally(() => {
      worker = undefined;
      if (wakePending) wake();
    });
  }
  const ready = store.claimDispatcher(confirmation).then(result => {
    if (result === 'stale') throw workspaceUnavailable();
    safeStart = result === 'ready';
    wake();
    return safeStart;
  });
  void ready.catch(loseStorage);

  function checkStorage() {
    if (storageLost || closing) throw workspaceUnavailable();
  }
  async function protectedResult<T>(work: () => Promise<T>) {
    await ready;
    checkStorage();
    const result = await work();
    checkStorage();
    return result;
  }
  function showBlock<T extends { queue: { blocked: boolean } }>(value: T) {
    return { ...value, queue: { ...value.queue, blocked: value.queue.blocked || !dispatchable() } };
  }
  async function admit<T>(commit: () => Promise<T>) {
    return protectedResult(async () => {
      const result = await commit();
      if (typeof result === 'object') wake();
      return result;
    });
  }

  return {
    ready,
    onLoss: store.onLoss,
    notes: store.notes,
    artifacts: store.artifacts,
    isMember: store.isMember,
    async list(actor: string) {
      return (await protectedResult(() => store.list(actor)))?.map(showBlock);
    },
    create: (actor: string, title?: string) => protectedResult(() => store.create(actor, title)),
    rename: (actor: string, id: string, title: string) => protectedResult(() => store.rename(actor, id, title)),
    claim: (actor: string, id: string) => protectedResult(() => store.claim(actor, id)),
    async read(actor: string, id: string) {
      const session = await protectedResult(() => store.read(actor, id));
      const from = warm.get(id)?.from ?? (runningWarm?.id === id ? runningWarm.from : undefined);
      return session && { ...showBlock(session), historyOnly: session.turns.some(turn => from === undefined || turn.position < from) };
    },
    submit(actor: string, id: string, requestId: string, prompt: string) {
      return admit(() => queue.submit(actor, id, requestId, prompt, bindings.has(actor), dispatchable()));
    },
    resume(actor: string, id: string, runId: string, confirmed: boolean) {
      return admit(() => queue.resume(actor, id, runId, confirmed, bindings.has(actor), dispatchable()));
    },
    stop(actor: string, id: string, runId: string) {
      return protectedResult(() => serialize(async () => {
        checkStorage();
        const result = await queue.stop(actor, id, runId);
        if (typeof result === 'object' && result.state === 'stopping' && active?.right.runId === result.runId) {
          active.cancel();
        }
        return result;
      }));
    },
    close() {
      return closing ??= Promise.resolve().then(async () => {
        await ready.catch(loseStorage);
        void drain(active?.cancel() ?? retirementLimit());
        await worker;
        await sendGate;
        await draining;
        try {
          if (cleanupFailed && !storageLost) await queue.blockIdle();
          if (safeStart && !cleanupFailed && !storageLost) await queue.finishDispatcher();
        } finally {
          await store.close();
        }
        if (cleanupFailed) throw new ModelCleanupFailed('cleanup');
      });
    },
  };
}
