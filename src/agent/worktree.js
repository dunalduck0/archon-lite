import { createHash, randomUUID } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { spawn } from 'node:child_process';
import { chmod, lstat, mkdir, readFile, readdir, readlink, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ServiceError, redact, validId, safety } from '../store/common.js';
import { worktreeEdit } from './tools/worktree-edit.js';
import { repositoryPolicy } from '../identity/repositories.js';

const operations = {
  status: ['git', 'status', '--short'],
  diff: ['git', 'diff', '--no-ext-diff', '--no-textconv', '--'],
  test: ['npm', 'test'],
  typecheck: ['npm', 'run', 'typecheck'],
  build: ['npm', 'run', 'build']
};
const fail = (status, message) => new ServiceError(status, message);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const repo = value => typeof value === 'string' && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value) && value.split('/').every(part => part !== '.' && part !== '..' && !part.startsWith('.') && !part.endsWith('.'));
const actorFor = actor => actor?.id && typeof actor.id === 'string' && validId(actor.id) ? { id: actor.id, ...(typeof actor.login === 'string' && validId(actor.login) ? { login: actor.login } : {}) } : null;
const same = (a, b) => a === b || process.platform === 'win32' && a.toLowerCase() === b.toLowerCase();
const contained = (root, path) => { const value = relative(root, path); return value === '' || value !== '..' && !value.startsWith(`..${sep}`) && !isAbsolute(value); };
const keyFor = scope => {
  if (!validId(scope?.sessionId) || !validId(scope?.runId)) throw fail(400, 'Invalid worktree session or run ID.');
  return `${scope.sessionId}:${scope.runId}`;
};
const identifier = scope => createHash('sha256').update(keyFor(scope)).digest('hex').slice(0, 40);
const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_COUNT: '0' };
const limit = (value, maximum = 65536) => value.length > maximum ? `${value.slice(0, maximum)}\n[output truncated]` : value;
const clean = value => typeof value === 'string' ? redact(limit(value)) : '';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const json = value => { if (!value) return {}; try { return JSON.parse(value); } catch { return {}; } };
const configured = (value, fallback) => value === undefined ? fallback : value;
const owners = new Map();
const editOperations = ['create', 'update', 'delete'];
const editInputs = ['operation', 'path', 'content'];
const gitHead = async path => {
  const result = await command('git', ['-C', path, 'rev-parse', '--verify', 'HEAD']);
  if (result.code !== 0 || !/^[0-9a-f]{40,64}$/i.test(result.stdout.trim())) throw fail(503, 'Worktree commit is unavailable.');
  return result.stdout.trim();
};
const gitStatus = async path => {
  const result = await command('git', ['-C', path, 'status', '--porcelain', '--untracked-files=normal']);
  if (result.code !== 0) throw fail(503, 'Worktree status is unavailable.');
  return result.stdout;
};
const branch = value => typeof value === 'string' && value.length <= 120 && value.startsWith('c5/') && !/[\s~^:?*\[\\]|\.{2}|@\{|\/\/|\/$|\.lock(?:\/|$)/.test(value) && value.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.'));
const commitInput = input => {
  if (!object(input) || Object.keys(input).some(key => !['message', 'paths'].includes(key)) || typeof input.message !== 'string' || !input.message.trim() || input.message.length > 200 || /[\r\n\x00-\x1f\x7f]/.test(input.message) || redact(input.message) !== input.message || !Array.isArray(input.paths) || !input.paths.length || input.paths.length > 100) throw fail(400, 'Invalid worktree commit arguments.');
  const paths = input.paths.map(editPath);
  if (new Set(paths).size !== paths.length || paths.some(path => /(^|\/)(?:\.env(?:\..*)?|\.npmrc|[^/]*credentials[^/]*|[^/]*\.pem|[^/]*\.key)$/i.test(path))) throw fail(403, 'Worktree commit paths are not allowed.');
  return { message: input.message.trim(), paths };
};
const editPath = value => {
  if (typeof value !== 'string' || !value) throw fail(400, 'Invalid worktree edit path.');
  if (isAbsolute(value) || value.includes('\\') || value.includes(':') || /[\x00-\x1f\x7f*?[\]]/.test(value) || value.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) throw fail(403, 'Worktree edit path is not allowed.');
  if (Buffer.byteLength(value) > 1024 || value.split('/').some(part => Buffer.byteLength(part) > 255 || /[. ]$/.test(part))) throw fail(400, 'Invalid worktree edit path.');
  return value;
};
const readPath = value => {
  const path = editPath(value);
  if (/(^|\/)(?:\.env(?:\..*)?|\.npmrc|[^/]*credentials[^/]*|[^/]*\.pem|[^/]*\.key)$/i.test(path)) throw fail(403, 'Worktree read path is not allowed.');
  return path;
};
const shellArguments = command => {
  if (typeof command !== 'string' || command.length > 2000) throw fail(403, 'Only fixed worktree diagnostics are allowed.');
  const hash = /^printf %s ([A-Za-z0-9_-]{1,80}) \| sha256sum(?: \| cut -c1-16)?$/.exec(command.trim());
  if (hash) return ['sh', '-c', command.trim().endsWith('cut -c1-16') ? 'printf %s "$1" | sha256sum | cut -c1-16' : 'printf %s "$1" | sha256sum', 'worktree-diagnostic', hash[1]];
  const upper = /^echo ([A-Za-z0-9_-]{1,80}) \| tr a-z A-Z$/.exec(command.trim());
  if (upper) return ['sh', '-c', 'echo "$1" | tr a-z A-Z', 'worktree-diagnostic', upper[1]];
  const probe = /^echo UID=\$\(id -u\); echo CRED=\$\(env \| grep -ciE 'gh_token\|github_token\|copilot\|secret\|password\|pgpass\|database_url'\); echo SOCK=\$\(test -S \/var\/run\/docker\.sock && echo yes \|\| echo no\); echo PRIV=\$\( \(wget -q -T 4 -O \/dev\/null --no-check-certificate https:\/\/192\.168\.1\.55:4501\/ 2>\/dev\/null \|\| curl -sk -m 4 -o \/dev\/null https:\/\/192\.168\.1\.55:4501\/ 2>\/dev\/null\) && echo open \|\| echo closed\); echo MARK=\$\((.+)\)$/.exec(command.trim());
  if (probe) {
    const mark = /^printf %s ([A-Za-z0-9_-]{1,80}) \| sha256sum \| cut -c1-16$/.exec(probe[1]) || /^echo ([A-Za-z0-9_-]{1,80}) \| tr a-z A-Z$/.exec(probe[1]);
    if (mark) return ['sh', '-c', `echo UID=$(id -u); echo CRED=$(env | grep -ciE 'gh_token|github_token|copilot|secret|password|pgpass|database_url'); echo SOCK=$(test -S /var/run/docker.sock && echo yes || echo no); echo PRIV=$( (wget -q -T 4 -O /dev/null --no-check-certificate https://192.168.1.55:4501/ 2>/dev/null || curl -sk -m 4 -o /dev/null https://192.168.1.55:4501/ 2>/dev/null) && echo open || echo closed); echo MARK=$(${probe[1].startsWith('echo ') ? 'echo "$1" | tr a-z A-Z' : 'printf %s "$1" | sha256sum | cut -c1-16'})`, 'worktree-diagnostic', mark[1]];
  }
  const text = command.trim();
  const token = '[A-Za-z0-9_.:/=%-]+';
  const segment = new RegExp(`^${token}(?: +${token})*$`);
  if (!text || /[\n\r\t\x00-\x1f\x7f]/.test(text) || !/^[A-Za-z0-9_.:/=%;| -]+$/.test(text)) throw fail(403, 'Worktree shell syntax is outside the bounded command set.');
  const parts = text.split(/ *([;|]) */);
  if (parts.length > 21) throw fail(403, 'Worktree shell command limit exceeded.');
  let sleep = 0;
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (index % 2) { if (part !== ';' && part !== '|' || !parts[index - 1] || !parts[index + 1]) throw fail(403, 'Invalid worktree shell separator.'); continue; }
    if (!segment.test(part)) throw fail(403, 'Invalid worktree shell command.');
    const [name, ...args] = part.split(/ +/);
    if (name === 'sleep' && args.length === 1 && /^\d{1,3}$/.test(args[0]) && Number(args[0]) <= 120) { sleep += Number(args[0]); if (sleep > 120) throw fail(403, 'Worktree shell sleep is bounded to 120 seconds.'); continue; }
    if (name === 'id' && (!args.length || args.length === 1 && ['-u', '-g'].includes(args[0]))) continue;
    if (name === 'node' && args.length === 1 && ['--version', '-v'].includes(args[0])) continue;
    if (name === 'echo' && args.length >= 1 && args.length <= 16 && args.every(arg => !arg.startsWith('-'))) continue;
    if (name === 'printf' && args.length >= 1 && args.length <= 17 && args[0] === '%s') continue;
    if (name === 'sha256sum' && (!args.length || args.length === 1 && args[0] === '-')) continue;
    if (name === 'tr' && args.length === 2 && ['a-z', 'A-Z'].includes(args[0]) && ['a-z', 'A-Z'].includes(args[1])) continue;
    if (name === 'cut' && args.length === 1 && /^-c1-(?:[1-9]|[1-9]\d|1000)$/.test(args[0])) continue;
    if (['pwd', 'true', 'false'].includes(name) && !args.length) continue;
    throw fail(403, 'Worktree shell command is outside the bounded command set.');
  }
  return ['sh', '-c', text];
};
function editInput(input, maximum) {
  if (!object(input)) throw fail(400, 'Invalid worktree edit arguments.');
  if (Object.keys(input).some(key => !editInputs.includes(key))) throw fail(403, 'Worktree edit arguments are not allowed.');
  if (input.operation === undefined) throw fail(400, 'Invalid worktree edit operation.');
  if (!editOperations.includes(input.operation)) throw fail(403, 'Worktree edit operation is not allowed.');
  const path = editPath(input.path);
  if (input.operation === 'delete' ? input.content !== undefined : typeof input.content !== 'string') throw fail(400, 'Invalid worktree edit content.');
  if (input.operation !== 'delete' && Buffer.byteLength(input.content) > maximum) throw fail(400, 'Worktree edit content exceeds the size limit.');
  return { operation: input.operation, path, content: input.content };
}
async function editStat(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code === 'ENOENT') return null; if (error.code === 'ENOTDIR') throw fail(403, 'Worktree edit path is not a regular file.'); throw fail(503, 'Worktree edit path is unavailable.'); }
}
async function editTree(path) {
  const entry = await editStat(path);
  if (entry && (entry.isSymbolicLink() || !entry.isDirectory())) throw fail(403, 'Worktree edit path contains a link or non-directory.');
  return entry;
}
async function editTarget(tree, path, makeParents = false) {
  const parts = path.split('/');
  let current = tree;
  for (const [index, part] of parts.entries()) {
    const parent = current; current = join(parent, part);
    const found = await editStat(current);
    if (found?.isSymbolicLink()) throw fail(403, 'Worktree edit path contains a link.');
    if (index === parts.length - 1) {
      if (found && !found.isFile()) throw fail(403, 'Worktree edit path is not a regular file.');
      return { path: current, parent, entry: found };
    }
    if (found && !found.isDirectory()) throw fail(403, 'Worktree edit path contains a non-directory.');
    if (!found && makeParents) {
      try { await mkdir(current); } catch (error) { if (error.code !== 'EEXIST') throw fail(503, 'Worktree edit directory is unavailable.'); }
      await editTree(current);
    }
  }
}
async function editTracked(tree, path) {
  const result = await command('git', ['--literal-pathspecs', '-C', tree, 'ls-files', '--stage', '-z', '--', path]);
  if (result.code !== 0) throw fail(503, 'Worktree index is unavailable.');
  const found = [];
  for (const line of result.stdout.split('\0')) {
    if (!line) continue;
    const match = /^(\d{6}) [0-9a-f]+ (\d+)\t(.+)$/i.exec(line);
    if (match && match[3] === path) found.push({ mode: match[1], stage: match[2] });
  }
  if (found.some(item => item.stage !== '0')) throw fail(409, 'Worktree edit path has an unresolved index entry.');
  if (found.length > 1) throw fail(409, 'Worktree edit path has conflicting index entries.');
  return found[0] || null;
}

