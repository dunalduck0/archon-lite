import assert from 'node:assert/strict';
import { createRestrictedProvider } from '../src/model/copilot.ts';

// External SDK transport seam only. Each factory owns its own independent
// context state/call history and production code still handles open/send/retire.
export function syntheticProvider(actor: string, respond = async (prompt: string, previous?: string) =>
  previous === undefined ? `${actor} accepted` : `${actor} remembered ${previous}`,
  beforeRetire?: (context: number) => Promise<void>) {
  const events: Array<{ action: 'open' | 'send' | 'retire'; context: number; prompt?: string }> = [];
  let contexts = 0;
  const provider = createRestrictedProvider(async signal => {
    signal.throwIfAborted();
    const context = ++contexts;
    events.push({ action: 'open', context });
    let previous: string | undefined;
    let retired = false;
    return {
      session: {
        async sendAndWait(input, timeout) {
          assert.deepEqual(Object.keys(input), ['prompt']);
          assert.equal(timeout, 60_000);
          assert.equal(retired, false);
          events.push({ action: 'send', context, prompt: input.prompt });
          const content = await respond(input.prompt, previous);
          previous = input.prompt;
          return { data: { content } };
        },
      },
      async retire() {
        assert.equal(retired, false);
        retired = true;
        await beforeRetire?.(context);
        events.push({ action: 'retire', context });
      },
    };
  });
  return { provider, events };
}
