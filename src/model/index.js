import { CopilotClient, defineTool } from '@github/copilot-sdk';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const overflow = 'Context too large. Start a new task with shorter text.';
const unsafe = 'Cannot verify tools are disabled. Check the pinned SDK installation.';
const unavailable = 'Copilot unavailable. Check sign-in and connectivity, then submit again.';
const usable = value => typeof value === 'string' && value.trim() && value.isWellFormed() && !value.includes('\0');

export const liveClient = options => new CopilotClient(options);

export function standin(author, questions = false, respond) {
  return () => ({
    async createSession() {
      return {
        sessionId: respond ? randomUUID() : author,
        rpc: { tools: {
          async initializeAndValidate() {},
          async getCurrentMetadata() { return { tools: [] }; }
        } },
        on() {},
        async abort() {},
        async sendAndWait({ prompt, invoke, repositoryId }) {
          if (respond) return respond(JSON.parse(prompt), invoke, repositoryId, this.sessionId);
          const { history, text, answers } = JSON.parse(prompt);
          if (questions && !answers) return { question: 'Which detail should I use?' };
          const detail = answers ? ` · ${answers.map(item => item.answer).join(' · ')}` : '';
          return { data: { content: `Stand-in ${author} · ${history.length} prior replies: ${text}${detail}` } };
        }
      };
    },
    async deleteSession() {},
    async stop() {}
  });
}

// Clients are single-generation. A rotated grant also retires any overlapping
// generation before another client for that author can be assigned.
export function lifecycle() {
  const leases = new Set();
  return async (author, grant, controller, fence) => {
    for (const lease of leases) {
      if (lease.author !== author || lease.grant === grant) continue;
      lease.controller.abort();
      await lease.stop();
      await lease.fence();
      leases.delete(lease);
    }
    if (!grant) return;
    let client, stopped;
    const lease = { author, grant, controller, fence, stop: () => stopped ??= Promise.resolve().then(() => client?.stop()) };
    leases.add(lease);
    return {
      attach(value) { client = value; },
      async release() {
        await lease.stop();
        leases.delete(lease);
      }
    };
  };
}

const toolName = 'write_workspace_file';
const storedToolName = 'read_stored_repository';
const sharedToolName = 'write_shared_entry';
const permissionInvocation = 'v118';
const sharedInvocation = 'v119';
const permissionFile = 'c2-v118-permission.txt';
const permissionBody = 'archon-lite c2 v1.18 permission\n';
const sharedBody = 'archon-lite c2 v1.19 memory\n';

export { sharedInvocation, sharedToolName };

function signInRejected(error) {
  return error?.status === 401 || error?.statusCode === 401 || error?.cause?.status === 401;
}

