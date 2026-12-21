import { grantFailure, scratchAuthors, scratchRepositories } from './index.js';

const maxArchive = 32 * 1024 * 1024;
const requestMs = 120000;

function outcome(fields) {
  return {
    ok: false, denial: null, stopped: null, status: null, calls: 0, signIn: false,
    branch: null, sha: null, readme: false, ...fields
  };
}

function aliceRepository() {
  return scratchRepositories.dunalduck0;
}

function deniedRow(row, repository) {
  if (repository !== aliceRepository()) return true;
  if (!row || row.revoked === true || typeof row.token !== 'string' || !row.token || /[\s\u0000]/.test(row.token)) return true;
  return grantFailure({ login: row.login, revoked: false }, 'repository', repository) !== null;
}

function safeBranch(value, token) {
  if (typeof value !== 'string' || !value || value.length > 250) return null;
  if (value === 'HEAD' || value.includes('..') || value.includes('//') || value.startsWith('-') ||
      value.startsWith('/') || value.endsWith('/')) return null;
  if (!/^[A-Za-z0-9._/-]+$/.test(value)) return null;
  if (token && value.includes(token)) return null;
  return value;
}

function safeSha(value, token) {
  if (typeof value !== 'string' || !/^[0-9a-f]{40}$/.test(value)) return null;
  if (token && value.includes(token)) return null;
  return value;
}

function readmeEntry(name) {
  return name === 'README.md' || name.endsWith('/README.md');
}

function zipNames(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22 || buffer.length > maxArchive) return null;
  const min = Math.max(0, buffer.length - (22 + 65535));
  let eocd = -1;
  for (let i = buffer.length - 22; i >= min; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const here = buffer.readUInt16LE(eocd + 8);
  const total = buffer.readUInt16LE(eocd + 10);
  const size = buffer.readUInt32LE(eocd + 12);
  const offset = buffer.readUInt32LE(eocd + 16);
  if (here === 0xffff || total === 0xffff || size === 0xffffffff || offset === 0xffffffff) return null;
  if (here !== total || offset > buffer.length || size > buffer.length - offset) return null;
  const names = [];
  let pos = offset;
  const end = offset + size;
  for (let n = 0; n < total; n += 1) {
    if (pos + 46 > end || buffer.readUInt32LE(pos) !== 0x02014b50) return null;
    if (buffer.readUInt16LE(pos + 8) & 1) return null;
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const nameAt = pos + 46;
    if (nameAt + nameLen + extraLen + commentLen > end) return null;
    names.push(buffer.toString('utf8', nameAt, nameAt + nameLen));
    pos = nameAt + nameLen + extraLen + commentLen;
  }
  return pos === end ? names : null;
}

function archiveTarget(api, location, token) {
  if (typeof location !== 'string' || !location || location.includes(token)) return null;
  let source;
  let target;
  try {
    source = new URL(api);
    target = new URL(location);
  } catch {
    return null;
  }
  if (target.username || target.password || target.hash) return null;
  if (target.href.includes(token)) return null;
  if (source.protocol === 'https:' && source.hostname === 'api.github.com') {
    if (target.protocol === 'https:' && target.hostname === 'codeload.github.com') return target;
    return null;
  }
  if (source.protocol === 'http:' && source.hostname === '127.0.0.1') {
    if (target.protocol === 'http:' && target.hostname === '127.0.0.1' && target.port && target.port !== source.port) return target;
  }
  return null;
}

async function cancel(response) {
  try { await response?.body?.cancel?.(); } catch { /* already closed */ }
}

