// Standalone qualification only: run in the inspected rootless container, never in the app.
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CopilotClient, RuntimeConnection } from '@microsoft/copilot-sdk';
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-jsonrpc/node';

const cli = '/probe/copilot';
const sentinel = 'c4-offline-synthetic-input';
const ambient = 'c4-offline-ambient-input';
const tokenSlot = 'COPILOT_SDK_AUTH_TOKEN';
let stage = 'container and probe inputs';
const workspace = (root: string) => join(root, 'work');
const environment = (root: string) => ({
  PATH: '/usr/local/bin:/usr/bin',
  HOME: join(root, 'home'), TMPDIR: join(root, 'tmp'), XDG_CONFIG_HOME: join(root, 'config'),
  XDG_CACHE_HOME: join(root, 'cache'), XDG_DATA_HOME: join(root, 'data'),
  XDG_STATE_HOME: join(root, 'state'), GH_CONFIG_DIR: join(root, 'gh'),
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  COPILOT_TELEMETRY_DISABLED: 'true', COPILOT_MCP_TOOL_CACHE: 'false',
});

function requireCheck(result: boolean) {
  if (!result) throw new Error('offline check failed');
}

async function observeLaunch(root: string, explicit: boolean, real: boolean, args: string[]) {
  const allowed = { ...environment(root), COPILOT_HOME: join(root, 'home'), COPILOT_DISABLE_KEYTAR: '1',
    ...(explicit ? { [tokenSlot]: sentinel } : {}) };
  requireCheck(Object.keys(process.env).every(key => Object.hasOwn(allowed, key)));
  requireCheck(Object.entries(allowed).every(([key, value]) => process.env[key] === value));
  requireCheck(process.cwd() === workspace(root));
  requireCheck(args.filter(arg => arg === '--no-auto-login').length === 1);
  requireCheck(!args.some(arg => arg.includes(sentinel) || arg.includes(ambient)));
  const authFlag = args.indexOf('--auth-token-env');
  requireCheck(explicit ? authFlag >= 0 && args[authFlag + 1] === tokenSlot : authFlag === -1);
  if (!real) {
    const connection = createMessageConnection(new StreamMessageReader(process.stdin), new StreamMessageWriter(process.stdout));
    connection.onRequest('connect', () => ({ protocolVersion: 4 }));
    connection.onRequest('status.get', () => ({ version: '1.0.129', protocolVersion: 4 }));
    connection.onRequest('auth.getStatus', () => ({ isAuthenticated: false }));
    connection.onRequest('runtime.shutdown', () => ({}));
    connection.listen();
    return;
  }
  const child = spawn(cli, args, { env: allowed, stdio: ['inherit', 'inherit', 'ignore'] });
  process.once('SIGTERM', () => child.kill('SIGTERM'));
  process.exitCode = await new Promise<number>(resolve => {
    child.once('error', () => resolve(1));
    child.once('exit', (code, signal) => resolve(code ?? (signal === 'SIGTERM' ? 0 : 1)));
  });
}

async function probe(explicit: boolean, real: boolean) {
  const root = await mkdtemp('/scratch/c4-t14-');
  let client: CopilotClient | undefined;
  try {
    stage = 'private runtime setup';
    const env = environment(root);
    await Promise.all([workspace(root), env.HOME, env.TMPDIR, env.XDG_CONFIG_HOME,
      env.XDG_CACHE_HOME, env.XDG_DATA_HOME, env.XDG_STATE_HOME, env.GH_CONFIG_DIR].map(dir => mkdir(dir, { mode: 0o700 })));
    client = new CopilotClient({
      mode: 'empty', github: { useLoggedInUser: false, ...(explicit ? { token: sentinel } : {}) },
      observability: { logLevel: 'none' },
      runtime: RuntimeConnection.forSpawnedStdio({
        path: process.execPath, args: [fileURLToPath(import.meta.url), 'child', root,
          explicit ? 'explicit' : 'absent', real ? 'real' : 'synthetic',
          '--disable-builtin-mcps', '--no-custom-instructions', '--no-ask-user', '--sync-session=off',
          '--log-dir', join(root, 'logs')],
        env, workingDirectory: workspace(root), baseDirectory: env.HOME,
      }),
    });
    stage = 'SDK startup';
    await client.start();
    stage = 'CLI version and protocol';
    const { version, protocolVersion } = await client.getStatus();
    requireCheck(version === '1.0.129' && protocolVersion === 4);
    stage = 'CLI authentication status';
    const auth = await client.getAuthStatus();
    const category = auth.authType === 'env' || auth.authType === 'token' ? auth.authType :
      auth.authType === undefined ? 'none' : 'other';
    stage = 'SDK shutdown';
    const errors = await client.stop();
    requireCheck(errors.length === 0);
    client = undefined;
    return `${real ? 'CLI 1.0.129' : 'Synthetic CLI'} protocol 4; slot=${explicit ? 'checked' : 'absent'}; authenticated=${auth.isAuthenticated === true}; label=${category}`;
  } finally {
    await client?.stop();
    await rm(root, { force: true, recursive: true });
  }
}

async function main() {
  if (process.argv[2] === 'child') {
    const [, , , root, mode, target, ...args] = process.argv;
    requireCheck(root.startsWith('/scratch/c4-t14-') && (mode === 'explicit' || mode === 'absent'));
    requireCheck(target === 'real' || target === 'synthetic');
    await observeLaunch(root, mode === 'explicit', target === 'real', args);
    return;
  }
  requireCheck(process.platform === 'linux' && process.getuid?.() === 10001 &&
    (await readdir('/sys/class/net')).join(',') === 'lo' && process.env.HOME === '/scratch');
  const mode = process.argv[2];
  requireCheck(mode === '--real' || mode === '--synthetic');
  if (mode === '--real') {
    stage = 'prepared executable and GNU interpreter';
    await access(cli, constants.X_OK);
    if (!await access('/lib64/ld-linux-x86-64.so.2', constants.X_OK).then(() => true, () => false)) {
      console.error('Prepared CLI unavailable: pinned container lacks the GNU ELF interpreter');
      process.exitCode = 1;
      return;
    }
  }
  // Deliberately contaminate the parent only; the wrapper refuses every unexpected child key.
  Object.assign(process.env, { [tokenSlot]: ambient, GH_TOKEN: ambient, GITHUB_TOKEN: ambient,
    DBUS_SESSION_BUS_ADDRESS: ambient, HTTPS_PROXY: ambient, NODE_OPTIONS: ambient });
  console.log(await probe(false, mode === '--real'));
  console.log(await probe(true, mode === '--real'));
  stage = 'scratch cleanup';
  requireCheck((await readdir('/scratch')).length === 0);
  console.log('Offline launch and shutdown passed; no session send or source proof');
}

const deadline = process.argv[2] === 'child' ? undefined : setTimeout(() => {
  process.exitCode = 1;
  process.exit();
}, 25_000);
try {
  await main();
} catch {
  if (process.argv[2] !== 'child') console.error(`Offline transport probe failed at ${stage}`);
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
}
