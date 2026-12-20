import { fixtureStart } from './fixture/index.js';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const failure = 'Agent execution failed. Please retry with a new task.';
const timeout = (promise, ms = 15000) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); })]).finally(() => clearTimeout(timer));
};
const reason = (error) => {
  const message = String(error?.message || '').toLowerCase();
  if (/credential|auth|token|login|unauthor/i.test(message)) return 'Copilot SDK unavailable: usable credentials were not found.';
  if (/cannot find|not found|module|package/i.test(message)) return 'Copilot SDK unavailable: package or runtime was not found.';
  if (/timeout/i.test(message)) return 'Copilot SDK unavailable: runtime startup timed out.';
  return 'Copilot SDK unavailable: runtime startup failed.';
};

export function createAdapter({ mode = 'auto', sdk, baseDirectory = resolve(process.env.DATA_DIR || 'c5-data', 'sdk'), fixtureDelay = 900, fixtureFail = '' } = {}) {
  if (!['auto', 'sdk', 'fixture'].includes(mode)) throw new Error('AGENT_MODE must be auto, sdk or fixture.');
  let selected = mode === 'fixture' ? { mode: 'fixture', reason: 'Fixture explicitly selected for tests; not a real SDK result.' } : { mode: 'sdk', reason: 'Real Copilot SDK selected; response-only execution.' };
  let client;
  let opening;
  let closed = false;
  async function open() {
    if (closed) throw new Error('closed');
    if (opening) return opening;
    opening = (async () => {
      try {
        if (sdk) client = sdk;
        else {
          const { CopilotClient } = await import('@github/copilot-sdk');
          await mkdir(baseDirectory, { recursive: true });
          const token = process.env.COPILOT_GITHUB_TOKEN || process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
          client = new CopilotClient({ mode: 'empty', baseDirectory, useLoggedInUser: false, ...(token ? { gitHubToken: token } : {}), logLevel: 'error' });
        }
        await timeout(client.start());
        if (typeof client.getAuthStatus === 'function') {
          const auth = await timeout(client.getAuthStatus());
          if (!auth?.isAuthenticated) throw new Error('usable credentials not found');
        }
        return true;
      } catch (error) {
        const safe = reason(error);
        if (mode === 'auto') selected = { mode: 'fixture', reason: safe };
        else selected = { mode: 'sdk', reason: safe };
        if (client?.stop) await client.stop().catch(() => {});
        return false;
      }
    })();
    return opening;
  }
  async function ready() {
    if (mode === 'fixture') return selected;
    const usable = await open();
    if (!usable && mode === 'sdk') return { ...selected, unavailable: true };
    return { ...selected };
  }
  function start(task, emit) {
    let handle;
    let stopped = false;
    const send = event => { if (!stopped) emit(event); };
    if (selected.mode === 'fixture') handle = fixtureStart(task, send, fixtureDelay, fixtureFail);
    else {
      let session;
      (async () => {
        const usable = await open();
        if (stopped) return;
        if (!usable) { send({ type: 'failure', text: selected.reason }); return; }
        try {
          session = await client.createSession({
            streaming: true, availableTools: [], excludedTools: ['builtin:*', 'mcp:*', 'custom:*'], onPermissionRequest: () => ({ kind: 'denied-no-approval-rule-and-could-not-request-from-user' }),
            systemMessage: { mode: 'append', content: 'Respond only to the text prompt. Do not use tools, access repositories, or perform external actions.' }
          });
          if (stopped) { await session.abort?.(); return; }
          session.on?.(event => {
            if (event.type === 'assistant.message_delta' && typeof event.data?.deltaContent === 'string' && event.data.deltaContent.trim()) send({ type: 'progress', text: event.data.deltaContent });
            if (event.type === 'session.error') send({ type: 'failure', text: failure });
          });
          send({ type: 'progress', text: 'Copilot SDK is processing the task.' });
          const result = await session.sendAndWait({ prompt: task }, 60000);
          if (stopped) return;
          if (!result || typeof result.data?.content !== 'string' || !result.data.content.trim()) send({ type: 'failure', text: failure });
          else send({ type: 'result', text: result.data.content });
        } catch { if (!stopped) send({ type: 'failure', text: failure }); }
        finally { if (session?.disconnect) await session.disconnect().catch(() => {}); }
      })().catch(() => { if (!stopped) send({ type: 'failure', text: failure }); });
      handle = { cancel() { session?.abort?.().catch(() => {}); } };
    }
    return { cancel() { stopped = true; handle?.cancel(); } };
  }
  return { select: () => ({ ...selected }), ready, start, async close() { closed = true; if (client?.stop) await client.stop().catch(() => {}); } };
}