export async function authorRepositoryRead(row, repository, options = {}) {
  if (deniedRow(row, repository)) return outcome({ denial: 'Repository denied' });
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const api = (options.api ?? 'https://api.github.com').replace(/\/$/, '');
  const token = row.token;
  let calls = 0;
  const stop = (stopped, status = null) => outcome({
    stopped, status, calls, signIn: status === 401
  });
  async function request(path, archive) {
    calls += 1;
    let response;
    try {
      response = await fetchImpl(`${api}${path}`, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(requestMs),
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
    if (response.status >= 300 && response.status < 400) {
      const location = archive ? String(response.headers?.get?.('location') ?? '') : '';
      await cancel(response);
      return { status: response.status, redirect: true, location };
    }
    if (response.status < 200 || response.status >= 300) {
      await cancel(response);
      return { status: response.status };
    }
    try {
      if (!archive) return { status: response.status, text: await response.text() };
      const declared = Number(response.headers?.get?.('content-length'));
      if (Number.isFinite(declared) && declared > maxArchive) {
        await cancel(response);
        return { status: response.status, overflow: true };
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > maxArchive) return { status: response.status, overflow: true };
      return { status: response.status, bytes };
    } catch {
      return { lost: true, status: response.status };
    }
  }
  async function download(target) {
    let response;
    try {
      response = await fetchImpl(target.href, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(requestMs),
        headers: { Accept: 'application/octet-stream', 'User-Agent': 'archon-lite' }
      });
    } catch {
      return { lost: true };
    }
    if (!response || typeof response.status !== 'number') return { lost: true };
    if (response.status >= 300 && response.status < 400) {
      await cancel(response);
      return { status: response.status, redirect: true };
    }
    if (response.status < 200 || response.status >= 300) {
      await cancel(response);
      return { status: response.status };
    }
    try {
      const declared = Number(response.headers?.get?.('content-length'));
      if (Number.isFinite(declared) && declared > maxArchive) {
        await cancel(response);
        return { status: response.status, overflow: true };
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > maxArchive) return { status: response.status, overflow: true };
      return { status: response.status, bytes };
    } catch {
      return { lost: true, status: response.status };
    }
  }
  function failed(result) {
    if (result?.lost) return stop('response-lost', result.status ?? null);
    if (result?.redirect) return stop('redirect', result.status ?? null);
    if (result?.overflow) return stop('archive', result.status ?? null);
    return stop('http', result?.status ?? null);
  }
  const repo = await request(`/repos/${repository}`, false);
  if (repo.lost || repo.redirect || repo.status !== 200) return failed(repo);
  let body;
  try { body = repo.text ? JSON.parse(repo.text) : null; }
  catch { return stop('response-lost', repo.status); }
  if (!body || body.full_name !== repository) return stop('repository', repo.status);
  const branch = safeBranch(body.default_branch, token);
  if (!branch) return stop('withheld', repo.status);
  const tip = await request(`/repos/${repository}/commits/${encodeURIComponent(branch)}`, false);
  if (tip.lost || tip.redirect || tip.status !== 200) return failed(tip);
  let commit;
  try { commit = tip.text ? JSON.parse(tip.text) : null; }
  catch { return stop('response-lost', tip.status); }
  const sha = safeSha(commit?.sha, token);
  if (!sha) return stop('sha', tip.status);
  const archive = await request(`/repos/${repository}/zipball/${encodeURIComponent(branch)}`, true);
  if (archive.lost || archive.status !== 200 && !archive.redirect) return failed(archive);
  let bytes = archive.bytes;
  if (archive.redirect) {
    const target = archiveTarget(api, archive.location, token);
    if (!target) return stop('redirect', archive.status);
    const handed = await download(target);
    if (handed.lost || handed.redirect || handed.overflow || handed.status !== 200) return failed(handed);
    bytes = handed.bytes;
  }
  if (archive.overflow) return stop('archive', archive.status);
  const names = zipNames(bytes);
  if (!names) return stop('archive', 200);
  if (!names.some(readmeEntry)) return stop('readme', 200);
  return outcome({ ok: true, branch, sha, readme: true, calls, status: 200 });
}

function gateDenied() {
  return { ok: false, denial: 'Repository denied', calls: 0, signIn: false, readme: false };
}

export async function readGate(loadGrant, author, repository, options = {}) {
  if (typeof loadGrant !== 'function' || String(author) !== '51274745') return gateDenied();
  if (options.token || options.row || options.grant || options.api || options.fetch) return gateDenied();
  if (repository !== aliceRepository() || options.login !== 'dunalduck0') return gateDenied();
  if (scratchAuthors[String(author)] !== 'dunalduck0' || aliceRepository() !== repository) return gateDenied();
  let row;
  try { row = await loadGrant(String(author)); }
  catch { return gateDenied(); }
  if (!row || String(row.author) !== '51274745' || row.login !== 'dunalduck0') return gateDenied();
  if (row.admitted !== true || row.bound !== true || row.revoked === true) return gateDenied();
  if (typeof row.token !== 'string' || !row.token || /[\s\u0000]/.test(row.token)) return gateDenied();
  if (grantFailure({ login: row.login, revoked: false }, 'repository', repository)) return gateDenied();
  return { ok: true, calls: 0, signIn: false };
}

export async function readVerifiedAuthor(loadGrant, author, repository, options = {}) {
  const gate = await readGate(loadGrant, author, repository, { login: options.login });
  if (!gate.ok || options.token || options.row || options.grant) return outcome({ denial: 'Repository denied' });
  let row;
  try { row = await loadGrant(String(author)); }
  catch { return outcome({ denial: 'Repository denied' }); }
  if (!row || typeof row.token !== 'string' || !row.token) return outcome({ denial: 'Repository denied' });
  return authorRepositoryRead({ login: row.login, token: row.token, revoked: false }, repository, {
    api: options.api,
    fetch: options.fetch
  });
}
