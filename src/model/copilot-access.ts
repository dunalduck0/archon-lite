import { mkdir, open, rm, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CopilotClient, RuntimeConnection, type CopilotClientOptions, type CopilotSession, type CreateSessionOptions,
} from '@microsoft/copilot-sdk';
import { denyPermission } from './copilot.ts';
import { accessEnvironment, resolveAccessRuntime } from './copilot-access-linux.ts';

const prompt = 'Reply with the single word OK.';
const fenceName = 'copilot-access-attempt';
const replyTimeout = 60_000;

function pinned(sdk: unknown, status: unknown) {
  return sdk === '2.0.13-preview.3' && !!status && typeof status === 'object' &&
    'version' in status && status.version === '1.0.129' &&
    'protocolVersion' in status && status.protocolVersion === 4;
}

export function assessCopilotAccessRuntime(sdk: unknown, status: unknown) {
  // Pins alone never prove the credential source.
  return pinned(sdk, status) ? 'credential-source-unproven' : 'runtime-unqualified';
}

type Rpc<Area extends keyof CopilotSession['rpc'], Method extends keyof CopilotSession['rpc'][Area]> =
  Pick<CopilotSession['rpc'][Area], Method>;
type Session = Pick<CopilotSession, 'permissionModeResult'> & {
  rpc: {
    gitHubAuth: Rpc<'gitHubAuth', 'getStatus'>;
    account: Rpc<'account', 'getActive'>;
    tools: Rpc<'tools', 'initializeAndValidate' | 'getCurrentMetadata'>;
    mcp: Rpc<'mcp', 'list' | 'listConfigured'>;
    permissions: Rpc<'permissions', 'getMode' | 'getAllowAll'>;
    metadata: Rpc<'metadata', 'snapshot' | 'getWorkingDirectoryContext'>;
  };
  sendAndWait(options: { prompt: string }, timeout: number): Promise<
    Awaited<ReturnType<CopilotSession['sendAndWait']>>>;
};
type Client = Pick<CopilotClient, 'start' | 'stop' | 'getStatus' | 'getAuthStatus'> & {
  createSession(options: CreateSessionOptions): Promise<Session>;
};

export type AccessRuntime = {
  parent: string;
  sdkVersion: unknown;
  supervise(control: string, root: string, args: string[]): Promise<{
    path: string; args: string[]; retire(): Promise<void>;
  }>;
};
export type AccessAttempt = {
  // Admission must have just verified the numeric account and login with this very token.
  token: string;
  login: string;
  signal: AbortSignal;
  isCurrent(signal: AbortSignal): Promise<boolean>;
  // Only queued validation supplies this. True means its exact intent committed.
  confirmSendIntent?(signal: AbortSignal): Promise<boolean>;
};
export type AccessResult =
  | { status: 'completed'; retirement: 'confirmed' }
  | { status: 'denied' | 'fenced' | 'runtime-unqualified' | 'credential-source-unproven' |
      'unsafe-runtime' | 'unavailable' | 'retirement-unconfirmed' };

function matchesAccount(value: { host?: string; login?: string } | null | undefined, login: string) {
  return typeof value?.login === 'string' && value.login.toLowerCase() === login &&
    (value.host === 'https://github.com' || value.host === 'https://github.com/' || value.host === 'github.com');
}

async function restricted(session: Session, workspace: string, signal: AbortSignal) {
  await session.rpc.tools.initializeAndValidate();
  signal.throwIfAborted();
  const [tools, mcp, configured, mode, allowAll, snapshot, context] = await Promise.all([
    session.rpc.tools.getCurrentMetadata(), session.rpc.mcp.list(), session.rpc.mcp.listConfigured(),
    session.rpc.permissions.getMode(), session.rpc.permissions.getAllowAll(),
    session.rpc.metadata.snapshot(), session.rpc.metadata.getWorkingDirectoryContext({ cwd: workspace }),
  ]);
  return Array.isArray(tools?.tools) && tools.tools.length === 0 &&
    Array.isArray(mcp?.servers) && mcp.servers.length === 0 &&
    Array.isArray(configured?.servers) && configured.servers.length === 0 &&
    session.permissionModeResult?.success === true && mode?.mode === 'manual' &&
    allowAll?.active === false && allowAll.autoApproval === false && allowAll.approveAllTools !== true &&
    allowAll.baseline?.tools === false && allowAll.baseline.paths === false && allowAll.baseline.urls === false &&
    snapshot?.isRemote === false && snapshot.workingDirectory === workspace && snapshot.enableConfigDiscovery !== true &&
    context?.cwd === workspace && context.gitRoot === undefined && context.repository === undefined &&
    context.branch === undefined;
}

