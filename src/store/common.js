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

const prObject = value => value && typeof value === 'object' && !Array.isArray(value);
const prSHA = value => typeof value === 'string' && /^[a-fA-F0-9]{40}$/.test(value);
const prSameSHA = (left, right) => prSHA(left) && prSHA(right) && left.toLowerCase() === right.toLowerCase();
const prTime = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value);
const prCI = ['pending', 'passing', 'failing', 'unknown'];
const prStates = ['draft', 'open', 'merged', 'closed', 'unknown', 'head_changed'];
const prDecisions = ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'PENDING', 'unknown'];
const prBlockers = ['pr_not_open', 'head_changed', 'checks_pending', 'checks_failing', 'checks_unknown', 'review_pending', 'review_unknown', 'review_requested', 'changes_requested', 'branch_behind', 'branch_unknown', 'branch_blocked', 'blocking_threads'];
const prCheckStatus = ['queued', 'requested', 'waiting', 'pending', 'in_progress', 'completed', 'unknown'];
const prConclusion = ['success', 'neutral', 'skipped', 'failure', 'timed_out', 'cancelled', 'action_required', 'stale', 'startup_failure', 'unknown'];
const prList = value => Array.isArray(value) ? value.slice(0, 100) : [];
const prName = async (value, redactor) => typeof value === 'string' && value.length <= 255 ? (await sanitized(value, redactor)).slice(0, 255) : undefined;
const prActor = async (value, redactor) => value?.id ? { id: typeof value.id === 'string' ? await sanitized(value.id, redactor) : value.id, ...(typeof value.login === 'string' ? { login: await sanitized(value.login, redactor) } : {}) } : undefined;
const prObservation = (value, headSha) => {
  if (!prObject(value)) return undefined;
  const state = [...prCI, 'head_changed'].includes(value.state) ? value.state : undefined;
  const ci = prCI.includes(value.ci) && state !== 'head_changed' && state !== 'unknown' ? value.ci : 'unknown';
  const timestamp = prTime(value.observedAt) ? { observedAt: value.observedAt } : {};
  if (prSHA(value.headSha) && prSHA(headSha) && !prSameSHA(value.headSha, headSha)) return { state: 'head_changed', ci: 'unknown', headSha, observedHeadSha: value.headSha, ...timestamp };
  if (ci !== 'unknown' && (!prSHA(value.headSha) || !prSameSHA(value.headSha, headSha))) return { state: 'unknown', ci: 'unknown', ...(prSHA(headSha) ? { headSha } : {}), ...timestamp };
  return { state: state || ci, ci, ...(prSHA(value.headSha) ? { headSha: value.headSha } : {}), ...(prSHA(value.observedHeadSha) ? { observedHeadSha: value.observedHeadSha } : {}), ...timestamp };
};
export async function protectPR(value, redactor = redact) {
  if (!value) return value;
  const entry = structuredClone(value);
  if (entry.actor) entry.actor = await prActor(entry.actor, redactor);
  for (const key of ['title', 'body']) if (typeof entry[key] === 'string') entry[key] = await sanitized(entry[key], redactor);
  if (entry.pr) {
    const pr = entry.pr;
    if (Number.isSafeInteger(pr.number) && pr.number > 0 && typeof entry.repository === 'string' && pr.url === `https://github.com/${entry.repository}/pull/${pr.number}`) entry.pr = { number: pr.number, url: pr.url };
    else delete entry.pr;
  }
  if (entry.observation) entry.observation = prObservation(entry.observation, entry.headSha);
  if (entry.lifecycle) {
    const input = entry.lifecycle;
    if (!prObject(input)) { delete entry.lifecycle; return entry; }
    const changed = input.state === 'head_changed' || prSHA(input.headSha) && prSHA(entry.headSha) && !prSameSHA(input.headSha, entry.headSha);
    const state = changed ? 'head_changed' : prStates.includes(input.state) ? input.state : 'unknown';
    const current = prSHA(entry.headSha) ? entry.headSha : prSHA(input.headSha) ? input.headSha : undefined;
    const observedHeadSha = changed ? prSHA(input.observedHeadSha) ? input.observedHeadSha : prSHA(input.headSha) ? input.headSha : undefined : undefined;
    const safe = { state, ...(current ? { headSha: current } : {}), ...(observedHeadSha ? { observedHeadSha } : {}), ci: changed ? 'unknown' : prCI.includes(input.ci) ? input.ci : 'unknown', checks: [], reviews: [], reviewRequests: [], gateBlockers: [] };
    if (prTime(input.observedAt)) safe.observedAt = input.observedAt;
    if (!changed) {
      for (const item of prList(input.checks)) if (prObject(item)) {
        const name = await prName(item.name, redactor);
        if (!name) continue;
        if (prSHA(item.headSha) && prSHA(current) && !prSameSHA(item.headSha, current)) continue;
        const check = { name, state: prCI.includes(item.state) ? item.state : 'unknown', required: item.required === true };
        if (prCheckStatus.includes(item.status)) check.status = item.status;
        if (prConclusion.includes(item.conclusion)) check.conclusion = item.conclusion;
        if (prSHA(item.headSha)) check.headSha = item.headSha;
        safe.checks.push(check);
      }
      for (const item of prList(input.reviews)) if (prObject(item)) {
        const author = await prName(item.author || item.login, redactor);
        if (author && prDecisions.includes(item.state)) safe.reviews.push({ author, state: item.state });
      }
      for (const item of prList(input.reviewRequests)) if (prObject(item)) {
        const login = await prName(item.login, redactor); const name = await prName(item.name, redactor);
        if (login) safe.reviewRequests.push({ login });
        else if (name) safe.reviewRequests.push({ name, type: 'team' });
      }
      for (const blocker of prList(input.gateBlockers)) if (prBlockers.includes(blocker) && !safe.gateBlockers.includes(blocker)) safe.gateBlockers.push(blocker);
    } else safe.gateBlockers = ['head_changed'];
    entry.lifecycle = safe;
  }
  return entry;
}
