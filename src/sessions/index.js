import { openStore } from '../store/index.js';
import { generate, lifecycle, liveClient, standin } from '../model/index.js';
import { browserAccess, fixtureIdentity, githubBrowser, githubPolicy, isolation } from '../identity/index.js';
import { bounded, checked, contentPolicy, eligible, feedback, parseCall, validId, validRepository } from './content.js';
import { decision, validateEffect } from './delivery.js';
import { catalog as snapshots, edit, initialize, readRevision } from './workspace.js';
import { reconcile, runCheck } from './container.js';
import { artifacts } from './files.js';
import { interactive } from '../model/interactive.js';
export { contentPolicy };

const validText = value => typeof value === 'string' && value.trim() && !value.includes('\0');

export function shared(env = process.env, factory = standin, homes) {
  const setting = env.C2_CAPACITY ?? '2'; // compatibility for legacy shared fixtures
  const capacity = Number(setting);
  if (String(capacity) !== setting || !Number.isSafeInteger(capacity) || capacity < 1)
    throw Error('Invalid capacity');
  const identity = fixtureIdentity(env, [...snapshots().keys()]);
  const questions = env.C2_QUESTIONS === 'fixture';
  return { capacity, identity, attest: id => id, recoverIsolation: env.C2_VERIFY_ISOLATION === 'fixture',
    questions, policy: contentPolicy(env), toolsFixture: env.C2_TOOLS === 'fixture',
    delivery: factory !== standin && env.C2_DELIVERY === 'fixture' &&
      env.C2_REPOSITORIES === 'fixture' && env.C2_TOOLS === 'fixture',
    catalog: factory !== standin && env.C2_REPOSITORIES === 'fixture' && env.C2_TOOLS === 'fixture'
      ? snapshots() : undefined,
    homes: factory !== standin && env.C2_FILES === 'fixture' ? homes : undefined,
    clients: new Map(identity.candidates.map(id => [id, factory(id, questions)])) };
}

export function operator(env) {
  const homes = 'c2-homes';
  const config = shared(env, interactive(homes), homes);
  if (!config.questions || !config.delivery || !config.homes) throw Error('Missing fixtures');
  const { check, fingerprint } = config.policy;
  config.recovery = {
    effect: validateEffect(check), fingerprint,
    revision(target) {
      const d = target.delivery;
      if (!config.catalog.has(target.repositoryId) || (d && (d.branch !== `c2-${target.workspace}` ||
          !Number.isInteger(d.attempts) || d.attempts < 0 || d.attempts > 3))) throw Error('Isolation failed');
      readRevision(target, check);
      for (const item of d?.published ?? []) readRevision({ ...item, workspace: target.workspace }, check);
    },
    async files(sources, saved) {
      const entries = await artifacts(homes, check).scan(sources);
      const names = new Set(entries.map(e => `${e.source}:${e.original}`));
      for (const { source, original, display } of saved) {
        if (!names.has(`${source}:${original}`) || check(display) !== display) throw Error('Files unavailable');
      }
    }
  };
  return config;
}

export function githubProduct(options = {}) {
  const env = options.env ?? process.env;
  const setting = env.C2_CAPACITY ?? '2';
  const capacity = Number(setting);
  if (String(capacity) !== setting || !Number.isSafeInteger(capacity) || capacity < 1)
    throw Error('Invalid capacity');
  return {
    capacity,
    github: {
      fetch: options.fetch,
      baseUrl: options.baseUrl,
      now: options.now,
      allow: ['dunalduck0', 'dunalduck2'],
      ownerLogin: 'dunalduck0'
    },
    policy: contentPolicy(env),
    clients: new Map(),
    attest: id => id
  };
}

export function singleUserSmoke() {
  return { clients: new Map([['live', liveClient]]), single: true, policy: contentPolicy(process.env) };
}

