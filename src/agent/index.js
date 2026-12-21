import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { sdkFileID, ServiceError } from '../store/common.js';

const failure = 'Agent execution failed. Please retry with a new task.';
const timeout = (promise, ms = 15000) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); })]).finally(() => clearTimeout(timer));
};
const reason = (error) => {
  const message = String(error?.message || '').toLowerCase();
  if (/credential|auth|token|login|unauthor/i.test(message)) return 'Copilot SDK unavailable: usable credentials were not found. Sign in again to GitHub in Sessions and check that your account has Copilot access.';
  if (/cannot find|not found|module|package/i.test(message)) return 'Copilot SDK unavailable: package or runtime was not found.';
  if (/timeout/i.test(message)) return 'Copilot SDK unavailable: runtime startup timed out.';
  return 'Copilot SDK unavailable: runtime startup failed.';
};
const authorDirectory = (base, id) => join(resolve(base), `author-${createHash('sha256').update(id).digest('hex')}`);

export function createAdapter({ mode = 'auto', sdk, baseDirectory = resolve(process.env.DATA_DIR || 'c5-data', 'sdk'), fixture, fixtureDelay = 900, fixtureFail = '', shared = false, identity } = {}) {
  if (!['auto', 'sdk', 'fixture'].includes(mode)) throw new Error('AGENT_MODE must be auto, sdk or fixture.');
  if (shared && mode === 'auto') throw new Error('Shared identity rejects auto; select sdk.');
  if (mode === 'fixture' && typeof fixture !== 'function') throw new Error('Fixture execution requires an explicit test injection.');
  let selected = mode === 'fixture' ? { mode: 'fixture', reason: 'Fixture explicitly selected for tests; not a real SDK result.' } : { mode: 'sdk', reason: 'Real Copilot SDK selected; response-only execution.' };
  let client;
  let opening;
  let closed = false;
  const clients = new Map();
  const retirements = new Map();
  const adapter = { select: () => ({ ...selected }), ready, start, async close() {
    closed = true;
    if (client?.stop) await client.stop().catch(() => {});
    for (const entry of clients.values()) await entry.client?.stop?.().catch(() => {});
    clients.clear();
  } };
  if (identity) adapter.identity = identity;
  async function retire(id) {
    const entry = clients.get(id);
    if (!entry) return;
    clients.delete(id);
    if (entry.opening) await entry.opening.catch(() => {});
    try { await entry.client?.stop?.(); } catch {}
  }
  async function authorClient(author) {
    const id = author?.id;
    if (!id) throw new Error('usable credentials not found');
    let credential;
    try { credential = await adapter.identity?.credential?.(id); } catch { await retire(id); throw new Error('usable credentials not found'); }
    if (typeof credential === 'string') credential = { token: credential, version: credential };
    if (!credential?.token) { await retire(id); throw new Error('usable credentials not found'); }
    const version = credential.version ?? credential.token;
    let entry = clients.get(id);
    if (entry && entry.version !== version) { await retire(id); entry = undefined; }
    if (entry) { await entry.opening; return entry.client; }
    entry = { version }; clients.set(id, entry);
    entry.opening = (async () => {
      const directory = authorDirectory(baseDirectory, id);
      if (typeof sdk === 'function') entry.client = sdk({ gitHubToken: credential.token, useLoggedInUser: false, baseDirectory: directory }, id);
      else if (sdk?.forAuthor) entry.client = sdk.forAuthor(id, { gitHubToken: credential.token, useLoggedInUser: false, baseDirectory: directory });
      else if (sdk?.[id]) entry.client = sdk[id];
      else if (sdk) throw new Error('usable credentials not found');
      else {
        const { CopilotClient } = await import('@github/copilot-sdk');
        await mkdir(directory, { recursive: true });
        entry.client = new CopilotClient({ mode: 'empty', baseDirectory: directory, useLoggedInUser: false, gitHubToken: credential.token, logLevel: 'error' });
      }
      await timeout(entry.client.start());
      if (typeof entry.client.getAuthStatus === 'function') {
        const auth = await timeout(entry.client.getAuthStatus());
        if (!auth?.isAuthenticated) throw new Error('usable credentials not found');
      }
    })();
    try { await entry.opening; return entry.client; }
    catch (error) { if (clients.get(id) === entry) clients.delete(id); await entry.client?.stop?.().catch(() => {}); throw error; }
  }
  async function open() {
    if (closed) throw new Error('closed');
    if (opening) return opening;
    opening = (async () => {
      try {
        if (sdk) client = sdk;
        else {
          const { CopilotClient } = await import('@github/copilot-sdk');
          await mkdir(baseDirectory, { recursive: true });
          client = new CopilotClient({ mode: 'empty', baseDirectory, useLoggedInUser: false, logLevel: 'error' });
        }
        await timeout(client.start());
        if (typeof client.getAuthStatus === 'function') {
          const auth = await timeout(client.getAuthStatus());
          if (!auth?.isAuthenticated) throw new Error('usable credentials not found');
        }
        return true;
      } catch (error) {
        const safe = reason(error);
        selected = { mode: 'sdk', reason: safe };
        if (client?.stop) await client.stop().catch(() => {});
        return false;
      }
    })();
    return opening;
  }
  async function ready() {
    if (shared) return selected;
    if (mode === 'fixture') return selected;
    const usable = await open();
    if (!usable) return { ...selected, unavailable: true };
    return { ...selected };
  }
  function start(task, emit, author, tools, options) {
    let handle;
    let stopped = false;
    const send = event => { if (!stopped) return emit(event); };
    if (selected.mode === 'fixture') handle = fixture(task, send, fixtureDelay, fixtureFail, tools);
    else {
      let session;
      let cleanup;
      let retirementKey;
      let deltas = '';
      const flush = () => {
        if (!deltas.trim()) { deltas = ''; return; }
        const text = deltas; deltas = '';
        send({ type: 'progress', text });
      };
      const release = (abort = false) => {
        if (!session) return;
        if (!cleanup) {
          const current = session;
          cleanup = (async () => {
            if (abort && current.abort) await timeout(Promise.resolve().then(() => current.abort())).catch(() => {});
            if (current.disconnect) await timeout(Promise.resolve().then(() => current.disconnect())).catch(() => {});
          })();
          if (retirementKey) {
            const key = retirementKey;
            retirements.set(key, cleanup);
            cleanup.finally(() => { if (retirements.get(key) === cleanup) retirements.delete(key); }).catch(() => {});
          }
        }
        return cleanup;
      };
      (async () => {
        let execution;
        if (shared) {
          try { execution = await authorClient(author); }
          catch (error) { if (!stopped) send({ type: 'failure', text: reason(error) }); return; }
        } else {
          const usable = await open();
          if (stopped) return;
          if (!usable) { send({ type: 'failure', text: selected.reason }); return; }
          execution = client;
        }
        if (stopped) return;
        try {
          const requested = typeof options === 'string' ? options : await options?.sdkSessionId;
          if (stopped) return;
          if (requested !== undefined && !sdkFileID(requested)) throw new Error('invalid SDK session ID');
          if (options?.requireSession && requested === undefined) { send({ type: 'failure', text: 'Copilot SDK unavailable: original durable session was not found.' }); return; }
          const sdkTools = tools?.map(tool => {
            if (!/^(?:worktree_|pr_)/.test(tool.name)) return tool;
            return { ...tool, handler: async args => {
              try { return await tool.handler(args); }
              catch (error) { if (error instanceof ServiceError) return { error: error.message, status: error.status }; throw error; }
            } };
          });
          if (sdkTools && tools.generation !== undefined) sdkTools.generation = tools.generation;
          const config = {
            streaming: true, availableTools: tools ? tools.map(tool => `custom:${tool.name}`) : [], excludedTools: tools ? ['builtin:*', 'mcp:*'] : ['builtin:*', 'mcp:*', 'custom:*'], ...(sdkTools ? { tools: sdkTools } : {}), onPermissionRequest: request => {
              const name = request?.toolName;
              if (request?.kind === 'custom-tool' && tools?.some(tool => name === tool.name || name === `custom:${tool.name}`)) return { kind: 'approve-once' };
              return { kind: 'reject' };
            },
            systemMessage: { mode: 'append', content: tools ? `Use only the scoped tools: ${tools.map(tool => tool.name).join(', ')}.${author?.id ? ` Current actor: ${author.login || author.id} (ID: ${author.id}).` : ''} Use worktree tools for this run's repository and PR tools only for this run's linked PRs. After committing worktree edits, run worktree_test on the exact commit before worktree_push; if a tool returns an error, report its actual reason and fix it before retrying. Do not search unrelated sessions unless requested, or report another session's PR as this run's result. Do not perform external actions outside these tools.` : 'Respond only to the text prompt. Do not use tools, access repositories, or perform external actions.' }
          };
          if (requested) {
            retirementKey = requested;
            if (retirements.has(requested)) await retirements.get(requested);
            if (stopped) return;
            session = await execution.resumeSession(requested, config);
          } else session = await execution.createSession({ ...config, name: 'Archon-Lite run' });
          if (stopped) { await release(true); return; }
          if (requested && session?.sessionId !== requested) throw new Error('SDK session ID mismatch');
          if (session.sessionId) {
            retirementKey = session.sessionId;
            await send({ type: 'sdk-session', id: session.sessionId });
          }
          if (stopped) { await release(true); return; }
          session.on?.(event => {
            if (event.type === 'assistant.message_delta' && typeof event.data?.deltaContent === 'string') deltas += event.data.deltaContent;
            if (event.type === 'assistant.message') flush();
            if (event.type === 'session.error') send({ type: 'failure', text: failure });
          });
          send({ type: 'progress', text: 'Copilot SDK is processing the task.' });
          if (stopped) { await release(true); return; }
          const result = await session.sendAndWait({ prompt: task }, Infinity);
          if (stopped) return;
          flush();
          if (!result || typeof result.data?.content !== 'string' || !result.data.content.trim()) send({ type: 'failure', text: failure });
          else send({ type: 'result', text: result.data.content });
        } catch { if (!stopped) send({ type: 'failure', text: failure }); }
        finally { await release(); }
      })().catch(() => { if (!stopped) send({ type: 'failure', text: failure }); });
      handle = { cancel() { if (session) release(true); } };
    }
    return { cancel() { stopped = true; handle?.cancel(); } };
  }
  return adapter;
}
