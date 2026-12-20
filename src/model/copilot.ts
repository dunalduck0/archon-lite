import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { CopilotClient, RuntimeConnection, type CopilotSession, type CreateSessionOptions, type PermissionHandler } from '@microsoft/copilot-sdk';
import { ModelUnavailable, type ModelAdapter } from './contract.ts';

export const denyPermission: PermissionHandler = () => ({ kind: 'denied-by-rules', rules: [] });

class ModelCleanupFailed extends ModelUnavailable {}

function runtimeEnv(root: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(comspec|localappdata|path|pathext|systemroot|windir|userprofile|appdata)$/i.test(key)));
  return {
    ...env, TEMP: root, TMP: root, GH_CONFIG_DIR: join(root, 'gh'),
    COPILOT_CACHE_HOME: join(root, 'cache'), COPILOT_MCP_TOOL_CACHE: 'false',
    COPILOT_TELEMETRY_DISABLED: 'true', USE_TGREP: 'false',
  };
}

let diagnosticUsers = 0;
let restoreDiagnostics: (() => void) | undefined;
function redactRuntimeDiagnostics() {
  if (diagnosticUsers++ === 0) {
    const stderr = process.stderr;
    const original = stderr.write;
    const write = original.bind(stderr);
    stderr.write = (chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => {
      if (typeof chunk === 'string' && /^\[(CLI subprocess|copilot-sdk)\]/.test(chunk)) return true;
      return typeof encodingOrCallback === 'function'
        ? write(chunk, encodingOrCallback)
        : write(chunk, encodingOrCallback, callback);
    };
    restoreDiagnostics = () => { stderr.write = original; };
  }
  return () => {
    if (--diagnosticUsers === 0) restoreDiagnostics?.();
  };
}

async function assertRestrictions(session: CopilotSession, workspace: string) {
  await session.rpc.tools.initializeAndValidate();
  const [catalog, active, configured, permission, allowAll, snapshot, context] = await Promise.all([
    session.rpc.tools.getCurrentMetadata(), session.rpc.mcp.list(), session.rpc.mcp.listConfigured(),
    session.rpc.permissions.getMode(), session.rpc.permissions.getAllowAll(),
    session.rpc.metadata.snapshot(), session.rpc.metadata.getWorkingDirectoryContext({ cwd: workspace }),
  ]);
  if (!Array.isArray(catalog.tools) || catalog.tools.length !== 0 ||
      !Array.isArray(active.servers) || active.servers.length !== 0 ||
      !Array.isArray(configured.servers) || configured.servers.length !== 0 ||
      session.permissionModeResult?.success !== true || permission.mode !== 'manual' ||
      allowAll.active !== false || allowAll.autoApproval !== false ||
      snapshot.isRemote !== false || typeof snapshot.workingDirectory !== 'string' ||
      relative(workspace, snapshot.workingDirectory) !== '' ||
      context.gitRoot || context.repository || context.branch) throw new ModelUnavailable();
}

function sessionOptions(workspace: string, state: string): CreateSessionOptions {
  return {
    workingDirectory: workspace, configDirectory: state, enableConfigDiscovery: false,
    tools: { availableTools: [], excludedTools: ['builtin:*', 'mcp:*', 'custom:*'] },
    mcp: { servers: {} },
    systemMessage: { mode: 'customize', sections: { environment_context: { action: 'remove' } } },
    instructions: { skipCustomInstructions: true, onDemandDiscovery: false },
    git: { enableHostGitOperations: false },
    hooks: { enableRepositoryHooks: false, enableHostHooks: false },
    skills: { enabled: false },
    state: {
      enableCrossSessionStore: false, infiniteSessions: { enabled: false }, memory: { enabled: false },
    },
    permissions: { mode: 'manual', onRequest: denyPermission },
    events: { streaming: false },
  };
}

async function requireSignIn(client: CopilotClient) {
  if ((await client.getAuthStatus()).isAuthenticated !== true) throw new ModelUnavailable();
}

async function openRestricted(authenticate: boolean, signal: AbortSignal) {
  if (process.platform !== 'win32') throw new ModelUnavailable();
  const parent = await realpath(tmpdir());
  const checkout = await realpath(process.cwd());
  const tempFromCheckout = relative(checkout, parent);
  if (!isAbsolute(tempFromCheckout) && tempFromCheckout !== '..' && !tempFromCheckout.startsWith('..\\')) {
    throw new ModelUnavailable();
  }
  const root = await mkdtemp(join(parent, 'c4-model-'));
  const workspace = join(root, 'workspace');
  const state = join(root, 'state');
  let client: CopilotClient | undefined;
  let cleanup: Promise<void> | undefined;
  let stage = 'setup';
  const unredact = redactRuntimeDiagnostics();
  const retire = () => cleanup ??= (async () => {
    try {
      try {
        if (client && (await client.stop()).length > 0) await client.forceStop();
      } catch {
        await client?.forceStop();
      }
    } finally {
      unredact();
      await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
    }
  })();
  const onAbort = () => { void retire().catch(() => {}); };
  try {
    await mkdir(workspace);
    const lookup = spawnSync('where.exe', ['copilot.exe'], {
      cwd: workspace, encoding: 'utf8', timeout: 5_000, windowsHide: true,
    });
    const path = lookup.stdout?.trim().split(/\r?\n/, 1)[0];
    if (lookup.status !== 0 || !path || !isAbsolute(path)) throw new ModelUnavailable();
    signal.throwIfAborted();
    client = new CopilotClient({
      mode: 'empty', github: { useLoggedInUser: authenticate }, observability: { logLevel: 'none' },
      runtime: RuntimeConnection.forSpawnedStdio({
        path, workingDirectory: workspace, baseDirectory: state, env: runtimeEnv(root),
        args: ['--disable-builtin-mcps', '--no-custom-instructions', '--no-ask-user', '--sync-session=off'],
      }),
    });
    signal.addEventListener('abort', onAbort, { once: true });
    stage = 'handshake';
    await client.start();
    const status = await client.getStatus();
    if (status.version !== '1.0.129' || status.protocolVersion !== 4) throw new ModelUnavailable();
    stage = 'authentication';
    if (authenticate) await requireSignIn(client);
    stage = 'session creation';
    const session = await client.createSession(sessionOptions(workspace, state));
    stage = 'effective restrictions';
    await assertRestrictions(session, workspace);
    signal.throwIfAborted();
    return { client, session, retire, state };
  } catch {
    try { await retire(); } catch { throw new ModelCleanupFailed('cleanup'); }
    throw new ModelUnavailable(stage);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export function createCopilotAdapter(): ModelAdapter {
  let slot = Promise.resolve();
  let cleanupFailed = false;
  return {
    async open(signal) {
      const previous = slot;
      const release = Promise.withResolvers<void>();
      slot = release.promise;
      await previous;
      try {
        signal.throwIfAborted();
        if (cleanupFailed) throw new ModelUnavailable();
        const restricted = await openRestricted(true, signal);
        return {
          async send(prompt, sendSignal) {
            sendSignal.throwIfAborted();
            const result = await restricted.session.sendAndWait({ prompt }, 60_000);
            sendSignal.throwIfAborted();
            if (typeof result?.data.content !== 'string') throw new Error('No complete model reply');
            return result.data.content;
          },
          async retire() {
            try {
              await restricted.retire();
            } catch (error) {
              cleanupFailed = true;
              throw error;
            } finally {
              release.resolve();
            }
          },
        };
      } catch (error) {
        if (error instanceof ModelCleanupFailed) cleanupFailed = true;
        release.resolve();
        throw new ModelUnavailable();
      }
    },
  };
}

// Tests exercise the same session gate with authentication disabled; no send
// operation is exposed by qualification.
export async function qualifyRestrictions(signal: AbortSignal) {
  const restricted = await openRestricted(false, signal);
  try {
    const missingSignInRejected = await requireSignIn(restricted.client).then(
      () => false, error => error instanceof ModelUnavailable,
    );
    if (!missingSignInRejected) throw new ModelUnavailable('isolated authentication check');
    const files = await readdir(restricted.state, { recursive: true });
    return { localEventLogs: files.filter(file => file.endsWith('.jsonl')).length };
  } finally {
    await restricted.retire();
  }
}
