import { spawn as nodeSpawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import net from 'node:net';
import { grantFailure, scratchAuthors, scratchRepositories } from './index.js';

function outcome(fields) {
  return {
    ok: false, denial: null, stopped: null, status: null, calls: 0, signIn: false,
    git: 0, branch: null, sha: null, askpass: false, ...fields
  };
}

function grantDenied(row, repository) {
  if (!row || typeof row.token !== 'string' || !row.token || /[\s\u0000]/.test(row.token)) return true;
  return grantFailure({ login: row.login, revoked: row.revoked === true }, 'repository', repository) !== null;
}

function confined(destination) {
  if (typeof destination !== 'string' || !destination || destination.includes('\0') || destination.includes('..')) return null;
  let abs;
  try { abs = resolve(destination); } catch { return null; }
  const name = basename(abs);
  if (!/^c2-v110-[A-Za-z0-9][A-Za-z0-9._-]{0,64}$/.test(name)) return null;
  let stat;
  try { stat = lstatSync(abs); } catch { return null; }
  if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
  let real;
  try { real = realpathSync(abs); } catch { return null; }
  if (relative(real, abs) !== '' && relative(abs, real) !== '') return null;
  let parent;
  try { parent = realpathSync(dirname(abs)); } catch { return null; }
  if (relative(parent, dirname(real)) !== '') return null;
  if (readdirSync(real).length !== 0) return null;
  return real;
}

function gitEnv(extra) {
  const env = {};
  for (const key of ['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'LANG', 'LC_ALL', 'LC_CTYPE']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_COUNT = '0';
  return { ...env, ...extra };
}

function runGit(spawnImpl, args, env, capture) {
  return new Promise(resolveRun => {
    let child;
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveRun(result);
    };
    try {
      child = spawnImpl('git', args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch {
      finish({ error: 'spawn' });
      return;
    }
    if (!child || typeof child.on !== 'function') {
      finish({ error: 'spawn' });
      return;
    }
    const out = [];
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* process already gone */ }
      finish({ error: 'timeout' });
    }, 180000);
    child.stdout?.on?.('data', chunk => { if (capture) out.push(Buffer.from(chunk)); });
    if (!capture) child.stdout?.resume?.();
    child.stderr?.resume?.();
    child.on('error', () => finish({ error: 'spawn' }));
    child.on('exit', code => finish({
      code: Number.isInteger(code) ? code : 1,
      stdout: capture ? Buffer.concat(out).toString('utf8') : ''
    }));
  });
}

function safeBranch(value, token) {
  const branch = String(value ?? '').replace(/\r/g, '').trim();
  if (!branch || branch === 'HEAD' || branch.includes('..') || branch.startsWith('-') || branch.startsWith('/') || branch.endsWith('/')) return null;
  if (!/^[A-Za-z0-9._/-]+$/.test(branch) || branch.includes(token)) return null;
  return branch;
}

function safeSha(value, token) {
  const sha = String(value ?? '').trim();
  if (!/^[0-9a-f]{40}$/.test(sha) || sha.includes(token)) return null;
  return sha;
}

async function readTip(fetchImpl, api, repository, branch, token) {
  const [owner, repo] = repository.split('/');
  const path = `/repos/${owner}/${repo}/commits/${encodeURIComponent(branch)}`;
  let response;
  try {
    response = await fetchImpl(`${api}${path}`, {
      redirect: 'manual',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'archon-lite'
      }
    });
  } catch {
    return { lost: true };
  }
  if (!response || typeof response.status !== 'number') return { lost: true };
  if (response.status >= 300 && response.status < 400) return { status: response.status, redirect: true };
  let text = '';
  try { text = await response.text(); }
  catch { return response.status >= 200 && response.status < 300 ? { lost: true, status: response.status } : { status: response.status }; }
  if (response.status < 200 || response.status >= 300) return { status: response.status };
  try {
    const body = text ? JSON.parse(text) : null;
    return { status: response.status, sha: body?.sha ?? null };
  } catch {
    return { lost: true, status: response.status };
  }
}

function writeHelper(dir, socketPath) {
  const scriptPath = join(dir, 'askpass.mjs');
  const launcherPath = join(dir, process.platform === 'win32' ? 'askpass.cmd' : 'askpass');
  const script = [
    "import net from 'node:net';",
    'const prompt = process.argv[2] ?? "";',
    'const kind = /^username\\b/i.test(prompt) ? "U" : /^password\\b/i.test(prompt) ? "P" : "";',
    'if (!kind) process.exit(1);',
    'const socket = net.connect(process.env.C2_ASKPASS_SOCK);',
    "socket.setEncoding('utf8');",
    "let data = '';",
    "socket.on('connect', () => socket.write(kind));",
    "socket.on('data', chunk => { data += chunk; socket.end(); });",
    "socket.on('error', () => process.exit(1));",
    "socket.on('end', () => {",
    '  if (!data) process.exit(1);',
    "  process.stdout.write(data.endsWith('\\n') ? data : data + '\\n');",
    '});',
    ''
  ].join('\n');
  writeFileSync(scriptPath, script, { mode: 0o700 });
  if (process.platform === 'win32') {
    writeFileSync(launcherPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`, { mode: 0o700 });
  } else {
    writeFileSync(launcherPath, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} "$1"\n`, { mode: 0o700 });
    chmodSync(launcherPath, 0o700);
  }
  return { scriptPath, launcherPath, socketPath };
}

