import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ServiceError, sdkFileID, sdkFileScope } from '../store/common.js';

const failure = (status, message) => new ServiceError(status, message);
const missing = () => failure(404, 'SDK file not found.');
const hash = value => createHash('sha256').update(value).digest('hex');
const id = (entry, path) => `file-${hash(JSON.stringify([entry.actor.id, entry.sdkSessionId, path]))}`;
const directory = value => value && value.isDirectory() && !value.isSymbolicLink();
const file = value => value && value.isFile() && !value.isSymbolicLink();
const inside = (root, path) => { const value = relative(root, path); return value !== '' && value !== '..' && !value.startsWith(`..${sep}`) && !isAbsolute(value); };
const decode = value => { if (typeof value !== 'string') return null; try { return decodeURIComponent(value); } catch { return null; } };
const pathParts = value => {
  if (typeof value !== 'string' || !value || value.length > 4096 || /[\u0000-\u001f\u007f\\]/.test(value) || value.includes('%')) return null;
  const parts = value.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || part.includes(':') || part.endsWith('.') || part.endsWith(' '))) return null;
  return parts;
};
const displayPath = entry => {
  const parts = entry.path.split('/');
  parts[parts.length - 1] = entry.displayName || entry.name;
  return parts.join('/');
};
export function sdkFileSelector(value) {
  if (typeof value !== 'string') return null;
  if (/^file-[a-f0-9]{64}$/.test(value)) return value;
  const path = decode(value);
  return pathParts(path) ? path : null;
}
export function sdkHome(baseDirectory, actor) {
  if (typeof baseDirectory !== 'string' || !baseDirectory || !actor?.id || typeof actor.id !== 'string') throw failure(503, 'SDK file storage unavailable.');
  if (actor.id === 'operator') return resolve(baseDirectory);
  return join(resolve(baseDirectory), `author-${hash(actor.id)}`);
}
export function sdkFileKind(name) {
  const ext = extname(name).toLowerCase();
  if (['.html', '.htm'].includes(ext)) return { kind: 'html', type: 'text/html; charset=utf-8' };
  if (['.md', '.markdown'].includes(ext)) return { kind: 'markdown', type: 'text/plain; charset=utf-8' };
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp', '.ico'].includes(ext)) return { kind: 'image', type: { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp', '.ico': 'image/x-icon' }[ext] };
  if (['.svg'].includes(ext)) return { kind: 'text', type: 'text/plain; charset=utf-8' };
  if (['.txt', '.text', '.log', '.json', '.jsonl', '.yaml', '.yml', '.toml', '.xml', '.csv', '.tsv', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.scss', '.sh', '.bash', '.ps1', '.py', '.go', '.rs', '.java', '.c', '.h', '.cpp', '.hpp', '.cs', '.sql', '.ini', '.conf', '.config', '.env', '.gitignore', '.dockerignore', '.editorconfig'].includes(ext) || ['dockerfile', 'makefile', 'license', 'readme'].includes(name.toLowerCase())) return { kind: 'text', type: 'text/plain; charset=utf-8' };
  return { kind: 'unsupported', type: 'application/octet-stream' };
}
export async function sdkFileWrite(base, registration, path, content) {
  if (!registration?.actor?.id || !sdkFileID(registration.sdkSessionId)) throw failure(503, 'SDK file registration unavailable.');
  const parts = pathParts(path);
  if (!parts || parts.length > 20 || typeof content !== 'string' || !content.length || Buffer.byteLength(content) > 65536) throw failure(400, 'SDK file requires a relative path and 1–65536 UTF-8 bytes.');
  const baseStat = await lstat(base).catch(error => { if (error.code === 'ENOENT') return; throw failure(503, 'SDK file storage unavailable.'); });
  if (baseStat?.isSymbolicLink()) throw failure(403, 'SDK file root is not a regular directory.');
  const home = sdkHome(base, registration.actor); const all = [home, join(home, 'session-state'), join(home, 'session-state', registration.sdkSessionId), join(home, 'session-state', registration.sdkSessionId, 'files'), ...parts.slice(0, -1).map((_, index) => join(home, 'session-state', registration.sdkSessionId, 'files', ...parts.slice(0, index + 1)))];
  for (const current of all) {
    const stat = await noLink(current);
    if (stat && !directory(stat)) throw failure(403, 'SDK file path is not a regular directory.');
    if (!stat) {
      try { await mkdir(current, { recursive: current === home, mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw failure(503, 'SDK file storage unavailable.'); }
      if (!directory(await noLink(current))) throw failure(403, 'SDK file path is not a regular directory.');
    }
  }
  const target = join(all.at(-1), parts.at(-1));
  const prior = await noLink(target);
  if (prior && !file(prior)) throw failure(403, 'SDK file path is not a regular file.');
  try {
    const handle = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW || 0), 0o600);
    try { await handle.writeFile(content); } finally { await handle.close(); }
  } catch (error) { if (['ELOOP', 'EISDIR'].includes(error.code)) throw failure(403, 'SDK file path is not a regular file.'); throw failure(503, 'SDK file storage unavailable.'); }
  return (await sdkFiles(base, [registration])).find(item => item.path === path);
}
async function noLink(path) {
  let stat;
  try { stat = await lstat(path); } catch (error) { if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return; throw failure(503, 'SDK file storage unavailable.'); }
  return stat.isSymbolicLink() ? undefined : stat;
}
async function contained(base, parts) {
  let current = base;
  for (const part of parts) {
    current = join(current, part);
    const stat = await noLink(current);
    if (!stat) return;
    if (part !== parts.at(-1) && !directory(stat)) return;
  }
  return current;
}
async function root(base, entry) {
  if (!sdkFileID(entry.sdkSessionId)) return;
  const home = sdkHome(base, entry.actor);
  const parts = ['session-state', entry.sdkSessionId, 'files'];
  let current = home;
  if (!directory(await noLink(current))) return;
  const resolved = await realpath(current).catch(() => undefined);
  if (!resolved || resolved !== current) return;
  for (const part of parts) {
    current = join(current, part);
    if (!directory(await noLink(current))) return;
  }
  const real = await realpath(current).catch(() => undefined);
  if (!real || real !== current || !inside(home, real)) return;
  return current;
}
async function walk(root, parts = [], depth = 0) {
  if (depth > 40) return [];
  const current = join(root, ...parts);
  let names;
  try { names = await readdir(current); } catch (error) { if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return []; throw failure(503, 'SDK file storage unavailable.'); }
  const result = [];
  for (const name of names.sort((a, b) => a.localeCompare(b, 'en'))) {
    const path = [...parts, name].join('/');
    if (!pathParts(path)) continue;
    const full = join(current, name);
    const stat = await noLink(full);
    if (directory(stat)) result.push(...await walk(root, [...parts, name], depth + 1));
    else if (file(stat)) result.push({ path, name, modifiedAt: stat.mtime.toISOString(), size: stat.size, createdAt: Number.isFinite(stat.birthtimeMs) && stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs });
  }
  return result;
}
function names(entries) {
  const grouped = new Map();
  for (const entry of entries) {
    const key = entry.path;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(entry);
  }
  const dirs = new Set();
  for (const entry of entries) {
    const parts = entry.path.split('/');
    for (let index = 1; index < parts.length; index++) dirs.add(parts.slice(0, index).join('/'));
  }
  for (const [path, values] of grouped) {
    values.sort((a, b) => a.createdAt - b.createdAt || (a.registeredAt || '').localeCompare(b.registeredAt || '') || a.id.localeCompare(b.id));
    for (const [index, entry] of values.entries()) {
      if (index === 0 && !dirs.has(path)) { entry.displayName = entry.name; continue; }
      const extension = extname(entry.name);
      const stem = extension ? entry.name.slice(0, -extension.length) : entry.name;
      let number = index + 1;
      let candidate = `${stem}-${number}${extension}`;
      while (grouped.has(path.slice(0, path.lastIndexOf('/') + 1) + candidate) || dirs.has(path.slice(0, path.lastIndexOf('/') + 1) + candidate)) candidate = `${stem}-${++number}${extension}`;
      entry.displayName = candidate;
    }
  }
  return entries;
}
export async function sdkFiles(base, registrations) {
  const values = [];
  for (const entry of registrations) {
    const current = await root(base, entry);
    if (!current) continue;
    for (const value of await walk(current)) values.push({ ...value, id: id(entry, value.path), sessionId: entry.sessionId, runId: entry.runId, sdkSessionId: entry.sdkSessionId, actor: entry.actor, registeredAt: entry.createdAt, ...sdkFileKind(value.name) });
  }
  return names(values.sort((a, b) => a.path.localeCompare(b.path, 'en') || a.actor.id.localeCompare(b.actor.id, 'en') || a.sdkSessionId.localeCompare(b.sdkSessionId, 'en')));
}
export async function sdkFileOpen(base, registrations, value, mode) {
  const selector = sdkFileSelector(value);
  if (!selector) throw missing();
  if (mode !== undefined && !['source', 'preview'].includes(mode)) throw failure(400, 'Invalid SDK file mode.');
  const values = await sdkFiles(base, registrations);
  const matches = values.filter(item => item.id === selector || displayPath(item) === selector);
  if (matches.length !== 1) throw missing();
  const entry = matches[0];
  if (!entry || entry.kind === 'unsupported') throw missing();
  const current = await root(base, entry);
  if (!current) throw missing();
  const parts = pathParts(entry.path);
  const target = parts && await contained(current, parts);
  if (!target || !inside(current, target)) throw missing();
  const stat = await noLink(target);
  if (!file(stat)) throw missing();
  const real = await realpath(target).catch(() => undefined);
  if (!real || real !== target) throw missing();
  let content;
  try {
    const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size || opened.mtimeMs !== stat.mtimeMs) throw missing();
      content = await handle.readFile();
      const after = await noLink(target);
      if (!file(after) || after.dev !== stat.dev || after.ino !== stat.ino || await realpath(target) !== target) throw missing();
    } finally { await handle.close(); }
  } catch (error) { if (error instanceof ServiceError) throw error; if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) throw missing(); throw failure(503, 'SDK file storage unavailable.'); }
  if (entry.kind === 'image') return { ...entry, content };
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(content); } catch { throw missing(); }
  if (text.includes('\0')) throw missing();
  return { ...entry, content: text, ...(mode === 'source' ? { type: 'text/plain; charset=utf-8' } : {}) };
}
export const sdkFilePolicy = "default-src 'none'; script-src 'none'; style-src 'none'; img-src 'none'; connect-src 'none'; font-src 'none'; media-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox";
export function sdkFileHeaders(response, entry, mode) {
  response.set('Content-Security-Policy', sdkFilePolicy);
  response.set('X-Content-Type-Options', 'nosniff');
  response.set('Referrer-Policy', 'no-referrer');
  response.set('Cache-Control', 'no-store');
  response.set('Content-Disposition', 'inline');
  response.type(mode === 'source' || entry.kind === 'html' ? 'text/plain; charset=utf-8' : entry.type);
}
export function sdkFileReader(scope) { sdkFileScope(scope); return scope; }
