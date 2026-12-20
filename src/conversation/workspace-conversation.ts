import { ModelUnavailable, type ModelAdapter, type ModelContext } from '../model/contract.ts';
import { createHostedBindings } from '../model/copilot.ts';
import { afterMinute } from './turn-deadline.ts';
import { validTranscriptText, type DatabaseSettings } from './snapshot-store.ts';
import { openWorkspaceStore, workspaceUnavailable, type AcceptedTurn, type TurnOutcome } from './workspace-store.ts';

type Store = Awaited<ReturnType<typeof openWorkspaceStore>>;
type Warm = { author: string; from: number; context: ModelContext };

export async function createHostedWorkspace(
  settings: DatabaseSettings, bindings: ReadonlyMap<string, ModelAdapter> = new Map(), deadline = afterMinute,
) {
  return createWorkspaceConversation(await openWorkspaceStore(settings), bindings, deadline);
}

export function bindHostedModel(source: 'arena-existing' | undefined) {
  return createHostedBindings(source);
}

export function createWorkspaceConversation(store: Store, bindings: ReadonlyMap<string, ModelAdapter>, deadline = afterMinute) {
  const warm = new Map<string, Warm>();
  const cleanup = new Set<Promise<unknown>>();
  let unsafe = false;
  let blocked = false;
  let closing = false;
  let active: AbortController | undefined;
  let runningWarm: { id: string; from: number } | undefined;
  const submissions = new Set<Promise<unknown>>();

  function track<T>(work: Promise<T>) {
    cleanup.add(work);
    void work.then(() => cleanup.delete(work), () => cleanup.delete(work));
    return work;
  }
  function retire(entry: Warm) {
    return track(Promise.resolve().then(() => entry.context.retire()).catch(() => { unsafe = true; }));
  }
  function drain() {
    for (const entry of warm.values()) void retire(entry);
    warm.clear();
  }
  store.onLoss(() => {
    blocked = true;
    active?.abort();
    drain();
  });

  async function execute(turn: AcceptedTurn, provider: ModelAdapter, control: AbortController) {
    const { signal } = control;
    const expire = deadline(() => control.abort());
    const cancel = Promise.withResolvers<never>();
    const aborted = () => cancel.reject(signal.reason);
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) aborted();
    let entry = warm.get(turn.id);
    let contextLost = false;
    if (entry?.author === turn.author) runningWarm = { id: turn.id, from: entry.from };
    // Remove while active; reinsert only after a committed successful reply.
    warm.delete(turn.id);
    let outcome: TurnOutcome;
    try {
      const reply = await Promise.race([cancel.promise, (async () => {
        if (entry && entry.author !== turn.author) {
          const previous = entry;
          entry = undefined;
          contextLost = true;
          await retire(previous);
        } else if (!entry && warm.size === 4) {
          const oldest = warm.entries().next().value;
          if (oldest) {
            warm.delete(oldest[0]);
            await retire(oldest[1]);
          }
        }
        signal.throwIfAborted();
        if (unsafe) throw new ModelUnavailable();
        if (!entry) {
          const opening = provider.open(signal).then(async context => {
            const opened = { author: turn.author, from: turn.position, context };
            if (signal.aborted) {
              await retire(opened);
              signal.throwIfAborted();
            }
            entry = opened;
          });
          await track(opening);
          signal.throwIfAborted();
        }
        if (!entry) throw new ModelUnavailable();
        return entry.context.send(turn.prompt, signal);
      })()]);
      signal.throwIfAborted();
      if (!validTranscriptText(reply)) throw new Error('Invalid model reply');
      outcome = { reply };
    } catch (error) {
      runningWarm = undefined;
      const failure = signal.aborted ? 'timeout' : error instanceof ModelUnavailable ? 'model_unavailable' : 'model_failure';
      outcome = { failure, contextLost: failure !== 'model_unavailable' || !!entry || contextLost };
    } finally {
      expire();
      signal.removeEventListener('abort', aborted);
    }
    try {
      if (blocked) throw workspaceUnavailable();
      if ('failure' in outcome && entry) {
        void retire(entry);
        entry = undefined;
      }
      await store.settle(turn, outcome);
      if (blocked) throw workspaceUnavailable();
      if (entry && !closing) {
        warm.set(turn.id, entry);
        entry = undefined;
      }
      return 'accepted' as const;
    } finally {
      if (entry) void retire(entry);
      runningWarm = undefined;
    }
  }

  async function submit(actor: string, id: string, prompt: string) {
    let reservation: AbortController | undefined;
    // Selecting an explicit binding is side-effect free; only execute opens it.
    const provider = bindings.get(actor);
    try {
      const admitted = await store.admit(actor, id, prompt, () => {
        if (active || closing) return 'busy';
        if (!provider || unsafe || cleanup.size) return 'model_unavailable';
        active = reservation = new AbortController();
      });
      if (typeof admitted === 'string') return admitted;
      if (!reservation || !provider || blocked) throw workspaceUnavailable();
      if (closing) reservation.abort();
      return await execute(admitted, provider, reservation);
    } finally {
      if (reservation) active = undefined;
    }
  }

  return {
    onLoss: store.onLoss,
    list: store.list,
    create: store.create,
    rename: store.rename,
    claim: store.claim,
    async read(actor: string, id: string) {
      const session = await store.read(actor, id);
      const from = warm.get(id)?.from ?? (runningWarm?.id === id ? runningWarm.from : undefined);
      return session && { ...session, historyOnly: session.turns.some(turn => from === undefined || turn.position < from) };
    },
    submit(actor: string, id: string, prompt: string) {
      const work = submit(actor, id, prompt);
      submissions.add(work);
      void work.then(() => submissions.delete(work), () => submissions.delete(work));
      return work;
    },
    async close() {
      closing = true;
      active?.abort();
      drain();
      await Promise.allSettled(submissions);
      await store.close();
      while (cleanup.size) await Promise.allSettled(cleanup);
      if (unsafe) throw new Error('Model context retirement could not be confirmed');
    },
  };
}
