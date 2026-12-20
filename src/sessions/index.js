import { openStore } from '../store/index.js';
import { generate } from '../model/index.js';

const validId = value => typeof value === 'string' && /^[\w-]{1,100}$/.test(value);

export async function sessions(createClient, onLoss = () => {}) {
  let closing = false, active, pending = false;
  function stop() {
    if (closing) return;
    closing = true;
    onLoss();
  }
  const store = await openStore(stop);

  async function drain() {
    while (!closing) {
      pending = false;
      const run = await store.claim();
      if (!run || closing) return;
      const history = await store.context(run.sessionId);
      if (closing) return;
      const result = await generate(history, run.text, createClient)
        .catch(() => ({ error: 'Copilot cleanup failed. Check local access and retry.' }));
      if (!closing) await store.finish(run.requestId, result);
    }
  }
  function wake() {
    if (closing) return;
    pending = true;
    if (active) return;
    active = drain().catch(stop).finally(() => {
      active = undefined;
      if (pending) wake();
    });
  }
  wake();
  return {
    list: store.list,
    async history(id) {
      const rows = await store.history(id);
      if (!rows.length) throw Error('Missing');
      return rows;
    },
    async submit(input) {
      if (!validId(input?.requestId) || typeof input.text !== 'string' || !input.text.trim() ||
          !input.text.isWellFormed() || input.text.includes('\0') ||
          (input.sessionId !== undefined && !validId(input.sessionId))) throw Error('Invalid');
      if (closing) throw Error('Unavailable');
      const run = await store.accept(input);
      wake();
      return run;
    },
    async close() {
      closing = true;
      await store.close();
    }
  };
}
