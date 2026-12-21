import { createHmac } from 'node:crypto';
import { sharedBody } from './shared-entry.js';

const patterns = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi,
  /(?:github_pat_|gh[opusr]_)[a-z0-9_-]+/gi,
  /((?:proxy-)?authorization["']?\s*[:=]\s*)[^\r\n]+/gi,
  /((?:password|passwd|token|key)["']?\s*[:=]\s*)(?:(?:Bearer|Basic)\s+)?(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s,;&}]+)/gi
];

// Match against the original: removing a label first can hide a PEM header,
// and a configured literal can overlap a longer token.
function redact(value, literals, framed) {
  if (typeof value !== 'string' || !value.isWellFormed() || value.includes('\0')) throw Error('Content withheld');
  const ranges = [];
  for (const rule of patterns) {
    const pattern = new RegExp(rule);
    for (let match; (match = pattern.exec(value));) {
      const start = match.index + (match[1]?.length ?? 0);
      // An already masked field ends before its JSON delimiter. Continue
      // scanning the remaining fields, even for a line-wide authorization.
      if (framed && match[1] && value.startsWith('[redacted]"', start)) {
        pattern.lastIndex = start + '[redacted]'.length;
      } else ranges.push([start, pattern.lastIndex]);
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
    check: (value, framed = false) => redact(value, literals, framed),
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

export function feedback(check, event) {
  const invalid = () => { throw Error('Invalid'); };
  if (!event || Object.getPrototypeOf(event) !== Object.prototype || Object.keys(event).length !== 7 ||
      typeof event.head !== 'string' || !/^[a-f0-9]{64}$/.test(event.head) ||
      !['pending', 'passed', 'failed'].includes(event.ci) ||
      !['pending', 'approved', 'changes'].includes(event.review) ||
      ![event.open, event.draft, event.rules].every(v => typeof v === 'boolean') ||
      !Array.isArray(event.threads) || event.threads.length > 10) invalid();
  const { head, ci, review, open, draft, rules } = event;
  const threads = event.threads.map(item => {
    if (!item || Object.keys(item).length !== 2 ||
        !['question', 'change', 'unresolved', 'outside'].includes(item.kind) ||
        typeof item.text !== 'string' || !item.text.trim()) invalid();
    return { kind: item.kind, text: check(item.text) };
  });
  const result = { head, ci, review, open, draft, rules, threads };
  if (size(event) > 4096 || size(result) > 4096 || check(head) !== head) invalid();
  return result;
}

export const eligible = (event, head) => event.head === head && event.open === true &&
  event.draft === false && event.rules === true && event.ci === 'passed' &&
  event.review === 'approved' && event.threads.length === 0;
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

export function recalledEntry(check, row, author) {
  if (!row || Object.getPrototypeOf(row) !== Object.prototype || row.author !== author) return null;
  if (typeof row.id !== 'string' || !row.id || row.id.includes('\0')) return null;
  if (typeof row.text !== 'string' || !row.text || row.text.includes('\0')) return null;
  if (typeof row.runId !== 'string' || !row.runId || row.runId.includes('\0')) return null;
  if (!Number.isInteger(row.version) || row.version < 1) return null;
  try {
    const id = check(row.id);
    const text = check(row.text);
    const bound = check(row.author);
    const runId = check(row.runId);
    const sessionId = row.sessionId == null ? null : check(row.sessionId);
    if (id !== row.id || text !== row.text || bound !== author || runId !== row.runId) return null;
    if (row.sessionId != null && sessionId !== row.sessionId) return null;
    return { id, text, author: bound, runId, version: row.version, sessionId };
  } catch { return null; }
}

export function sharedRecord(check, row, author, runId) {
  if (!row || Object.getPrototypeOf(row) !== Object.prototype) return null;
  if (row.text !== sharedBody || row.author !== author || row.runId !== runId) return null;
  if (typeof row.id !== 'string' || !row.id || row.id.includes('\0')) return null;
  if (!Number.isInteger(row.version) || row.version < 1) return null;
  try {
    if ([row.id, row.text, row.author, row.runId, row.sessionId].some(value => value != null && check(value) !== value)) return null;
  } catch { return null; }
  return {
    id: row.id, text: row.text, author: row.author, runId: row.runId, version: row.version,
    sessionId: row.sessionId ?? null
  };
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
