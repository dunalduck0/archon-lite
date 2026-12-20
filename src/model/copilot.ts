import { spawnSync } from 'node:child_process';
import { access, lstat, mkdir, mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { CopilotClient, RuntimeConnection, type CopilotSession, type CreateSessionOptions, type PermissionHandler } from '@microsoft/copilot-sdk';
import { ModelUnavailable, type ModelAdapter } from './contract.ts';

export const denyPermission: PermissionHandler = () => ({ kind: 'denied-by-rules', rules: [] });

class ModelCleanupFailed extends ModelUnavailable {}

function runtimeEnv(root: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(comspec|localappdata|path|pathext|systemroot|windir|userprofile|appdata)$/i.test(key)));
  return {
    ...env, TEMP: root, TMP: root, GH_CONFIG_DIR: join(root, 'gh'),
    ...(process.platform === 'linux' ? {
      HOME: root, TMPDIR: root, COPILOT_HOME: join(root, 'state'),
      NODE_DISABLE_COMPILE_CACHE: '1',
      XDG_CONFIG_HOME: join(root, 'config'), XDG_CACHE_HOME: join(root, 'cache'),
      XDG_DATA_HOME: join(root, 'data'), XDG_STATE_HOME: join(root, 'xdg-state'),
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    } : {}),
    COPILOT_CACHE_HOME: join(root, 'cache'), COPILOT_MCP_TOOL_CACHE: 'false',
    COPILOT_TELEMETRY_DISABLED: 'true', USE_TGREP: 'false',
  };
}

function inside(parent: string, child: string) {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
}

async function linuxRuntime(authenticate: boolean) {
  const arena = await realpath(join(homedir(), 'arena/c4'));
  const installed = await realpath(join(arena, 'c4-tools'));
  const path = await realpath(join(installed, 'node_modules/.bin/copilot'));
  const scratch = process.env.C4_RUNTIME_DIR;
  if (!scratch || !isAbsolute(scratch) || !inside(arena, installed) || !inside(installed, path)) {
    throw new ModelUnavailable();
  }
  await access(path, constants.X_OK);
  async function privateDirectory(input: string) {
    if (!isAbsolute(input)) throw new ModelUnavailable();
    const dir = await realpath(input);
    const info = await stat(dir);
    if (dir === arena || !inside(arena, dir) || !info.isDirectory() ||
        info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o700) throw new ModelUnavailable();
    return dir;
  }
  const parent = await privateDirectory(scratch);
  if (!authenticate) return { parent, path };
  const source = process.env.C4_COPILOT_AUTH_SOURCE;
  const login = process.env.C4_COPILOT_LOGIN_DIR;
  if (source === 'arena-existing') {
    const account = userInfo();
    if (login !== undefined || account.username !== 'copilot-dev' ||
        await realpath(account.homedir) !== await realpath(homedir())) throw new ModelUnavailable('authentication configuration');
    const ghConfig = join(await realpath(account.homedir), '.config/gh');
    const [ghDirectory, ghIndex, ghExecutable] = await Promise.all([
      lstat(ghConfig), lstat(join(ghConfig, 'hosts.yml')), lstat('/usr/bin/gh'),
    ]);
    if (await realpath(ghConfig) !== ghConfig || !ghDirectory.isDirectory() ||
        ghDirectory.uid !== account.uid || ghDirectory.gid !== account.gid || (ghDirectory.mode & 0o002) !== 0 ||
        !ghIndex.isFile() || ghIndex.uid !== account.uid || (ghIndex.mode & 0o7777) !== 0o600 ||
        !ghExecutable.isFile() || ghExecutable.uid !== 0 || (ghExecutable.mode & 0o022) !== 0) {
      throw new ModelUnavailable('authentication configuration');
    }
    const sessionRuntime = `/run/user/${account.uid}`;
    const socket = join(sessionRuntime, 'bus');
    const address = `unix:path=${socket}`;
    if (process.env.XDG_RUNTIME_DIR !== sessionRuntime || process.env.DBUS_SESSION_BUS_ADDRESS !== address) {
      throw new ModelUnavailable('authentication configuration');
    }
    const [sessionInfo, socketInfo] = await Promise.all([lstat(sessionRuntime), lstat(socket)]);
    if (!sessionInfo.isDirectory() || sessionInfo.uid !== account.uid || (sessionInfo.mode & 0o7777) !== 0o700 ||
        !socketInfo.isSocket() || socketInfo.uid !== account.uid) throw new ModelUnavailable('authentication configuration');
    const node = await realpath(process.execPath);
    const loader = await realpath('/lib64/ld-linux-x86-64.so.2');
    return { parent, path, guard: { installed, node, loader, provider: {
      GH_CONFIG_DIR: ghConfig, XDG_RUNTIME_DIR: sessionRuntime, DBUS_SESSION_BUS_ADDRESS: address,
    } } };
  }
  throw new ModelUnavailable('authentication configuration');
}

const restrictedWrites = 'write-file,remove-dir,remove-file,make-char,make-dir,make-reg,make-sock,make-fifo,make-block,make-sym,refer,truncate';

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

