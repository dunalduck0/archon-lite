import { createHmac } from 'node:crypto';

const patterns = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi,
  /(?:github_pat_|gh[opusr]_)[a-z0-9_-]+/gi,
  /((?:proxy-)?authorization["']?\s*[:=]\s*)[^\r\n]+/gi,
  /((?:password|passwd|token|key)["']?\s*[:=]\s*)(?:(?:Bearer|Basic)\s+)?(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s,;&}]+)/gi
];

// Match against the original: removing a label first can hide a PEM header,
// and a configured literal can overlap a longer token.
function redact(value, literals) {
  if (typeof value !== 'string' || !value.isWellFormed() || value.includes('\0')) throw Error('Content withheld');
  const ranges = [];
  for (const pattern of patterns) {
    for (const match of value.matchAll(pattern)) {
      ranges.push([match.index + (match[1]?.length ?? 0), match.index + match[0].length]);
    }
  }
  for (const literal of literals) {
    for (let at = value.indexOf(literal); at !== -1; at = value.indexOf(literal, at + 1)) {
      ranges.push([at, at + literal.length]);
    }
  }
  let result = '', end = 0;
  for (const [start, next] of ranges.sort((a, b) => a[0] - b[0])) {
    if (start >= end) result += value.slice(end, start) + '[redacted]';
    end = Math.max(end, next);
  }
  return result + value.slice(end);
}

export function contentPolicy(env) {
  const key = env.C2_FINGERPRINT_KEY;
  if (typeof key !== 'string' || !/^[\da-f]{64}$/i.test(key)) throw Error('Invalid fingerprint key');
  let literals;
  try {
    literals = JSON.parse(env.C2_LITERALS ?? '[]');
    if (!Array.isArray(literals) || literals.some(s => typeof s !== 'string' || !s || !s.isWellFormed())) {
      throw Error();
    }
  } catch { throw Error('Invalid content configuration'); }
  literals.push(key);
  return {
    check: value => redact(value, literals),
    fingerprint(value) {
      return createHmac('sha256', Buffer.from(key, 'hex')).update(JSON.stringify(value)).digest('hex');
    }
  };
}

export function checked(check, value) {
  if (typeof value === 'string') return check(value);
  if (Array.isArray(value)) return value.map(item => checked(check, item));
  if (value && !(value instanceof Date) && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, checked(check, v)]));
  }
  return value;
}

const schemas = new Map([
  ['workspace.edit', ['path', 'text']],
  ['sessions.search', ['text?', 'status?']], ['passages.search', ['text']],
  ['sessions.read', ['id']], ['note.append', ['text']],
  ['memory.search', ['text?', 'author?']], ['memory.read', ['id']],
  ['memory.create', ['text']], ['memory.update', ['id', 'version', 'text']]
]);
const size = value => Buffer.byteLength(JSON.stringify(value));
export const validId = value => typeof value === 'string' && /^[\w-]{1,100}$/.test(value);
export const validRepository = (id, check) => validId(id) && check(id) === id;
export const validPath = value => typeof value === 'string' && /^[a-zA-Z0-9][\w.-]{0,79}$/.test(value);
const fields = {
  path: validPath,
  id: validId,
  version: value => Number.isSafeInteger(value) && value > 0 && value < 2147483647,
  text: value => typeof value === 'string' && value.trim(),
  status: value => ['queued', 'running', 'waiting', 'blocked', 'stopped', 'finished', 'failed'].includes(value),
  author: value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value)
};

export function parseCall({ check, fingerprint }, callId, operation, input) {
  const schema = schemas.get(operation);
  if (!schema || !validId(callId) || check(callId) !== callId || !input ||
      Object.getPrototypeOf(input) !== Object.prototype) throw Error('Invalid');
  const original = {};
  for (const field of schema) {
    const name = field.replace('?', '');
    if (field.endsWith('?') && !Object.hasOwn(input, name)) continue;
    const value = Object.getOwnPropertyDescriptor(input, name)?.value;
    if (!fields[name](value)) throw Error('Invalid');
    original[name] = value;
  }
  const request = { callId, operation, args: original };
  if (Reflect.ownKeys(input).length !== Object.keys(original).length || size(request) > 4096) throw Error('Invalid');
  const args = checked(check, original);
  if (args.path !== original.path || args.id !== original.id || args.author !== original.author ||
      args.status !== original.status || size(args) > 4096) throw Error('Invalid');
  return { callId, operation, args, fingerprint: fingerprint(request) };
}

export function bounded(check, rows) {
  const result = { items: [], incomplete: false };
  for (const row of rows) {
    if (result.items.length === 20) {
      result.incomplete = true;
      break;
    }
    const item = checked(check, row);
    result.items.push(item);
    if (size(result) > 8192) {
      result.items.pop();
      result.incomplete = true;
      if (!result.items.length && item.text) {
        const snippet = { ...item, text: check(item.text.slice(0, 1024).toWellFormed()) };
        if (size({ items: [snippet], incomplete: true }) <= 8192) result.items.push(snippet);
      }
      break;
    }
  }
  return result;
}
