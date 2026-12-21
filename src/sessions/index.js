import { randomUUID } from 'node:crypto';
import { openStore } from '../store/index.js';
import { generate, lifecycle, liveClient, standin } from '../model/index.js';
import { acceptCopilotGrant, browserAccess, checkoutVerifiedAuthor, failedCheckName, failedCheckNumber, failedCheckVerified, fixtureIdentity, githubBrowser, githubPolicy, isolation, openPullBranch, openPullHead, openPullRepository, openVerifiedPull, parentedBranch, parentedPullBranch, parentedPullHead, parentedPullRepository, parentedPullVerified, parentedVerifiedAuthor, presentStored, pushGate, pushRepository, pushVerifiedAuthor, readGate, readVerifiedAuthor, recordedImport, scratchRepositories, storedMatch, storedPrompt } from '../identity/index.js';
import { bounded, checked, contentPolicy, eligible, feedback, parseCall, recalledEntry, sharedRecord, validId, validRepository } from './content.js';
import { decision, validateEffect } from './delivery.js';
import { catalog as snapshots, edit, initialize, readRevision } from './workspace.js';
import { reconcile, runCheck } from './container.js';
import { artifacts } from './files.js';
import { createPermissionWorkspace, createWorkspace, liveBody, liveFile, permissionBody, permissionFile, permissionInvocation, permissionPrompt, readWorkspaceBytes, removePermissionWorkspace, removeWorkspace, writeWorkspaceFile } from './workspace-file.js';
import { sharedInvocation, sharedPrompt } from './shared-entry.js';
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
    clientFactory: typeof options.factory === 'function' ? options.factory : undefined,
    exclusive: options.exclusive === true,
    attest: id => id
  };
}

export function singleUserSmoke() {
  return { clients: new Map([['live', liveClient]]), single: true, policy: contentPolicy(process.env) };
}

