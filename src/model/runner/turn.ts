import { randomUUID } from 'node:crypto';

type Session = {
  sessionId: string;
  on(handler: (event: unknown) => void): () => void;
  send(options: { prompt: string; clientTurnId: string }): Promise<unknown>;
};

const record = (input: unknown): Record<string, unknown> | undefined =>
  input && typeof input === 'object' && !Array.isArray(input) ? Object.fromEntries(Object.entries(input)) : undefined;
const identifier = (input: unknown): input is string =>
  typeof input === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(input);

export async function oneTurn(
  session: Session, prompt: string, signal: AbortSignal, authorize: () => Promise<boolean>,
): Promise<'completed' | 'refused' | 'ambiguous'> {
  const clientTurnId = randomUUID();
  let phase: 'user' | 'start' | 'reply' | 'end' | 'idle' | 'complete' = 'user';
  let sendStarted = false;
  let turnId: string | undefined;
  let userMessageId: string | undefined;
  let acknowledged: string | undefined;
  let failed = false;
  if (!identifier(session.sessionId) || signal.aborted) return 'refused';
  let wake: (() => void) | undefined;
  const completed = new Promise<void>(resolve => { wake = resolve; });
  const fail = () => { failed = true; wake?.(); };
  signal.addEventListener('abort', fail, { once: true });
  const unsubscribe = session.on(input => {
    if (failed || !sendStarted) return;
    const event = record(input);
    if (!event || typeof event.type !== 'string' ||
        (event.sessionId !== undefined && event.sessionId !== session.sessionId)) return fail();
    switch (event.type) {
      case 'user.message':
      case 'assistant.turn_start':
      case 'assistant.message':
      case 'assistant.turn_end':
      case 'session.idle': {
        const data = record(event.data);
        if (!data || event.agentId !== undefined || event.checkpoint === true ||
            (data.clientTurnId !== undefined && data.clientTurnId !== clientTurnId) ||
            (turnId !== undefined && data.turnId !== undefined && data.turnId !== turnId)) return fail();
        if (event.type === 'user.message' && phase === 'user' && data.clientTurnId === clientTurnId &&
            data.content === prompt && identifier(data.turnId) && identifier(data.messageId)) {
          turnId = data.turnId;
          userMessageId = data.messageId;
          if (acknowledged !== undefined && acknowledged !== userMessageId) return fail();
          phase = 'start';
        } else if (event.type === 'assistant.turn_start' && phase === 'start' && data.turnId === turnId) {
          phase = 'reply';
        } else if (event.type === 'assistant.message' && phase === 'reply' && data.turnId === turnId &&
            identifier(data.messageId) && data.messageId !== userMessageId &&
            (data.toolRequests === undefined || (Array.isArray(data.toolRequests) && data.toolRequests.length === 0)) &&
            (data.chunkCount === undefined || data.chunkCount === 1) &&
            (data.chunkIndex === undefined || data.chunkIndex === 0) &&
            typeof data.content === 'string' && !!data.content.trim()) {
          phase = 'end';
        } else if (event.type === 'assistant.turn_end' && phase === 'end' && data.turnId === turnId) {
          phase = 'idle';
        } else if (event.type === 'session.idle' && phase === 'idle' && data.aborted !== true &&
            (data.mode === undefined || data.mode === 'interactive')) {
          phase = 'complete';
          if (acknowledged !== undefined) wake?.();
        } else {
          fail();
        }
        break;
      }
      case 'session.error':
      case 'session.shutdown':
      case 'abort':
      case 'tool.execution_start':
        fail();
        break;
    }
  });
  try {
    if (await Promise.race([authorize(), completed.then(() => false)]) !== true || signal.aborted) return 'refused';
    sendStarted = true;
    void session.send({ prompt, clientTurnId }).then(result => {
      if (failed) return;
      if (!identifier(result) || (userMessageId !== undefined && result !== userMessageId)) return fail();
      acknowledged = result;
      if (phase === 'complete') wake?.();
    }, fail);
    await completed;
    return !failed && acknowledged !== undefined && !signal.aborted ? 'completed' : 'ambiguous';
  } catch {
    return sendStarted ? 'ambiguous' : 'refused';
  } finally {
    signal.removeEventListener('abort', fail);
    // The attempt is already settled; late delivery cannot trigger another
    // send even if disposal fails to remove the subscription.
    failed = true;
    try { unsubscribe(); } catch { /* SDK disposal is also required by the caller. */ }
  }
}