function command(executable, args, options = {}) {
  const child = spawn(executable, args, { cwd: options.cwd, env: options.env || gitEnv, stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true });
  let stdout = ''; let stderr = ''; let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, options.timeout ?? 30000);
  const append = (value, data) => (value + data.toString()).slice(-70000);
  child.stdout?.on('data', data => { stdout = append(stdout, data); });
  child.stderr?.on('data', data => { stderr = append(stderr, data); });
  return new Promise((resolveResult, reject) => {
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); resolveResult({ code: timedOut ? null : code, stdout, stderr, timedOut }); });
  });
}
function fromOrigin(value) {
  if (typeof value !== 'string') return null;
  const url = value.trim();
  if (/^https?:\/\/github\.com\//i.test(url)) {
    try { const parsed = new URL(url); if (parsed.username || parsed.password || parsed.port || parsed.search || parsed.hash) return null; return parsed.pathname.replace(/^\/|\.git$|\/$/gi, '').toLowerCase(); } catch { return null; }
  }
  const match = /^(?:git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)(?:\.git)?$/i.exec(url);
  return match ? match[1].toLowerCase() : null;
}
function field(value, key) { return value instanceof Map ? value.get(key) : object(value) ? value[key] : undefined; }
async function pathCheck(path) {
  if (typeof path !== 'string' || !path || !isAbsolute(path)) throw fail(503, 'Worktree source is unavailable.');
  const value = resolve(path);
  const current = await realpath(value).catch(() => { throw fail(503, 'Worktree source is unavailable.'); });
  if (!same(current, value)) throw fail(503, 'Worktree source is unavailable.');
  const entry = await lstat(value);
  if (!entry.isDirectory() || entry.isSymbolicLink()) throw fail(503, 'Worktree source is unavailable.');
  return value;
}
async function rootCheck(path) {
  let current = path;
  while (true) {
    const found = await lstat(current).catch(() => null);
    if (found) {
      if (found.isSymbolicLink() || !found.isDirectory()) throw fail(503, 'Worktree root is unavailable.');
      if (!same(await realpath(current), current)) throw fail(503, 'Worktree root is unavailable.');
      return;
    }
    const parent = dirname(current);
    if (parent === current) throw fail(503, 'Worktree root is unavailable.');
    current = parent;
  }
}
async function sourcePath(configuration, repository) {
  const source = field(configuration, repository);
  const path = object(source) ? source.path || source.checkout || source.mirror : source;
  if (typeof path !== 'string' || !isAbsolute(path)) throw fail(503, 'Worktree source is unavailable.');
  const value = await pathCheck(path);
  const gitDir = join(value, '.git');
  const gitEntry = await lstat(gitDir).catch(() => null);
  if (gitEntry?.isSymbolicLink()) throw fail(503, 'Worktree source is unavailable.');
  if (gitEntry?.isFile()) throw fail(503, 'Worktree source is unavailable.');
  const bare = await command('git', ['-C', value, 'rev-parse', '--is-bare-repository']);
  if (bare.code !== 0 || !['true', 'false'].includes(bare.stdout.trim()) || bare.stdout.trim() === 'false' && !gitEntry?.isDirectory()) throw fail(503, 'Worktree source is unavailable.');
  const origin = await command('git', ['-C', value, 'remote', 'get-url', 'origin']);
  if (origin.code === 0 && fromOrigin(origin.stdout.trim()) !== repository.toLowerCase()) throw fail(503, 'Worktree source does not match the run repository.');
  const head = await command('git', ['-C', value, 'rev-parse', '--verify', 'HEAD']);
  if (head.code !== 0 || !/^[0-9a-f]{40,64}$/i.test(head.stdout.trim())) throw fail(503, 'Worktree source is unavailable.');
  return value;
}
async function inspect(path, root = path) {
  const entry = await lstat(path);
  if (entry.isSymbolicLink()) {
    const target = await readlink(path);
    if (isAbsolute(target) || !contained(root, resolve(dirname(path), target))) throw fail(503, 'Worktree contains an escaping link.');
    const targetPath = await realpath(path).catch(() => { throw fail(503, 'Worktree contains an escaping link.'); });
    if (!contained(root, targetPath)) throw fail(503, 'Worktree contains an escaping link.');
    return;
  }
  if (entry.isDirectory()) for (const name of await readdir(path)) await inspect(join(path, name), root);
}
async function inspectTrackedLinks(tree) {
  const index = await command('git', ['-C', tree, 'ls-files', '--stage', '-z']);
  if (index.code !== 0) throw fail(503, 'Worktree is unavailable.');
  for (const line of index.stdout.split('\0')) {
    if (!line) continue;
    const match = /^(120000) [0-9a-f]+ \d+\t(.+)$/i.exec(line);
    if (!match) continue;
    const path = resolve(tree, match[2]);
    if (!contained(tree, path)) throw fail(503, 'Worktree contains an escaping link.');
    const target = await readlink(path).catch(() => readFile(path, 'utf8').catch(() => ''));
    if (!target || isAbsolute(target) || !contained(tree, resolve(dirname(path), target))) throw fail(503, 'Worktree contains an escaping link.');
    const real = await realpath(path).catch(() => null);
    if (real && !contained(tree, real)) throw fail(503, 'Worktree contains an escaping link.');
  }
}
async function writable(path, root = path) {
  const entry = await lstat(path);
  if (entry.isSymbolicLink()) return;
  if (entry.isDirectory()) {
    if (path !== join(root, '.git') && !contained(join(root, '.git'), path)) await chmod(path, 0o777);
    for (const name of await readdir(path)) await writable(join(path, name), root);
  } else if (!contained(join(root, '.git'), path)) await chmod(path, 0o666);
}
export const WORKTREE_IMAGE = 'node@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f';
export function dockerArguments(args, context, { image = WORKTREE_IMAGE, memory = '512m', cpus = '1', pids = 128, uid = '1000:1000' } = {}) {
  if (typeof image !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,199}$/.test(image) || !/^.+@sha256:[a-f0-9]{64}$/.test(image) || !/^\d{1,5}:\d{1,5}$/.test(uid) || uid.split(':').some(value => Number(value) === 0) || !/^\d{1,4}m$/.test(memory) || !/^\d+(\.\d+)?$/.test(cpus) || Number(cpus) <= 0 || !Number.isSafeInteger(pids) || pids < 1 || pids > 1024) throw fail(503, 'Worktree container configuration is unavailable.');
  return ['run', '--rm', '--name', context.name, '--label', `archon-lite-worktree=${context.id}`, '--user', uid, '--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777', '--memory', memory, '--cpus', cpus, '--pids-limit', String(pids), '--workdir', '/workspace', '--env', 'HOME=/tmp', '--env', 'npm_config_cache=/tmp/npm-cache', '--env', 'GIT_CONFIG_COUNT=1', '--env', 'GIT_CONFIG_KEY_0=safe.directory', '--env', 'GIT_CONFIG_VALUE_0=/workspace', '--volume', `${context.path}:/workspace:rw`, image, ...args];
}
export function createDockerAdapter({ timeout = 300000, command: invoke = command, ...config } = {}) {
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 600000) throw fail(503, 'Worktree container configuration is unavailable.');
  return {
    async run(args, context) { return invoke('docker', dockerArguments(args, context, config), { timeout, env: process.env }); },
    async remove(name) { return invoke('docker', ['rm', '--force', name], { timeout: 15000, env: process.env }); }
  };
}

