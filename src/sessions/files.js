import { posix } from 'node:path';
import { constants, open, readdir } from 'node:fs/promises';
import { validId } from './content.js';

export function uniquePath(path, taken) {
  const ext = posix.extname(path);
  let candidate = path;
  for (let n = 2; taken.has(candidate); n++) {
    candidate = `${path.slice(0, path.length - ext.length)}-${n}${ext}`;
  }
  return candidate;
}

// Ubuntu: pin every directory while opening the next component. Never follow
// a replaced entry, including a symlink in place of a home or files folder.
const fdPath = handle => `/proc/self/fd/${handle.fd}`;
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
async function visit(path, directory, work) {
  let handle;
  try { handle = await open(path, flags | (directory ? constants.O_DIRECTORY : 0)); }
  catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'ENXIO'].includes(error.code)) return null;
    throw error;
  }
  try { return await work(handle); }
  finally { await handle.close(); }
}

function imageType(data) {
  const signature = data.toString('hex', 0, 8);
  if (signature === '89504e470d0a1a0a') return 'png';
  if (signature.startsWith('ffd8ff')) return 'jpeg';
  if (/^GIF8[79]a/.test(data.toString('latin1', 0, 6))) return 'gif';
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'webp';
}
async function inspect(handle, original) {
  const stat = await handle.stat();
  if (!stat.isFile() || stat.nlink !== 1) return null;
  const data = await handle.readFile();
  const extension = posix.extname(original).slice(1).toLowerCase();
  const image = imageType(data);
  if (image) return { modified: stat.mtime, image, data };
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data); }
  catch { return { modified: stat.mtime }; }
  if (/[\x00-\x08\x0b\x0e-\x1f]/.test(text) || /^(bin|exe|pdf|zip)$/.test(extension)) return { modified: stat.mtime };
  return { modified: stat.mtime, text, extension };
}

export function artifacts(homes, check) {
  if (!homes) return;
  function root({ author, sdk }, work) {
    if (!/^\d+$/.test(author) || !validId(sdk)) return null;
    const parts = [author, 'session-state', sdk, 'files'];
    const next = handle => parts.length ? visit(`${fdPath(handle)}/${parts.shift()}`, true, next) : work(handle);
    return visit(homes, true, next);
  }
  return {
    async scan(sources) {
      const entries = [];
      for (const source of sources) {
        async function walk(dir, prefix = '') {
          for (const item of await readdir(fdPath(dir), { withFileTypes: true })) {
            const original = prefix + item.name;
            if (/[\\\ufffd\x00-\x1f]/.test(original) || Buffer.byteLength(original) > 2000 ||
                check(original) !== original || check(item.name) !== item.name) continue;
            const path = `${fdPath(dir)}/${item.name}`;
            if (item.isDirectory()) await visit(path, true, child => walk(child, original + '/'));
            if (!item.isFile()) continue;
            const file = await visit(path, false, handle => inspect(handle, original));
            if (file) entries.push({ source: source.source, author: source.author, original,
              modified: file.modified, supported: Boolean(file.image) || file.text !== undefined });
          }
        }
        await root(source, walk);
      }
      return entries;
    },
    assign(entries, saved) {
      const taken = new Set(saved.map(row => row.display));
      const names = new Map(saved.map(row => [`${row.source}:${row.original}`, row.display]));
      const additions = [];
      const tree = [];
      for (const { source, original, ...info } of entries) {
        let path = names.get(`${source}:${original}`);
        if (!path) {
          path = uniquePath(original, taken);
          if (check(path) !== path) continue;
          taken.add(path);
          additions.push({ source, original, display: path });
        }
        if (check(path) === path) tree.push({ ...info, path });
      }
      return { additions, tree };
    },
    read(source) {
      const parts = source.original.split('/');
      if (parts.some(name => !name || name === '.' || name === '..')) return null;
      function next(dir) {
        const name = parts.shift();
        return visit(`${fdPath(dir)}/${name}`, parts.length > 0,
          parts.length ? next : handle => inspect(handle, source.original));
      }
      return root(source, next);
    }
  };
}
