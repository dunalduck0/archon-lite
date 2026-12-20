import { openStore } from '../store/index.js';
import { generate, liveClient, standin } from '../model/index.js';

const validId = value => typeof value === 'string' && /^[\w-]{1,100}$/.test(value);
const validText = value => typeof value === 'string' && value.trim() && value.isWellFormed() && !value.includes('\0');

export function shared(env = process.env, factory = standin) {
  const members = (env.C2_IDS ?? '').split(',');
  if (env.C2_OAUTH !== 'standin' || env.C2_SDK !== 'standin' ||
      members.length !== 10 || new Set(members).size !== 10 ||
      members.some(id => !/^[1-9]\d{0,19}$/.test(id))) {
    throw Error('Configure both stand-ins and ten distinct GitHub IDs.');
  }
  const questions = env.C2_QUESTIONS === 'fixture';
  return { members, questions, clients: new Map(members.map(id => [id, factory(id, questions)])) };
}

export function singleUserSmoke() {
  return { members: ['live'], clients: new Map([['live', liveClient]]), single: true };
}

export async function sessions({ members, clients, single, questions }, onLoss = () => {}) {
  function admit(id) {
    if (!members.includes(id)) throw Error('Unauthorized');
    return id;
  }
  let closing = false, active, pending = false;
  const calls = new Map();
  function cancelAll() {
    closing = true;
    for (const controller of calls.values()) controller.abort();
    calls.clear();
  }
  function stop() {
    if (closing) return;
    cancelAll();
    onLoss();
  }
  const store = await openStore(stop);

  async function execute(run, history) {
    const key = `${run.requestId}:${run.version}`;
    const controller = new AbortController();
    calls.set(key, controller);
    try {
      const result = await generate(history, run.text, clients, run.author, {
        signal: controller.signal, questions, answers: run.questions
      }).catch(() => ({ error: 'Copilot cleanup failed. Check local access and retry.' }));
      if (!closing && await store.finish(run, result)) wake();
    } finally {
      calls.delete(key);
    }
  }
  async function drain() {
    while (!closing) {
      pending = false;
      const run = await store.claim();
      if (!run || closing) return;
      await store.dispatch(run, history => {
        if (!closing) execute(run, history).catch(stop);
      });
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
          !validText(input.text) ||
          (input.sessionId !== undefined && !validId(input.sessionId))) throw Error('Invalid');
      if (closing) throw Error('Unavailable');
      const run = await store.accept({ ...input, author });
      wake();
      return run;
    },
    async control(author, input) {
      admit(author);
      const { requestId, version, action, questionId, answer } = input ?? {};
      const answering = action === 'answer';
      if (!validId(requestId) || !Number.isSafeInteger(version) || version < 0 ||
          !['stop', 'resume', 'answer'].includes(action) ||
          Object.keys(input).length !== (answering ? 5 : 3) ||
          (answering && (!validId(questionId) || !validText(answer)))) throw Error('Invalid');
      const saved = await store.control(author, input);
      if (action === 'stop') {
        const key = `${requestId}:${version}`;
        calls.get(key)?.abort();
        calls.delete(key);
      }
      wake();
      return saved;
    },
    async close() {
      cancelAll();
      await store.close();
    }
  };
}
