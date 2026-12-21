import { spawn as nodeSpawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindAskpass, gitEnv, runGit } from './askpass.js';
import { grantFailure, scratchAuthors, scratchRepositories } from './index.js';

export const pushRepository = 'dunalduck0/archon-lite-arena';
export const pushRemote = 'https://github.com/dunalduck0/archon-lite-arena.git';
export const pushBranch = 'c2/v113-probe';
export const pushFile = 'c2-v113-probe.txt';
export const pushBody = 'archon-lite c2 v1.13 probe\n';
export const protectedHead = 'fd15aeb796cd86d3d15f318c400e66f5e8c3f569';
const pushRef = `refs/heads/${pushBranch}`;

function outcome(fields) {
  return {
    ok: false, denial: null, stopped: null, status: null, calls: 0, signIn: false,
    git: 0, pushes: 0, askpass: false, branch: null, sha: null, ...fields
  };
}

function grantDenied(row) {
  if (!row || row.login !== 'dunalduck0' || row.revoked === true) return true;
  if (typeof row.token !== 'string' || !row.token || /[\s\u0000]/.test(row.token)) return true;
  return grantFailure({ login: row.login, revoked: false }, 'repository', pushRepository) !== null;
}

function callerOverride(options) {
  return !!(options?.token || options?.row || options?.grant || options?.destination || options?.url ||
    options?.remote || options?.repository || options?.api || options?.fetch);
}

function localEnv(root, extra) {
  return gitEnv({
    GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
    GIT_CONFIG_SYSTEM: join(root, 'gitconfig'),
    HOME: join(root, 'home'),
    USERPROFILE: join(root, 'home'),
    XDG_CONFIG_HOME: join(root, 'home'),
    GIT_AUTHOR_NAME: 'c2',
    GIT_AUTHOR_EMAIL: 'c2@localhost',
    GIT_COMMITTER_NAME: 'c2',
    GIT_COMMITTER_EMAIL: 'c2@localhost',
    ...extra
  });
}

function createdBranch(stdout) {
  const hits = String(stdout ?? '').split(/\r?\n/).filter(line => {
    if (!line.startsWith('*\t')) return false;
    const parts = line.split('\t');
    if (parts.length < 3) return false;
    const dest = parts[1].split(':')[1];
    return dest === pushRef && parts[2].startsWith('[new branch]');
  });
  const updates = String(stdout ?? '').split(/\r?\n/).filter(line => /^[+! =]/.test(line) && line.includes('\t'));
  return hits.length === 1 && updates.length === 0;
}

function classify(run, used) {
  if (run?.error === 'spawn') return { stopped: 'spawn' };
  if (run?.error === 'timeout') return { stopped: 'spawn' };
  if (used?.extra) return { stopped: 'askpass' };
  if (run?.dropped) return { stopped: 'response-lost' };
  if (run?.redirect || (run?.status >= 300 && run?.status < 400)) return { stopped: 'redirect', status: run.status ?? null };
  if (run?.status === 401) return { stopped: 'http', status: 401, signIn: true };
  if (Number.isInteger(run?.status)) return { stopped: 'http', status: null, signIn: false };
  if (run?.code === 0 && used?.password !== 1) return { stopped: 'askpass' };
  if (run?.code === 0) return { stopped: 'unconfirmed' };
  if (used?.password !== 1) return { stopped: 'askpass' };
  return { stopped: 'unconfirmed' };
}

