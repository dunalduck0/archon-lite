import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import {
  CopilotClient, type CopilotSession, defineTool, RuntimeConnection, type ToolInvocation,
} from '@github/copilot-sdk';
import { buildMinimalChildEnv, parseGithubUserId } from '../shared/index.js';
import { SDK_PROBE_V1 } from './prompts.js';

interface Access {
  readonly githubUserId: string;
  readonly authorized: boolean;
  readonly capabilityRevision: string;
}

interface ProbeOptions {
  readonly githubUserId: string;
  readonly target:
    | { kind: 'loopback'; port: number }
    | { kind: 'live'; githubToken: string; model?: string }
    | {
        kind: 'scripted'; cliPath: string; model: string;
        currentAccess?: () => Access;
        duringRead?: () => Promise<void>;
      };
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

type Reason = 'version-mismatch' | 'unsafe-catalog' | 'invalid-callback' | 'uncertain-completion'
  | 'incompatible-access' | 'stopped' | 'timeout' | 'sdk-error';

interface Turn {
  readonly clientTurnId: string;
  readonly path: string;
  readonly token: string;
  readonly actor: string;
  requestId?: string;
  requestedId?: string;
  completedId?: string;
  received: boolean;
  settled: boolean;
  idle: boolean;
}

// The handler stays registered. Each invocation captures its own execution
// before any wait; the synthetic path is a canary, never an authorization key.
function bindCanary(target: ProbeOptions['target'], githubUserId: string, sessionId: string, signal: AbortSignal) {
  const fixed = { githubUserId, authorized: true, capabilityRevision: 'probe' };
  const access = target.kind === 'scripted' && target.currentAccess ? target.currentAccess : () => fixed;
  const initial = access();
  const revision = initial.capabilityRevision;
  let active: Turn | undefined;
  let failure: Reason | undefined = initial.authorized && initial.githubUserId === githubUserId
    ? undefined : 'incompatible-access';

  function compatible(actor: string) {
    if (failure || signal.aborted) return false;
    const current = access();
    if (!current.authorized || current.githubUserId !== actor || !revision || current.capabilityRevision !== revision) {
      failure ??= 'incompatible-access';
    }
    return !failure && !signal.aborted;
  }

  function refuse(): never {
    failure ??= 'invalid-callback';
    throw new Error('Invalid probe callback');
  }

  async function handler(args: unknown, invocation: ToolInvocation) {
    const turn = active;
    if (!turn || turn.idle || turn.requestId || invocation.agentId || invocation.signal?.aborted ||
        invocation.sessionId !== sessionId || invocation.toolName !== 'read_file' || !invocation.requestId ||
        !args || typeof args !== 'object' || Object.keys(args).length !== 1 ||
        !('path' in args) || args.path !== turn.path || !compatible(turn.actor)) return refuse();
    turn.requestId = invocation.requestId;
    // No filesystem access. A scripted fault can interrupt this inert read.
    if (target.kind === 'scripted') await target.duringRead?.();
    if (active !== turn || invocation.signal?.aborted || !compatible(turn.actor)) return refuse();
    turn.settled = true;
    return turn.token;
  }

  // The subscriber does no asynchronous work. Collect independent evidence;
  // don't infer handler settlement from the order of runtime notifications.
  function observe(session: CopilotSession) {
    return session.on(event => {
      const turn = active;
      if (event.agentId || event.type === 'session.error' || event.type === 'abort') {
        failure ??= 'uncertain-completion';
      } else if (event.type === 'user.message') {
        if (!turn || turn.received || event.data.clientTurnId !== turn.clientTurnId) failure ??= 'invalid-callback';
        else turn.received = true;
      } else if (event.type === 'external_tool.requested') {
        if (!turn || turn.requestedId || event.data.toolName !== 'read_file') {
          failure ??= 'invalid-callback';
        } else turn.requestedId = event.data.requestId;
      } else if (event.type === 'external_tool.completed') {
        if (!turn || turn.completedId) failure ??= 'invalid-callback';
        else turn.completedId = event.data.requestId;
      } else if (event.type === 'session.idle') {
        if (!turn || turn.idle || event.data.aborted || event.data.mode === 'autopilot') {
          failure ??= 'uncertain-completion';
        } else turn.idle = true;
      }
    });
  }

  async function send(session: CopilotSession, timeoutMs: number): Promise<Reason | undefined> {
    await session.rpc.tools.initializeAndValidate();
    const { tools } = await session.rpc.tools.getCurrentMetadata();
    if (tools?.length !== 1 || tools[0]?.name !== 'read_file' ||
        tools[0].mcpServerName !== undefined || tools[0].mcpToolName !== undefined) {
      return 'unsafe-catalog';
    }
    signal.throwIfAborted();
    if (!compatible(githubUserId)) return failure ?? 'stopped';
    const turn: Turn = {
      clientTurnId: randomUUID(), path: randomUUID(), token: randomUUID(), actor: githubUserId,
      received: false, idle: false, settled: false,
    };
    active = turn;
    try {
      // The probe deadline starts first; don't let the SDK's 60s default preempt it.
      const reply = await session.sendAndWait({ prompt: turn.path, clientTurnId: turn.clientTurnId }, timeoutMs);
      if (failure) return failure;
      const pending = await session.rpc.tools.listPendingRequests();
      if (!compatible(turn.actor)) return failure ?? 'stopped';
      if (!turn.received || !turn.idle || !turn.settled || !turn.requestId ||
          turn.requestedId !== turn.requestId || turn.completedId !== turn.requestId ||
          !Array.isArray(pending.items) || pending.items.length !== 0 || reply?.data.content !== turn.token) {
        return 'uncertain-completion';
      }
    } catch (error) {
      if (failure) return failure;
      throw error;
    } finally {
      active = undefined;
    }
    return undefined;
  }
  return { handler, observe, send };
}

/** SDK 1.0.34 declares CLI 1.0.112. Never infer compatibility from protocol alone. */
export async function runSdkProbe(options: ProbeOptions) {
  const { githubUserId, timeoutMs = 120_000 } = options;
  const target = { ...options.target };
  if (!/^[1-9]\d*$/.test(githubUserId) || !['loopback', 'scripted', 'live'].includes(target.kind) ||
      (target.kind === 'live' && !target.githubToken.trim()) ||
      (target.kind === 'loopback' && (!Number.isInteger(target.port) || target.port < 1 || target.port > 65535)) ||
      (target.kind === 'scripted' && (!isAbsolute(target.cliPath) ||
        !statSync(target.cliPath, { throwIfNoEntry: false })?.isFile()))) {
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
  const result = (reason: Reason | 'compatible-reuse') => ({
    ok: reason === 'compatible-reuse', reason, idleTurns, sdk, requiredCli, source: target.kind,
  });
  try {
    mkdirSync(home, { mode: 0o700 });
    const env = buildMinimalChildEnv({ HOME: home, TMPDIR: home }, { COPILOT_HOME: home }, { profile: 'sdk_cli' });
    const client = new CopilotClient({
      mode: 'empty', baseDirectory: home, workingDirectory: home,
      gitHubToken: target.kind === 'live' ? target.githubToken : undefined, useLoggedInUser: false,
      connection: RuntimeConnection.forStdio(target.kind === 'scripted' ? { path: target.cliPath, env } : { env }),
    });

    async function probe() {
      signal.throwIfAborted();
      await client.start();
      if ((await client.getStatus()).version !== requiredCli) return result('version-mismatch');
      signal.throwIfAborted();
      const sessionId = randomUUID();
      const canary = bindCanary(target, githubUserId, sessionId, signal);
      const session = await client.createSession({
        sessionId, workingDirectory: home, skipCustomInstructions: true, enableSessionTelemetry: false,
        model: target.kind === 'loopback' ? 'probe-model' : target.model,
        provider: target.kind === 'loopback' ? {
          type: 'openai', wireApi: 'completions', baseUrl: `http://127.0.0.1:${target.port}/v1`,
        } : undefined,
        systemMessage: { mode: 'replace', content: SDK_PROBE_V1 },
        onPermissionRequest: () => ({ kind: 'reject' }),
        availableTools: ['read_file'],
        tools: [defineTool('read_file', {
          description: 'Read a synthetic probe token only.', skipPermission: true,
          parameters: {
            type: 'object', properties: { path: { type: 'string' } },
            required: ['path'], additionalProperties: false,
          },
          handler: canary.handler,
        })],
      });
      const detach = canary.observe(session);
      try {
        while (idleTurns < 2) {
          signal.throwIfAborted();
          const failure = await canary.send(session, timeoutMs);
          if (failure) return result(failure);
          idleTurns++;
        }
        return result('compatible-reuse');
      } finally {
        detach();
      }
    }

    const interrupted = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    try {
      return await Promise.race([probe(), interrupted]);
    } catch {
      if (signal.aborted) return result(deadline.aborted ? 'timeout' : 'stopped');
      return result('sdk-error');
    } finally {
      // A timeout is not cancellation. Retire this disposable process and wait
      // for exit before removing its home, including on a failed handshake.
      await client.forceStop();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