function sessionOptions(workspace: string, state: string, token: string): CreateSessionOptions {
  return {
    github: { token, telemetryEnabled: false },
    workingDirectory: workspace, configDirectory: state, enableConfigDiscovery: false,
    tools: { availableTools: [], excludedTools: ['builtin:*', 'mcp:*', 'custom:*'] },
    mcp: { servers: {} },
    systemMessage: { mode: 'customize', sections: { environment_context: { action: 'remove' } } },
    instructions: { skipCustomInstructions: true, onDemandDiscovery: false },
    git: { enableHostGitOperations: false },
    hooks: { enableRepositoryHooks: false, enableHostHooks: false },
    skills: { enabled: false },
    state: { enableCrossSessionStore: false, infiniteSessions: { enabled: false }, memory: { enabled: false } },
    permissions: { mode: 'manual', onRequest: denyPermission },
    events: { streaming: false },
  };
}

// Race without leaving listeners behind or surfacing rejections from late SDK work.
function until<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  let abort: () => void;
  return new Promise<T>((resolve, reject) => {
    abort = () => reject(new Error('access window closed'));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    void work.then(resolve, reject);
  }).finally(() => signal.removeEventListener('abort', abort)).then(value => {
    signal.throwIfAborted();
    return value;
  });
}

async function syncDirectory(path: string) {
  // Product is Linux-only; controlled SDK tests also run on Windows.
  if (process.platform !== 'linux') return;
  const directory = await open(path, 'r');
  try { await directory.sync(); } finally { await directory.close(); }
}

function exists(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST';
}