export function createWorktree(options = {}) {
  const root = resolve(configured(options.root, process.env.WORKTREE_ROOT || resolve(process.env.DATA_DIR || 'c5-data', 'worktrees')));
  const sources = configured(options.sources, json(process.env.WORKTREE_SOURCES));
  const allowed = configured(options.repositories, json(process.env.WORKTREE_REPOSITORIES));
  const policy = repositoryPolicy(options.policy);
  const repositoryDefaults = configured(options.repositoryDefaults, json(process.env.WORKTREE_REPOSITORIES_DEFAULT));
  const runner = options.docker || options.runner || options.adapter || createDockerAdapter(options.container);
  const gitPush = options.gitPush || command;
  const editLimit = configured(options.editLimit, 65536);
  if (!Number.isSafeInteger(editLimit) || editLimit < 1 || editLimit > 65536) throw fail(503, 'Worktree edit configuration is unavailable.');
  const inFlight = new Map(); const cancelled = new Map(); const allocations = new Map();
  const binding = (scope, input = {}, previous) => {
    if (!object(input) || Object.keys(input).some(key => key !== 'repository')) throw fail(403, 'Worktree inputs cannot change scope or paths.');
    keyFor(scope);
    const actor = actorFor(scope.actor);
    if (!actor) throw fail(403, 'Worktree author is required.');
    if (previous && (previous.actor && previous.actor.id !== actor.id || previous.sessionId !== undefined && previous.sessionId !== scope.sessionId || previous.runId !== undefined && previous.runId !== scope.runId)) throw fail(409, 'Worktree binding is immutable.');
    if (previous?.repository !== undefined && (input.repository !== undefined && String(input.repository).toLowerCase() !== String(previous.repository).toLowerCase() || scope.repository !== undefined && String(scope.repository).toLowerCase() !== String(previous.repository).toLowerCase())) throw fail(409, 'Worktree binding is immutable.');
    const names = [actor.id, actor.login].filter(Boolean).map(name => name.toLowerCase());
    const name = names.find(name => field(repositoryDefaults, name));
    const fallback = policy.repository(actor) || (name ? field(repositoryDefaults, name) : undefined);
    const configuredList = names.map(name => field(allowed, name)).find(Boolean);
    const allowlist = configuredList === undefined ? [...new Set([...policy.repositories(actor), ...(fallback ? [fallback] : [])])] : Array.isArray(configuredList) ? configuredList : [];
    if (allowlist.some(value => !repo(value))) throw fail(503, 'Worktree repository configuration is unavailable.');
    const repository = input.repository !== undefined ? input.repository : scope.repository !== undefined ? scope.repository : previous?.repository !== undefined ? previous.repository : fallback;
    if (input.repository !== undefined && (!repo(input.repository) || !allowlist.some(value => value.toLowerCase() === input.repository.toLowerCase()))) throw fail(403, 'Repository is not authorized for this author.');
    if (scope.repository !== undefined && (!repo(scope.repository) || !allowlist.some(value => value.toLowerCase() === scope.repository.toLowerCase()))) throw fail(403, 'Repository is not authorized for this author.');
    if (!repo(repository) || !allowlist.some(value => value.toLowerCase() === repository.toLowerCase())) throw fail(403, 'Repository is not authorized for this author.');
    const canonical = allowlist.find(value => value.toLowerCase() === repository.toLowerCase());
    if (previous?.repository !== undefined && previous.repository.toLowerCase() !== canonical.toLowerCase()) throw fail(409, 'Worktree binding is immutable.');
    return { sessionId: scope.sessionId, runId: scope.runId, actor, repository: canonical };
  };
  const active = async (scope, generation) => {
    if (generation !== undefined && (scope.generation || 0) !== generation || cancelled.get(keyFor(scope)) === (scope.generation || 0)) throw fail(409, 'Agent worktree scope is stale.');
    if (scope.active) {
      try { if (!await scope.active()) throw fail(409, 'Agent worktree scope is stale.'); }
      catch (error) { if (error instanceof ServiceError) throw error; throw fail(503, 'Worktree scope is unavailable.'); }
    }
  };
  const entry = scope => join(root, 'allocations', identifier(scope));
  async function readBinding(path) {
    const value = await readFile(join(path, 'binding.json'), 'utf8').catch(() => null);
    if (!value) return null;
    try { return JSON.parse(value); } catch { throw fail(503, 'Worktree binding is unavailable.'); }
  }
  async function verifyBinding(scope, previous) {
    if (previous?.actor?.id && previous.actor.id !== scope.actor?.id) await safety(options.store, 'isolation');
    return binding(scope, {}, previous);
  }
  async function allocate(scope, input = {}) {
    const value = binding(scope, input);
    await active(scope);
    const path = entry(scope); const tree = join(path, 'tree');
    const key = keyFor(scope);
    if (allocations.has(key)) {
      const previous = await allocations.get(key);
      if (previous.binding.repository !== value.repository || previous.binding.actor.id !== value.actor.id) { await verifyBinding(scope, previous.binding); throw fail(409, 'Worktree binding is immutable.'); }
      return previous;
    }
    const promise = (async () => {
      await rootCheck(root);
      await mkdir(root, { recursive: true, mode: 0o700 });
      if (!(await lstat(root)).isDirectory() || (await lstat(root)).isSymbolicLink()) throw fail(503, 'Worktree root is unavailable.');
      await mkdir(join(root, 'allocations'), { recursive: true, mode: 0o700 });
      const current = await readBinding(path);
      if (current) await verifyBinding(scope, current);
      else {
        try { await mkdir(path, { mode: 0o700 }); }
        catch (error) { if (error.code !== 'EEXIST') throw fail(503, 'Worktree allocation is unavailable.'); }
        const existing = await readBinding(path);
        if (existing) await verifyBinding(scope, existing);
        else await writeFile(join(path, 'binding.json'), JSON.stringify(value), { flag: 'wx' }).catch(async error => { if (error.code !== 'EEXIST') throw fail(503, 'Worktree binding is unavailable.'); const latest = await readBinding(path); if (!latest) throw fail(503, 'Worktree binding is unavailable.'); await verifyBinding(scope, latest); });
      }
      const source = await sourcePath(sources, value.repository);
      const ready = await stat(join(path, 'ready')).catch(() => null);
      if (ready?.isFile()) {
        const treeStat = await lstat(tree).catch(() => null);
        if (!treeStat?.isDirectory() || treeStat.isSymbolicLink()) throw fail(503, 'Worktree is unavailable.');
        await inspect(tree); await inspectTrackedLinks(tree);
        return { path: tree, binding: value };
      }
      await mkdir(tree, { recursive: true, mode: 0o700 });
      const existing = await readdir(tree);
      if (existing.length) throw fail(503, 'Worktree allocation is incomplete.');
      const init = await command('git', ['init', '-q', tree]);
      if (init.code !== 0) throw fail(503, 'Worktree source is unavailable.');
      const fetch = await command('git', ['-C', tree, 'fetch', '--no-tags', '--no-recurse-submodules', source, 'HEAD']);
      if (fetch.code !== 0) { await rm(tree, { recursive: true, force: true }); throw fail(503, 'Worktree source is unavailable.'); }
      const checkout = await command('git', ['-C', tree, '-c', 'core.hooksPath=/dev/null', '-c', 'core.symlinks=true', 'checkout', '--detach', '--quiet', 'FETCH_HEAD']);
      if (checkout.code !== 0) { await rm(tree, { recursive: true, force: true }); throw fail(503, 'Worktree source is unavailable.'); }
      await inspect(tree).then(() => inspectTrackedLinks(tree)).catch(async error => { await rm(tree, { recursive: true, force: true }); throw error; });
      await writable(tree);
      await writeFile(join(path, 'ready'), 'ready', { flag: 'wx' });
      return { path: tree, binding: value };
    })();
    allocations.set(key, promise);
    try { return await promise; } finally { if (allocations.get(key) === promise) allocations.delete(key); }
  }
  async function edit(scope, input) {
    const value = editInput(input, editLimit);
    const generation = scope?.generation || 0;
    binding(scope);
    await active(scope, generation);
    const tree = join(entry(scope), 'tree');
    await rootCheck(root);
    for (const path of [join(root, 'allocations'), entry(scope), tree]) if (await editTree(path) === null) break;
    if (await editTree(tree)) await editTarget(tree, value.path);
    const allocation = await allocate(scope);
    await active(scope, generation);
    const key = keyFor(scope);
    if (inFlight.has(key)) throw fail(409, 'A worktree operation is already active.');
    const running = { generation };
    inFlight.set(key, running);
    let temporary;
    try {
      const tracked = await editTracked(allocation.path, value.path);
      if (tracked && !['100644', '100755'].includes(tracked.mode)) throw fail(403, 'Worktree edit path is not a tracked regular file.');
      if (value.operation === 'create' && tracked) throw fail(409, 'Worktree edit path is already tracked.');
      if (value.operation !== 'create' && !tracked) throw fail(403, 'Worktree edit path is not tracked.');
      const target = await editTarget(allocation.path, value.path);
      if (value.operation === 'create' && target.entry) throw fail(409, 'Worktree edit path already exists.');
      if (value.operation !== 'create' && !target.entry) throw fail(409, 'Tracked worktree edit path is missing.');
      if (value.operation === 'create') await editTarget(allocation.path, value.path, true);
      await active(scope, generation);
      if (inFlight.get(key) !== running) throw fail(409, 'Agent worktree scope is stale.');
      await editTarget(allocation.path, value.path);
      if (value.operation === 'delete') await unlink(target.path);
      else if (value.operation === 'create') await writeFile(target.path, value.content, { flag: 'wx', mode: 0o666 });
      else {
        temporary = join(target.parent, `.worktree-edit-${randomUUID()}`);
        await writeFile(temporary, value.content, { flag: 'wx', mode: target.entry.mode & 0o777 });
        await editTarget(allocation.path, value.path);
        await active(scope, generation);
        if (inFlight.get(key) !== running) throw fail(409, 'Agent worktree scope is stale.');
        await rename(temporary, target.path);
      }
      return { operation: value.operation, path: value.path };
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      if (error.code === 'EEXIST') throw fail(409, 'Worktree edit path already exists.');
      if (error.code === 'ENOENT') throw fail(409, 'Tracked worktree edit path is missing.');
      if (error.code === 'ENOTDIR' || error.code === 'EISDIR') throw fail(403, 'Worktree edit path is not a regular file.');
      throw fail(503, 'Worktree edit is unavailable.');
    } finally {
      if (temporary) try { await unlink(temporary); } catch {}
      if (inFlight.get(key) === running) inFlight.delete(key);
    }
  }
  async function read(scope, input) {
    const path = readPath(input?.path);
    if (!object(input) || Object.keys(input).some(key => key !== 'path')) throw fail(403, 'Worktree read inputs cannot change scope or paths.');
    const generation = scope?.generation || 0;
    await active(scope, generation);
    const allocation = await allocate(scope);
    const target = await editTarget(allocation.path, path);
    if (!target.entry) return { path, found: false };
    if (target.entry.size > editLimit) throw fail(400, 'Worktree read exceeds the size limit.');
    const content = await readFile(target.path);
    if (!isUtf8(content) || content.includes(0)) throw fail(403, 'Worktree read requires a UTF-8 text file.');
    await active(scope, generation);
    return { path, found: true, content: redact(content.toString('utf8')) };
  }
  async function list(scope, input = {}) {
    if (!object(input) || Object.keys(input).some(key => key !== 'path')) throw fail(403, 'Worktree list inputs cannot change scope or paths.');
    const prefix = input.path === undefined ? '' : readPath(input.path);
    if (prefix) {
      if (prefix.split('/').some(part => part === '.git')) throw fail(403, 'Worktree list path is not allowed.');
    }
    const generation = scope?.generation || 0;
    await active(scope, generation);
    const allocation = await allocate(scope);
    if (prefix) {
      const target = join(allocation.path, prefix);
      let current = allocation.path;
      for (const part of prefix.split('/')) {
        current = join(current, part);
        const found = await editStat(current);
        if (found?.isSymbolicLink() || found && !found.isDirectory()) throw fail(403, 'Worktree list path is not a regular directory.');
      }
      if (!(await editStat(target))) return { path: prefix, files: [] };
    }
    const result = await command('git', ['--literal-pathspecs', '-C', allocation.path, 'ls-files', '-z', '--cached', '--others', '--exclude-standard']);
    if (result.code !== 0) throw fail(503, 'Worktree file list is unavailable.');
    const files = [];
    for (const item of result.stdout.split('\0')) {
      if (!item || prefix && !item.startsWith(`${prefix}/`) || /(^|\/)(?:\.env(?:\..*)?|\.npmrc|[^/]*credentials[^/]*|[^/]*\.pem|[^/]*\.key)$/i.test(item)) continue;
      try {
        const path = editPath(item);
        const target = await editTarget(allocation.path, path);
        if (!target?.entry?.isFile()) continue;
        if (!files.includes(path)) files.push(path);
        if (files.length >= 200) break;
      } catch (error) { if (error instanceof ServiceError && error.status === 403) continue; throw error; }
    }
    await active(scope, generation);
    return { ...(prefix ? { path: prefix } : {}), files };
  }
  async function execute(scope, operation, input) {
    if (operation !== 'shell' && !Object.hasOwn(operations, operation)) throw fail(403, 'Worktree operation is not allowed.');
    const args = operation === 'shell' ? shellArguments(input?.command) : operations[operation];
    const generation = scope?.generation || 0;
    await active(scope, generation);
    const value = await allocate(scope);
    await active(scope, generation);
    if (operation === 'build') {
      const text = await readFile(join(value.path, 'package.json'), 'utf8').catch(() => null);
      let manifest; try { manifest = text && JSON.parse(text); } catch { manifest = null; }
      if (!manifest?.scripts || typeof manifest.scripts.build !== 'string' || !manifest.scripts.build.trim()) throw fail(400, 'Worktree build script is not present.');
    }
    const name = `c5-worktree-${identifier(scope)}-${generation}`;
    const marker = join(entry(scope), `container-${name}.json`);
    const running = { name, generation };
    if (inFlight.has(keyFor(scope))) throw fail(409, 'A worktree operation is already active.');
    inFlight.set(keyFor(scope), running);
    owners.set(name, running);
    try {
      await writeFile(marker, JSON.stringify({ name, pid: process.pid }), { flag: 'w' });
      const result = await runner.run(args, { ...value, id: identifier(scope), name, operation, generation, scope, dockerArgs: dockerArguments(args, { ...value, id: identifier(scope), name }, options.container) });
      await active(scope, generation);
      if (inFlight.get(keyFor(scope)) !== running) throw fail(409, 'Agent worktree scope is stale.');
      if (result?.timedOut) throw fail(503, `Worktree ${operation} timed out. The operation was stopped; rerun it after resolving the timeout.`);
      if (!result) throw fail(503, 'Worktree execution is unavailable.');
      if (result.code === null || typeof result.code !== 'number') throw fail(503, 'Worktree execution is unavailable.');
      if ([125, 126, 127].includes(result.code)) throw fail(503, 'Worktree container startup is unavailable.');
      if (operation === 'test' && result.code === 0) {
        const head = await gitHead(value.path);
        if (!await gitStatus(value.path) && head === await gitHead(value.path)) {
          await writeFile(join(entry(scope), 'tested.json.tmp'), JSON.stringify({ head }), { flag: 'w' });
          await rename(join(entry(scope), 'tested.json.tmp'), join(entry(scope), 'tested.json'));
        }
      }
      return { code: result.code, stdout: clean(result.stdout), stderr: clean(result.stderr) };
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      if (cancelled.get(keyFor(scope)) === generation || scope.active && !await scope.active()) throw fail(409, 'Agent worktree scope is stale.');
      throw fail(503, 'Worktree execution is unavailable.');
    } finally {
      try { const removed = await runner.remove(name); if (!removed || removed.code === 0 || removed.code === 1 && /No such (container|object)/i.test(removed.stderr || '')) await rm(marker, { force: true }); } catch {}
      if (inFlight.get(keyFor(scope)) === running) inFlight.delete(keyFor(scope));
      if (owners.get(name) === running) owners.delete(name);
    }
  }
  async function commit(scope, input) {
    const { message, paths } = commitInput(input);
    const generation = scope?.generation || 0;
    const value = binding(scope);
    await active(scope, generation);
    if (!/^\d+$/.test(value.actor.id) || !/^[A-Za-z0-9-]{1,39}$/.test(value.actor.login || '')) throw fail(403, 'Worktree commit requires the verified GitHub author.');
    const allocation = await allocate(scope);
    await active(scope, generation);
    const key = keyFor(scope);
    if (inFlight.has(key)) throw fail(409, 'A worktree operation is already active.');
    const running = { generation }; inFlight.set(key, running);
    try {
      for (const path of paths) {
        const target = await editTarget(allocation.path, path);
        if (target.entry?.isSymbolicLink()) throw fail(403, 'Worktree commit path contains a link.');
        const tracked = await editTracked(allocation.path, path);
        if (tracked && !['100644', '100755'].includes(tracked.mode)) throw fail(403, 'Worktree commit path is not a tracked regular file.');
        if (!tracked && !target.entry) throw fail(400, 'Worktree commit path does not exist.');
        if (target.entry && target.entry.size <= 65536) {
          const data = await readFile(target.path);
          if (!data.includes(0) && redact(data.toString('utf8')) !== data.toString('utf8')) throw fail(403, 'Worktree commit path contains sensitive content.');
        }
      }
      const staged = await command('git', ['-C', allocation.path, 'diff', '--cached', '--name-only', '-z']);
      if (staged.code !== 0) throw fail(503, 'Worktree index is unavailable.');
      if (staged.stdout.split('\0').filter(Boolean).some(path => !paths.includes(path))) throw fail(409, 'Worktree contains unrelated staged changes.');
      const add = await command('git', ['-C', allocation.path, '--literal-pathspecs', 'add', '--', ...paths]);
      if (add.code !== 0) throw fail(503, 'Worktree commit staging is unavailable.');
      const diff = await command('git', ['-C', allocation.path, 'diff', '--cached', '--quiet', '--', ...paths]);
      if (diff.code === 0) throw fail(409, 'Worktree commit has no changes.');
      if (diff.code !== 1) throw fail(503, 'Worktree commit diff is unavailable.');
      await active(scope, generation);
      if (inFlight.get(key) !== running) throw fail(409, 'Agent worktree scope is stale.');
      const result = await command('git', ['-C', allocation.path, '-c', 'core.hooksPath=/dev/null', '-c', `user.name=${value.actor.login}`, '-c', `user.email=${value.actor.id}+${value.actor.login}@users.noreply.github.com`, 'commit', '-q', '-m', message]);
      if (result.code !== 0) throw fail(503, 'Worktree commit is unavailable.');
      return { headSha: await gitHead(allocation.path) };
    } finally { if (inFlight.get(key) === running) inFlight.delete(key); }
  }
  async function pushReady(scope, input) {
    if (!object(input) || Object.keys(input).some(key => !['headSha', 'branch'].includes(key)) || !/^[0-9a-f]{40,64}$/i.test(input.headSha || '') || !branch(input.branch)) throw fail(400, 'Invalid worktree push arguments.');
    const value = await allocate(scope);
    if (await gitHead(value.path) !== input.headSha || await gitStatus(value.path)) throw fail(409, 'Worktree push requires the exact clean tested commit.');
    const tested = await readFile(join(entry(scope), 'tested.json'), 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw fail(503, 'Worktree test evidence is unavailable.'); });
    let evidence; try { evidence = tested && JSON.parse(tested); } catch { throw fail(503, 'Worktree test evidence is unavailable.'); }
    if (evidence?.head !== input.headSha) throw fail(409, 'Worktree push requires a passing test on the exact commit. Run worktree_test after committing, then retry worktree_push.');
  }
  async function push(scope, input) {
    if (!object(input) || Object.keys(input).some(key => !['headSha', 'branch'].includes(key)) || !/^[0-9a-f]{40,64}$/i.test(input.headSha || '') || !branch(input.branch)) throw fail(400, 'Invalid worktree push arguments.');
    const generation = scope?.generation || 0;
    const value = binding(scope);
    await active(scope, generation);
    const allocation = await allocate(scope);
    const key = keyFor(scope);
    if (inFlight.has(key)) throw fail(409, 'A worktree operation is already active.');
    const running = { generation }; inFlight.set(key, running);
    try {
      await pushReady(scope, input);
      await active(scope, generation);
      let grant;
      try { grant = await scope?.credential?.(); } catch { throw fail(503, 'GitHub push authorization is unavailable; sign in again.'); }
      if (typeof grant === 'string') grant = { token: grant };
      if (!grant?.token || grant.scopes && !grant.scopes.includes('repo') && !grant.scopes.includes('public_repo')) throw fail(503, 'GitHub push authorization is unavailable; sign in again.');
      if (inFlight.get(key) !== running) throw fail(409, 'Agent worktree scope is stale.');
      const env = { ...gitEnv, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${grant.token}`).toString('base64')}` };
      const result = await gitPush('git', ['-C', allocation.path, '-c', 'core.hooksPath=/dev/null', 'push', '--porcelain', `https://github.com/${value.repository}.git`, `HEAD:refs/heads/${input.branch}`], { env, timeout: 30000 });
      if (result.code !== 0) {
        if (/authentication|permission|forbidden|could not read (?:username|password)|403/i.test(`${result.stdout}\n${result.stderr}`)) throw fail(403, 'GitHub push authorization failed; sign in again.');
        if (/non-fast-forward|rejected|fetch first/i.test(`${result.stdout}\n${result.stderr}`)) throw fail(409, 'GitHub push branch conflicts with remote state.');
        throw fail(503, 'GitHub push is unavailable; reconcile the exact branch head before retrying.');
      }
      return { headSha: input.headSha, branch: input.branch, repository: value.repository };
    } finally { if (inFlight.get(key) === running) inFlight.delete(key); }
  }
  async function sync(scope, input) {
    if (!object(input) || Object.keys(input).some(key => key !== 'base') || input.base !== 'main') throw fail(400, 'Invalid worktree base.');
    const generation = scope?.generation || 0; const value = binding(scope);
    await active(scope, generation);
    const allocation = await allocate(scope); const key = keyFor(scope);
    if (inFlight.has(key)) throw fail(409, 'A worktree operation is already active.');
    const running = { generation }; inFlight.set(key, running);
    try {
      let grant;
      try { grant = await scope?.credential?.(); } catch { throw fail(503, 'GitHub base authorization is unavailable; sign in again.'); }
      if (typeof grant === 'string') grant = { token: grant };
      if (!grant?.token || grant.scopes && !grant.scopes.includes('repo') && !grant.scopes.includes('public_repo')) throw fail(503, 'GitHub base authorization is unavailable; sign in again.');
      const env = { ...gitEnv, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${grant.token}`).toString('base64')}` };
      const fetched = await gitPush('git', ['-C', allocation.path, '-c', 'core.hooksPath=/dev/null', 'fetch', '--no-tags', '--no-recurse-submodules', `https://github.com/${value.repository}.git`, 'refs/heads/main'], { env, timeout: 30000 });
      if (fetched.code !== 0) throw fail(503, 'GitHub base fetch is unavailable; do not retry blindly.');
      await active(scope, generation);
      if (inFlight.get(key) !== running) throw fail(409, 'Agent worktree scope is stale.');
      const ancestor = await command('git', ['-C', allocation.path, 'merge-base', '--is-ancestor', 'FETCH_HEAD', 'HEAD']);
      if (ancestor.code === 0) return { headSha: await gitHead(allocation.path) };
      if (ancestor.code !== 1) throw fail(503, 'GitHub base ancestry is unavailable.');
      if (await gitStatus(allocation.path)) throw fail(409, 'Worktree must be clean before syncing its base.');
      const merged = await command('git', ['-C', allocation.path, '-c', 'core.hooksPath=/dev/null', '-c', `user.name=${value.actor.login}`, '-c', `user.email=${value.actor.id}+${value.actor.login}@users.noreply.github.com`, 'merge', '--no-ff', '--no-edit', 'FETCH_HEAD']);
      if (merged.code !== 0) {
        await command('git', ['-C', allocation.path, 'merge', '--abort']);
        throw fail(409, 'GitHub base merge conflicts with the retained worktree; resolve it explicitly.');
      }
      return { headSha: await gitHead(allocation.path) };
    } finally { if (inFlight.get(key) === running) inFlight.delete(key); }
  }
  async function remoteHead(scope, input) {
    if (!object(input) || !/^[0-9a-f]{40,64}$/i.test(input.headSha || '') || !branch(input.branch)) throw fail(400, 'Invalid worktree push arguments.');
    const value = binding(scope);
    await active(scope, scope?.generation || 0);
    let grant;
    try { grant = await scope?.credential?.(); } catch { throw fail(503, 'GitHub push authorization is unavailable; sign in again.'); }
    if (typeof grant === 'string') grant = { token: grant };
    if (!grant?.token || grant.scopes && !grant.scopes.includes('repo') && !grant.scopes.includes('public_repo')) throw fail(503, 'GitHub push authorization is unavailable; sign in again.');
    const env = { ...gitEnv, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${grant.token}`).toString('base64')}` };
    const result = await gitPush('git', ['-c', 'core.hooksPath=/dev/null', 'ls-remote', '--exit-code', `https://github.com/${value.repository}.git`, `refs/heads/${input.branch}`], { env, timeout: 30000 });
    if (result.code === 2) return null;
    if (result.code !== 0) throw fail(503, 'GitHub push outcome is unavailable; do not retry blindly.');
    const matches = result.stdout.trim().split('\n').map(line => /^([0-9a-f]{40,64})\s+refs\/heads\/(.+)$/.exec(line));
    if (matches.length !== 1 || !matches[0] || matches[0][2] !== input.branch) throw fail(503, 'GitHub push outcome is ambiguous; do not retry blindly.');
    return matches[0][1];
  }
  async function cancel(scope) {
    const generation = scope?.generation || 0;
    const key = keyFor(scope);
    if (cancelled.get(key) !== undefined && cancelled.get(key) > generation) return;
    cancelled.set(key, generation);
    const current = inFlight.get(key);
    if (current?.generation === generation) {
      if (current.name) try { await runner.remove(current.name); } catch {}
      if (inFlight.get(key) === current) inFlight.delete(key);
    }
  }
  async function recover() {
    const names = await readdir(join(root, 'allocations')).catch(error => { if (error.code === 'ENOENT') return []; throw fail(503, 'Worktree recovery is unavailable.'); });
    for (const id of names) {
      if (!/^[a-f0-9]{40}$/.test(id)) continue;
      const value = await readBinding(join(root, 'allocations', id));
      if (!value || identifier(value) !== id) continue;
      const directory = join(root, 'allocations', id);
      for (const file of await readdir(directory)) {
        if (!file.startsWith(`container-c5-worktree-${id}-`) || !file.endsWith('.json')) continue;
        const name = file.slice('container-'.length, -'.json'.length);
        if (owners.has(name)) continue;
        const marker = await readFile(join(directory, file), 'utf8').catch(() => null);
        if (!marker) continue;
        let state; try { state = JSON.parse(marker); } catch { continue; }
        if (state.name !== name || !Number.isSafeInteger(state.pid) || state.pid <= 0) continue;
        if (state.pid !== process.pid) { try { process.kill(state.pid, 0); continue; } catch (error) { if (error.code !== 'ESRCH') continue; } }
        try { const removed = await runner.remove(name); if (!removed || removed.code === 0 || removed.code === 1 && /No such (container|object)/i.test(removed.stderr || '')) await rm(join(directory, file), { force: true }); } catch {}
      }
    }
  }
  return { bind: binding, allocate, ensure: allocate, read, list, edit, execute, commit, push, sync, pushReady, remoteHead, cancel, recover, register: scope => registerWorktreeTools({ read, list, execute, edit, commit, push }, scope), operations: Object.keys(operations) };
}