export async function sessions(config, onLoss = () => {}) {
  const { identity, clients, single, questions, policy, toolsFixture, homes, catalog, delivery, effectHook } = config;
  const guard = single ? undefined : config.github ? githubPolicy(config.github) : isolation(config);
  if (guard) guard.recovery = config.recovery;
  const acquire = lifecycle();
  const { check, fingerprint } = policy;
  const safe = value => checked(check, value);
  const identifier = value => validId(value) && check(value) === value;
  function admit(actor) {
    const id = typeof actor === 'string' ? actor : actor?.author;
    if (single ? id !== 'live' : config.github ? !/^[1-9]\d{0,19}$/.test(id ?? '') : !identity.candidates.includes(id)) {
      throw Error('Unauthorized');
    }
    return id;
  }
  let closing = false, active, pending = false, timer;
  const calls = new Map();
  const checks = new Set();
  function cancelAll() {
    closing = true;
    clearTimeout(timer);
    for (const controller of calls.values()) controller.abort();
    calls.clear();
  }
  function stop() {
    if (closing) return;
    cancelAll();
    onLoss();
  }
  const store = await openStore(stop, guard, () => {
    clearTimeout(timer);
    for (const controller of calls.values()) controller.abort();
  });
  if (catalog) {
    try { await reconcile(); }
    catch {
      await store.close();
      throw Error('Isolation unavailable');
    }
  }
  const files = artifacts(single ? undefined : homes, check);
  function visible(row) {
    if (!row.target) return safe(row);
    const { repositoryId, snapshot, paths, build, test, phase } = row.target;
    const d = row.target.delivery;
    const pr = d?.pr;
    const current = pr && pr.head === pr.evidence.head;
    const summary = pr && { number: pr.number, branch: d.branch, head: pr.head, attempts: d.attempts,
      merged: d.confirmedMerge, ci: current ? pr.evidence.ci : 'pending',
      review: current ? pr.evidence.review : 'pending', draft: pr.evidence.draft,
      open: pr.evidence.open, rules: pr.evidence.rules, threads: current ? pr.evidence.threads.length : 0 };
    return safe({ ...row, target: { repositoryId, snapshot, paths, build, test, phase,
      ...(d && { delivery: true, pr: summary }) } });
  }

  async function verify(run, revision, signal) {
    const name = `c2-${fingerprint([run.requestId, run.version, revision])}`;
    for (const step of ['build', 'test']) {
      const target = await store.checkpoint(run, admit, revision, step);
      const input = readRevision(target, check);
      const result = await runCheck(name, step, input, signal, async () => {
        const latest = await store.confirm(run, admit);
        if (latest.revision !== revision || latest.phase !== step) throw Error('Unavailable');
      });
      readRevision(target, check);
      await store.checkpoint(run, admit, revision, step, result);
      if (result !== 'passed') return { error: check(`${step} failed. Review the edits and submit again.`) };
    }
    return { reply: check('Verified: build and test passed.'), revision };
  }

  async function execute(run, history) {
    const key = `${run.requestId}:${run.version}`;
    const controller = new AbortController();
    calls.set(key, controller);
    let grant;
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
        if (call?.operation === 'workspace.edit' && (!catalog || !run.target)) result = { error: 'Invalid' };
        else if (call) result = await store.action(run, admit, call, rows => bounded(check, rows),
          (target, args) => edit(target, args, check), grant);
        await store.confirm(run, admit);
      } catch (error) {
        if (['Workspace unavailable', 'Copilot denied', 'Unauthorized'].includes(error.message)) throw error;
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
    async function model(repair) {
      const denial = () => ({ blocked: true, error: check('Copilot denied. Restore author access, Stop then Resume.') });
      try { grant = await store.generation(run, admit); }
      catch (error) {
        if (error.message !== 'Copilot denied') throw error;
        await acquire(run.author, null);
        return denial();
      }
      const lease = single ? undefined : await acquire(run.author, grant, controller, async () => {
        if (await store.finish(run, denial())) wake();
      });
      let denied = false;
      try {
        const result = await generate(single ? history : safe(history), single ? run.text : check(run.text), clients, admit(run.author), {
          check: single ? check : undefined,
          dispatched: single ? prompt => config.observeSDK?.('send', run.requestId, run.version, prompt) : undefined,
          returned: single ? reply => config.observeSDK?.('return', run.requestId, run.version, reply) : undefined,
          cancelled: single ? () => config.observeSDK?.('abort', run.requestId, run.version) : undefined,
          lease, confirm: async () => {
            try {
              if (await store.generation(run, admit) !== grant) throw Error('Copilot denied');
            } catch (error) {
              denied = error.message === 'Copilot denied';
              throw error;
            }
          },
          signal: controller.signal, questions, answers: safe(run.questions), toolsFixture: !single && toolsFixture, invoke,
          repositoryId: run.target?.repositoryId, repair: safe(repair),
          bind: files && (async sdk => {
            if (!identifier(sdk)) throw Error('Invalid');
            await store.bind(run, admit, sdk);
          })
        }).catch(() => ({ error: 'Copilot cleanup failed. Check local access and retry.' }));
        if (denied || (!single && identity.copilot.get(run.author) !== grant)) return denial();
        return safe(result);
      } catch {
        return { error: 'Content withheld' };
      } finally {
        if (lease) await lease.release();
      }
    }
    async function perform() {
      if (!run.target) return model();
      const delivering = !!run.target.delivery;
      if (!catalog || single || !toolsFixture || (delivering && !delivery)) throw Error('Workspace unavailable');
      readRevision(run.target, check);
      for (;;) {
        controller.signal.throwIfAborted();
        const step = delivering ? await store.planEffect(run, admit,
          (target, state) => decision(target, state, check, run.author)) : { generate: true };
        if (step.reconciled) continue;
        if (step.id) {
          await effectHook?.('prepared', step, run);
          await store.dispatchEffect(run, admit, step.id, eligible);
          await effectHook?.('committed', step, run);
          await store.settle(step.id);
          continue;
        }
        if (!step.generate && !step.verify) return safe(step);
        const result = step.generate && await model(step.repair);
        controller.signal.throwIfAborted();
        const current = await store.confirm(run, admit);
        readRevision(current, check);
        if (result && !result.reply) return step.repair && !result.question ? { ...result, blocked: true } : result;
        if (step.repair && step.repair.base === current.revision)
          return { blocked: true, error: check('No repair edit. Resolve findings before retrying.') };
        const task = verify(run, current.revision, controller.signal);
        checks.add(task);
        try {
          const verified = await task;
          if (!delivering || verified.error) return delivering ? { ...verified, blocked: true } : verified;
        } finally {
          checks.delete(task);
        }
      }
    }
    try {
      const result = await perform();
      if (!closing && !controller.signal.aborted && await store.finish(run, result)) wake();
    } catch (error) {
      if (closing || store.suspended) return;
      if (['Repository denied','Copilot denied'].includes(error.message)) {
        const reason = check(`${error.message}. Restore author access, Stop then Resume.`);
        if (await store.finish(run, { blocked: true, error: reason })) wake();
        return;
      }
      if (controller.signal.aborted || error.message === 'Unauthorized') return;
      if (!run.target) throw error;
      const reason = check('Workspace or isolation unavailable. Restore confirmed state, Stop then Resume.');
      if (await store.finish(run, { blocked: true, error: reason })) wake();
    } finally {
      calls.delete(key);
    }
  }
  async function drain() {
    while (!closing && !store.suspended) {
      pending = false;
      const run = await store.claim(config.capacity);
      if (!run || closing) return;
      await store.dispatch(run, history => {
        if (!closing) execute(run, history).catch(stop);
      });
    }
  }
  function wake() {
    if (closing || store.suspended) return;
    pending = true;
    if (active) return;
    active = drain().catch(() => { if (!store.suspended) stop(); }).finally(() => {
      active = undefined;
      if (pending) wake();
    });
  }
  async function observeWaits() {
    if (store.suspended) return;
    if (await store.poll()) wake();
    if (!closing) timer = setTimeout(() => observeWaits().catch(() => { if (!store.suspended) stop(); }), 200);
  }
  if (delivery) observeWaits().catch(() => { if (!store.suspended) stop(); });
  wake();
  return {
    single,
    github: !!config.github,
    browser: !single && (config.github ? githubBrowser(store, config.github) : browserAccess(store, identity)),
    admit,
    delivery: !!delivery,
    // Server-side synthetic fixture only; never exposed as an HTTP action.
    async observe(id, event) {
      if (!delivery || !identifier(id)) throw Error('Invalid');
      await store.observe(id, feedback(check, event));
    },
    repositories(author) {
      admit(author);
      return [...(catalog?.keys() ?? [])].filter(identifier);
    },
    async files(author, id, path) {
      admit(author);
      await store.check(author);
      if (!identifier(id)) throw Error('Missing');
      if (!files) return path === undefined ? [] : null;
      if (path !== undefined) {
        if (!path || path.includes('\0') || check(path) !== path) return null;
        const source = await store.source(id, path);
        const result = source && await files.read(source);
        await store.check(author);
        return result;
      }
      const entries = await files.scan(await store.sources(id));
      return safe(await store.reserve(id, entries, files.assign, author));
    },
    async list(author) {
      admit(author);
      const rows = await store.list();
      await store.check(author);
      return safe(rows);
    },
    async history(author, id) {
      admit(author);
      if (!identifier(id)) throw Error('Invalid');
      const rows = await store.history(id);
      await store.check(author);
      if (!rows.length) throw Error('Missing');
      return rows.map(visible);
    },
    claim(actor, input) {
      const author = admit(actor);
      if (!identifier(input?.sessionId) || Object.keys(input).length !== 1) throw Error('Invalid');
      return store.transfer(input.sessionId, author, actor);
    },
    async acceptance(actor, id) {
      const author = admit(actor);
      if (!identifier(id)) throw Error('Invalid');
      if (closing) throw Error('Unavailable');
      return safe(await store.acceptance(id, author, actor));
    },
    async submit(actor, input) {
      const author = admit(actor);
      if (!identifier(input?.requestId) || Object.keys(input).some(k => !['requestId', 'sessionId', 'text', 'repositoryId', 'delivery'].includes(k)) ||
          (input.delivery !== undefined && (input.delivery !== true || !input.repositoryId)) ||
          (input.repositoryId !== undefined && !validRepository(input.repositoryId, check)) ||
          !validText(input.text) ||
          (input.sessionId !== undefined && !identifier(input.sessionId))) throw Error('Invalid');
      if (closing) throw Error('Unavailable');
      const run = await store.accept({ ...input, author, text: check(input.text), fingerprint: fingerprint(input.text) },
        id => {
          if (config.github && input.repositoryId) throw Error('Repository denied');
      if (input.delivery && (!delivery || !toolsFixture || single ||
              typeof clients.get(author) !== 'function' || clients.get(author) === liveClient)) throw Error('Invalid');
          if (!catalog?.has(id)) throw Error('Invalid');
          guard.verify(author);
          guard.authorize(author, 'repository', id, 'snapshot');
          const target = initialize(catalog, id, check);
          if (input.delivery) target.delivery = { branch: `c2-${target.workspace}`, attempts: 0, published: [] };
          return target;
        }, actor);
      wake();
      return visible(run);
    },
    async control(actor, input) {
      const author = admit(actor);
      const { requestId, version, action, questionId, answer } = input ?? {};
      const answering = action === 'answer';
      if (!identifier(requestId) || !Number.isSafeInteger(version) || version < 0 ||
          !['stop', 'resume', 'answer'].includes(action) ||
          Object.keys(input).length !== (answering ? 5 : 3) ||
          (answering && (!identifier(questionId) || !validText(answer)))) throw Error('Invalid');
      const saved = await store.control(author, answering ? { ...input, answer: check(answer) } : input, safe, actor);
      if (action === 'stop') {
        const key = `${requestId}:${version}`;
        calls.get(key)?.abort();
        calls.delete(key);
      }
      wake();
      return visible(saved);
    },
    async close() {
      cancelAll();
      await Promise.allSettled(checks);
      await store.close();
    }
  };
}