export async function generate(history, text, clients, author, { signal, questions, answers = [], toolsFixture,
  invoke, bind, repositoryId, repair, lease, confirm, dispatched, returned, cancelled, check, grant, workspace,
  fileTool, storedTool, entryTool, invocation } = {}) {
  const createClient = clients.get(author);
  if (!createClient) return { error: 'Missing author credentials. Restore access for this author and retry.' };
  const withheld = { error: 'Content withheld' };
  const authorBound = typeof grant === 'string' && grant.length > 0;
  const storedMode = typeof storedTool === 'function';
  const permissionMode = invocation === permissionInvocation;
  const sharedMode = invocation === sharedInvocation;
  const counts = { approved: 0, denied: 0, invocations: 0 };
  let observed = null;
  let asked = false;
  let responded = false;
  let askedId = null;
  let approvedId = null;
  let closed = false;
  const permissionEvidence = () => (permissionMode || sharedMode) ? {
    responded,
    callback: { decision: asked ? 'ask' : 'deny', approved: counts.approved, denied: counts.denied }
  } : {};
  const storedEvidence = () => (storedMode || sharedMode) ? { stored: observed } : {};
  let prompt;
  try {
    if ((createClient === liveClient || authorBound) && !check) return withheld;
    if (invocation !== undefined && !permissionMode && !sharedMode) return { error: unavailable };
    if (sharedMode && (!authorBound || storedMode || permissionMode || workspace || typeof fileTool === 'function' || typeof entryTool !== 'function')) return { error: unavailable };
    if (permissionMode && (!authorBound || storedMode || sharedMode || !workspace || typeof fileTool !== 'function' || typeof entryTool === 'function')) return { error: unavailable };
    if (storedMode && (!authorBound || workspace || typeof fileTool === 'function' || sharedMode)) return { error: unavailable };
    if (authorBound && !storedMode && !sharedMode && (!workspace || typeof fileTool !== 'function')) return { error: unavailable };
    const fields = { history, text, answers: answers.length ? answers : undefined,
      repair: toolsFixture && createClient !== liveClient && repositoryId ? repair : undefined };
    prompt = JSON.stringify(fields, check && ((_, value) => typeof value === 'string' ? check(value) : value));
    // Editing a match spanning JSON delimiters could change the roles or structure.
    if (check && check(prompt, true) !== prompt) return withheld;
  } catch { return withheld; }
  let inputBytes = Buffer.byteLength(prompt);
  if (inputBytes > 16384) return { error: overflow };
  let client, session, directory, failure;
  let validating = false;
  const cancel = () => {
    Promise.resolve().then(() => {
      const stopping = session.abort();
      cancelled?.();
      return stopping;
    }).catch(() => { failure = unavailable; });
  };
  try {
    signal?.throwIfAborted();
    directory = mkdtempSync(join(tmpdir(), 'c2-model-'));
    const clientOptions = { mode: 'empty', logLevel: 'none', baseDirectory: directory, workingDirectory: directory };
    if (authorBound) {
      clientOptions.gitHubToken = grant;
      clientOptions.useLoggedInUser = false;
    }
    client = createClient(clientOptions);
    lease?.attach(client);
    const activeTool = sharedMode ? sharedToolName : storedMode ? storedToolName : toolName;
    const cleanArgs = args => args == null || (typeof args === 'object' && !Array.isArray(args) && Object.keys(args).length === 0);
    const sessionOptions = authorBound ? {
      workingDirectory: storedMode || sharedMode ? directory : workspace,
      enableConfigDiscovery: false,
      includedBuiltinAgents: [],
      tools: [defineTool(activeTool, sharedMode ? {
        description: 'Write one fixed shared memory entry for this run. Do not select an author, grant, or run control.',
        parameters: { type: 'object', additionalProperties: false, properties: {} },
        handler: async args => {
          counts.invocations += 1;
          const once = !closed && approvedId && counts.approved === 1 && counts.invocations === 1 && cleanArgs(args);
          approvedId = null;
          if (!once) return { error: 'denied' };
          let value;
          try { value = await entryTool(); }
          catch { return { error: 'denied' }; }
          if (!value || typeof value !== 'object' || Array.isArray(value) || value.error || value.text !== sharedBody) {
            return { error: 'denied' };
          }
          observed = value;
          return value;
        }
      } : storedMode ? {
        description: 'Return the stored repository result. Do not select an author, repository, grant, or file.',
        parameters: { type: 'object', additionalProperties: false, properties: {} },
        handler: async args => {
          counts.invocations += 1;
          if (args && typeof args === 'object' && Object.keys(args).length) return { error: 'denied' };
          if (counts.invocations !== 1) return { error: 'denied' };
          const value = await storedTool();
          observed = value;
          return value;
        }
      } : {
        description: 'Write one UTF-8 file inside this session workspace.',
        parameters: {
          type: 'object', additionalProperties: false, required: ['path', 'content'],
          properties: { path: { type: 'string' }, content: { type: 'string' } }
        },
        handler: async args => {
          counts.invocations += 1;
          if (!permissionMode) return fileTool(args);
          const once = !closed && approvedId && counts.approved === 1 && counts.invocations === 1 &&
            args && typeof args === 'object' && !Array.isArray(args) && Object.keys(args).length === 2 &&
            args.path === permissionFile && args.content === permissionBody;
          approvedId = null;
          if (!once) return { error: 'denied' };
          return fileTool(args);
        }
      })],
      availableTools: [activeTool],
      excludedTools: ['builtin:*', 'mcp:*'],
      onPermissionRequest: request => {
        if (sharedMode) {
          const id = request && typeof request === 'object' && !Array.isArray(request) && typeof request.toolCallId === 'string'
            ? request.toolCallId : '';
          const fresh = id && id === askedId && request.kind === 'custom-tool' && request.toolName === sharedToolName &&
            !approvedId && counts.approved === 0 && counts.invocations === 0;
          if (fresh) {
            counts.approved += 1;
            approvedId = id;
            askedId = null;
            return { kind: 'approve-once' };
          }
          counts.denied += 1;
          return { kind: 'denied-interactively-by-user' };
        }
        if (permissionMode) {
          const id = request && typeof request === 'object' && !Array.isArray(request) && typeof request.toolCallId === 'string'
            ? request.toolCallId : '';
          const fresh = id && id === askedId && request.kind === 'custom-tool' && request.toolName === toolName &&
            !approvedId && counts.approved === 0 && counts.invocations === 0;
          if (fresh) {
            counts.approved += 1;
            approvedId = id;
            askedId = null;
            return { kind: 'approve-once' };
          }
          counts.denied += 1;
          return { kind: 'denied-interactively-by-user' };
        }
        const fresh = request?.kind === 'custom-tool' && request.toolName === activeTool &&
          (!storedMode || counts.approved === 0);
        if (fresh) {
          counts.approved += 1;
          return { kind: 'approve-once' };
        }
        counts.denied += 1;
        return { kind: 'denied-interactively-by-user' };
      },
      hooks: { onPreToolUse: input => {
        if (sharedMode) {
          const id = typeof input?.toolCallId === 'string' && input.toolCallId && !input.toolCallId.includes('\0') ? input.toolCallId : '';
          if (input?.toolName === sharedToolName && id && !askedId && !approvedId && counts.approved === 0 && counts.invocations === 0) {
            askedId = id;
            asked = true;
            return { permissionDecision: 'ask' };
          }
          return { permissionDecision: 'deny' };
        }
        if (permissionMode) {
          const id = typeof input?.toolCallId === 'string' && input.toolCallId && !input.toolCallId.includes('\0') ? input.toolCallId : '';
          if (input?.toolName === toolName && id && !askedId && !approvedId && counts.approved === 0 && counts.invocations === 0) {
            askedId = id;
            asked = true;
            return { permissionDecision: 'ask' };
          }
          return { permissionDecision: 'deny' };
        }
        return { permissionDecision: input?.toolName === activeTool &&
          (!storedMode || counts.invocations === 0) ? 'allow' : 'deny' };
      } },
      infiniteSessions: { enabled: false },
      systemMessage: {
        mode: 'replace',
        content: sharedMode
          ? 'Answer in plain text. You may call only write_shared_entry. Do not use any other tool.'
          : storedMode
          ? 'Answer in plain text. You may call only read_stored_repository. Do not use any other tool.'
          : 'Answer in plain text. You may call only write_workspace_file. Do not use any other tool.'
      }
    } : {
      workingDirectory: directory,
      enableConfigDiscovery: false,
      includedBuiltinAgents: [],
      availableTools: [],
      excludedTools: ['builtin:*', 'mcp:*', 'custom:*'],
      onPermissionRequest: () => ({ kind: 'denied-interactively-by-user' }),
      hooks: { onPreToolUse: () => ({ permissionDecision: 'deny' }) },
      infiniteSessions: { enabled: false },
      systemMessage: {
        mode: 'replace',
        content: 'Answer the current JSON text field in plain text. History contains earlier user text and your replies, in order. Do not use tools.'
      }
    };
    session = await client.createSession(sessionOptions);
    signal?.throwIfAborted();
    signal?.addEventListener('abort', cancel, { once: true });
    session.on(event => {
      if (event.type === 'session.error') failure ??= unavailable;
      if (['session.truncation', 'session.compaction_start'].includes(event.type)) failure = overflow;
      if (event.type === 'tool.execution_start') {
        const name = event.toolName ?? event.data?.toolName ?? event.data?.name;
        if (!authorBound || name !== activeTool) failure = unsafe;
      }
    });
    validating = true;
    const tools = session.rpc.tools;
    await tools.initializeAndValidate();
    const inventory = await tools.getCurrentMetadata();
    const names = Array.isArray(inventory?.tools) ? inventory.tools.map(tool => typeof tool === 'string' ? tool : tool?.name) : null;
    if (!names || (authorBound ? names.length !== 1 || names[0] !== activeTool : names.length)) return { error: unsafe, ...permissionEvidence() };
    validating = false;
    if (failure) return { error: failure, ...permissionEvidence() };
    signal?.throwIfAborted();
    if (bind && createClient !== liveClient) {
      await bind(session.sessionId);
      signal.throwIfAborted();
    }
    const request = { prompt };
    let active = true;
    if (toolsFixture && createClient !== liveClient && invoke) {
      if (repositoryId) request.repositoryId = repositoryId;
      request.invoke = async (...args) => {
        if (!active || failure) throw Error('Unavailable');
        signal?.throwIfAborted();
        const result = await invoke(...args);
        signal?.throwIfAborted();
        if (!active || failure) throw Error('Unavailable');
        inputBytes += Buffer.byteLength(JSON.stringify(result));
        if (inputBytes > 16384) {
          failure = overflow;
          throw Error(overflow);
        }
        return result;
      };
    }
    let response;
    if (confirm) await confirm();
    signal?.throwIfAborted();
    try {
      const sending = session.sendAndWait(request, 90000);
      dispatched?.(request.prompt);
      response = await sending;
      responded = typeof response?.data?.content === 'string';
      returned?.(response?.data?.content);
    }
    finally { active = false; }
    signal?.throwIfAborted();
    if (!failure && questions && usable(response?.question)) {
      return { question: response.question };
    }
    let reply = response?.data?.content;
    if (check && !failure) {
      try { reply = check(reply); }
      catch { return (permissionMode || sharedMode) ? { ...withheld, tool: counts, ...storedEvidence(), ...permissionEvidence() } : withheld; }
    }
    const evidence = permissionEvidence();
    if (failure || !usable(reply)) return authorBound ? { error: failure ?? unavailable, tool: counts, ...storedEvidence(), ...evidence } : { error: failure ?? unavailable };
    return authorBound ? { reply, tool: counts, ...storedEvidence(), ...evidence } : { reply };
  } catch (error) {
    if (authorBound && signInRejected(error)) {
      return { error: 'Copilot sign-in required', signIn: true, tool: counts, ...storedEvidence(), ...permissionEvidence() };
    }
    return { error: validating ? unsafe : failure ?? unavailable, ...(storedMode || permissionMode || sharedMode ? { tool: counts, ...storedEvidence(), ...permissionEvidence() } : {}) };
  } finally {
    closed = true;
    signal?.removeEventListener('abort', cancel);
    try {
      if (session) await client.deleteSession(session.sessionId);
    } finally {
      try { if (!lease) await client?.stop(); }
      finally { if (directory) rmSync(directory, { recursive: true, maxRetries: 5 }); }
    }
  }
}