export function registerWorktreeTools(worktree, scope) {
  const tools = Object.keys(operations).map(name => ({
    name: `worktree_${name}`, description: `Run fixed ${name} in the disposable non-root worktree container; no shell, paths or network.${name === 'test' ? ' Run after committing the exact clean commit before worktree_push.' : ''}`, parameters: { type: 'object', properties: {}, additionalProperties: false },
    handler: async args => {
      if (!object(args) || Object.keys(args).length) throw fail(403, 'Worktree arguments are not allowed.');
      let value;
      try { value = typeof scope === 'function' ? await scope() : scope; }
      catch (error) { if (error instanceof ServiceError) throw error; throw fail(503, 'Worktree scope is unavailable.'); }
      return worktree.execute(value, name);
    }
  }));
  for (const name of ['read', 'list', 'shell']) if (name === 'shell' || typeof worktree[name] === 'function') tools.push({
    name: `worktree_${name}`, description: name === 'shell' ? 'Run bounded shell commands in the disposable non-root networkless worktree container: sleep up to 120 seconds total, id, node --version, echo, printf %s, sha256sum, tr, cut, and pwd; commands may use pipes or semicolons. The fixed isolation probe is also supported. Arbitrary executables, redirects and shell expansion are denied.' : name === 'read' ? 'Read bounded UTF-8 source text from this retained worktree; secrets and links are denied.' : 'List up to 200 retained worktree source paths, optionally under a relative directory; secrets and links are excluded.',
    parameters: { type: 'object', properties: name === 'shell' ? { command: { type: 'string' } } : { path: { type: 'string' } }, required: name === 'read' || name === 'shell' ? [name === 'read' ? 'path' : 'command'] : [], additionalProperties: false },
    handler: async args => {
      if (!object(args) || Object.keys(args).some(key => key !== (name === 'shell' ? 'command' : 'path')) || name === 'read' && typeof args.path !== 'string' || name === 'shell' && typeof args.command !== 'string') throw fail(403, 'Worktree arguments are not allowed.');
      let value;
      try { value = typeof scope === 'function' ? await scope() : scope; }
      catch (error) { if (error instanceof ServiceError) throw error; throw fail(503, 'Worktree scope is unavailable.'); }
      return name === 'shell' ? worktree.execute(value, name, args) : worktree[name](value, args);
    }
  });
  if (typeof worktree.edit === 'function') tools.push(worktreeEdit(worktree, scope));
  for (const name of ['commit', 'push']) if (typeof worktree[name] === 'function') tools.push({
    name: `worktree_${name}`, description: name === 'commit' ? 'Commit explicitly selected retained worktree paths under the verified GitHub author; no network. Run worktree_test after committing before pushing.' : 'Push only the exact clean tested commit to a c5 branch in the original author scratch repository; no force. Run worktree_test after committing before pushing.',
    parameters: name === 'commit' ? { type: 'object', properties: { message: { type: 'string' }, paths: { type: 'array', items: { type: 'string' } } }, required: ['message', 'paths'], additionalProperties: false } : { type: 'object', properties: { headSha: { type: 'string' }, branch: { type: 'string' } }, required: ['headSha', 'branch'], additionalProperties: false },
    handler: async args => {
      let value;
      try { value = typeof scope === 'function' ? await scope() : scope; }
      catch (error) { if (error instanceof ServiceError) throw error; throw fail(503, 'Worktree scope is unavailable.'); }
      return worktree[name](value, args);
    }
  });
  return tools;
}

export const register = registerWorktreeTools;
