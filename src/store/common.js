import { createHash } from 'node:crypto';

export const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
export class ServiceError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const marker = '[REDACTED]';
const token = /(?:\b(?:gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|sk-[A-Za-z0-9_-]{12,}|AKIA[A-Z0-9]{16}|(?:private|secret|token)-(?:token|key|secret|value|password)-[A-Za-z0-9_-]{4,}|(?:secret|token)-[A-Za-z0-9_-]{8,})\b)/gi;
const assignment = /\b((?:authorization|proxy-authorization|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|password|passwd|pwd|secret|token|credential)["']?\s*[:=]\s*)(?:(Bearer|Basic)\s+)?(?:(["'])[^\r\n]*?\3|[^\s,;&"'<>]+)/gi;
const bearer = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]{4,}=*/gi;
const userinfo = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi;
const query = /([?&](?:access_token|refresh_token|api_key|token|secret|password|client_secret|signature|sig|key)=)[^&#\s]*/gi;
const privateKey = /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z ]+ )?PRIVATE KEY-----/gi;
export function redact(text) {
  if (typeof text !== 'string') throw new Error('Invalid content');
  return text.replace(privateKey, marker).replace(userinfo, `$1${marker}@`).replace(query, `$1${marker}`).replace(assignment, (all, key, scheme, quote) => `${key}${scheme ? `${scheme} ` : ''}${quote || ''}${marker}${quote || ''}`).replace(bearer, `$1 ${marker}`).replace(token, marker);
}
export async function sanitized(text, redactor = redact) {
  try {
    const value = await redactor(text);
    if (typeof value !== 'string') throw new Error('Invalid redaction');
    return value;
  } catch { throw new ServiceError(503, 'Content redaction unavailable.'); }
}
export const taskHash = task => createHash('sha256').update(task).digest('hex');
export function sessionActors(value) {
  const actors = new Map();
  for (const actor of [value.creator, ...(value.participants || []), ...(value.runs || []).map(run => run.author)]) {
    if (actor?.id && !actors.has(actor.id)) actors.set(actor.id, { id: actor.id, ...(actor.login ? { login: actor.login } : {}) });
  }
  return [...actors.values()];
}
export async function protect(value, redactor = redact) {
  if (!value) return value;
  const copy = structuredClone(value);
  for (const run of copy.runs || []) {
    if (typeof run.task === 'string') {
      if (!run.taskHash) run.taskHash = taskHash(run.task);
      run.task = await sanitized(run.task, redactor);
    }
    if (typeof run.reason === 'string') run.reason = await sanitized(run.reason, redactor);
    for (const event of run.events || []) if (typeof event.text === 'string') event.text = await sanitized(event.text, redactor);
  }
  for (const note of copy.notes || []) if (typeof note.text === 'string') {
    if (!note.contentHash) note.contentHash = taskHash(note.text);
    note.text = await sanitized(note.text, redactor);
    if (note.author?.id) note.author = { id: note.author.id, ...(note.author.login ? { login: note.author.login } : {}) };
  }
  if (Array.isArray(copy.runs)) copy.participants = sessionActors(copy);
  return copy;
}
export function publicRun(run) {
  if (!run) return run;
  const { taskHash: ignored, ...value } = run;
  return value;
}
export function publicSession(value) {
  const { artifacts, pullRequests, ...session } = value;
  return { ...session, runs: value.runs?.map(publicRun), ...(value.notes ? { notes: value.notes.map(note => { const { contentHash, ...publicNote } = note; return publicNote; }) } : {}) };
}
export function publicMemory(value) {
  if (!value) return value;
  const { contentHash, ...entry } = value;
  return entry;
}
export async function protectMemory(value, redactor) {
  if (!value) return value;
  const entry = structuredClone(value);
  if (typeof entry.text === 'string') {
    if (!entry.contentHash) entry.contentHash = taskHash(entry.text);
    entry.text = await sanitized(entry.text, redactor);
  }
  if (entry.author?.id) entry.author = { id: entry.author.id, ...(entry.author.login ? { login: entry.author.login } : {}) };
  return entry;
}
