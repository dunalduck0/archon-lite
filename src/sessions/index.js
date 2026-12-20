import { openStore } from '../store/index.js';
import { generate } from '../model/index.js';

const validId = value => typeof value === 'string' && /^[\w-]{1,100}$/.test(value);

export function sessions(path, createClient) {
  const store = openStore(path);
  let active, closing = false, fault = false;

  async function drain() {
    while (!closing) {
      const run = store.claim();
      if (!run) return;
      const history = store.context(run.sessionId);
      const result = await generate(history, run.text, createClient)
        .catch(() => ({ error: 'Copilot cleanup failed. Check local access and retry.' }));
      store.finish(run.requestId, result);
    }
  }
  function wake() {
    if (active) return;
    active = Promise.resolve().then(drain).catch(() => {
      fault = true;
      console.error('Storage unavailable. Check disk and restart Sessions.');
    }).finally(() => { active = undefined; });
  }
  wake();
  return {
    list: store.list,
    history(id) {
      const rows = store.history(id);
      if (!rows.length) throw Error('Missing');
      return rows;
    },
    submit(input) {
      if (!validId(input?.requestId) || typeof input.text !== 'string' || !input.text.trim() || input.text.includes('\0') ||
          (input.sessionId !== undefined && !validId(input.sessionId))) throw Error('Invalid');
      if (fault || closing) throw Error('Unavailable');
      const run = store.accept(input);
      wake();
      return run;
    },
    async close() {
      closing = true;
      await active;
      store.close();
    }
  };
}
