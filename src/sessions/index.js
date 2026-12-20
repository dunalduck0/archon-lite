import { openStore } from '../store/index.js';
import { generate, liveClient, standin } from '../model/index.js';

const validId = value => typeof value === 'string' && /^[\w-]{1,100}$/.test(value);

export function shared(env = process.env, factory = standin) {
  const members = (env.C2_IDS ?? '').split(',');
  if (env.C2_OAUTH !== 'standin' || env.C2_SDK !== 'standin' ||
      members.length !== 10 || new Set(members).size !== 10 ||
      members.some(id => !/^[1-9]\d{0,19}$/.test(id))) {
    throw Error('Configure both stand-ins and ten distinct GitHub IDs.');
  }
  return { members, clients: new Map(members.map(id => [id, factory(id)])) };
}

export function singleUserSmoke() {
  return { members: ['live'], clients: new Map([['live', liveClient]]), single: true };
}

export async function sessions({ members, clients, single }, onLoss = () => {}) {
  function admit(id) {
    if (!members.includes(id)) throw Error('Unauthorized');
    return id;
  }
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
      const result = await generate(history, run.text, clients, run.author)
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
    single,
    admit,
    login(account) {
      const index = members.findIndex((_, i) => account === `member-${i + 1}`);
      return admit(members[index]);
    },
    list(author) {
      admit(author);
      return store.list();
    },
    async history(author, id) {
      admit(author);
      const rows = await store.history(id);
      if (!rows.length) throw Error('Missing');
      return rows;
    },
    claim(author, input) {
      admit(author);
      if (!validId(input?.sessionId) || Object.keys(input).length !== 1) throw Error('Invalid');
      return store.transfer(input.sessionId, author);
    },
    async submit(author, input) {
      admit(author);
      if (!validId(input?.requestId) || Object.keys(input).some(k => !['requestId', 'sessionId', 'text'].includes(k)) ||
          typeof input.text !== 'string' || !input.text.trim() ||
          !input.text.isWellFormed() || input.text.includes('\0') ||
          (input.sessionId !== undefined && !validId(input.sessionId))) throw Error('Invalid');
      if (closing) throw Error('Unavailable');
      const run = await store.accept({ ...input, author });
      wake();
      return run;
    },
    async close() {
      closing = true;
      await store.close();
    }
  };
}
