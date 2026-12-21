import { spawn as nodeSpawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindAskpass, gitEnv, runGit } from './askpass.js';
import { grantFailure, scratchAuthors, scratchRepositories } from './index.js';

export const pushRepository = 'dunalduck0/archon-lite-arena-c2';
export const pushRemote = 'https://github.com/dunalduck0/archon-lite-arena-c2.git';
export const pushBranch = 'c2/v113-probe';
export const pushFile = 'c2-v113-probe.txt';
export const pushBody = 'archon-lite c2 v1.13 probe\n';
export const protectedHead = 'fd15aeb796cd86d3d15f318c400e66f5e8c3f569';
export const parentedBranch = 'c2/v115-probe';
export const parentedFile = 'c2-v115-probe.txt';
export const parentedBody = 'archon-lite c2 v1.15 probe\n';
export const protectedPushHead = 'a51560c77551d02f0d93816a937599da1b2da8c9';
const pushRef = `refs/heads/${pushBranch}`;
const parentedRef = `refs/heads/${parentedBranch}`;
const parentedMessage = 'c2 v1.15 probe';
const frozenHeads = new Set([protectedHead, protectedPushHead]);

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

function parentedOverride(options) {
  return callerOverride(options) || !!(options?.base || options?.endpoint || options?.askpass);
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

function parentedOutcome(fields) {
  return outcome({ parent: null, fetches: 0, ...fields });
}

function createdNewRef(stdout, ref) {
  const hits = String(stdout ?? '').split(/\r?\n/).filter(line => {
    if (!line.startsWith('*\t')) return false;
    const parts = line.split('\t');
    if (parts.length < 3) return false;
    const dest = parts[1].split(':').slice(1).join(':');
    return dest === ref && parts[2].startsWith('[new branch]');
  });
  const updates = String(stdout ?? '').split(/\r?\n/).filter(line => /^[+! =]/.test(line) && line.includes('\t'));
  return hits.length === 1 && updates.length === 0;
}

function classifyFetch(run) {
  if (run?.error === 'spawn' || run?.error === 'timeout') return { stopped: 'spawn' };
  if (run?.dropped) return { stopped: 'response-lost' };
  if (run?.redirect || (run?.status >= 300 && run?.status < 400)) {
    return { stopped: 'redirect', status: run.status >= 300 && run.status < 400 ? run.status : null };
  }
  if (run?.credential || run?.status === 401) return { stopped: 'credential' };
  if (run?.missing) return { stopped: 'missing' };
  if (run?.code === 0) return null;
  if (Number.isInteger(run?.status)) return { stopped: 'unconfirmed', status: null };
  return { stopped: 'missing' };
}

function namesOf(stdout) {
  return String(stdout ?? '').replace(/\r/g, '').split('\n').map(line => line.trim()).filter(Boolean);
}

export async function prepareParented(options = {}) {
  if (parentedOverride(options)) return parentedOutcome({ denial: 'Repository denied' });
  const spawnImpl = typeof options.spawn === 'function' ? options.spawn : nodeSpawn;
  const removeTree = typeof options.removeDirectory === 'function' ? options.removeDirectory : rmSync;
  const root = mkdtempSync(join(tmpdir(), 'c2-v115-'));
  const repo = join(root, 'repo');
  const hooks = join(root, 'hooks');
  let git = 0;
  let fetches = 0;
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    removeTree(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  const fail = fields => {
    try {
      remove();
    } catch {
      return parentedOutcome({ ...fields, git, fetches, pushes: 0, parent: null, sha: null, ok: false, stopped: 'cleanup' });
    }
    return parentedOutcome({ ...fields, git, fetches, pushes: 0, parent: null, sha: null, ok: false });
  };
  try {
    mkdirSync(join(root, 'template'));
    mkdirSync(hooks);
    mkdirSync(join(root, 'home'));
    mkdirSync(repo);
    writeFileSync(join(root, 'gitconfig'), '', { mode: 0o600 });
    const env = localEnv(root, { GCM_INTERACTIVE: 'Never' });
    const hooked = ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', '-c', `core.hooksPath=${hooks}`];
    git += 1;
    const init = await runGit(spawnImpl, ['init', '--template', join(root, 'template'), '-b', parentedBranch, repo], env, false);
    if (init.error || init.code !== 0) return fail({ stopped: init.error === 'spawn' ? 'spawn' : 'setup' });
    const fetchArgs = [
      '-C', repo, ...hooked,
      '-c', 'credential.helper=',
      '-c', 'http.followRedirects=false',
      '-c', 'http.version=HTTP/1.1',
      '-c', 'protocol.version=1',
      'fetch', '--no-tags', '--no-recurse-submodules', pushRemote, 'HEAD'
    ];
    if (fetchArgs.some(arg => arg.includes('clone') || arg.includes('askpass') || arg.includes('ls-remote') ||
        frozenHeads.has(arg) || arg.includes('refs/heads/main') || arg.includes(pushRef))) {
      return fail({ stopped: 'setup' });
    }
    git += 1;
    fetches += 1;
    const fetched = await runGit(spawnImpl, fetchArgs, env, 'status');
    const fetchStop = classifyFetch(fetched);
    if (fetchStop || fetches !== 1) return fail(fetchStop ?? { stopped: 'setup' });
    git += 1;
    const head = await runGit(spawnImpl, ['-C', repo, 'rev-parse', '--verify', 'FETCH_HEAD'], env, true);
    const parent = String(head.stdout ?? '').trim();
    if (head.code !== 0 || !/^[0-9a-f]{40}$/.test(parent)) return fail({ stopped: 'missing' });
    git += 1;
    const parentList = await runGit(spawnImpl, ['-C', repo, 'ls-tree', '-r', '--name-only', parent], env, true);
    if (parentList.code !== 0) return fail({ stopped: 'setup' });
    git += 1;
    const indexed = await runGit(spawnImpl, ['-C', repo, 'read-tree', parent], env, false);
    if (indexed.code !== 0) return fail({ stopped: 'setup' });
    writeFileSync(join(repo, parentedFile), parentedBody, { mode: 0o600 });
    git += 1;
    const added = await runGit(spawnImpl, ['-C', repo, ...hooked, 'add', '--', parentedFile], env, false);
    if (added.code !== 0) return fail({ stopped: 'setup' });
    git += 1;
    const tree = await runGit(spawnImpl, ['-C', repo, 'write-tree'], env, true);
    const treeSha = String(tree.stdout ?? '').trim();
    if (tree.code !== 0 || !/^[0-9a-f]{40}$/.test(treeSha)) return fail({ stopped: 'setup' });
    git += 1;
    const committed = await runGit(spawnImpl, ['-C', repo, 'commit-tree', treeSha, '-p', parent, '-m', parentedMessage], env, true);
    const child = String(committed.stdout ?? '').trim();
    if (committed.code !== 0 || !/^[0-9a-f]{40}$/.test(child) || child === parent || frozenHeads.has(child)) {
      return fail({ stopped: 'setup' });
    }
    git += 1;
    const updated = await runGit(spawnImpl, ['-C', repo, 'update-ref', 'HEAD', child], env, false);
    if (updated.code !== 0) return fail({ stopped: 'setup' });
    git += 1;
    const listed = await runGit(spawnImpl, ['-C', repo, 'rev-list', '--parents', '-n', '1', child], env, true);
    const parents = String(listed.stdout ?? '').trim().split(/\s+/);
    git += 1;
    const blob = await runGit(spawnImpl, ['-C', repo, 'cat-file', '-p', `${child}:${parentedFile}`], env, true);
    git += 1;
    const diff = await runGit(spawnImpl, ['-C', repo, 'diff-tree', '--no-commit-id', '--name-only', '--no-renames', '-r', parent, child], env, true);
    git += 1;
    const childList = await runGit(spawnImpl, ['-C', repo, 'ls-tree', '-r', '--name-only', child], env, true);
    const parentNames = new Set(namesOf(parentList.stdout));
    const childNames = new Set(namesOf(childList.stdout));
    const changed = namesOf(diff.stdout);
    const preserved = [...parentNames].every(name => name === parentedFile || childNames.has(name));
    const onlyProbe = [...childNames].every(name => name === parentedFile || parentNames.has(name));
    if (listed.code !== 0 || parents.length !== 2 || parents[0] !== child || parents[1] !== parent) return fail({ stopped: 'setup' });
    if (blob.code !== 0 || blob.stdout !== parentedBody) return fail({ stopped: 'setup' });
    if (diff.code !== 0 || changed.length !== 1 || changed[0] !== parentedFile) return fail({ stopped: 'setup' });
    if (childList.code !== 0 || !preserved || !onlyProbe || !childNames.has(parentedFile)) return fail({ stopped: 'setup' });
    if (namesOf(parentList.stdout).length === 0) return fail({ stopped: 'setup' });
    return {
      ...parentedOutcome({ ok: true, parent, sha: child, git, fetches, pushes: 0, branch: parentedBranch }),
      repo,
      remove
    };
  } catch {
    return fail({ stopped: 'spawn' });
  }
}

export async function authorParentedPush(row, options = {}) {
  if (grantDenied(row) || parentedOverride(options)) return parentedOutcome({ denial: 'Repository denied' });
  const token = row.token;
  const prepared = await prepareParented({ spawn: options.spawn, removeDirectory: options.removeDirectory });
  if (!prepared.ok) {
    const { repo, remove, ...safe } = prepared;
    return parentedOutcome({ ...safe, ok: false, parent: null, sha: null, repo: null });
  }
  const spawnImpl = typeof options.spawn === 'function' ? options.spawn : nodeSpawn;
  let channel;
  let pushes = 0;
  const git = prepared.git;
  const fetches = prepared.fetches;
  try {
    channel = await bindAskpass(token);
    const pushEnv = localEnv(join(prepared.repo, '..'), channel.env);
    const hooks = join(prepared.repo, '..', 'hooks');
    const args = [
      '-C', prepared.repo,
      '-c', 'core.autocrlf=false', '-c', 'core.eol=lf', '-c', `core.hooksPath=${hooks}`,
      '-c', 'credential.helper=',
      '-c', `core.askPass=${channel.launcherPath}`,
      '-c', 'http.followRedirects=false',
      '-c', 'http.version=HTTP/1.1',
      'push', '--porcelain', pushRemote, `${prepared.sha}:${parentedRef}`
    ];
    if (args.some(arg => arg.includes(token) || arg.startsWith('+') ||
        arg.includes('refs/heads/main') || arg.includes(pushRef) || arg.includes(protectedHead) ||
        arg.includes(protectedPushHead) || arg.includes('--amend'))) {
      return parentedOutcome({ stopped: 'setup', git, fetches, pushes });
    }
    pushes += 1;
    const pushed = await runGit(spawnImpl, args, pushEnv, 'status');
    await channel.close();
    const prompted = channel.used.password === 1 && channel.used.extra !== true;
    if (pushed.error || pushed.code !== 0 || !prompted || !createdNewRef(pushed.stdout, parentedRef) ||
        String(pushed.stdout ?? '').includes(token)) {
      return parentedOutcome({ ...classify(pushed, channel.used), git: git + 1, fetches, pushes, askpass: false });
    }
    return parentedOutcome({
      ok: true, branch: parentedBranch, sha: prepared.sha, parent: prepared.parent, calls: 0, signIn: false,
      status: 200, git: git + 1, fetches, pushes, askpass: true
    });
  } catch {
    return parentedOutcome({ stopped: 'spawn', git, fetches, pushes });
  } finally {
    await channel?.close();
    channel?.remove();
    try {
      prepared.remove();
    } catch {
      return parentedOutcome({ stopped: 'cleanup', ok: false, git, fetches, pushes });
    }
  }
}

export async function parentedVerifiedAuthor(loadGrant, author, options = {}) {
  const gate = await pushGate(loadGrant, author, { login: options.login });
  if (!gate.ok || parentedOverride(options)) return parentedOutcome({ denial: 'Repository denied' });
  let row;
  try { row = await loadGrant(String(author)); }
  catch { return parentedOutcome({ denial: 'Repository denied' }); }
  if (!row || typeof row.token !== 'string' || !row.token || row.login !== 'dunalduck0') {
    return parentedOutcome({ denial: 'Repository denied' });
  }
  return authorParentedPush({ login: row.login, token: row.token, revoked: false }, {
    spawn: options.spawn,
    removeDirectory: options.removeDirectory
  });
}
