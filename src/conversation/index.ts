import { ModelUnavailable, type ModelAdapter, type ModelContext } from '../model/contract.ts';
import { createCopilotAdapter } from '../model/copilot.ts';

export type TurnError = 'model_unavailable' | 'timeout' | 'model_failure';
export type Message = { role: 'user' | 'assistant'; text: string };
export type Snapshot = {
  messages: Message[];
  pending: boolean;
  error: { code: TurnError; contextLost: boolean } | null;
};
export type SubmitResult = { busy: boolean; snapshot: Snapshot };
export type Deadline = (expire: () => void) => () => void;

const afterMinute: Deadline = expire => {
  const timer = setTimeout(expire, 60_000);
  return () => clearTimeout(timer);
};

export function createConversation(model: ModelAdapter = createCopilotAdapter(), deadline = afterMinute) {
  const messages: Message[] = [];
  let error: Snapshot['error'] = null;
  let active: AbortController | undefined;
  let context: ModelContext | undefined;
  let cleanup = Promise.resolve();
  let closed = false;

  const snapshot = (): Snapshot => ({
    messages: messages.map(message => ({ ...message })),
    pending: active !== undefined,
    error: error && { ...error },
  });

  function retire() {
    const previous = context;
    context = undefined;
    if (previous) cleanup = previous.retire().catch(() => {});
    return cleanup;
  }

  async function submit(prompt: string): Promise<SubmitResult> {
    if (active || closed) return { busy: true, snapshot: snapshot() };
    const turn = new AbortController();
    active = turn;
    error = null;
    messages.push({ role: 'user', text: prompt });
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
      if (!reply.trim()) throw new Error('Empty model reply');
      messages.push({ role: 'assistant', text: reply });
    } catch (failure) {
      const code = turn.signal.aborted ? 'timeout' :
        failure instanceof ModelUnavailable ? 'model_unavailable' : 'model_failure';
      error = { code, contextLost: code !== 'model_unavailable' || context !== undefined };
      void retire();
    } finally {
      expire();
      active = undefined;
    }
    return { busy: false, snapshot: snapshot() };
  }

  async function close() {
    closed = true;
    active?.abort();
    await retire();
  }
  return { snapshot, submit, close };
}
