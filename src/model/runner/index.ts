import { randomUUID } from 'node:crypto';
import { mkdir, open, rm, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { CopilotClient, RuntimeConnection, type CopilotClientOptions, type CopilotSession } from '@microsoft/copilot-sdk';
import { accessEnvironment } from '../copilot-access-linux.ts';
import { denyPermission } from '../copilot.ts';
import { promptLimit } from './attempt-channel.ts';
import { resolveVolatileRuntime } from './linux.ts';
import { oneTurn } from './turn.ts';

export { attemptFrame, attemptReader } from './attempt-channel.ts';

export type RunnerAttempt = {
  prompt: string;
  signal: AbortSignal;
  isCurrent(signal: AbortSignal): Promise<boolean>;
  confirmSendIntent(signal: AbortSignal): Promise<boolean>;
};
type Result = { status: 'completed' | 'ambiguous' | 'refused'; retirement: 'confirmed' } |
  { status: 'refused' | 'fenced'; retirement: 'not-started' } |
  { status: 'retirement-unconfirmed'; retirement: 'unconfirmed' };

function bounded<T>(signal: AbortSignal, work: Promise<T>) {
  let abort: () => void;
  return new Promise<T>((resolve, reject) => {
    abort = () => reject(new Error('runner deadline'));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    void work.then(resolve, reject);
  }).finally(() => signal.removeEventListener('abort', abort)).then(value => {
    signal.throwIfAborted();
    return value;
  });
}

type Session = Pick<CopilotSession, 'rpc' | 'sessionId' | 'permissionModeResult' | 'on' | 'send'>;
type Client = Pick<CopilotClient, 'start' | 'stop' | 'getStatus' | 'getAuthStatus'> & {
  createSession(options: Parameters<CopilotClient['createSession']>[0]): Promise<Session>;
};
type MakeClient = (options: CopilotClientOptions) => Client;
const makeSDK: MakeClient = options => new CopilotClient(options);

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

async function syncDirectory(path: string) {
  const fd = await open(path, 'r');
  try { await fd.sync(); } finally { await fd.close(); }
}

// Opt-in offline profile only. The trusted launcher owns the outer container
// fence; no automatic recovery or reuse of a prior send intent is provided.
type Config = Parameters<typeof resolveVolatileRuntime>[0] & { deadlineMs?: number };
type AuthorAttempt = RunnerAttempt & {
  token: string;
  login: string;
  authorizeSend(signal: AbortSignal): Promise<boolean>;
};
type Profile = { kind: 'offline'; providerPort: number } |
  { kind: 'author'; token: string; login: string; authorizeSend: AuthorAttempt['authorizeSend'] };
type PreparedAttempt = {
  signal: AbortSignal;
  readPrompt(signal: AbortSignal): Promise<string | undefined>;
};

function validPrompt(prompt: unknown, limit: number): prompt is string {
  return typeof prompt === 'string' && prompt.isWellFormed() && !!prompt.trim() && Buffer.byteLength(prompt) <= limit;
}

export function createVolatileRunner(config: Config & { providerPort: number }, makeClient: MakeClient = makeSDK) {
  return (attempt: RunnerAttempt) => runVolatile(config, makeClient, { kind: 'offline', providerPort: config.providerPort }, attempt);
}

export function createPreparedOfflineRunner(config: Config & { providerPort: number }, makeClient: MakeClient = makeSDK) {
  return (attempt: PreparedAttempt) => runVolatile(config, makeClient, { kind: 'offline', providerPort: config.providerPort }, attempt);
}

export function createAuthorRunner(config: Config, makeClient: MakeClient = makeSDK) {
  return ({ token, login, authorizeSend, ...attempt }: AuthorAttempt) =>
    runVolatile(config, makeClient, { kind: 'author', token, login, authorizeSend }, attempt);
}

function matchesAuthor(value: { host?: string; login?: string } | null | undefined, login: string) {
  return typeof value?.login === 'string' && value.login.toLowerCase() === login.toLowerCase() &&
    (value.host === 'https://github.com' || value.host === 'https://github.com/' || value.host === 'github.com');
}

async function runVolatile(config: Config, makeClient: MakeClient, profile: Profile,
  attempt: RunnerAttempt | PreparedAttempt): Promise<Result> {
    const authority = attempt.signal;
    const deadlineMs = config.deadlineMs ?? 60_000;
    if ((profile.kind === 'offline' ? !Number.isSafeInteger(profile.providerPort) ||
          profile.providerPort < 1 || profile.providerPort > 65535 :
        !/^[A-Za-z0-9_]{1,2048}$/.test(profile.token) || !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(profile.login)) ||
        !Number.isSafeInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > 60_000 ||
        ('readPrompt' in attempt ? profile.kind !== 'offline' : !validPrompt(attempt.prompt, 16_384)) ||
        authority.aborted) {
      return { status: 'refused', retirement: 'not-started' };
    }
    const expires = performance.now() + deadlineMs;
    const signal = AbortSignal.any([authority, AbortSignal.timeout(deadlineMs)]);
    const current = async () => {
      signal.throwIfAborted();
      return ('readPrompt' in attempt || await bounded(signal, attempt.isCurrent(signal)) === true) &&
        performance.now() < expires;
    };
    const fence = join(config.scratch, 'volatile-attempt');
    let runtime: Awaited<ReturnType<typeof resolveVolatileRuntime>>;
    try {
      if (!await current()) return { status: 'refused', retirement: 'not-started' };
      runtime = await bounded(signal, resolveVolatileRuntime(config));
      if (runtime.sdkVersion !== '2.0.13-preview.3') return { status: 'refused', retirement: 'not-started' };
      signal.throwIfAborted();
      await mkdir(fence, { mode: 0o700 });
    } catch (error) {
      return { status: error instanceof Error && 'code' in error && error.code === 'EEXIST' ? 'fenced' : 'refused',
        retirement: 'not-started' };
    }

    const root = join(fence, 'runtime');
    const control = join(fence, 'control');
    const workspace = join(root, 'work');
    const state = join(root, 'state');
    const logs = join(root, 'logs');
    const env = accessEnvironment(root);
    const dirs = [...new Set([workspace, state, logs, env.HOME, env.TMPDIR, env.XDG_RUNTIME_DIR, env.XDG_CONFIG_HOME,
      env.XDG_CACHE_HOME, env.XDG_DATA_HOME, env.XDG_STATE_HOME, env.GH_CONFIG_DIR])];
    let supervisor: Awaited<ReturnType<typeof runtime.supervise>> | undefined;
    let client: Client | undefined;
    let started = false;
    const setup = (async () => {
      await syncDirectory(config.scratch);
      signal.throwIfAborted();
      await mkdir(root, { mode: 0o700 });
      for (const dir of dirs) await mkdir(dir, { mode: 0o700 });
      supervisor = await runtime.supervise(control, root, [
        '--disable-builtin-mcps', '--no-custom-instructions', '--no-ask-user', '--sync-session=off', '--log-dir', logs,
      ]);
      signal.throwIfAborted();
      client = makeClient({
        mode: 'empty', github: { useLoggedInUser: false, ...(profile.kind === 'author' && { token: profile.token }) },
        observability: { logLevel: 'none' },
        runtime: RuntimeConnection.forSpawnedStdio({
          path: supervisor.path, args: [fileURLToPath(new URL(profile.kind === 'author' ? './stdio-author.ts' : './stdio.ts',
            import.meta.url)), ...supervisor.args],
          env, workingDirectory: workspace, baseDirectory: state,
        }),
      });
      return client;
    })();

    let status: 'completed' | 'ambiguous' | 'refused' = 'refused';
    try {
      const sdk = await bounded(signal, setup);
      started = true;
      await bounded(signal, sdk.start());
      const pin = await bounded(signal, sdk.getStatus());
      if (pin.version === '1.0.129' && pin.protocolVersion === 4 && await current()) {
        if (profile.kind === 'author') {
          const processAuth = await bounded(signal, sdk.getAuthStatus());
          if (!matchesAuthor(processAuth, profile.login) || processAuth.isAuthenticated !== true ||
              (processAuth.authType !== 'env' && processAuth.authType !== 'token')) throw new Error('unproven author source');
        }
        const sessionId = randomUUID();
        const session = await bounded(signal, sdk.createSession({
          sessionId,
          ...(profile.kind === 'offline' ? {
            github: { capi: { enabled: false }, telemetryEnabled: false },
            inference: { providers: [{ name: 'fixture', baseUrl: `http://127.0.0.1:${profile.providerPort}/v1`,
              apiKey: 'fixture', wireApi: 'completions' }], models: [{ id: 'gpt-4o', provider: 'fixture' }] },
            model: 'fixture/gpt-4o',
          } : { github: { token: profile.token, capi: { enabled: true }, telemetryEnabled: false } }),
          workingDirectory: workspace, configDirectory: state, enableConfigDiscovery: false,
          tools: { availableTools: [], excludedTools: ['builtin:*', 'mcp:*', 'custom:*'] }, mcp: { servers: {} },
          systemMessage: { mode: 'customize', sections: { environment_context: { action: 'remove' } } },
          instructions: { skipCustomInstructions: true, onDemandDiscovery: false },
          git: { enableHostGitOperations: false }, hooks: { enableRepositoryHooks: false, enableHostHooks: false },
          skills: { enabled: false }, state: { enableCrossSessionStore: false, infiniteSessions: { enabled: false },
            memory: { enabled: false } }, permissions: { mode: 'manual', onRequest: denyPermission },
          events: { streaming: false },
        }));
        if (profile.kind === 'author') {
          const [auth, active] = await bounded(signal, Promise.all([
            session.rpc.gitHubAuth.getStatus(), session.rpc.account.getActive(),
          ]));
          if (!matchesAuthor(auth, profile.login) || auth.isAuthenticated !== true ||
              auth.hasGitHubToken !== true || auth.authType !== 'token' || !active ||
              !matchesAuthor(active, profile.login) || active.kind !== 'gitHub' || active.authSource !== 'token' ||
              active.supportsInference !== true || typeof active.accountId !== 'string' || !active.accountId ||
              active.derivedFrom !== undefined || (active.health !== undefined && active.health !== 'available')) {
            throw new Error('unproven author session');
          }
        }
        if (session.sessionId === sessionId && await bounded(signal, restricted(session, workspace, signal))) {
          if ('readPrompt' in attempt) {
            await bounded(signal, runtime.verifyRoots(root, dirs));
            const prompt = await bounded(signal, attempt.readPrompt(signal));
            if (validPrompt(prompt, promptLimit)) {
              status = await oneTurn(session, prompt, signal, async () => {
                await bounded(signal, runtime.verifyRoots(root, dirs));
                return current();
              });
            }
          } else {
            status = await oneTurn(session, attempt.prompt, signal, async () => {
              if (!await current() || await bounded(signal, attempt.confirmSendIntent(signal)) !== true) return false;
              if (profile.kind === 'author' && await bounded(signal, profile.authorizeSend(signal)) !== true) return false;
              await bounded(signal, runtime.verifyRoots(root, dirs));
              return await current();
            });
          }
          if (status === 'completed' && performance.now() >= expires) status = 'ambiguous';
        }
      }
    } catch {
      // Disallow diagnostics containing CLI messages, text and configuration.
    }

    const retirement = AbortSignal.timeout(8_000);
    try {
      await bounded(retirement, (async () => {
        await setup.catch(() => undefined);
        if (started && client && supervisor) {
          const stopped = client.stop().then(errors => {
            if (errors.length !== 0) throw new Error('SDK disposal unproven');
          });
          await Promise.race([setTimeout(250), stopped.catch(() => undefined)]);
          await Promise.all([stopped, supervisor.retire()]);
        }
        await Promise.all([root, control].map(path => rm(path, { recursive: true, force: true })));
        await syncDirectory(fence);
      })());
      retirement.throwIfAborted();
      await rmdir(fence);
    } catch {
      return { status: 'retirement-unconfirmed', retirement: 'unconfirmed' };
    }
    if (status === 'completed' && authority.aborted) status = 'ambiguous';
    return { status, retirement: 'confirmed' };
}