async function requireSignIn(client: CopilotClient, expected?: 'gh-cli') {
  const status = await client.getAuthStatus();
  if (status.isAuthenticated !== true || (expected && status.authType !== expected)) throw new ModelUnavailable();
}

async function openRestricted(authenticate: boolean, signal: AbortSignal) {
  if (process.platform !== 'win32' && process.platform !== 'linux') throw new ModelUnavailable();
  const linux = process.platform === 'linux' ? await linuxRuntime(authenticate).catch(error => {
    throw error instanceof ModelUnavailable ? error : new ModelUnavailable('Linux CLI or private runtime setup');
  }) : undefined;
  const parent = linux?.parent ?? await realpath(tmpdir());
  const checkout = await realpath(process.cwd());
  if (inside(checkout, parent)) {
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
    const lookup = linux ? undefined : spawnSync('where.exe', ['copilot.exe'], {
      cwd: workspace, encoding: 'utf8', timeout: 5_000, windowsHide: true,
    });
    const path = linux?.path ?? lookup?.stdout?.trim().split(/\r?\n/, 1)[0];
    if ((lookup && lookup.status !== 0) || !path || !isAbsolute(path)) throw new ModelUnavailable();
    signal.throwIfAborted();
    const guard = linux && 'guard' in linux ? linux.guard : undefined;
    const args = ['--disable-builtin-mcps', '--no-custom-instructions', '--no-ask-user', '--sync-session=off',
      ...(linux ? ['--log-dir', join(root, 'logs')] : [])];
    client = new CopilotClient({
      mode: 'empty', github: { useLoggedInUser: authenticate }, observability: { logLevel: 'none' },
      runtime: RuntimeConnection.forSpawnedStdio({
        // Runtime state stays disposable; only the explicit provider reads
        // the arena account's existing gh configuration in place.
        path: guard ? '/usr/bin/setpriv' : path, workingDirectory: workspace,
        baseDirectory: state,
        env: { ...runtimeEnv(root), ...(guard ? {
          ...guard.provider, PATH: '/usr/bin',
        } : {}) },
        // The arena credential is read in place. The CLI and its descendants
        // cannot use path-based filesystem writes beyond this disposable root.
        args: guard ? [
          '--no-new-privs', '--landlock-access', `fs:${restrictedWrites},execute`,
          '--landlock-rule', `path-beneath:${restrictedWrites}:${root}`,
          '--landlock-rule', 'path-beneath:write-file:/dev/null',
          '--landlock-rule', `path-beneath:execute:${guard.installed}`,
          '--landlock-rule', `path-beneath:execute:${guard.node}`,
          '--landlock-rule', `path-beneath:execute:${guard.loader}`,
          '--landlock-rule', 'path-beneath:execute:/usr/bin/gh',
          '--', guard.node, path, ...args,
        ] : args,
      }),
    });
    signal.addEventListener('abort', onAbort, { once: true });
    stage = 'handshake';
    await client.start();
    const status = await client.getStatus();
    if (status.version !== '1.0.129' || status.protocolVersion !== 4) throw new ModelUnavailable();
    stage = 'authentication';
    if (authenticate) await requireSignIn(client, guard ? 'gh-cli' : undefined);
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

type RestrictedConnection = Pick<Awaited<ReturnType<typeof openRestricted>>, 'retire'> & {
  session: { sendAndWait(input: { prompt: string }, timeout: number): Promise<{ data: { content?: unknown } } | undefined> };
};

// Shared transport adapter for real and independently injected SDK clients.
export function createRestrictedProvider(open: (signal: AbortSignal) => Promise<RestrictedConnection>): ModelAdapter {
  let cleanupFailed = false;
  return {
    async open(signal) {
      if (cleanupFailed) throw new ModelUnavailable();
      let restricted;
      try {
        restricted = await open(signal);
      } catch (error) {
        if (error instanceof ModelCleanupFailed) cleanupFailed = true;
        throw new ModelUnavailable();
      }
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
          }
        },
      };
    },
  };
}

export function createHostedBindings(source: 'arena-existing' | undefined): ReadonlyMap<string, ModelAdapter> {
  return source === 'arena-existing'
    ? new Map([['alice', createRestrictedProvider(signal => openRestricted(true, signal))]]) : new Map();
}

export function createCopilotAdapter(): ModelAdapter {
  let slot = Promise.resolve();
  const provider = createRestrictedProvider(signal => openRestricted(true, signal));
  return {
    async open(signal) {
      const previous = slot;
      const release = Promise.withResolvers<void>();
      slot = release.promise;
      await previous;
      try {
        signal.throwIfAborted();
        const context = await provider.open(signal);
        return {
          send: context.send,
          async retire() {
            try {
              await context.retire();
            } finally {
              release.resolve();
            }
          },
        };
      } catch {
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

export async function qualifyHostedLogin(signal: AbortSignal) {
  if (process.platform !== 'linux') throw new ModelUnavailable();
  const restricted = await openRestricted(true, signal);
  await restricted.retire();
}
