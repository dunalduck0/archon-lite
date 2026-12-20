import { CopilotClient } from '@github/copilot-sdk';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const overflow = 'Context too large. Start a new task with shorter text.';
const unsafe = 'Cannot verify tools are disabled. Check the pinned SDK installation.';
const unavailable = 'Copilot unavailable. Check sign-in and connectivity, then submit again.';

export const liveClient = options => new CopilotClient(options);

export function standin(author) {
  return () => ({
    async createSession() {
      return {
        sessionId: author,
        rpc: { tools: {
          async initializeAndValidate() {},
          async getCurrentMetadata() { return { tools: [] }; }
        } },
        on() {},
        async sendAndWait({ prompt }) {
          const { history, text } = JSON.parse(prompt);
          return { data: { content: `Stand-in ${author} · ${history.length} prior replies: ${text}` } };
        }
      };
    },
    async deleteSession() {},
    async stop() {}
  });
}

export async function generate(history, text, clients, author) {
  const createClient = clients.get(author);
  if (!createClient) return { error: 'Missing author credentials. Restore access for this author and retry.' };
  const prompt = JSON.stringify({ history, text });
  if (Buffer.byteLength(prompt) > 16384) return { error: overflow };
  let client, session, directory, failure;
  let validating = false;
  try {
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
    const response = await session.sendAndWait({ prompt }, 90000);
    const reply = response?.data?.content;
    if (failure || typeof reply !== 'string' || !reply.trim()) return { error: failure ?? unavailable };
    return { reply };
  } catch {
    return { error: validating ? unsafe : failure ?? unavailable };
  } finally {
    try {
      if (session) await client.deleteSession(session.sessionId);
    } finally {
      try { await client?.stop(); }
      finally { if (directory) rmSync(directory, { recursive: true, maxRetries: 5 }); }
    }
  }
}