// SDK/supervisor boundaries for offline verification; product callers use the factory below.
export function createCopilotAccessRunner(
  resolveRuntime: () => Promise<AccessRuntime>,
  createClient: (options: CopilotClientOptions) => Client,
  { attemptMs = 75_000, retirementMs = 8_000 } = {},
) {
  return async ({ token, login, signal: authority, isCurrent, confirmSendIntent }: AccessAttempt): Promise<AccessResult> => {
    if (!/^[A-Za-z0-9_]{1,2048}$/.test(token) || !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(login) ||
        authority.aborted) return { status: 'denied' };
    const signal = AbortSignal.any([authority, AbortSignal.timeout(attemptMs)]);
    const current = async () => {
      signal.throwIfAborted();
      return await until(signal, isCurrent(signal)) === true;
    };

    let runtime: AccessRuntime;
    let fence: string;
    try {
      if (!await current()) return { status: 'denied' };
      runtime = await until(signal, resolveRuntime());
      if (runtime.sdkVersion !== '2.0.13-preview.3') return { status: 'runtime-unqualified' };
      fence = join(runtime.parent, fenceName);
      signal.throwIfAborted();
      // Do not return while the filesystem may still create a fence.
      await mkdir(fence, { mode: 0o700 });
    } catch (error) {
      return { status: exists(error) ? 'fenced' : authority.aborted ? 'denied' : 'unavailable' };
    }

    const root = join(fence, 'runtime');
    const control = join(fence, 'control');
    const workspace = join(root, 'work');
    const state = join(root, 'state');
    let supervisor: Awaited<ReturnType<AccessRuntime['supervise']>> | undefined;
    let client: Client | undefined;
    let session: Session | undefined;
    let started = false;
    const prepare = (async () => {
      await syncDirectory(runtime.parent);
      signal.throwIfAborted();
      const env = accessEnvironment(root);
      await mkdir(root, { mode: 0o700 });
      for (const path of [workspace, state, env.HOME, env.TMPDIR, env.XDG_RUNTIME_DIR,
        env.XDG_CONFIG_HOME, env.XDG_CACHE_HOME, env.XDG_DATA_HOME, env.XDG_STATE_HOME, env.GH_CONFIG_DIR]) {
        await mkdir(path, { mode: 0o700 });
      }
      signal.throwIfAborted();
      supervisor = await runtime.supervise(control, root, [
        '--disable-builtin-mcps', '--no-custom-instructions', '--no-ask-user', '--sync-session=off',
        '--log-dir', join(root, 'logs'),
      ]);
      signal.throwIfAborted();
      client = createClient({
        mode: 'empty', github: { token, useLoggedInUser: false }, observability: { logLevel: 'none' },
        runtime: RuntimeConnection.forSpawnedStdio({
          path: supervisor.path, args: supervisor.args, env, workingDirectory: workspace, baseDirectory: state,
        }),
      });
      return client;
    })();

    const run = async (): Promise<AccessResult['status']> => {
      const sdk = await until(signal, prepare);
      signal.throwIfAborted();
      started = true;
      await until(signal, sdk.start());
      if (!pinned(runtime.sdkVersion, await until(signal, sdk.getStatus()))) return 'runtime-unqualified';
      const expected = login.toLowerCase();
      const processAuth = await until(signal, sdk.getAuthStatus());
      if (!matchesAccount(processAuth, expected) || processAuth.isAuthenticated !== true ||
          (processAuth.authType !== 'env' && processAuth.authType !== 'token')) return 'credential-source-unproven';
      if (!await current()) return 'denied';
      signal.throwIfAborted();
      session = await until(signal, sdk.createSession(sessionOptions(workspace, state, token)));
      const [sessionAuth, account] = await until(signal, Promise.all([
        session.rpc.gitHubAuth.getStatus(), session.rpc.account.getActive(),
      ]));
      // Controlled classification: corroboration of the exact explicit inputs above, not live proof.
      if (!matchesAccount(sessionAuth, expected) || sessionAuth.isAuthenticated !== true ||
          sessionAuth.hasGitHubToken !== true || sessionAuth.authType !== 'token' ||
          !account || !matchesAccount(account, expected) || account.kind !== 'gitHub' ||
          account.supportsInference !== true || account.authSource !== 'token' ||
          typeof account.accountId !== 'string' || !account.accountId ||
          account.derivedFrom !== undefined || (account.health !== undefined && account.health !== 'available')) {
        return 'credential-source-unproven';
      }
      if (!await until(signal, restricted(session, workspace, signal))) return 'unsafe-runtime';
      if (!await current()) return 'denied';
      if (confirmSendIntent) {
        signal.throwIfAborted();
        if (await until(signal, confirmSendIntent(signal)) !== true) return 'unavailable';
        if (!await current()) return 'denied';
      }
      signal.throwIfAborted();
      const reply = await until(signal, session.sendAndWait({ prompt }, replyTimeout));
      const tools = reply?.data?.toolRequests;
      return reply?.type === 'assistant.message' && !reply.agentId &&
        (tools === undefined || (Array.isArray(tools) && tools.length === 0)) &&
        typeof reply.data?.content === 'string' && !!reply.data.content.trim() ? 'completed' : 'unavailable';
    };

    let status: AccessResult['status'];
    try { status = await run(); } catch { status = authority.aborted ? 'denied' : 'unavailable'; }
    try {
      const retirement = AbortSignal.timeout(retirementMs);
      await until(retirement, (async () => {
        await prepare.catch(() => undefined);
        if (started && client && supervisor) {
          // Keep the proof producer alive: never call forceStop on the supervisor.
          const stopped = client.stop().then(errors => {
            // stop disposes all tracked sessions and the SDK connection.
            if (errors.length !== 0) throw new Error('SDK disposal unproven');
          });
          // Give graceful detach/shutdown a short head start, but always request group proof.
          await until(AbortSignal.timeout(250), stopped).catch(() => undefined);
          await Promise.all([supervisor.retire(), stopped]);
        }
        await Promise.all([root, control].map(path => rm(path, { recursive: true, force: true })));
      })());
      // A late cleanup after a deadline cannot reopen the fence.
      retirement.throwIfAborted();
      await rmdir(fence);
      await syncDirectory(runtime.parent);
    } catch {
      return { status: 'retirement-unconfirmed' };
    }

    if (status !== 'completed') return { status };
    try {
      if (await current() && !signal.aborted) return { status: 'completed', retirement: 'confirmed' };
    } catch {
      // A reply cannot outlive proven authority.
    }
    return { status: 'denied' };
  };
}

export function createCopilotAccessRuntime(config: { runtimeDirectory: string; cliExecutable: string }) {
  return createCopilotAccessRunner(() => resolveAccessRuntime(config), options => new CopilotClient(options));
}
