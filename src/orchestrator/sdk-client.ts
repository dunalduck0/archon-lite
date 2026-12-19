import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import {
  CopilotClient, type CopilotSession, defineTool, RuntimeConnection, type ToolInvocation,
} from '@github/copilot-sdk';
import { buildMinimalChildEnv, parseGithubUserId } from '../shared/index.js';
import { SDK_PROBE_V1 } from './prompts.js';

interface ProbeOptions {
  readonly githubToken: string;
  readonly githubUserId: string;
  readonly cliPath: string;
  readonly model?: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

type Reason = 'version-mismatch' | 'unsafe-catalog' | 'invalid-callback' | 'uncertain-completion'
  | 'replacement-rejected' | 'unproven-drain' | 'stopped' | 'timeout' | 'sdk-error';

interface Observations {
  invalid: boolean;
  callsWithoutTurnId: number;
}

// This is an inert experiment, not an authorization mechanism. A path supplied
// by a model distinguishes our canaries but can never authenticate a generation.
function bindCanary(sessionId: string, signal: AbortSignal, observations: Observations) {
  const clientTurnId = randomUUID();
  const path = randomUUID();
  const token = randomUUID();
  let ready = false;
  let requestId: string | undefined;
  let completed = false;
  let idle = false;

  function handler(args: unknown, invocation: ToolInvocation) {
    if (!('clientTurnId' in invocation) && !('turnId' in invocation)) observations.callsWithoutTurnId++;
    if (!ready || observations.invalid || signal.aborted || invocation.signal?.aborted || invocation.agentId ||
        invocation.sessionId !== sessionId || !invocation.requestId || requestId ||
        !args || typeof args !== 'object' || Object.keys(args).length !== 1 ||
        !('path' in args) || args.path !== path) {
      observations.invalid = true;
      throw new Error('Invalid probe callback');
    }
    requestId = invocation.requestId;
    return token; // No filesystem access, even with a valid canary.
  }

  async function observe(session: CopilotSession, timeoutMs: number): Promise<Reason | undefined> {
    await session.rpc.tools.initializeAndValidate();
    const { tools } = await session.rpc.tools.getCurrentMetadata();
    if (tools?.length !== 1 || tools[0]?.name !== 'read_file' ||
        tools[0].mcpServerName !== undefined || tools[0].mcpToolName !== undefined) {
      return 'unsafe-catalog';
    }
    signal.throwIfAborted();
    if (observations.invalid) return 'invalid-callback';
    const detach = session.on(event => {
      if (event.agentId || event.type === 'session.error') observations.invalid = true;
      if (event.type === 'user.message') {
        if (ready || idle || event.data.clientTurnId !== clientTurnId) observations.invalid = true;
        ready = true;
      } else if (event.type === 'external_tool.completed') {
        if (!requestId || completed || event.data.requestId !== requestId) observations.invalid = true;
        completed = true;
      } else if (event.type === 'session.idle') {
        if (idle || !completed || event.data.aborted || event.data.mode === 'autopilot') observations.invalid = true;
        idle = true;
        ready = false;
      }
    });
    try {
      // The probe deadline starts first; don't let the SDK's 60s default preempt it.
      const reply = await session.sendAndWait({ prompt: path, clientTurnId }, timeoutMs);
      if (observations.invalid) return 'invalid-callback';
      if (!idle || !requestId || reply?.data.content !== token ||
          (await session.rpc.tools.listPendingRequests()).items.length !== 0) {
        return 'uncertain-completion';
      }
      return observations.invalid ? 'invalid-callback' : undefined;
    } finally {
      ready = false;
      detach();
    }
  }
  return { handler, observe };
}

/** SDK 1.0.34 declares CLI 1.0.112. Never infer compatibility from protocol alone. */
export async function runSdkProbe(options: ProbeOptions) {
  const { cliPath, githubToken, githubUserId, model, timeoutMs = 120_000 } = options;
  if (!/^[1-9]\d*$/.test(githubUserId) || !githubToken.trim() ||
      !isAbsolute(cliPath) || !statSync(cliPath, { throwIfNoEntry: false })?.isFile()) {
    throw new Error('Invalid SDK probe inputs');
  }
  const actor = parseGithubUserId(Number(githubUserId));
  const manifest: unknown = JSON.parse(readFileSync(
    new URL('../package.json', import.meta.resolve('@github/copilot-sdk')), 'utf8',
  ));
  if (!manifest || typeof manifest !== 'object' || !('version' in manifest) || manifest.version !== '1.0.34' ||
      !('copilotCliVersion' in manifest) || manifest.copilotCliVersion !== '1.0.112') {
    throw new Error('Unexpected SDK/CLI version pair');
  }
  const { version: sdk, copilotCliVersion: requiredCli } = manifest;
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const root = mkdtempSync(join(tmpdir(), 'archon-sdk-'));
  const home = join(root, String(actor));
  let idleTurns = 0;
  const observations = { invalid: false, callsWithoutTurnId: 0 };
  const blocked = (reason: Reason) => ({
    coding: 'blocked' as const, reason, idleTurns, callsWithoutTurnId: observations.callsWithoutTurnId,
    sdk, requiredCli,
  });
  try {
    mkdirSync(home, { mode: 0o700 });
    const env = buildMinimalChildEnv({ HOME: home, TMPDIR: home }, { COPILOT_HOME: home }, { profile: 'sdk_cli' });
    const client = new CopilotClient({
      mode: 'empty', baseDirectory: home, workingDirectory: home,
      gitHubToken: githubToken, useLoggedInUser: false,
      connection: RuntimeConnection.forStdio({ path: cliPath, env }),
    });

    async function probe() {
      signal.throwIfAborted();
      await client.start();
      if ((await client.getStatus()).version !== requiredCli) return blocked('version-mismatch');
      const sessionId = randomUUID();
      const first = bindCanary(sessionId, signal, observations);
      const session = await client.createSession({
        sessionId, model, workingDirectory: home, skipCustomInstructions: true,
        systemMessage: { mode: 'replace', content: SDK_PROBE_V1 },
        onPermissionRequest: () => ({ kind: 'reject' }),
        availableTools: ['read_file'],
        tools: [defineTool('read_file', {
          description: 'Read a synthetic probe token only.', skipPermission: true,
          parameters: {
            type: 'object', properties: { path: { type: 'string' } },
            required: ['path'], additionalProperties: false,
          },
          handler: first.handler,
        })],
      });
      const failure = await first.observe(session, timeoutMs);
      if (failure) return blocked(failure);
      idleTurns++;
      signal.throwIfAborted();
      const second = bindCanary(sessionId, signal, observations);
      const replacement = {
        tools: [defineTool('read_file', {
          description: 'Read a synthetic probe token only.', skipPermission: true,
          parameters: {
            type: 'object', properties: { path: { type: 'string' } },
            required: ['path'], additionalProperties: false,
          },
          handler: second.handler,
        })],
      };
      try {
        await session.setTools(replacement.tools);
      } catch {
        return blocked('replacement-rejected');
      }
      if (observations.invalid) return blocked('invalid-callback');
      const rebound = await second.observe(session, timeoutMs);
      if (rebound) return blocked(rebound);
      idleTurns++;
      // sendAndWait drains synchronous subscribers through completionEventId,
      // not future direct requests. ToolInvocation lacks clientTurnId; setTools
      // resolves by name at dispatch. An empty pending list is only a snapshot.
      return blocked('unproven-drain');
    }

    const interrupted = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    try {
      return await Promise.race([probe(), interrupted]);
    } catch {
      if (signal.aborted) return blocked(deadline.aborted ? 'timeout' : 'stopped');
      return blocked('sdk-error');
    } finally {
      // A timeout is not cancellation. Retire this disposable process and wait
      // for exit before removing its home, including on a failed handshake.
      await client.forceStop();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