export async function authorCheckout(row, repository, options = {}) {
  if (grantDenied(row, repository)) return outcome({ denial: 'Repository denied' });
  const destination = confined(options.destination);
  if (!destination) return outcome({ stopped: 'destination' });
  const parts = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(repository);
  if (!parts) return outcome({ denial: 'Repository denied' });
  const token = row.token;
  const helperDir = mkdtempSync(join(tmpdir(), 'c2-askpass-'));
  const socketPath = process.platform === 'win32'
    ? `\\\\.\\pipe\\c2-askpass-${randomUUID()}`
    : join(helperDir, 'sock');
  const used = { username: 0, password: 0, extra: false };
  const server = net.createServer(socket => {
    let buf = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      buf += chunk;
      if (buf === 'U') {
        used.username += 1;
        socket.end('x-access-token\n');
      } else if (buf === 'P' && used.password === 0) {
        used.password = 1;
        socket.end(`${token}\n`);
      } else if (buf === 'P') {
        used.extra = true;
        socket.destroy();
      } else if (buf.length > 1) socket.destroy();
    });
    socket.on('error', () => socket.destroy());
  });
  let git = 0;
  let channelClosed = false;
  let helperRemoved = false;
  const closeChannel = async () => {
    if (channelClosed) return;
    channelClosed = true;
    await new Promise(resolveClose => {
      try { server.close(() => resolveClose()); }
      catch { resolveClose(); }
    });
  };
  const removeHelper = () => {
    if (helperRemoved) return;
    helperRemoved = true;
    rmSync(helperDir, { recursive: true, force: true });
  };
  try {
    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(socketPath, () => resolveListen());
    });
    if (process.platform !== 'win32') chmodSync(socketPath, 0o600);
    const helper = writeHelper(helperDir, socketPath);
    writeFileSync(join(helperDir, 'gitconfig'), '', { mode: 0o600 });
    const spawnImpl = typeof options.spawn === 'function' ? options.spawn : nodeSpawn;
    const cloneEnv = gitEnv({
      GIT_ASKPASS: helper.launcherPath,
      GIT_CONFIG_GLOBAL: join(helperDir, 'gitconfig'),
      C2_ASKPASS_SOCK: socketPath,
      C2_ASKPASS_SCRIPT: helper.scriptPath,
      C2_ASKPASS_DIR: helperDir
    });
    git += 1;
    const cloned = await runGit(spawnImpl, [
      '-c', 'credential.helper=', '-c', `core.askPass=${helper.launcherPath}`,
      'clone', '--depth', '1', `https://x-access-token@github.com/${parts[1]}/${parts[2]}.git`, destination
    ], cloneEnv, false);
    await closeChannel();
    if (cloned.error === 'spawn') return outcome({ stopped: 'spawn', git });
    if (used.extra || (cloned.code === 0 && used.password !== 1)) return outcome({ stopped: 'askpass', git });
    if (cloned.error || cloned.code !== 0) return outcome({ stopped: 'auth', git });
    const localEnv = gitEnv({ GIT_CONFIG_GLOBAL: join(helperDir, 'gitconfig') });
    git += 1;
    const branchRun = await runGit(spawnImpl, ['-C', destination, 'rev-parse', '--abbrev-ref', 'HEAD'], localEnv, true);
    git += 1;
    const headRun = await runGit(spawnImpl, ['-C', destination, 'rev-parse', 'HEAD'], localEnv, true);
    const branch = branchRun.code === 0 ? safeBranch(branchRun.stdout, token) : null;
    const head = headRun.code === 0 ? safeSha(headRun.stdout, token) : null;
    if (!branch || !head) return outcome({ stopped: 'metadata', git });
    const fetchImpl = options.fetch ?? globalThis.fetch;
    const api = (options.api ?? 'https://api.github.com').replace(/\/$/, '');
    const read = await readTip(fetchImpl, api, repository, branch, token);
    if (read.lost) return outcome({ stopped: 'response-lost', status: read.status ?? null, git, calls: 1 });
    if (read.redirect) return outcome({ stopped: 'redirect', status: read.status, git, calls: 1 });
    if (read.status !== 200) return outcome({ stopped: 'http', status: read.status ?? null, signIn: read.status === 401, git, calls: 1 });
    if (read.sha !== head) return outcome({ stopped: 'mismatch', status: 200, git, calls: 1 });
    return outcome({ ok: true, branch, sha: head, calls: 1, git, askpass: true, status: 200 });
  } catch {
    return outcome({ stopped: 'spawn', git });
  } finally {
    await closeChannel();
    removeHelper();
  }
}

export async function checkoutVerifiedAuthor(loadGrant, author, repository, options = {}) {
  const denied = outcome({ denial: 'Repository denied' });
  if (typeof loadGrant !== 'function' || !/^[1-9]\d{0,19}$/.test(String(author ?? ''))) return denied;
  if (options.token || options.row || options.grant) return denied;
  const login = options.login;
  if (scratchAuthors[String(author)] !== login || scratchRepositories[login] !== repository) return denied;
  let row;
  try { row = await loadGrant(String(author)); }
  catch { return denied; }
  if (!row || String(row.author) !== String(author) || row.login !== login) return denied;
  if (row.revoked === true || row.admitted !== true || row.bound !== true) return denied;
  if (typeof row.token !== 'string' || !row.token) return denied;
  return authorCheckout({ login: row.login, token: row.token, revoked: false }, repository, options);
}
