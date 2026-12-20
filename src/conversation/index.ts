import { ModelUnavailable, type ModelAdapter, type ModelContext } from '../model/contract.ts';
import { createCopilotAdapter } from '../model/copilot.ts';
import { openSnapshotStore, validTranscriptText, type DatabaseSettings } from './snapshot-store.ts';
export { validTranscriptText } from './snapshot-store.ts';

export type TurnError = 'model_unavailable' | 'timeout' | 'model_failure' | 'interrupted' | 'storage_failure';
export type Message = { role: 'user' | 'assistant'; text: string };
export type Snapshot = {
  messages: Message[];
  pending: boolean;
  error: { code: TurnError; contextLost: boolean } | null;
  historyOnly?: boolean;
  storageBlocked?: boolean;
};
export type SubmitResult = { busy: boolean; snapshot: Snapshot };
export type Deadline = (expire: () => void) => () => void;

const afterMinute: Deadline = expire => {
  const timer = setTimeout(expire, 60_000);
  return () => clearTimeout(timer);
};

type SavedSnapshot = Pick<Snapshot, 'messages' | 'pending' | 'error'>;
type Persistence = {
  initial?: SavedSnapshot;
  save(state: SavedSnapshot): Promise<void>;
  onLoss?(listener: () => void): void;
};

export function createConversation(model: ModelAdapter = createCopilotAdapter(), deadline = afterMinute, storage?: Persistence) {
  let saved: SavedSnapshot = storage?.initial ?? { messages: [], pending: false, error: null };
  let historyOnly = saved.messages.length > 0;
  let storageBlocked = false;
  let active: AbortController | undefined;
  let inFlight: Promise<SubmitResult> | undefined;
  let context: ModelContext | undefined;
  let cleanup = Promise.resolve();
  let closed = false;

  const snapshot = (): Snapshot => ({
    messages: saved.messages.map(message => ({ ...message })),
    pending: saved.pending && !storageBlocked,
    error: storageBlocked ? { code: 'storage_failure', contextLost: true } : saved.error && { ...saved.error },
    ...(storage ? { historyOnly, storageBlocked } : {}),
  });

  function retire() {
    const previous = context;
    context = undefined;
    if (previous) cleanup = previous.retire().catch(() => {});
    return cleanup;
  }

  function blockStorage() {
    if (storageBlocked) return;
    storageBlocked = historyOnly = true;
    active?.abort();
    void retire();
  }
  storage?.onLoss?.(blockStorage);

  async function run(prompt: string, turn: AbortController): Promise<SubmitResult> {
    const admitted: SavedSnapshot = {
      messages: [...saved.messages, { role: 'user', text: prompt }], pending: true, error: null,
    };
    if (storage) {
      try {
        await storage.save(admitted);
      } catch {
        blockStorage();
        return { busy: false, snapshot: snapshot() };
      }
    }
    saved = admitted;
    if (storageBlocked) return { busy: false, snapshot: snapshot() };
    let settled: SavedSnapshot = { ...admitted, pending: false };
    const expire = deadline(() => turn.abort());
    const cancelled = new Promise<never>((_, reject) => {
      if (turn.signal.aborted) reject(turn.signal.reason);
      else turn.signal.addEventListener('abort', () => reject(turn.signal.reason), { once: true });
    });
    try {
      const reply = await Promise.race([cancelled, (async () => {
        await cleanup;
        turn.signal.throwIfAborted();
        if (!context) {
          const opened = await model.open(turn.signal);
          if (turn.signal.aborted) {
            await opened.retire();
            turn.signal.throwIfAborted();
          }
          context = opened;
        }
        return await context.send(prompt, turn.signal);
      })()]);
      turn.signal.throwIfAborted();
      if (storage ? !validTranscriptText(reply) : !reply.trim()) throw new Error('Invalid model reply');
      settled = { ...settled, messages: [...settled.messages, { role: 'assistant', text: reply }] };
    } catch (failure) {
      const code = turn.signal.aborted ? 'timeout' :
        failure instanceof ModelUnavailable ? 'model_unavailable' : 'model_failure';
      const contextLost = code !== 'model_unavailable' || context !== undefined;
      settled.error = { code, contextLost };
      void retire();
    } finally {
      expire();
    }
    if (storageBlocked) return { busy: false, snapshot: snapshot() };
    if (storage) {
      try {
        await storage.save(settled);
      } catch {
        blockStorage();
        return { busy: false, snapshot: snapshot() };
      }
      historyOnly ||= settled.error?.contextLost === true;
    }
    saved = settled;
    return { busy: false, snapshot: snapshot() };
  }

  function submit(prompt: string): Promise<SubmitResult> {
    if (storageBlocked) return Promise.resolve({ busy: false, snapshot: snapshot() });
    if (active || closed) return Promise.resolve({ busy: true, snapshot: snapshot() });
    const turn = new AbortController();
    active = turn;
    return inFlight = run(prompt, turn).finally(() => {
      active = undefined;
      inFlight = undefined;
    });
  }

  async function close() {
    closed = true;
    active?.abort();
    await retire();
    await inFlight;
  }
  return { snapshot, submit, close };
}

export async function createHostedConversation(database: DatabaseSettings, model?: ModelAdapter, deadline?: Deadline) {
  const store = await openSnapshotStore(database);
  try {
    const { initial } = store;
    if (initial.pending) {
      initial.pending = false;
      initial.error = { code: 'interrupted', contextLost: true };
      await store.save(initial);
    }
    const chat = createConversation(model, deadline, store);
    if (chat.snapshot().storageBlocked) throw new Error('Private transcript storage unavailable');
    return { ...chat, async close() {
      try { await chat.close(); } finally { await store.close(); }
    } };
  } catch (error) {
    await store.close();
    throw error;
  }
}
