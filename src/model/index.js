import { CopilotClient } from '@github/copilot-sdk';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const overflow = 'Context too large. Start a new task with shorter text.';
const unsafe = 'Cannot verify tools are disabled. Check the pinned SDK installation.';
const unavailable = 'Copilot unavailable. Check sign-in and connectivity, then submit again.';
const usable = value => typeof value === 'string' && value.trim() && value.isWellFormed() && !value.includes('\0');

export const liveClient = options => new CopilotClient(options);

export function standin(author, questions = false) {
  return () => ({
    async createSession() {
      return {
        sessionId: author,
        rpc: { tools: {
          async initializeAndValidate() {},
          async getCurrentMetadata() { return { tools: [] }; }
        } },
        on() {},
        async abort() {},
        async sendAndWait({ prompt }) {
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

export async function generate(history, text, clients, author, { signal, questions, answers = [] } = {}) {
  const createClient = clients.get(author);
  if (!createClient) return { error: 'Missing author credentials. Restore access for this author and retry.' };
  const prompt = JSON.stringify({ history, text, answers: answers.length ? answers : undefined });
  if (Buffer.byteLength(prompt) > 16384) return { error: overflow };
  let client, session, directory, failure;
  let validating = false;
  const cancel = () => {
    Promise.resolve().then(() => session.abort()).catch(() => { failure = unavailable; });
  };
  try {
    signal?.throwIfAborted();
    directory = mkdtempSync(join(tmpdir(), 'c2-model-'));
    client = createClient({ mode: 'empty', logLevel: 'none', baseDirectory: directory, workingDirectory: directory });
    session = await client.createSession({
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
    });
    signal?.throwIfAborted();
    signal?.addEventListener('abort', cancel, { once: true });
    session.on(event => {
      if (event.type === 'session.error') failure ??= unavailable;
      if (['session.truncation', 'session.compaction_start'].includes(event.type)) failure = overflow;
      if (event.type === 'tool.execution_start') failure = unsafe;
    });
    validating = true;
    const tools = session.rpc.tools;
    await tools.initializeAndValidate();
    const inventory = await tools.getCurrentMetadata();
    if (!Array.isArray(inventory.tools) || inventory.tools.length) return { error: unsafe };
    validating = false;
    if (failure) return { error: failure };
    signal?.throwIfAborted();
    const response = await session.sendAndWait({ prompt }, 90000);
    if (!failure && questions && usable(response?.question)) {
      return { question: response.question };
    }
    const reply = response?.data?.content;
    if (failure || !usable(reply)) return { error: failure ?? unavailable };
    return { reply };
  } catch {
    return { error: validating ? unsafe : failure ?? unavailable };
  } finally {
    signal?.removeEventListener('abort', cancel);
    try {
      if (session) await client.deleteSession(session.sessionId);
    } finally {
      try { await client?.stop(); }
      finally { if (directory) rmSync(directory, { recursive: true, maxRetries: 5 }); }
    }
  }
}