export async function authorBranchPush(row, options = {}) {
  if (grantDenied(row) || callerOverride(options)) return outcome({ denial: 'Repository denied' });
  const token = row.token;
  const spawnImpl = typeof options.spawn === 'function' ? options.spawn : nodeSpawn;
  const removeTree = typeof options.removeDirectory === 'function' ? options.removeDirectory : rmSync;
  const root = mkdtempSync(join(tmpdir(), 'c2-v113-'));
  const repo = join(root, 'repo');
  const hooks = join(root, 'hooks');
  let git = 0;
  let pushes = 0;
  let channel;
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    removeTree(root, { recursive: true, force: true });
  };
  const stop = (fields, askpass = false) => outcome({
    git, pushes, askpass: askpass === true, branch: null, sha: null, calls: 0, ...fields
  });
  try {
    mkdirSync(join(root, 'template'));
    mkdirSync(hooks);
    mkdirSync(join(root, 'home'));
    mkdirSync(repo);
    writeFileSync(join(root, 'gitconfig'), '', { mode: 0o600 });
    const env = localEnv(root);
    const hooked = ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', '-c', `core.hooksPath=${hooks}`];
    git += 1;
    const init = await runGit(spawnImpl, ['init', '--template', join(root, 'template'), '-b', pushBranch, repo], env, false);
    if (init.error || init.code !== 0) return stop({ stopped: init.error === 'spawn' ? 'spawn' : 'setup' });
    writeFileSync(join(repo, pushFile), pushBody, { mode: 0o600 });
    git += 1;
    const added = await runGit(spawnImpl, ['-C', repo, ...hooked, 'add', '--', pushFile], env, false);
    if (added.error || added.code !== 0) return stop({ stopped: added.error === 'spawn' ? 'spawn' : 'setup' });
    git += 1;
    const committed = await runGit(spawnImpl, ['-C', repo, ...hooked, 'commit', '--no-verify', '-m', 'c2 v1.13 probe'], env, false);
    if (committed.error || committed.code !== 0) return stop({ stopped: committed.error === 'spawn' ? 'spawn' : 'setup' });
    git += 1;
    const head = await runGit(spawnImpl, ['-C', repo, 'rev-parse', 'HEAD'], env, true);
    git += 1;
    const blob = await runGit(spawnImpl, ['-C', repo, 'cat-file', '-p', `HEAD:${pushFile}`], env, true);
    git += 1;
    const files = await runGit(spawnImpl, ['-C', repo, 'ls-tree', '-r', '--name-only', 'HEAD'], env, true);
    const sha = String(head.stdout ?? '').trim();
    if (head.code !== 0 || !/^[0-9a-f]{40}$/.test(sha) || sha.includes(token)) return stop({ stopped: 'setup' });
    if (sha === protectedHead) return stop({ stopped: 'protected' });
    if (blob.code !== 0 || blob.stdout !== pushBody || blob.stdout.includes(token)) return stop({ stopped: 'setup' });
    if (files.code !== 0 || files.stdout.replace(/\r/g, '').trim() !== pushFile) return stop({ stopped: 'setup' });
    channel = await bindAskpass(token);
    const pushEnv = localEnv(root, channel.env);
    const args = [
      '-C', repo, ...hooked,
      '-c', 'credential.helper=',
      '-c', `core.askPass=${channel.launcherPath}`,
      '-c', 'http.followRedirects=false',
      'push', '--porcelain', pushRemote, `HEAD:${pushRef}`
    ];
    if (args.some(arg => arg.includes(token) || arg === 'refs/heads/main' || arg.endsWith(':refs/heads/main'))) {
      return stop({ stopped: 'setup' });
    }
    git += 1;
    pushes += 1;
    const pushed = await runGit(spawnImpl, args, pushEnv, 'status');
    await channel.close();
    const prompted = channel.used.password === 1 && channel.used.extra !== true;
    if (pushed.error || pushed.code !== 0 || !prompted || !createdBranch(pushed.stdout) ||
        String(pushed.stdout ?? '').includes(token)) {
      return stop(classify(pushed, channel.used), false);
    }
    return outcome({
      ok: true, branch: pushBranch, sha, calls: 0, signIn: false, status: 200,
      git, pushes, askpass: true
    });
  } catch {
    return stop({ stopped: 'spawn' });
  } finally {
    await channel?.close();
    channel?.remove();
    try {
      remove();
    } catch {
      return stop({ stopped: 'cleanup', ok: false });
    }
  }
}

function gateDenied() {
  return { ok: false, denial: 'Repository denied', calls: 0, signIn: false, git: 0, pushes: 0, askpass: false };
}

export async function pushGate(loadGrant, author, options = {}) {
  if (typeof loadGrant !== 'function' || String(author) !== '51274745') return gateDenied();
  if (callerOverride(options) || options.spawn || options.login !== 'dunalduck0') return gateDenied();
  if (scratchAuthors[String(author)] !== 'dunalduck0' || scratchRepositories.dunalduck0 !== pushRepository) return gateDenied();
  let row;
  try { row = await loadGrant(String(author)); }
  catch { return gateDenied(); }
  if (!row || String(row.author) !== '51274745' || row.login !== 'dunalduck0') return gateDenied();
  if (row.admitted !== true || row.bound !== true || row.revoked === true) return gateDenied();
  if (typeof row.token !== 'string' || !row.token || /[\s\u0000]/.test(row.token)) return gateDenied();
  if (grantFailure({ login: row.login, revoked: false }, 'repository', pushRepository)) return gateDenied();
  return { ok: true, calls: 0, signIn: false, git: 0, pushes: 0 };
}

export async function pushVerifiedAuthor(loadGrant, author, options = {}) {
  const gate = await pushGate(loadGrant, author, { login: options.login });
  if (!gate.ok || callerOverride(options)) return outcome({ denial: 'Repository denied' });
  let row;
  try { row = await loadGrant(String(author)); }
  catch { return outcome({ denial: 'Repository denied' }); }
  if (!row || typeof row.token !== 'string' || !row.token) return outcome({ denial: 'Repository denied' });
  return authorBranchPush({ login: row.login, token: row.token, revoked: false }, {
    spawn: options.spawn,
    removeDirectory: options.removeDirectory
  });
}