export async function sessions(config, onLoss = () => {}) {
  const { identity, clients, single, questions, policy, toolsFixture, homes, catalog, delivery, effectHook } = config;
  const acquire = lifecycle();
  if (config.github) config.github.retireClients = async author => { try { await acquire(author, null); } catch { /* persisted denial stays */ } };
  const guard = single ? undefined : config.github ? githubPolicy(config.github) : isolation(config);
  if (guard) guard.recovery = config.recovery;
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
    const timer = config.exclusive ? setTimeout(() => controller.abort(), 180000) : undefined;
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
      let handed, workspace;
      try {
        if (config.github) {
          handed = acceptCopilotGrant(await store.copilotHandoff(run, admit));
          if (!handed) throw Error('Copilot denied');
          grant = handed.version;
          if (config.clientFactory && !clients.has(run.author)) {
            const author = run.author;
            clients.set(author, options => config.clientFactory(author, options));
          }
          if (typeof clients.get(run.author) !== 'function') {
            return { error: check('Missing author credentials. Restore access for this author and retry.') };
          }
          workspace = createWorkspace();
        } else grant = await store.generation(run, admit);
      } catch (error) {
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
          check: single || config.github ? check : undefined,
          grant: handed?.grant,
          workspace,
          fileTool: workspace ? args => writeWorkspaceFile(workspace, args, check, controller.signal) : undefined,
          dispatched: single ? prompt => config.observeSDK?.('send', run.requestId, run.version, prompt) : undefined,
          returned: single ? reply => config.observeSDK?.('return', run.requestId, run.version, reply) : undefined,
          cancelled: single ? () => config.observeSDK?.('abort', run.requestId, run.version) : undefined,
          lease, confirm: async () => {
            try {
              const current = config.github ? (await store.copilotHandoff(run, admit)).version : await store.generation(run, admit);
              if (current !== grant) throw Error('Copilot denied');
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
        if (config.github) {
          const again = await store.copilotHandoff(run, admit);
          if (again.version !== grant) return denial();
          const bytes = workspace && await readWorkspaceBytes(workspace, liveFile);
          const matched = !!bytes && Buffer.compare(bytes, Buffer.from(liveBody, 'utf8')) === 0;
          toolObservation = {
            author: run.author,
            approved: result.tool?.approved ?? 0,
            denied: result.tool?.denied ?? 0,
            invocations: result.tool?.invocations ?? 0,
            permission: result.signIn ? 'sign-in' : result.tool?.approved ? 'approve-once' : 'none',
            matched,
            reason: controller.signal.aborted ? 'timed out' : result.signIn ? 'Copilot sign-in required' : matched ? undefined : 'byte mismatch'
          };
          if (config.exclusive && (result.signIn || controller.signal.aborted || !matched)) {
            return { blocked: true, error: check(toolObservation.reason ?? 'byte mismatch') };
          }
        }
        if (denied || (!single && !config.github && identity.copilot.get(run.author) !== grant)) return denial();
        return safe(result);
      } catch {
        return { error: 'Content withheld' };
      } finally {
        if (lease) await lease.release();
        if (workspace) await removeWorkspace(workspace);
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
      clearTimeout(timer);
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
    if (closing || store.suspended || config.exclusive) return;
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
  if (!config.exclusive) wake();
  let toolObservation;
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
    async checkout(actor, input) {
      if (!config.github || !config.exclusive) throw Error('Repository denied');
      const author = admit(actor);
      const allowed = ['login', 'repository', 'destination', 'api', 'spawn', 'fetch'];
      if (!input || Object.keys(input).some(key => !allowed.includes(key))) throw Error('Repository denied');
      const result = await store.checkoutAuthor(author, input.repository, {
        login: input.login,
        destination: input.destination,
        api: input.api,
        spawn: input.spawn,
        fetch: input.fetch
      }, checkoutVerifiedAuthor);
      const evidence = {
        ok: result?.ok === true,
        denial: result?.denial ?? null,
        stopped: result?.stopped ?? null,
        status: Number.isInteger(result?.status) ? result.status : null,
        calls: Number.isInteger(result?.calls) ? result.calls : 0,
        signIn: result?.signIn === true,
        git: Number.isInteger(result?.git) ? result.git : 0,
        askpass: result?.askpass === true,
        branch: typeof result?.branch === 'string' ? result.branch : null,
        sha: typeof result?.sha === 'string' ? result.sha : null
      };
      if (evidence.branch && check(evidence.branch) !== evidence.branch) evidence.branch = null;
      if (evidence.sha && check(evidence.sha) !== evidence.sha) evidence.sha = null;
      if (evidence.ok && (!evidence.branch || !evidence.sha || !evidence.askpass)) {
        return { ...evidence, ok: false, stopped: 'withheld', branch: null, sha: null };
      }
      return evidence;
    },
    async provePush(input) {
      if (!config.github || !config.exclusive || config.clientFactory) throw Error('Repository denied');
      const author = admit(input?.author);
      const allowed = ['author', 'login', 'repository', 'spawn', 'removeDirectory'];
      if (!input || typeof input !== 'object' || Object.keys(input).some(key => !allowed.includes(key))) throw Error('Repository denied');
      if (input.spawn !== undefined && typeof input.spawn !== 'function') throw Error('Repository denied');
      if (input.removeDirectory !== undefined && typeof input.removeDirectory !== 'function') throw Error('Repository denied');
      const evidence = result => {
        const checked = {
          ok: result?.ok === true,
          denial: result?.denial ?? null,
          stopped: result?.stopped ?? null,
          status: Number.isInteger(result?.status) ? result.status : null,
          calls: 0,
          signIn: result?.signIn === true,
          git: Number.isInteger(result?.git) ? result.git : 0,
          pushes: Number.isInteger(result?.pushes) ? result.pushes : 0,
          askpass: result?.askpass === true,
          branch: typeof result?.branch === 'string' ? result.branch : null,
          sha: typeof result?.sha === 'string' ? result.sha : null
        };
        if (checked.branch && check(checked.branch) !== checked.branch) checked.branch = null;
        if (checked.sha && check(checked.sha) !== checked.sha) checked.sha = null;
        if (!checked.ok || !checked.branch || !checked.sha || !checked.askpass || checked.pushes !== 1) {
          return { ...checked, ok: false, branch: null, sha: null, askpass: false, stopped: checked.denial ? null : (checked.stopped ?? 'withheld') };
        }
        return checked;
      };
      if (input.repository !== pushRepository) return evidence({ denial: 'Repository denied', git: 0, pushes: 0 });
      if (await store.occupied()) throw Error('Repository denied');
      const gate = await store.pushGate(author, input.repository, { login: input.login }, pushGate);
      if (!gate?.ok) return evidence(gate);
      const claim = await store.claimPush(author);
      if (!claim?.claimed) throw Error('Repository denied');
      let result;
      try {
        result = evidence(await store.pushAuthor(author, input.repository, {
          login: input.login,
          spawn: input.spawn,
          removeDirectory: input.removeDirectory
        }, pushVerifiedAuthor));
        return result;
      } catch (error) {
        if (error?.message === 'Repository denied') throw error;
        result = evidence({ stopped: 'unavailable' });
        return result;
      } finally {
        await store.finishPush(author, result?.ok ? 'accepted' : 'stopped').catch(() => {});
      }
    },
    async proveParented(input) {
      if (!config.github || !config.exclusive || config.clientFactory) throw Error('Repository denied');
      const author = admit(input?.author);
      const allowed = ['author', 'login', 'repository', 'spawn', 'removeDirectory'];
      if (!input || typeof input !== 'object' || Object.keys(input).some(key => !allowed.includes(key))) throw Error('Repository denied');
      if (input.spawn !== undefined && typeof input.spawn !== 'function') throw Error('Repository denied');
      if (input.removeDirectory !== undefined && typeof input.removeDirectory !== 'function') throw Error('Repository denied');
      const evidence = result => {
        const checked = {
          ok: result?.ok === true,
          denial: result?.denial ?? null,
          stopped: result?.stopped ?? null,
          status: Number.isInteger(result?.status) ? result.status : null,
          calls: 0,
          signIn: result?.signIn === true,
          git: Number.isInteger(result?.git) ? result.git : 0,
          fetches: Number.isInteger(result?.fetches) ? result.fetches : 0,
          pushes: Number.isInteger(result?.pushes) ? result.pushes : 0,
          askpass: result?.askpass === true,
          branch: result?.branch === parentedBranch ? parentedBranch : null,
          sha: typeof result?.sha === 'string' ? result.sha : null,
          parent: typeof result?.parent === 'string' ? result.parent : null
        };
        if (checked.sha && check(checked.sha) !== checked.sha) checked.sha = null;
        if (checked.parent && check(checked.parent) !== checked.parent) checked.parent = null;
        if (!/^[0-9a-f]{40}$/.test(checked.sha ?? '')) checked.sha = null;
        if (!/^[0-9a-f]{40}$/.test(checked.parent ?? '')) checked.parent = null;
        if (!checked.ok || !checked.branch || !checked.sha || !checked.parent || checked.sha === checked.parent ||
            !checked.askpass || checked.pushes !== 1 || checked.fetches !== 1 || checked.signIn) {
          return { ...checked, ok: false, branch: null, sha: null, parent: null, askpass: false, stopped: checked.denial ? null : (checked.stopped ?? 'withheld') };
        }
        return checked;
      };
      if (input.repository !== pushRepository) return evidence({ denial: 'Repository denied', git: 0, fetches: 0, pushes: 0 });
      if (await store.occupied()) throw Error('Repository denied');
      const gate = await store.pushGate(author, input.repository, { login: input.login }, pushGate);
      if (!gate?.ok) return evidence(gate);
      const claim = await store.claimParented(author);
      if (!claim?.claimed) throw Error('Repository denied');
      let result;
      try {
        result = evidence(await store.parentedAuthor(author, input.repository, {
          login: input.login,
          spawn: input.spawn,
          removeDirectory: input.removeDirectory
        }, parentedVerifiedAuthor));
        return result;
      } catch (error) {
        if (error?.message === 'Repository denied') throw error;
        result = evidence({ stopped: 'unavailable' });
        return result;
      } finally {
        await store.finishParented(author, result?.ok ? 'accepted' : 'stopped').catch(() => {});
      }
    },
    async proveOpenPull(input) {
      if (!config.github || !config.exclusive || config.clientFactory) throw Error('Repository denied');
      const author = admit(input?.author);
      const allowed = ['author', 'login', 'repository', 'listOnly'];
      if (!input || typeof input !== 'object' || Object.keys(input).some(key => !allowed.includes(key))) throw Error('Repository denied');
      if (input.listOnly !== undefined && input.listOnly !== true && input.listOnly !== false) throw Error('Repository denied');
      const evidence = result => {
        const checked = {
          ok: result?.ok === true,
          denial: result?.denial ?? null,
          stopped: result?.stopped ?? null,
          status: Number.isInteger(result?.status) ? result.status : null,
          calls: Number.isInteger(result?.calls) ? result.calls : 0,
          signIn: result?.signIn === true,
          git: 0,
          number: Number.isInteger(result?.number) && result.number > 0 ? result.number : null,
          blocker: result?.blocker === true,
          observed: typeof result?.observed === 'string' ? result.observed : null,
          repository: result?.repository === openPullRepository ? openPullRepository : null,
          branch: result?.branch === openPullBranch ? openPullBranch : null,
          head: result?.head === openPullHead ? openPullHead : null,
          base: typeof result?.base === 'string' ? result.base : null
        };
        for (const key of ['denial', 'stopped', 'observed', 'base']) {
          if (checked[key] && check(checked[key]) !== checked[key]) checked[key] = null;
        }
        const recorded = checked.observed === 'created' || checked.observed === 'existing' || checked.observed === 'reconciled';
        if (!checked.ok || checked.signIn || checked.blocker || !recorded || !checked.number ||
            checked.repository !== openPullRepository || checked.branch !== openPullBranch || checked.head !== openPullHead ||
            (checked.observed === 'created' && !checked.base)) {
          return { ...checked, ok: false };
        }
        return checked;
      };
      if (author !== '51274745' || input.login !== 'dunalduck0' || input.repository !== openPullRepository) {
        return evidence({ denial: 'Repository denied' });
      }
      if (await store.occupied()) throw Error('Repository denied');
      try {
        return evidence(await store.dispatchOpenPull(author, input.repository, {
          login: input.login, listOnly: input.listOnly === true
        }, openVerifiedPull));
      } catch (error) {
        if (error?.message === 'Repository denied') throw error;
        return evidence({ stopped: 'unavailable' });
      }
    },
    async proveParentedPull(input) {
      if (!config.github || !config.exclusive || config.clientFactory) throw Error('Repository denied');
      const author = admit(input?.author);
      const allowed = ['author', 'login', 'repository', 'listOnly'];
      if (!input || typeof input !== 'object' || Object.keys(input).some(key => !allowed.includes(key))) throw Error('Repository denied');
      if (input.listOnly !== undefined && input.listOnly !== true && input.listOnly !== false) throw Error('Repository denied');
      const evidence = result => {
        const checked = {
          ok: result?.ok === true,
          denial: result?.denial ?? null,
          stopped: result?.stopped ?? null,
          status: Number.isInteger(result?.status) ? result.status : null,
          calls: Number.isInteger(result?.calls) ? result.calls : 0,
          signIn: result?.signIn === true,
          git: 0,
          number: Number.isInteger(result?.number) && result.number > 0 ? result.number : null,
          blocker: result?.blocker === true,
          observed: typeof result?.observed === 'string' ? result.observed : null,
          repository: result?.repository === parentedPullRepository ? parentedPullRepository : null,
          branch: result?.branch === parentedPullBranch ? parentedPullBranch : null,
          head: result?.head === parentedPullHead ? parentedPullHead : null,
          base: typeof result?.base === 'string' ? result.base : null
        };
        for (const key of ['denial', 'stopped', 'observed', 'base']) {
          if (checked[key] && check(checked[key]) !== checked[key]) checked[key] = null;
        }
        const recorded = checked.observed === 'created' || checked.observed === 'existing' || checked.observed === 'reconciled';
        if (!checked.ok || checked.signIn || checked.blocker || !recorded || !checked.number ||
            checked.repository !== parentedPullRepository || checked.branch !== parentedPullBranch || checked.head !== parentedPullHead ||
            (checked.observed === 'created' && !checked.base)) {
          return { ...checked, ok: false };
        }
        return checked;
      };
      if (author !== '51274745' || input.login !== 'dunalduck0' || input.repository !== parentedPullRepository) {
        return evidence({ denial: 'Repository denied' });
      }
      if (await store.occupied()) throw Error('Repository denied');
      try {
        return evidence(await store.dispatchParentedPull(author, input.repository, {
          login: input.login, listOnly: input.listOnly === true
        }, parentedPullVerified));
      } catch (error) {
        if (error?.message === 'Repository denied') throw error;
        return evidence({ stopped: 'unavailable' });
      }
    },
    async proveFailedCheck(input) {
      if (!config.github || !config.exclusive || config.clientFactory) throw Error('Repository denied');
      const author = admit(input?.author);
      const allowed = ['author', 'login', 'repository'];
      if (!input || typeof input !== 'object' || Object.keys(input).some(key => !allowed.includes(key))) throw Error('Repository denied');
      const running = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);
      const evidence = result => {
        const checked = {
          ok: false,
          denial: result?.denial ?? null,
          stopped: result?.stopped ?? null,
          status: Number.isInteger(result?.status) ? result.status : null,
          calls: Number.isInteger(result?.calls) ? result.calls : 0,
          signIn: result?.signIn === true,
          git: 0,
          waiting: result?.waiting === true,
          established: result?.established === true,
          actionable: false,
          review: false,
          updateBranch: false,
          merge: false,
          author: result?.author === '51274745' ? '51274745' : null,
          repository: result?.repository === parentedPullRepository ? parentedPullRepository : null,
          number: result?.number === failedCheckNumber ? failedCheckNumber : null,
          branch: result?.branch === parentedPullBranch ? parentedPullBranch : null,
          head: result?.head === parentedPullHead ? parentedPullHead : null,
          check: result?.check === failedCheckName ? failedCheckName : null,
          completion: result?.completion === 'completed' || running.has(result?.completion) ? result.completion : null,
          conclusion: result?.conclusion === 'failure' ? 'failure' : null,
          disposition: result?.disposition === 'stopped' || result?.disposition === 'waiting' || result?.disposition === 'withheld'
            ? result.disposition : null,
          evidence: null
        };
        for (const key of ['denial', 'stopped', 'completion', 'conclusion', 'disposition', 'check']) {
          if (checked[key] && check(checked[key]) !== checked[key]) checked[key] = null;
        }
        const recorded = checked.established && !checked.waiting && !checked.signIn && checked.stopped === 'failed-check' &&
          checked.disposition === 'stopped' && checked.author === '51274745' && checked.repository === parentedPullRepository &&
          checked.number === failedCheckNumber && checked.branch === parentedPullBranch && checked.head === parentedPullHead &&
          checked.check === failedCheckName && checked.completion === 'completed' && checked.conclusion === 'failure' &&
          checked.calls === 1 && checked.git === 0;
        if (recorded) {
          checked.evidence = {
            author: checked.author, repository: checked.repository, number: checked.number, branch: checked.branch,
            head: checked.head, check: checked.check, completion: checked.completion, conclusion: checked.conclusion,
            disposition: 'stopped'
          };
          return checked;
        }
        const waiting = checked.waiting && !checked.established && !checked.signIn && checked.disposition === 'waiting' &&
          checked.check === failedCheckName && running.has(checked.completion) && checked.conclusion === null &&
          checked.author === '51274745' && checked.repository === parentedPullRepository && checked.number === failedCheckNumber &&
          checked.branch === parentedPullBranch && checked.head === parentedPullHead && checked.calls === 1;
        if (waiting) return { ...checked, stopped: null, established: false, evidence: null };
        return {
          ...checked, ok: false, established: false, waiting: false, evidence: null,
          author: checked.denial ? null : checked.author,
          number: null, check: null, completion: null, conclusion: null,
          branch: checked.denial ? null : checked.branch,
          head: checked.denial ? null : checked.head,
          repository: checked.denial ? null : checked.repository
        };
      };
      if (author !== '51274745' || input.login !== 'dunalduck0' || input.repository !== parentedPullRepository) {
        return evidence({ denial: 'Repository denied', calls: 0, git: 0 });
      }
      if (await store.occupied()) throw Error('Repository denied');
      try {
        return evidence(await store.dispatchFailedCheck(author, input.repository, {
          login: input.login
        }, failedCheckVerified));
      } catch (error) {
        if (error?.message === 'Repository denied') throw error;
        return evidence({ stopped: 'unavailable' });
      }
    },
    async proveRead(input) {
      if (!config.github || !config.exclusive || config.clientFactory) throw Error('Repository denied');
      const author = admit(input?.author);
      const allowed = ['author', 'login', 'repository', 'api', 'fetch'];
      if (!input || typeof input !== 'object' || Object.keys(input).some(key => !allowed.includes(key))) throw Error('Repository denied');
      if (await store.occupied()) throw Error('Repository denied');
      const gate = await store.readGate(author, input.repository, { login: input.login }, readGate);
      const evidence = result => {
        const checked = {
          ok: result?.ok === true && result?.readme === true,
          denial: result?.denial ?? null,
          stopped: result?.stopped ?? null,
          status: Number.isInteger(result?.status) ? result.status : null,
          calls: Number.isInteger(result?.calls) ? result.calls : 0,
          signIn: result?.signIn === true,
          branch: typeof result?.branch === 'string' ? result.branch : null,
          sha: typeof result?.sha === 'string' ? result.sha : null,
          readme: result?.readme === true
        };
        if (checked.branch && check(checked.branch) !== checked.branch) checked.branch = null;
        if (checked.sha && check(checked.sha) !== checked.sha) checked.sha = null;
        if (!checked.ok || !checked.branch || !checked.sha || !checked.readme) {
          return { ...checked, ok: false, branch: null, sha: null, readme: false, stopped: checked.denial ? null : (checked.stopped ?? 'withheld') };
        }
        return checked;
      };
      if (!gate?.ok) return evidence(gate);
      const claim = await store.claimRead(author);
      if (!claim?.claimed) throw Error('Repository denied');
      let result;
      try {
        result = evidence(await store.readAuthor(author, input.repository, {
          login: input.login, api: input.api, fetch: input.fetch
        }, readVerifiedAuthor));
        return result;
      } catch (error) {
        if (error?.message === 'Repository denied') throw error;
        result = evidence({ stopped: 'unavailable' });
        return result;
      } finally {
        await store.finishRead(author, result?.ok ? 'accepted' : 'stopped').catch(() => {});
      }
    },
    async proveCheckout(input) {
      if (!config.github || !config.exclusive || config.clientFactory) throw Error('Repository denied');
      const author = admit(input?.author);
      if (await store.occupied()) throw Error('Repository denied');
      const claim = await store.claimCheckout(author);
      if (!claim?.claimed) throw Error('Repository denied');
      let result;
      try {
        result = await this.checkout(author, {
          login: input?.login,
          repository: input?.repository,
          destination: input?.destination,
          api: input?.api,
          spawn: input?.spawn,
          fetch: input?.fetch
        });
        return result;
      } catch (error) {
        if (error?.message === 'Repository denied') throw error;
        return { ok: false, denial: null, stopped: 'spawn', status: null, calls: 0, signIn: false, git: 0, askpass: false, branch: null, sha: null };
      } finally {
        await store.finishCheckout(author, result?.ok && result.askpass ? 'accepted' : 'stopped').catch(() => {});
      }
    },
    async prepareStored(input) {
      if (!config.github || !config.exclusive) throw Error('Repository denied');
      const author = admit(input?.author);
      const record = recordedImport();
      if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['author', 'login'].includes(key))) throw Error('Repository denied');
      if (author !== record.author || input.login !== record.login) throw Error('Repository denied');
      if (await store.occupied()) throw Error('Repository denied');
      const saved = await store.prepareStoredEvidence(record);
      const row = saved?.row ?? {};
      const visible = key => typeof row[key] === 'string' && check(row[key]) === row[key] ? row[key] : null;
      return { inserted: saved?.inserted === true, branch: visible('branch'), sha: visible('sha'), readme: visible('readme') };
    },
    async readStored(input) {
      if (!config.github || !config.exclusive) throw Error('Repository denied');
      const author = admit(input?.author);
      if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['author', 'login'].includes(key))) throw Error('Repository denied');
      if (input.login !== recordedImport().login) throw Error('Repository denied');
      const presented = presentStored(await store.readStoredEvidence(author));
      if (!presented.ok) return { ok: false, stopped: presented.stopped, branch: null, sha: null, readme: null };
      const fields = { ok: true, branch: presented.branch, sha: presented.sha, readme: presented.readme };
      if (check(fields.branch) !== fields.branch || check(fields.sha) !== fields.sha || check(fields.readme) !== fields.readme) {
        return { ok: false, stopped: 'withheld', branch: null, sha: null, readme: null };
      }
      return fields;
    },
    async proveStored(input) {
      if (!config.github || !config.exclusive || typeof config.clientFactory !== 'function') throw Error('Copilot denied');
      const author = admit(input?.author);
      const record = recordedImport();
      if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['author', 'login'].includes(key))) throw Error('Copilot denied');
      if (author !== record.author || input.login !== record.login) throw Error('Copilot denied');
      if (await store.occupied()) throw Error('Copilot denied');
      const gate = await store.readGate(author, scratchRepositories[record.login], { login: input.login }, readGate);
      if (!gate?.ok) throw Error('Copilot denied');
      const ready = await store.copilotReady(author);
      const handed = acceptCopilotGrant(ready);
      if (!handed || ready.login !== input.login) throw Error('Copilot denied');
      const requestId = `stored-${randomUUID()}`;
      if (!(await store.claimStoredPrompt(author, requestId)).claimed) throw Error('Copilot denied');
      let sent = false;
      let claimed;
      let clientsBuilt = 0;
      const observation = {
        author, approved: 0, denied: 0, invocations: 0, permission: 'none', matched: false,
        reason: 'stopped', branch: null, sha: null, readme: null, calls: 0, signIn: false, clients: 0, exact: false
      };
      try {
        const accepted = await store.accept({
          requestId, text: storedPrompt, author, fingerprint: fingerprint(storedPrompt)
        }, () => { throw Error('Repository denied'); }, author);
        claimed = await store.claimToolRun(author, accepted.requestId);
        if (!claimed) throw Error('Copilot denied');
        if (!clients.has(author)) {
          clients.set(author, options => {
            clientsBuilt += 1;
            return config.clientFactory(author, options);
          });
        }
        let exact = false;
        const result = await generate([], storedPrompt, clients, admit(author), {
          check,
          grant: handed.grant,
          storedTool: async () => {
            const presented = presentStored(await store.readStoredEvidence(author));
            if (!presented.ok) return { error: 'stopped' };
            return { branch: presented.branch, sha: presented.sha, readme: presented.readme };
          },
          confirm: async () => {
            const current = await store.copilotHandoff(claimed, admit);
            if (current.version !== handed.version) throw Error('Copilot denied');
          },
          dispatched: prompt => {
            try {
              const parsed = JSON.parse(prompt);
              exact = parsed.text === storedPrompt && Array.isArray(parsed.history) && parsed.history.length === 0 && !parsed.answers;
            } catch { exact = false; }
          }
        });
        sent = true;
        observation.clients = clientsBuilt;
        observation.exact = exact;
        observation.approved = result.tool?.approved ?? 0;
        observation.denied = result.tool?.denied ?? 0;
        observation.invocations = result.tool?.invocations ?? 0;
        observation.signIn = result.signIn === true;
        observation.permission = result.signIn ? 'sign-in' : result.tool?.approved ? 'approve-once' : 'none';
        const handler = result.stored;
        const keys = handler && typeof handler === 'object' ? Object.keys(handler).sort() : [];
        const fields = keys.join(',') === 'branch,readme,sha' && presentStored({
          author: record.author, login: record.login, repository: record.repository, ...handler
        });
        const safeHandler = fields?.ok === true && check(fields.branch) === fields.branch &&
          check(fields.sha) === fields.sha && check(fields.readme) === fields.readme;
        if (safeHandler) {
          observation.branch = fields.branch;
          observation.sha = fields.sha;
          observation.readme = fields.readme;
        }
        const reply = typeof result.reply === 'string' ? result.reply : '';
        let correlated = false;
        if (safeHandler && reply && !result.error && !result.signIn) {
          const shas = reply.match(/[0-9a-f]{40}/g) ?? [];
          correlated = reply.includes(fields.branch) && reply.includes(fields.sha) && reply.includes(fields.readme) &&
            shas.every(item => item === fields.sha);
          try {
            const parsed = JSON.parse(reply);
            if (parsed && typeof parsed === 'object') {
              correlated = Object.keys(parsed).sort().join(',') === 'branch,readme,sha' &&
                parsed.branch === fields.branch && parsed.sha === fields.sha && parsed.readme === fields.readme;
            }
          } catch { /* a checked prose reply may carry the handler values */ }
        }
        observation.matched = observation.invocations === 1 && observation.clients === 1 && exact &&
          correlated && storedMatch(fields) && !result.signIn && !result.error;
        observation.reason = observation.signIn ? 'sign-in' : observation.matched ? undefined : 'mismatch';
        if (claimed) await store.finish(claimed, observation.matched ? { reply } : { error: 'stopped' }).catch(() => {});
        return observation;
      } catch (error) {
        if (!sent) throw error;
        observation.clients = clientsBuilt;
        observation.reason = 'stopped';
        return observation;
      } finally {
        await store.releaseDispatch(author, requestId).catch(() => {});
        await store.finishStoredPrompt(author, requestId, sent && observation.matched ? 'accepted' : 'stopped').catch(() => {});
      }
    },
    async provePermission(input) {
      if (!config.github || !config.exclusive || typeof config.clientFactory !== 'function') throw Error('Copilot denied');
      const author = admit(input?.author);
      if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['author', 'login'].includes(key))) throw Error('Copilot denied');
      if (author !== '51274745' || input.login !== 'dunalduck0') throw Error('Copilot denied');
      if (await store.occupied()) throw Error('Copilot denied');
      const ready = await store.copilotReady(author);
      const handed = acceptCopilotGrant(ready);
      if (!handed || ready.login !== input.login) throw Error('Copilot denied');
      const requestId = `permission-${randomUUID()}`;
      if (!(await store.claimPermission(author, requestId)).claimed) throw Error('Copilot denied');
      let sent = false;
      let workspace;
      let clientsBuilt = 0;
      const observation = {
        author, asked: false, approved: 0, denied: 0, invocations: 0, permission: 'none', matched: false,
        reason: 'stopped', calls: 0, git: 0, clients: 0, signIn: false, sends: 0
      };
      try {
        const accepted = await store.accept({
          requestId, text: permissionPrompt, author, fingerprint: fingerprint(permissionPrompt)
        }, () => { throw Error('Repository denied'); }, author);
        const claimed = await store.claimToolRun(author, accepted.requestId);
        if (!claimed) throw Error('Copilot denied');
        if (!clients.has(author)) {
          clients.set(author, options => {
            clientsBuilt += 1;
            if (options?.useLoggedInUser !== false || typeof options.gitHubToken !== 'string' || !options.gitHubToken) {
              throw Error('Copilot denied');
            }
            return config.clientFactory(author, options);
          });
        }
        workspace = createPermissionWorkspace();
        let sends = 0;
        const result = await generate([], permissionPrompt, clients, admit(author), {
          check,
          grant: handed.grant,
          workspace,
          invocation: permissionInvocation,
          fileTool: args => writeWorkspaceFile(workspace, args, check),
          confirm: async () => {
            const current = await store.copilotHandoff(claimed, admit);
            if (current.version !== handed.version) throw Error('Copilot denied');
          },
          dispatched: () => { sends += 1; }
        });
        sent = sends > 0;
        observation.sends = sends;
        observation.clients = clientsBuilt;
        observation.approved = result.tool?.approved ?? 0;
        observation.denied = result.tool?.denied ?? 0;
        observation.invocations = result.tool?.invocations ?? 0;
        observation.asked = result.callback?.decision === 'ask';
        observation.signIn = result.signIn === true;
        observation.permission = result.signIn ? 'sign-in' : result.tool?.approved === 1 ? 'approve-once' : 'none';
        const bytes = await readWorkspaceBytes(workspace, permissionFile);
        const bytesMatch = !!bytes && Buffer.compare(bytes, Buffer.from(permissionBody)) === 0;
        const responded = result.responded === true && !result.signIn;
        observation.matched = bytesMatch && observation.asked && observation.approved === 1 && observation.invocations === 1 &&
          observation.clients === 1 && sends === 1 && responded && observation.git === 0 && observation.calls === 0;
        observation.reason = result.signIn ? 'sign-in'
          : result.responded !== true ? 'lost'
          : !observation.asked ? 'absent-callback'
          : !bytesMatch ? 'mismatch'
          : observation.matched ? undefined : 'stopped';
        if (claimed) await store.finish(claimed, observation.matched ? { reply: 'done' } : { error: 'stopped' }).catch(() => {});
        return observation;
      } catch (error) {
        if (!sent) throw error;
        observation.clients = clientsBuilt;
        observation.reason = 'stopped';
        observation.matched = false;
        return observation;
      } finally {
        if (workspace) removePermissionWorkspace(workspace);
        await store.releaseDispatch(author, requestId).catch(() => {});
        await store.finishPermission(author, requestId, sent && observation.matched ? 'accepted' : 'stopped').catch(() => {});
      }
    },
    async proveShared(input) {
      if (!config.github || !config.exclusive || typeof config.clientFactory !== 'function') throw Error('Copilot denied');
      const author = admit(input?.author);
      if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['author', 'login'].includes(key))) throw Error('Copilot denied');
      if (author !== '51274745' || input.login !== 'dunalduck0') throw Error('Copilot denied');
      if (await store.occupied()) throw Error('Copilot denied');
      const ready = await store.copilotReady(author);
      const handed = acceptCopilotGrant(ready);
      if (!handed || ready.login !== input.login) throw Error('Copilot denied');
      const requestId = `shared-${randomUUID()}`;
      if (!(await store.claimShared(author, requestId)).claimed) throw Error('Copilot denied');
      let sent = false;
      let clientsBuilt = 0;
      const observation = {
        author, asked: false, approved: 0, denied: 0, invocations: 0, permission: 'none', matched: false,
        query: false, reason: 'stopped', calls: 0, git: 0, clients: 0, signIn: false, sends: 0
      };
      try {
        const accepted = await store.accept({
          requestId, text: sharedPrompt, author, fingerprint: fingerprint(sharedPrompt)
        }, () => { throw Error('Repository denied'); }, author);
        const claimed = await store.claimToolRun(author, accepted.requestId);
        if (!claimed) throw Error('Copilot denied');
        if (!clients.has(author)) {
          clients.set(author, options => {
            clientsBuilt += 1;
            if (options?.useLoggedInUser !== false || typeof options.gitHubToken !== 'string' || !options.gitHubToken) {
              throw Error('Copilot denied');
            }
            return config.clientFactory(author, options);
          });
        }
        let sends = 0;
        let stateHeld = false;
        const result = await generate([], sharedPrompt, clients, admit(author), {
          check,
          grant: handed.grant,
          invocation: sharedInvocation,
          entryTool: async () => {
            const stored = await store.commitSharedEntry(claimed, admit, randomUUID());
            await store.confirm(claimed, admit);
            stateHeld = true;
            return stored;
          },
          confirm: async () => {
            const current = await store.copilotHandoff(claimed, admit);
            if (current.version !== handed.version) throw Error('Copilot denied');
          },
          dispatched: () => { sends += 1; }
        });
        sent = sends > 0;
        const fresh = await store.queryAuthorEntries(author, admit);
        const record = sharedRecord(check, result.stored, author, accepted.requestId);
        const listed = Array.isArray(fresh) ? fresh : [];
        const hit = record && listed.find(row => row.id === record.id && row.text === record.text &&
          row.author === author && row.runId === accepted.requestId);
        const queryOk = !!hit && listed.every(row => row.author === author) && stateHeld &&
          result.stored?.text === record.text && result.stored?.author === author && result.stored?.runId === accepted.requestId;
        observation.sends = sends;
        observation.clients = clientsBuilt;
        observation.approved = result.tool?.approved ?? 0;
        observation.denied = result.tool?.denied ?? 0;
        observation.invocations = result.tool?.invocations ?? 0;
        observation.asked = result.callback?.decision === 'ask';
        observation.signIn = result.signIn === true;
        observation.permission = result.signIn ? 'sign-in' : result.tool?.approved === 1 ? 'approve-once' : 'none';
        observation.query = queryOk;
        const responded = result.responded === true && !result.signIn;
        observation.matched = queryOk && observation.asked && observation.approved === 1 && observation.invocations === 1 &&
          observation.clients === 1 && sends === 1 && responded && observation.git === 0 && observation.calls === 0 &&
          !result.error;
        observation.reason = result.signIn ? 'sign-in'
          : result.responded !== true ? 'lost'
          : !observation.asked ? 'absent-callback'
          : observation.invocations !== 1 ? 'omitted'
          : !queryOk ? 'mismatch'
          : observation.matched ? undefined : 'stopped';
        if (claimed) await store.finish(claimed, observation.matched ? { reply: 'done' } : { error: 'stopped' }).catch(() => {});
        return observation;
      } catch (error) {
        if (!sent) throw error;
        observation.clients = clientsBuilt;
        observation.reason = 'stopped';
        observation.matched = false;
        return observation;
      } finally {
        await store.releaseDispatch(author, requestId).catch(() => {});
        await store.finishShared(author, requestId, sent && observation.matched ? 'accepted' : 'stopped').catch(() => {});
      }
    },
    async recallMemory(actor, input) {
      let author;
      try {
        author = admit(typeof actor === 'string' ? actor : actor?.author);
        await store.check(author);
      } catch { return { entry: null, entries: [] }; }
      try {
        const id = typeof input === 'string' ? input : input?.id;
        const row = await store.readAuthorEntry(id, author, admit);
        const listed = await store.queryAuthorEntries(author, admit);
        const entries = [];
        for (const item of Array.isArray(listed) ? listed : []) {
          const safe = recalledEntry(check, item, author);
          if (safe) entries.push(safe);
        }
        return { entry: recalledEntry(check, row, author), entries };
      } catch { return { entry: null, entries: [] }; }
    },
    async searchMemory(actor, input) {
      let author;
      try {
        author = admit(typeof actor === 'string' ? actor : actor?.author);
        await store.check(author);
      } catch { return null; }
      try {
        const term = typeof input === 'string' ? input : input?.term;
        if (typeof term !== 'string' || term.includes('\0')) return null;
        const listed = await store.matchAuthorEntries(author, admit, term);
        const matches = [];
        for (const item of Array.isArray(listed) ? listed : []) {
          const safe = recalledEntry(check, item, author);
          if (safe) matches.push(safe);
        }
        return term === '' ? matches : matches.length ? matches : null;
      } catch { return null; }
    },
    async proveTool({ author, login, prompt }) {
      if (!config.github || !config.exclusive || typeof config.clientFactory !== 'function') throw Error('Copilot denied');
      admit(author);
      if (typeof login !== 'string' || !login || typeof prompt !== 'string' || check(prompt) !== prompt) throw Error('Copilot denied');
      if (await store.occupied()) throw Error('Copilot denied');
      const ready = await store.copilotReady(author);
      const handed = acceptCopilotGrant(ready);
      if (!handed || ready.login !== login) throw Error('Copilot denied');
      const requestId = `tool-${randomUUID()}`;
      if (!(await store.claimToolPrompt(author, requestId)).claimed) throw Error('Copilot denied');
      let sent = false;
      try {
        const accepted = await store.accept({ requestId, text: prompt, author, fingerprint: fingerprint(prompt) }, () => {
          throw Error('Repository denied');
        }, author);
        const claimed = await store.claimToolRun(author, accepted.requestId);
        if (!claimed) throw Error('Copilot denied');
        sent = true;
        await execute(claimed, []);
        return toolObservation ?? { author, approved: 0, denied: 0, invocations: 0, permission: 'none', matched: false, reason: 'stopped' };
      } catch (error) {
        if (!sent) throw error;
        return toolObservation ?? {
          author, approved: 0, denied: 0, invocations: 0, permission: 'none', matched: false, reason: 'stopped'
        };
      } finally {
        await store.finishToolPrompt(author, requestId, sent && toolObservation?.matched ? 'accepted' : 'stopped').catch(() => {});
      }
    },
    async close() {
      cancelAll();
      await Promise.allSettled(checks);
      await store.close();
    }
  };
}
