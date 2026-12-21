import { createHash } from 'node:crypto';

export const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
export class ServiceError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const marker = '[REDACTED]';
export async function safety(store, reason) {
  if (reason !== undefined && !['isolation', 'attribution', 'restore'].includes(reason)) throw new ServiceError(400, 'Invalid safety suspension reason.');
  if (typeof store?.safety !== 'function') return;
  const state = await store.safety(reason);
  if (state && (state.suspended !== true || !['isolation', 'attribution', 'restore'].includes(state.reason))) throw new ServiceError(503, 'Safety state is unavailable.');
  return state;
}
export async function safetyGate(store) {
  const state = await safety(store);
  if (state?.suspended) throw new ServiceError(503, state.reason === 'restore' ? 'GitHub writes and new admissions are suspended until restore reconciliation; operator review is required.' : 'GitHub writes and new admissions are suspended after a safety failure; operator review is required.');
}
export async function reconcileSafety(store) {
  const state = await safety(store);
  if (state?.reason !== 'restore') return state;
  if (!store?.prPending || !store?.pendingPushes || !store?.clearRestoreFence) throw new ServiceError(503, 'Restore reconciliation is unavailable.');
  const pending = await store.prPending();
  if (pending.length || (await store.pendingPushes()).length) throw new ServiceError(503, 'Restore reconciliation has outstanding GitHub effects.');
  return store.clearRestoreFence();
}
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
export const replayLimit = 200;
export const replayCursor = (id, head = 0) => `v1:${id}:${head}`;
export function replayPosition(id, cursor) {
  if (typeof cursor !== 'string' || !/^v1:[A-Za-z0-9_-]{1,80}:[0-9]{1,15}$/.test(cursor)) throw new ServiceError(400, 'Invalid replay cursor.');
  const [, owner, number] = cursor.split(':');
  const head = Number(number);
  if (owner !== id || !Number.isSafeInteger(head)) { const error = new ServiceError(404, 'Replay cursor unavailable; full reload required.'); error.reload = true; throw error; }
  return head;
}
export function replayRead(value, cursor, limit = 100) {
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)) throw new ServiceError(400, 'Invalid replay limit.');
  const head = replayPosition(value.id, cursor);
  const state = value.replay || { head: 0, entries: [] };
  if (head > state.head || head < state.head - state.entries.length) {
    const error = new ServiceError(404, 'Replay cursor unavailable; full reload required.'); error.reload = true; throw error;
  }
  const remaining = state.entries.filter(entry => entry.seq > head);
  const deltas = remaining.slice(0, limit);
  return { cursor: replayCursor(value.id, deltas.at(-1)?.seq ?? head), deltas, hasMore: remaining.length > deltas.length };
}
const runDelta = run => {
  const value = { id: run.id, state: run.state };
  for (const key of ['generation', 'reason', 'queueOrder', 'blocker']) if (Object.hasOwn(run, key)) value[key] = run[key];
  if (run.followId) value.following = true;
  if (run.questions?.length) value.question = publicQuestion(run.questions.at(-1));
  else if (run.question) value.question = publicQuestion(run.question);
  return value;
};
export function replayChanges(previous, value) {
  const deltas = [];
  for (const run of value.runs || []) {
    const old = (previous.runs || []).find(item => item.id === run.id);
    if (!old) {
      const { events, ...entry } = publicRun(run);
      deltas.push({ type: 'run', run: entry });
    } else if (JSON.stringify(runDelta(old)) !== JSON.stringify(runDelta(run))) deltas.push({ type: 'run', run: runDelta(run) });
    for (const event of (run.events || []).slice(old?.events?.length || 0)) deltas.push({ type: 'event', runId: run.id, event });
  }
  for (const note of (value.notes || []).slice(previous.notes?.length || 0)) {
    const { contentHash, ...entry } = note; deltas.push({ type: 'note', note: entry });
  }
  if (JSON.stringify(previous.turnHolder) !== JSON.stringify(value.turnHolder)) deltas.push({ type: 'turn', turnHolder: value.turnHolder || null });
  return deltas;
}
export function replayAdvance(previous, value) {
  const deltas = replayChanges(previous, value);
  if (!deltas.length) return;
  const old = previous.replay || { head: 0, entries: [] };
  const entries = [...old.entries, ...deltas.map((delta, index) => ({ seq: old.head + index + 1, ...delta }))].slice(-replayLimit);
  value.replay = { head: old.head + deltas.length, entries };
}
const publicQuestion = question => {
  if (!question) return;
  const value = { requestId: question.requestId, text: question.text, state: question.state, createdAt: question.createdAt };
  if (question.author) value.author = question.author;
  if (question.generation !== undefined) value.generation = question.generation;
  if (question.answer) value.answer = { requestId: question.answer.requestId, text: question.answer.text, createdAt: question.answer.createdAt, ...(question.answer.author ? { author: question.answer.author } : {}) };
  return value;
};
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
    for (const question of run.questions || []) {
      if (question.text !== undefined) {
        if (!question.contentHash) question.contentHash = taskHash(question.text);
        question.text = await sanitized(question.text, redactor);
      }
      if (question.answer?.text !== undefined) {
        if (!question.answer.contentHash) question.answer.contentHash = taskHash(question.answer.text);
        question.answer.text = await sanitized(question.answer.text, redactor);
      }
    }
    if (run.questions?.length) run.question = publicQuestion(run.questions.at(-1));
    else delete run.question;
  }
  for (const note of copy.notes || []) if (typeof note.text === 'string') {
    if (!note.contentHash) note.contentHash = taskHash(note.text);
    note.text = await sanitized(note.text, redactor);
    if (note.author?.id) note.author = { id: note.author.id, ...(note.author.login ? { login: note.author.login } : {}) };
  }
  if (Array.isArray(copy.runs)) copy.participants = sessionActors(copy);
  if (copy.replay) {
    for (const entry of copy.replay.entries || []) {
      if (entry.type === 'event' && typeof entry.event?.text === 'string') entry.event.text = await sanitized(entry.event.text, redactor);
      if (entry.type === 'note' && typeof entry.note?.text === 'string') entry.note.text = await sanitized(entry.note.text, redactor);
      if (entry.type === 'run' && typeof entry.run?.reason === 'string') entry.run.reason = await sanitized(entry.run.reason, redactor);
      if (entry.type === 'run' && typeof entry.run?.task === 'string') entry.run.task = await sanitized(entry.run.task, redactor);
      for (const question of entry.type === 'run' ? [entry.run?.question, ...(entry.run?.questions || [])] : []) {
        if (typeof question?.text === 'string') question.text = await sanitized(question.text, redactor);
        if (typeof question?.answer?.text === 'string') question.answer.text = await sanitized(question.answer.text, redactor);
      }
    }
  }
  return copy;
}
export function publicRun(run) {
  if (!run) return run;
  const { taskHash: ignored, followId, questions, ...value } = run;
  if (run.state === 'blocked') {
    const confirmed = [...(run.events || [])].reverse().find(event => /^(?:Confirmed Git push |PR #\d+ opened|PR repair commit .*: [a-f0-9]{40,64}|Verification: worktree_test=passed)/.test(event.text || ''));
    if (confirmed) value.lastConfirmedStep = confirmed.text.replace(/\.$/, '');
  }
  if (questions) value.questions = questions.map(publicQuestion);
  if (value.question) value.question = publicQuestion(value.question);
  return { ...value, ...(followId ? { following: true } : {}) };
}
export function publicSession(value) {
  const { artifacts, pullRequests, prFollows, sdkFiles, replay, ...session } = value;
  return { ...session, cursor: replayCursor(value.id, replay?.head || 0), runs: value.runs?.map(publicRun), ...(value.notes ? { notes: value.notes.map(note => { const { contentHash, ...publicNote } = note; return publicNote; }) } : {}) };
}
export const sdkFileActor = value => value?.id ? { id: value.id, ...(value.login ? { login: value.login } : {}) } : undefined;
export const sdkFileID = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
export function sdkFileScope(scope) {
  if (!scope?.sessionId || !scope?.actor?.id) throw new ServiceError(403, 'SDK file runtime scope is required.');
  if (!validId(scope.sessionId) || scope.runId !== undefined && !validId(scope.runId)) throw new ServiceError(400, 'Invalid session or run ID.');
}
export function sdkFileRegistration(scope, sdkSessionId, options) {
  sdkFileScope(scope);
  if (!scope.runId) throw new ServiceError(403, 'SDK file runtime scope is required.');
  if (!sdkFileID(sdkSessionId)) throw new ServiceError(400, 'Invalid SDK session ID.');
  if (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(key => !['generation'].includes(key)))) throw new ServiceError(403, 'SDK file runtime scope cannot be changed.');
  if (options?.generation !== undefined && options.generation !== (scope.generation || 0)) throw new ServiceError(409, 'SDK file runtime scope is stale.');
}
export function sdkFileRun(run, scope) {
  if (!run) throw new ServiceError(404, 'Session or run not found.');
  if ((run.generation || 0) !== (scope.generation || 0) || scope.shared && run.author?.id !== scope.actor.id || !scope.shared && scope.actor.id !== 'operator' || scope.active && !scope.active()) throw new ServiceError(409, 'SDK file runtime scope is stale.');
  if (run.state !== 'active') throw new ServiceError(409, 'SDK file runtime scope is stale.');
}
export function sdkFileEntry(value) {
  return { sessionId: value.sessionId, runId: value.runId, sdkSessionId: value.sdkSessionId, actor: sdkFileActor(value.actor), createdAt: value.createdAt };
}
export const followDue = now => new Date((typeof now === 'function' ? now() : now ?? Date.now()) + 30000).toISOString();
export function followTransition(run, previous, follow, now) {
  if (!follow || !run.followId) return;
  if (run.state === 'completed' && ['waiting', 'blocked'].includes(follow.state)) {
    run.state = 'waiting';
  } else if (run.state === 'stopped' && previous?.state !== 'stopped' && follow.state !== 'cancelled') {
    follow.state = 'cancelled'; follow.cancelledAt = new Date(typeof now === 'function' ? now() : now ?? Date.now()).toISOString(); follow.dueAt = null;
  } else if (run.state === 'waiting' && (run.generation || 0) !== (previous?.generation || 0) && previous?.state === 'stopped') {
    follow.state = 'waiting'; follow.generation = run.generation || 0; follow.dueAt = followDue(now); follow.blocker = null; follow.nextAction = 'wait'; delete follow.cancelledAt;
  }
}
export const followTime = now => typeof now === 'function' ? now() : now ?? Date.now();
export const followBackoff = failures => Math.min(300000, 30000 * 2 ** Math.min(failures, 4));
export function followOutcome(follow, lifecycle, failures, now) {
  const timestamp = new Date(followTime(now)).toISOString();
  const state = lifecycle?.state;
  const blockers = lifecycle?.gateBlockers || [];
  const review = lifecycle?.reviews?.find(item => item.state === 'CHANGES_REQUESTED');
  const thread = lifecycle?.threads?.find(item => typeof item.id === 'string');
  const head = lifecycle?.headSha;
  const staleReview = review?.id && review.headSha && head && review.headSha.toLowerCase() !== head.toLowerCase();
  const blocker = state === 'merged' ? null : state === 'head_changed' ? 'head_changed' : state === 'draft' || state === 'closed' ? 'pr_not_open' : blockers.includes('reviewer_ineligible') ? 'reviewer_ineligible' : blockers.includes('checks_failing') ? 'checks_failing' : blockers.includes('changes_requested') && !staleReview ? 'changes_requested' : blockers.includes('checks_pending') ? 'checks_pending' : blockers.includes('blocking_threads') ? 'blocking_threads' : blockers.includes('changes_requested') ? 'review_pending' : blockers[0] || (state === 'unknown' ? 'unavailable' : null);
  const unavailable = state === 'unknown' || blocker === 'unavailable';
  const attempts = unavailable ? failures + 1 : 0;
  const dueAt = new Date(followTime(now) + (unavailable ? followBackoff(attempts) : 30000)).toISOString();
  const nextAction = blocker === 'revoked' ? 'signin' : blocker === 'reviewer_ineligible' || blocker === 'review_unknown' || blocker === 'review_requested' || blocker === 'review_pending' ? 'review' : blocker === 'unavailable' ? 'retry' : blocker === 'pr_not_open' ? 'stop' : blocker === 'checks_failing' ? 'repair' : blocker === 'changes_requested' ? 'review_feedback' : blocker === 'blocking_threads' ? 'review_feedback' : blocker === 'out_of_scope' ? 'narrow_scope' : blocker === 'unresolvable' ? 'resolve_blocker' : 'wait';
  return { follow: { ...follow, ...(review?.id ? { reviewId: review.id } : {}), ...(review?.headSha ? { reviewHeadSha: review.headSha } : {}), ...(Array.isArray(lifecycle?.threads) ? { threads: lifecycle.threads } : {}), ...(blocker !== 'blocking_threads' ? { threadId: undefined, threadBody: undefined } : thread ? { threadId: thread.id, ...(thread.body ? { threadBody: thread.body } : {}) } : {}), observedHeadSha: lifecycle?.observedHeadSha || (state !== 'unknown' && lifecycle?.headSha) || follow.observedHeadSha || follow.headSha, dueAt: state === 'merged' ? null : dueAt, state: state === 'merged' ? 'merged' : blocker && !['checks_pending', 'review_pending', 'review_requested', 'review_unknown', 'branch_unknown'].includes(blocker) ? 'blocked' : 'waiting', blocker, nextAction, observedAt: timestamp }, failures: attempts };
}
export function protectFollow(value) {
  if (!value) return value;
  const safe = Object.fromEntries(['id', 'sessionId', 'runId', 'intentId', 'requestId', 'pr', 'actor', 'generation', 'headSha', 'observedHeadSha', 'reviewId', 'reviewHeadSha', 'threadId', 'threadBody', 'threads', 'dueAt', 'state', 'blocker', 'nextAction', 'observedAt', 'createdAt', 'cancelledAt'].filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));
  if (safe.threadId && !/^PRRT_[A-Za-z0-9_-]{1,100}$/.test(safe.threadId)) delete safe.threadId;
  if (typeof safe.threadBody === 'string') safe.threadBody = safe.threadBody.slice(0, 4000); else delete safe.threadBody;
  if (Array.isArray(safe.threads)) safe.threads = safe.threads.filter(item => item && typeof item.id === 'string' && /^PRRT_[A-Za-z0-9_-]{1,100}$/.test(item.id)).slice(0, 100).map(item => ({ id: item.id, ...(typeof item.path === 'string' ? { path: item.path.slice(0, 255) } : {}), ...(typeof item.body === 'string' ? { body: item.body.slice(0, 4000) } : {}), ...(typeof item.author === 'string' ? { author: item.author.slice(0, 255) } : {}) })); else delete safe.threads;
  if (safe.actor) safe.actor = { id: safe.actor.id, ...(safe.actor.login ? { login: safe.actor.login } : {}) };
  if (safe.pr) safe.pr = { number: safe.pr.number, url: safe.pr.url };
  if (safe.blocker !== undefined && !['head_changed', 'pr_not_open', 'checks_pending', 'checks_failing', 'checks_unknown', 'review_pending', 'review_unknown', 'review_requested', 'reviewer_ineligible', 'changes_requested', 'branch_behind', 'branch_unknown', 'branch_blocked', 'blocking_threads', 'unavailable', 'revoked', 'out_of_scope', 'unresolvable', 'attempt_limit'].includes(safe.blocker)) safe.blocker = null;
  if (safe.nextAction !== undefined && !['wait', 'retry', 'signin', 'review', 'stop', 'repair', 'review_feedback', 'narrow_scope', 'resolve_blocker'].includes(safe.nextAction)) delete safe.nextAction;
  return safe;
}
export function publicFollow(value) {
  if (!value) return;
  const safe = protectFollow(value);
  const keys = ['id', 'generation', 'headSha', 'observedHeadSha', 'dueAt', 'state', 'blocker', 'nextAction', 'observedAt', 'cancelledAt'];
  return Object.fromEntries(keys.filter(key => {
    if (!Object.hasOwn(safe, key)) return false;
    if (key === 'id') return validId(safe[key]);
    if (key === 'generation') return Number.isSafeInteger(safe[key]) && safe[key] >= 0;
    if (key === 'headSha' || key === 'observedHeadSha') return prSHA(safe[key]);
    if (key === 'state') return ['waiting', 'blocked', 'cancelled', 'merged'].includes(safe[key]);
    if (['dueAt', 'observedAt', 'cancelledAt'].includes(key)) return safe[key] === null && key === 'dueAt' || prTime(safe[key]);
    return true;
  }).map(key => [key, safe[key]]));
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
const prBlockers = ['pr_not_open', 'head_changed', 'checks_pending', 'checks_failing', 'checks_unknown', 'review_pending', 'review_unknown', 'review_requested', 'reviewer_ineligible', 'changes_requested', 'branch_behind', 'branch_unknown', 'branch_blocked', 'blocking_threads'];
const prCheckStatus = ['queued', 'requested', 'waiting', 'pending', 'in_progress', 'completed', 'unknown'];
const prConclusion = ['success', 'neutral', 'skipped', 'failure', 'timed_out', 'cancelled', 'action_required', 'stale', 'startup_failure', 'unknown'];
const prList = value => Array.isArray(value) ? value.slice(0, 100) : [];
const prName = async (value, redactor) => typeof value === 'string' && value.length <= 255 ? (await sanitized(value, redactor)).slice(0, 255) : undefined;
const prThreads = async (value, redactor) => {
  const threads = [];
  for (const item of prList(value)) if (prObject(item) && typeof item.id === 'string' && /^PRRT_[A-Za-z0-9_-]{1,100}$/.test(item.id)) {
    threads.push({ id: item.id, ...(typeof item.path === 'string' ? { path: (await sanitized(item.path, redactor)).slice(0, 255) } : {}), ...(typeof item.body === 'string' ? { body: (await sanitized(item.body, redactor)).slice(0, 4000) } : {}), ...(typeof item.author === 'string' ? { author: (await sanitized(item.author, redactor)).slice(0, 255) } : {}) });
  }
  return threads;
};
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
  if (Array.isArray(entry.threads)) entry.threads = await prThreads(entry.threads, redactor);
  for (const key of ['title', 'body']) if (typeof entry[key] === 'string') entry[key] = await sanitized(entry[key], redactor);
  if (entry.pr) {
    const pr = entry.pr;
    if (Number.isSafeInteger(pr.number) && pr.number > 0 && typeof entry.repository === 'string' && pr.url === `https://github.com/${entry.repository}/pull/${pr.number}`) entry.pr = { number: pr.number, url: pr.url };
    else delete entry.pr;
  }
  if (entry.repairedHeadSha && !prSHA(entry.repairedHeadSha)) delete entry.repairedHeadSha;
  const head = entry.repairedHeadSha || entry.headSha;
  if (entry.observation) entry.observation = prObservation(entry.observation, head);
  if (entry.lifecycle) {
    const input = entry.lifecycle;
    if (!prObject(input)) { delete entry.lifecycle; return entry; }
    const changed = input.state === 'head_changed' || prSHA(input.headSha) && prSHA(head) && !prSameSHA(input.headSha, head);
    const state = changed ? 'head_changed' : prStates.includes(input.state) ? input.state : 'unknown';
    const current = prSHA(head) ? head : prSHA(input.headSha) ? input.headSha : undefined;
    const observedHeadSha = changed ? prSHA(input.observedHeadSha) ? input.observedHeadSha : prSHA(input.headSha) ? input.headSha : undefined : undefined;
    const safe = { state, ...(current ? { headSha: current } : {}), ...(observedHeadSha ? { observedHeadSha } : {}), ci: changed ? 'unknown' : prCI.includes(input.ci) ? input.ci : 'unknown', checks: [], reviews: [], reviewRequests: [], gateBlockers: [] };
    if (prTime(input.observedAt)) safe.observedAt = input.observedAt;
    if (Array.isArray(input.threads)) safe.threads = await prThreads(input.threads, redactor);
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
        if (author && prDecisions.includes(item.state)) {
          const review = { author, state: item.state };
          if (typeof item.id === 'string' && /^[0-9]{1,20}$/.test(item.id)) review.id = item.id;
          if (prSHA(item.headSha)) review.headSha = item.headSha;
          if (item.state === 'CHANGES_REQUESTED' && typeof item.body === 'string' && item.body.trim()) review.body = (await sanitized(item.body, redactor)).slice(0, 4000);
          safe.reviews.push(review);
        }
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
