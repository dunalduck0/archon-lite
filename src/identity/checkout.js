import { spawn as nodeSpawn } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, relative, resolve } from 'node:path';
import { bindAskpass, gitEnv, runGit } from './askpass.js';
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

export async function authorCheckout(row, repository, options = {}) {
  if (grantDenied(row, repository)) return outcome({ denial: 'Repository denied' });
  const destination = confined(options.destination);
  if (!destination) return outcome({ stopped: 'destination' });
  const parts = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(repository);
  if (!parts) return outcome({ denial: 'Repository denied' });
  const token = row.token;
  let git = 0;
  let channel;
  try {
    channel = await bindAskpass(token);
    const { used } = channel;
    const spawnImpl = typeof options.spawn === 'function' ? options.spawn : nodeSpawn;
    const cloneEnv = gitEnv(channel.env);
    git += 1;
    const cloned = await runGit(spawnImpl, [
      '-c', 'credential.helper=', '-c', `core.askPass=${channel.launcherPath}`,
      'clone', '--depth', '1', `https://x-access-token@github.com/${parts[1]}/${parts[2]}.git`, destination
    ], cloneEnv, false);
    await channel.close();
    if (cloned.error === 'spawn') return outcome({ stopped: 'spawn', git });
    if (used.extra || (cloned.code === 0 && used.password !== 1)) return outcome({ stopped: 'askpass', git });
    if (cloned.error || cloned.code !== 0) return outcome({ stopped: 'auth', git });
    const localEnv = gitEnv({ GIT_CONFIG_GLOBAL: channel.gitconfig });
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
    await channel?.close();
    channel?.remove();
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
