import { openStore } from '../store/index.js';
import { generate, liveClient, standin } from '../model/index.js';
import { bounded, checked, contentPolicy, parseCall, validId } from './content.js';
import { artifacts } from './files.js';
export { contentPolicy };

const validText = value => typeof value === 'string' && value.trim() && !value.includes('\0');

export function shared(env = process.env, factory = standin, homes) {
  const members = (env.C2_IDS ?? '').split(',');
  if (env.C2_OAUTH !== 'standin' || env.C2_SDK !== 'standin' ||
      members.length !== 10 || new Set(members).size !== 10 ||
      members.some(id => !/^[1-9]\d{0,19}$/.test(id))) {
    throw Error('Configure both stand-ins and ten distinct GitHub IDs.');
  }
  const questions = env.C2_QUESTIONS === 'fixture';
  return { members, questions, policy: contentPolicy(env), toolsFixture: env.C2_TOOLS === 'fixture',
    homes: factory !== standin && env.C2_FILES === 'fixture' ? homes : undefined,
    clients: new Map(members.map(id => [id, factory(id, questions)])) };
}

export function singleUserSmoke() {
  return { members: ['live'], clients: new Map([['live', liveClient]]), single: true, policy: contentPolicy(process.env) };
}

export async function sessions({ members, clients, single, questions, policy, toolsFixture, homes }, onLoss = () => {}) {
  const { check, fingerprint } = policy;
  const safe = value => checked(check, value);
  const identifier = value => validId(value) && check(value) === value;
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
  const files = artifacts(single ? undefined : homes, check);

  async function execute(run, history) {
    const key = `${run.requestId}:${run.version}`;
    const controller = new AbortController();
    calls.set(key, controller);
    async function invoke(...args) {
      const { signal } = controller;
      signal.throwIfAborted();
      let call, result;
      try {
        if (args.length !== 3) throw Error('Invalid');
        call = parseCall(policy, ...args);
      } catch (error) {
        result = { error: error.message === 'Invalid' ? 'Invalid' : 'Content withheld' };
      }
      try {
        if (call) result = await store.action(run, admit, call, rows => bounded(check, rows));
        await store.confirm(run, admit);
      } catch (error) {
        if (error.message === 'Content withheld') {
          await store.confirm(run, admit);
          return { error: 'Content withheld' };
        }
        // A concurrent Stop invalidates only this execution. Unknown commit
        // outcomes instead require fresh ownership and deliberate recovery.
        if (error.message !== 'Unavailable' && !signal.aborted) stop();
        throw Error('Unavailable');
      }
      signal.throwIfAborted();
      return result;
    }
    try {
      let result;
      try {
        result = safe(await generate(safe(history), check(run.text), clients, admit(run.author), {
          signal: controller.signal, questions, answers: safe(run.questions), toolsFixture: !single && toolsFixture, invoke,
          bind: files && (async sdk => {
            if (!identifier(sdk)) throw Error('Invalid');
            await store.bind(run, admit, sdk);
          })
        }).catch(() => ({ error: 'Copilot cleanup failed. Check local access and retry.' })));
      } catch {
        result = { error: 'Content withheld' };
      }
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
    async files(author, id, path) {
      admit(author);
      if (!identifier(id)) throw Error('Missing');
      if (!files) return path === undefined ? [] : null;
      if (path !== undefined) {
        if (!path || path.includes('\0') || check(path) !== path) return null;
        const source = await store.source(id, path);
        return source && files.read(source);
      }
      const entries = await files.scan(await store.sources(id));
      return safe(await store.reserve(id, entries, files.assign));
    },
    login(account) {
      const index = members.findIndex((_, i) => account === `member-${i + 1}`);
      return admit(members[index]);
    },
    async list(author) {
      admit(author);
      return safe(await store.list());
    },
    async history(author, id) {
      admit(author);
      if (!identifier(id)) throw Error('Invalid');
      const rows = await store.history(id);
      if (!rows.length) throw Error('Missing');
      return safe(rows);
    },
    claim(author, input) {
      admit(author);
      if (!identifier(input?.sessionId) || Object.keys(input).length !== 1) throw Error('Invalid');
      return store.transfer(input.sessionId, author);
    },
    async submit(author, input) {
      admit(author);
      if (!identifier(input?.requestId) || Object.keys(input).some(k => !['requestId', 'sessionId', 'text'].includes(k)) ||
          !validText(input.text) ||
          (input.sessionId !== undefined && !identifier(input.sessionId))) throw Error('Invalid');
      if (closing) throw Error('Unavailable');
      const run = await store.accept({ ...input, author, text: check(input.text), fingerprint: fingerprint(input.text) });
      wake();
      return safe(run);
    },
    async control(author, input) {
      admit(author);
      const { requestId, version, action, questionId, answer } = input ?? {};
      const answering = action === 'answer';
      if (!identifier(requestId) || !Number.isSafeInteger(version) || version < 0 ||
          !['stop', 'resume', 'answer'].includes(action) ||
          Object.keys(input).length !== (answering ? 5 : 3) ||
          (answering && (!identifier(questionId) || !validText(answer)))) throw Error('Invalid');
      const saved = await store.control(author, answering ? { ...input, answer: check(answer) } : input, safe);
      if (action === 'stop') {
        const key = `${requestId}:${version}`;
        calls.get(key)?.abort();
        calls.delete(key);
      }
      wake();
      return safe(saved);
    },
    async close() {
      cancelAll();
      await store.close();
    }
  };
}
