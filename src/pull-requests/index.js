import { randomUUID } from 'node:crypto';
import { ServiceError, protectPR, protectFollow, publicFollow, followDue, followTime, followOutcome, sanitized, taskHash, validId, safety, safetyGate } from '../store/common.js';
import { repositoryPolicy } from '../identity/repositories.js';
import { GitHubRateLimit } from './rate.js';

const failure = (status, message) => new ServiceError(status, message);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const actor = value => value?.id ? { id: value.id, ...(value.login ? { login: value.login } : {}) } : undefined;
const fields = ['repository', 'base', 'head', 'headSha', 'title', 'body'];
const owned = (entry, scope) => entry.sessionId === scope.sessionId && entry.runId === scope.runId && entry.operation === 'pr_open';
const hash = value => taskHash(JSON.stringify(fields.map(key => Object.hasOwn(value, key) ? [key, value[key]] : [key])));
const unavailable = () => failure(503, 'GitHub PR adapter unavailable.');
const conflict = () => failure(409, 'Pull request intent conflicts with another request or association.');
const stale = () => failure(409, 'Agent tool scope is stale.');
const ref = value => typeof value === 'string' && value.length <= 255 && !value.startsWith('/') && !value.endsWith('/') && !value.endsWith('.') && !value.includes('..') && !value.includes('@{') && !/[\s\x00-\x20\x7f~^:?*[\]\\]/.test(value) && !value.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock'));
const repository = value => typeof value === 'string' && value.length <= 200 && /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})\/[A-Za-z0-9_.-]{1,100}$/.test(value) && (!value.split('/')[1].startsWith('.') || value.split('/')[1] === '.github');
const text = (value, max) => typeof value === 'string' && value.length <= max && (max !== 120 || !!value.trim());
const sha = value => typeof value === 'string' && /^[a-fA-F0-9]{40}$/.test(value);
const sameSha = (left, right) => sha(left) && sha(right) && left.toLowerCase() === right.toLowerCase();
const ciStates = ['pending', 'passing', 'failing', 'unknown'];
function argumentsFor(args) {
  if (!object(args)) throw failure(400, 'Invalid pull request arguments.');
  if (Object.keys(args).some(key => /sql|history|control|impersonat/i.test(key) || ['sessionId', 'runId', 'generation', 'actor', 'author', 'actorId', 'authorId', 'operation'].includes(key))) throw failure(403, 'Pull request runtime scope cannot be changed.');
  if (Object.keys(args).some(key => !['requestId', ...fields].includes(key))) throw failure(400, 'Invalid pull request arguments.');
  if (!validId(args.requestId) || !repository(args.repository) || !ref(args.base) || !ref(args.head) || !sha(args.headSha) || !text(args.title, 120) || Object.hasOwn(args, 'body') && !text(args.body, 32000)) throw failure(400, 'Invalid pull request fields or head SHA.');
  return Object.fromEntries(fields.filter(key => Object.hasOwn(args, key)).map(key => [key, args[key]]));
}
const publicPR = (entry, observed = false) => {
  const { fieldsHash, dispatched, ...value } = entry;
  const current = entry.observation;
  const lifecycle = entry.lifecycle;
  if (entry.repairedHeadSha) { value.originalHeadSha = entry.headSha; value.headSha = entry.repairedHeadSha; }
  return { ...value, ci: current?.ci || lifecycle?.ci || 'unknown', ...(current?.observedHeadSha ? { observedHeadSha: current.observedHeadSha } : {}), ...(lifecycle ? { prState: lifecycle.state } : {}), ...(observed && current?.state === 'head_changed' ? { state: 'head_changed' } : {}) };
};
const metadata = entry => { const { body, ...value } = publicPR(entry); return value; };
const menuMetadata = (entry, follows, entries) => {
  const value = metadata(entry);
  const follow = entry.pr && follows.find(item => item.intentId === entry.id && item.sessionId === entry.sessionId && item.runId === entry.runId && item.actor?.id === entry.actor?.id && item.pr?.number === entry.pr.number && item.pr?.url === entry.pr.url);
  if (follow) value.follow = publicFollow(follow);
  const merge = entry.pr && entries.find(item => item.operation === 'pr_merge' && item.intentId === entry.id && item.sessionId === entry.sessionId && item.runId === entry.runId && item.actor?.id === entry.actor?.id && item.state === 'confirmed' && sameSha(item.headSha, entry.repairedHeadSha || entry.headSha) && sha(item.mergedSha));
  if (merge) {
    value.mergedSha = merge.mergedSha; value.mergeHeadSha = merge.headSha; value.prState = 'merged';
    if (value.lifecycle) value.lifecycle = { ...value.lifecycle, state: 'merged' };
  }
  return value;
};
const options = input => {
  if (!object(input) || Object.keys(input).some(key => !['limit', 'offset'].includes(key))) throw failure(400, 'Invalid pull request limit or offset.');
  const number = (key, fallback, maximum, minimum) => {
    if (input[key] === undefined) return fallback;
    if (!Number.isSafeInteger(input[key]) || input[key] < minimum || input[key] > maximum) throw failure(400, 'Invalid pull request limit or offset.');
    return input[key];
  };
  return { limit: number('limit', 20, 100, 1), offset: number('offset', 0, 1000000, 0) };
};
const observeArguments = input => {
  if (!object(input)) throw failure(400, 'Invalid pull request arguments.');
  if (Object.keys(input).some(key => /sql|history|control|impersonat/i.test(key) || ['sessionId', 'runId', 'generation', 'actor', 'author', 'actorId', 'authorId', 'operation'].includes(key))) throw failure(403, 'Pull request runtime scope cannot be changed.');
  if (Object.keys(input).some(key => key !== 'intentId') || !validId(input.intentId)) throw failure(400, 'Invalid pull request intent ID.');
  return input.intentId;
};
const remoteObservation = (value, headSha) => {
  if (!object(value)) return { state: 'unknown', ci: 'unknown', headSha };
  const current = sha(value.headSha) ? value.headSha : undefined;
  const status = ciStates.includes(value.ci) ? value.ci : ciStates.includes(value.state) ? value.state : ciStates.includes(value.status) ? value.status : 'unknown';
  if (value.state === 'head_changed' || value.headChanged === true || current && !sameSha(current, headSha)) return { state: 'head_changed', ci: 'unknown', headSha, ...(current && !sameSha(current, headSha) ? { observedHeadSha: current } : {}) };
  if (!current || !sameSha(current, headSha)) return { state: 'unknown', ci: 'unknown', headSha };
  return { state: status, ci: status, headSha };
};
const lifecycleState = value => ['draft', 'open', 'merged', 'closed', 'unknown', 'head_changed'].includes(value) ? value : 'unknown';
const lifecycle = (value, headSha) => {
  if (!object(value)) return { state: 'unknown', headSha, ci: 'unknown', checks: [], reviews: [], reviewRequests: [], gateBlockers: [] };
  const current = sha(value.headSha) ? value.headSha : undefined;
  if (value.state === 'head_changed' || current && !sameSha(current, headSha)) return { state: 'head_changed', headSha, ...(current && !sameSha(current, headSha) ? { observedHeadSha: current } : {}), ci: 'unknown', checks: [], reviews: [], reviewRequests: [], gateBlockers: ['head_changed'] };
  const checks = current && Array.isArray(value.checks) ? value.checks : [];
  const ci = !current ? 'unknown' : ciStates.includes(value.ci) ? value.ci : checks.length ? combined(checks.map(check => ciStates.includes(check?.state) ? check.state : checkState(check || {}))) : 'unknown';
  return { state: lifecycleState(value.state || value.prState), headSha, ci, checks, reviews: Array.isArray(value.reviews) ? value.reviews : [], reviewRequests: Array.isArray(value.reviewRequests) ? value.reviewRequests : [], gateBlockers: Array.isArray(value.gateBlockers) ? value.gateBlockers : [], ...(Array.isArray(value.threads) ? { threads: value.threads } : {}) };
};
const association = async (value, expected, open = false, redactor, original) => {
  if (!object(value)) throw conflict();
  if (original && fields.some(key => Object.hasOwn(value, key) && value[key] !== original[key] && value[key] !== expected[key])) throw conflict();
  const safe = await protectPR(value, redactor);
  if (open ? fields.some(key => Object.hasOwn(safe, key) && (safe[key] !== expected[key] || !Object.hasOwn(expected, key))) : fields.some(key => Object.hasOwn(safe, key) !== Object.hasOwn(expected, key) || safe[key] !== expected[key])) throw conflict();
  if (!Number.isSafeInteger(safe.number) || safe.number < 1 || safe.url !== `https://github.com/${expected.repository}/pull/${safe.number}`) throw conflict();
  return { number: safe.number, url: safe.url };
};
const remote = value => object(value?.pr) ? { ...value, ...value.pr } : value;
const matches = value => {
  if (value?.ambiguous === true || ['ambiguous', 'blocked'].includes(value?.state)) throw conflict();
  if (value?.definitive === false) throw unavailable();
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.matches)) return value.matches;
  if (value?.found === false) return [];
  throw unavailable();
};
const priorConflict = (entries, entry) => entries.some(item => item.id !== entry.id && item.fieldsHash === entry.fieldsHash);
const link = (item, repository) => {
  if (!Number.isSafeInteger(item?.number) || item.number < 1 || item.html_url !== `https://github.com/${repository}/pull/${item.number}`) throw conflict();
  return { number: item.number, url: item.html_url };
};
const headChanged = () => failure(409, 'GitHub pull request head changed.');
const checkCI = (checks, headSha) => {
  if (!object(checks) || !Array.isArray(checks.check_runs) || (checks.total_count !== undefined && (!Number.isSafeInteger(checks.total_count) || checks.total_count < 0 || checks.total_count > checks.check_runs.length))) throw unavailable();
  const runs = checks.check_runs.filter(item => {
    if (!object(item) || Object.hasOwn(item, 'head_sha') && !sha(item.head_sha)) throw unavailable();
    return !Object.hasOwn(item, 'head_sha') || sameSha(item.head_sha, headSha);
  });
  const passing = ['success', 'neutral', 'skipped'];
  const failing = ['failure', 'timed_out', 'cancelled', 'action_required', 'stale', 'startup_failure'];
  const pending = ['queued', 'in_progress', 'waiting', 'requested', 'pending'];
  let ci = runs.length ? 'passing' : 'unknown';
  for (const run of runs) {
    if (pending.includes(run.status)) { if (ci === 'passing') ci = 'pending'; continue; }
    if (run.status !== 'completed') { if (ci === 'passing') ci = 'unknown'; continue; }
    if (failing.includes(run.conclusion)) return 'failing';
    if (!passing.includes(run.conclusion) && ci === 'passing') ci = 'unknown';
  }
  return ci;
};
const page = (result, list = false) => {
  const data = result.data;
  if (list ? !Array.isArray(data) : !object(data)) throw unavailable();
  if (list && (data.length >= 100 || typeof result.link === 'string' && /(?:^|[;,])\s*rel\s*=\s*"?next"?/i.test(result.link))) throw unavailable();
  return data;
};
const checkState = run => {
  if (['queued', 'in_progress', 'waiting', 'requested', 'pending'].includes(run.status)) return 'pending';
  if (run.status !== 'completed') return 'unknown';
  if (['success', 'neutral', 'skipped'].includes(run.conclusion)) return 'passing';
  if (['failure', 'timed_out', 'cancelled', 'action_required', 'stale', 'startup_failure'].includes(run.conclusion)) return 'failing';
  return 'unknown';
};
const combined = states => states.includes('failing') ? 'failing' : states.includes('pending') ? 'pending' : states.length && states.every(state => state === 'passing') ? 'passing' : 'unknown';
const requiredCheck = name => typeof name === 'string' && /(?:^|[ /])test$/i.test(name);
const reviewState = state => ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'PENDING'].includes(state);
const currentReview = (review, head) => review?.state === 'CHANGES_REQUESTED' && (!sha(review.headSha) || !sha(head) || sameSha(review.headSha, head));
const reviewerLogin = value => typeof value === 'string' && value.length <= 44 && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?(?:\[bot\])?$/.test(value) && !value.includes('--');
const reviewArguments = input => {
  if (!object(input)) throw failure(400, 'Invalid pull request arguments.');
  if (Object.keys(input).some(key => /sql|history|control|impersonat|reviewer|login/i.test(key) || ['sessionId', 'runId', 'generation', 'actor', 'author', 'actorId', 'authorId', 'operation'].includes(key))) throw failure(403, 'Pull request runtime scope and reviewer cannot be changed.');
  if (Object.keys(input).some(key => !['intentId', 'requestId'].includes(key)) || !validId(input.intentId) || !validId(input.requestId)) throw failure(400, 'Invalid pull request intent or request ID.');
  return { intentId: input.intentId, requestId: input.requestId };
};
const repairArguments = input => {
  if (object(input) && Object.hasOwn(input, 'blocker')) {
    const { blocker, ...value } = input;
    if (!['out_of_scope', 'unresolvable'].includes(blocker)) throw failure(400, 'Invalid pull request blocker.');
    return { ...repairArguments(value), blocker };
  }
  if (object(input) && Object.hasOwn(input, 'continuationOf')) {
    const { continuationOf, ...value } = input;
    if (!validId(continuationOf)) throw failure(400, 'Invalid pull request repair continuation.');
    return { ...repairArguments(value), continuationOf };
  }
  if (object(input) && (Object.hasOwn(input, 'threadId') || Object.hasOwn(input, 'resolve'))) {
    const { threadId, resolve, ...value } = input;
    if (typeof threadId !== 'string' || !/^PRRT_[A-Za-z0-9_-]{1,100}$/.test(threadId) || resolve !== undefined && typeof resolve !== 'boolean' || resolve && !Object.hasOwn(value, 'comment')) throw failure(400, 'Invalid pull request review thread or resolution.');
    return { ...repairArguments(value), threadId, ...(resolve === undefined ? {} : { resolve }) };
  }
  if (object(input) && Object.hasOwn(input, 'comment')) {
    const { comment, ...value } = input;
    const args = reviewArguments(value);
    if (typeof comment !== 'string' || !comment.trim() || comment.length > 4000) throw failure(400, 'Invalid pull request comment.');
    return { ...args, comment };
  }
  if (object(input) && Object.hasOwn(input, 'edits')) {
    const { edits, ...value } = input;
    const args = reviewArguments(value);
    if (!Array.isArray(edits) || !edits.length || edits.length > 20 || edits.some(edit => !object(edit) || Object.keys(edit).some(key => !['path', 'content'].includes(key)) || typeof edit.path !== 'string' || !edit.path || edit.path.length > 1024 || typeof edit.content !== 'string' || Buffer.byteLength(edit.content) > 65536) || new Set(edits.map(edit => edit.path)).size !== edits.length) throw failure(400, 'Invalid pull request repair edits.');
    return { ...args, edits };
  }
  return reviewArguments(input);
};
const followArguments = input => {
  if (!object(input)) throw failure(400, 'Invalid pull request arguments.');
  if (Object.keys(input).some(key => /sql|history|control|impersonat/i.test(key) || ['sessionId', 'runId', 'generation', 'actor', 'author', 'actorId', 'authorId', 'operation'].includes(key))) throw failure(403, 'Pull request runtime scope cannot be changed.');
  if (Object.keys(input).some(key => !['intentId', 'requestId'].includes(key)) || !validId(input.intentId) || !validId(input.requestId)) throw failure(400, 'Invalid pull request intent or request ID.');
  return { intentId: input.intentId, requestId: input.requestId };
};
const reviewOperation = entry => entry.operation === 'pr_review_request';
const mergeOperation = entry => entry.operation === 'pr_merge';
const repairOperation = entry => entry.operation === 'pr_repair';
const mergeArguments = input => {
  if (!object(input)) throw failure(400, 'Invalid pull request arguments.');
  if (Object.keys(input).some(key => /sql|history|control|impersonat|reviewer|login/i.test(key) || ['sessionId', 'runId', 'generation', 'actor', 'author', 'actorId', 'authorId', 'operation'].includes(key))) throw failure(403, 'Pull request runtime scope cannot be changed.');
  if (Object.keys(input).some(key => !['intentId', 'requestId', 'headSha'].includes(key)) || !validId(input.intentId) || !validId(input.requestId) || !sha(input.headSha)) throw failure(400, 'Invalid pull request intent, request ID or head SHA.');
  return { intentId: input.intentId, requestId: input.requestId, headSha: input.headSha };
};
const publicMerge = entry => Object.fromEntries(['id', 'sessionId', 'runId', 'operation', 'requestId', 'intentId', 'actor', 'headSha', 'mergedSha', 'state', 'createdAt', 'confirmedAt', 'gateBlockers', 'threads'].filter(key => Object.hasOwn(entry, key)).map(key => [key, entry[key]]));
const mergeIdentity = (value, parent) => {
  if (value.number !== undefined && value.number !== parent.pr.number || value.url !== undefined && value.url !== parent.pr.url || value.repository !== undefined && value.repository !== parent.repository || value.base !== undefined && value.base !== parent.base || value.head !== undefined && value.head !== parent.head) throw conflict();
};
const mergeRemote = (value, parent, lookup = false) => {
  if (value?.ambiguous === true || value?.state === 'ambiguous') throw conflict();
  if (value?.definitive === false || !object(value)) throw unavailable();
  const found = value.found === true || value.merged === true || value.state === 'merged';
  if (lookup && !found && (value.found === false && value.definitive === true || value.state === 'absent' && value.definitive === true)) return { found: false };
  if (lookup && !found) { if (value.state === 'pending') return { found: undefined }; throw unavailable(); }
  if (!lookup && (value.merged === false || value.state === 'pending')) return { found: undefined };
  if (lookup && (value.number !== parent.pr.number || value.url !== parent.pr.url)) throw conflict();
  mergeIdentity(value, parent);
  if (value.headSha !== undefined && !sameSha(value.headSha, parent.headSha)) throw conflict();
  if (lookup && !sameSha(value.headSha, parent.headSha)) throw conflict();
  if (value.merged !== true && value.state !== 'merged' && !value.mergedSha && !value.sha) return { found: undefined };
  const mergedSha = value.mergedSha ?? value.sha ?? value.mergeCommitSha;
  if (!sha(mergedSha)) { if (lookup) throw conflict(); return { found: undefined }; }
  return { found: true, mergedSha };
};
const mergeGates = (value, parent, exact = false, policy) => {
  if (!object(value) || value.state === 'head_changed' || sha(value.headSha) && !sameSha(value.headSha, parent.headSha)) return ['head_changed'];
  if (!sha(value.headSha)) return ['head_changed'];
  const blockers = new Set();
  if (value.state !== 'open') blockers.add('pr_not_open');
  if (value.gateBlockers !== undefined && (!Array.isArray(value.gateBlockers) || value.gateBlockers.some(item => typeof item !== 'string'))) blockers.add('branch_unknown');
  if (Array.isArray(value.gateBlockers)) for (const item of value.gateBlockers) {
    if (item === 'changes_requested' && Array.isArray(value.reviews) && value.reviews.some(review => review?.state === 'CHANGES_REQUESTED') && !value.reviews.some(review => currentReview(review, parent.headSha))) continue;
    blockers.add(prGate(item) ? item : 'branch_unknown');
  }
  const checks = Array.isArray(value.checks) ? value.checks : [];
  const reviews = Array.isArray(value.reviews) ? value.reviews : [];
  const requests = Array.isArray(value.reviewRequests) ? value.reviewRequests : [];
  if (reviews.some(review => currentReview(review, parent.headSha))) blockers.add('changes_requested');
  if (policy.checks(parent.repository)) {
    const required = checks.filter(check => check?.required === true || requiredCheck(check?.name));
    const states = required.map(check => Object.hasOwn(check || {}, 'headSha') && !sameSha(check.headSha, parent.headSha) ? 'unknown' : ciStates.includes(check?.state) ? check.state : checkState(check || {}));
    if (!states.some((_, index) => requiredCheck(required[index]?.name))) blockers.add('checks_unknown');
    else if (states.includes('failing')) blockers.add('checks_failing');
    else if (states.includes('pending')) blockers.add('checks_pending');
    else if (states.some(state => state !== 'passing')) blockers.add('checks_unknown');
    if (!blockers.has('changes_requested') && !reviews.some(review => review?.state === 'APPROVED' && (exact ? sameSha(review.headSha, parent.headSha) : !Object.hasOwn(review, 'headSha') || sameSha(review.headSha, parent.headSha)))) blockers.add('review_unknown');
    if (value.mergeable !== true || value.mergeableState !== 'clean') {
      if (value.mergeableState === 'behind') blockers.add('branch_behind');
      else if (['blocked', 'dirty', 'unstable'].includes(value.mergeableState)) blockers.add('branch_blocked');
      else blockers.add('branch_unknown');
    }
  }
  if (requests.length) blockers.add('review_requested');
  if (value.blockingThreads !== false) blockers.add('blocking_threads');
  return [...blockers];
};
const prGate = value => ['pr_not_open', 'head_changed', 'checks_pending', 'checks_failing', 'checks_unknown', 'review_pending', 'review_unknown', 'review_requested', 'changes_requested', 'branch_behind', 'branch_unknown', 'branch_blocked', 'blocking_threads'].includes(value);
const publicReview = entry => {
  const { fieldsHash, dispatched, ...value } = entry;
  return value;
};
const publicRepair = entry => Object.fromEntries(['id', 'sessionId', 'runId', 'operation', 'requestId', 'intentId', 'actor', 'state', 'attempt', 'failure', 'targetId', 'headSha', 'createdAt', 'confirmedAt', 'nextAction'].filter(key => Object.hasOwn(entry, key)).map(key => [key, entry[key]]));
const repairFailure = value => {
  if (!object(value)) return undefined;
  if (value.state === 'head_changed') return 'head_changed';
  if (value.ci === 'failing' || value.gateBlockers?.includes('checks_failing')) return 'checks_failing';
  if (value.reviews?.some(review => currentReview(review, value.headSha)) || value.gateBlockers?.includes('changes_requested') && !value.reviews?.some(review => review?.state === 'CHANGES_REQUESTED')) return 'changes_requested';
  if (value.gateBlockers?.includes('blocking_threads')) return 'blocking_threads';
  return undefined;
};
const repairTarget = (entries, parent) => entries.filter(entry => entry.intentId === parent.id && (reviewOperation(entry) || mergeOperation(entry)) && ['blocked', 'pending'].includes(entry.state)).sort((left, right) => (right.createdAt || '').localeCompare(left.createdAt || '') || right.id.localeCompare(left.id))[0];
const repairAttempts = (entries, parent) => entries.filter(entry => repairOperation(entry) && entry.attempted === true && entry.prUrl === parent.pr.url);
const effectiveParent = (entries, parent) => {
  if (!parent?.pr) return parent;
  const repairs = entries.filter(entry => repairOperation(entry) && entry.intentId === parent.id && entry.state === 'confirmed' && entry.prUrl === parent.pr.url && entry.actor?.id === parent.actor?.id && entry.codeHash && sha(entry.headSha)).sort((left, right) => (right.confirmedAt || '').localeCompare(left.confirmedAt || '') || right.id.localeCompare(left.id));
  const repairedHeadSha = repairs[0]?.headSha || parent.repairedHeadSha;
  return repairedHeadSha && sha(repairedHeadSha) ? { ...parent, repairedHeadSha } : parent;
};
export const followMergeRequest = (follow, parent) => `follow-${follow.id}${parent.repairedHeadSha ? `-${parent.repairedHeadSha.slice(0, 32)}` : ''}`;
const repairKeys = (entry, scope, parent, args) => {
  if (entry.actor?.id !== scope.actor.id || entry.intentId !== args.intentId || entry.sessionId !== scope.sessionId || entry.runId !== scope.runId || parent?.id !== entry.intentId) throw conflict();
  if (entry.codeHash && args.edits && entry.codeHash !== taskHash(JSON.stringify(args.edits)) || !entry.codeHash && args.edits) throw conflict();
  if (entry.threadId && args.threadId && entry.threadId !== args.threadId) throw conflict();
  if (entry.continuationOf && entry.continuationOf !== args.continuationOf) throw conflict();
};
const reviewResult = (value, reviewer, lookup = false) => {
  if (value?.ambiguous === true || value?.state === 'ambiguous') throw conflict();
  if (value?.definitive === false || !object(value)) throw unavailable();
  if (typeof value.reviewer === 'string' && value.reviewer.toLowerCase() !== reviewer.toLowerCase()) throw conflict();
  if (value.requested === true || value.found === true || value.state === 'requested' || value.state === 'confirmed') return { requested: true };
  if (lookup && (value.definitive === true && (value.requested === false || value.found === false || ['absent', 'not_requested'].includes(value.state)) || value.found === false && value.definitive !== false)) return { requested: false };
  if (value.state === 'pending') return { requested: undefined };
  if (lookup) throw unavailable();
  return { requested: undefined };
};
const gates = (value, checks, reviews, requests, pr, policy) => {
  const blockers = [];
  if (value.state !== 'open') blockers.push('pr_not_open');
  if (policy.checks(value.repository)) {
    const required = checks.filter(check => check.required);
    const ci = combined(required.map(check => check.state));
    if (ci !== 'passing') blockers.push(`checks_${ci}`);
    if (reviews.some(review => currentReview(review, value.headSha))) blockers.push('changes_requested');
    else if (!reviews.some(review => review.state === 'APPROVED')) blockers.push('review_unknown');
    if (requests.length && !reviews.some(review => currentReview(review, value.headSha))) blockers.push('review_requested');
    if (pr.mergeable === false && ['behind', 'dirty', 'blocked', 'unstable'].includes(pr.mergeable_state)) blockers.push(pr.mergeable_state === 'behind' ? 'branch_behind' : 'branch_blocked');
    else if (pr.mergeable_state === 'behind') blockers.push('branch_behind');
    else if (pr.mergeable_state === 'clean' && pr.mergeable === true) {}
    else if (pr.mergeable_state === 'unstable' && pr.mergeable === true) blockers.push('branch_blocked');
    else if (pr.mergeable_state === 'blocked' || pr.mergeable_state === 'dirty') blockers.push('branch_blocked');
    else blockers.push('branch_unknown');
  }
  return blockers;
};

export class GitHubPR {
  constructor({ identity, fetcher = fetch, reviewer = process.env.GITHUB_PR_REVIEWER || process.env.GITHUB_REVIEWER, policy, now, rate } = {}) {
    this.identity = identity; this.fetcher = fetcher;
    this.grantActors = new Map();
    this.rate = rate || new GitHubRateLimit(now);
    this.reviewer = reviewer;
    this.policy = repositoryPolicy(policy);
  }
  stats() { return this.rate.stats(); }
  async credential(actor) {
    if (!actor?.id) throw unavailable();
    let grant;
    try { grant = await this.identity?.credential(actor.id); } catch { throw unavailable(); }
    if (!grant?.token) throw failure(503, 'GitHub pull request authorization is unavailable.');
    if (grant.scopes && !grant.scopes.includes('repo') && !grant.scopes.includes('public_repo')) throw failure(503, 'GitHub pull request authorization is unavailable.');
    this.grantActors.set(actor.id, grant.token);
    return grant.token;
  }
  allowed(value, actor) {
    const expected = this.policy.target(actor, value.repository);
    if (!expected || value.repository !== expected || value.base !== 'main' || typeof value.head !== 'string' || !value.head.startsWith('c5/') || !ref(value.head)) throw failure(403, 'GitHub pull request target is outside the author scratch repository or c5 branch.');
  }
  async request(token, path, options = {}) {
    const call = token => this.fetcher(`https://api.github.com${path}`, { ...request, method: options.method || 'GET', redirect: 'manual', headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'User-Agent': 'Archon-Lite', ...(options.body ? { 'Content-Type': 'application/json' } : {}) }, signal: AbortSignal.timeout(12000) });
    const { read, caller, ...request } = options;
    const actor = token => [...this.grantActors].find(([, value]) => value === token)?.[0] || 'unknown';
    const key = actor(token);
    const limited = (key, until) => {
      const error = failure(503, `GitHub API rate limit reached; retry at ${new Date(until).toISOString()}.`);
      error.retryAt = until; return error;
    };
    try {
      if (options.method && options.method !== 'GET') await safetyGate(this.identity?.store);
      const blocked = this.rate.blocked(key);
      if (blocked) throw limited(key, blocked);
      this.rate.record(key, path, caller);
      let response = await call(token);
      if (response.status === 401 && !options.retried) {
        const account = key;
        if (account !== 'unknown' && typeof this.identity?.credential === 'function') {
          const grant = await this.identity.credential(account, { rejected: token });
          if (grant?.token && grant.token !== token) {
            this.grantActors.set(account, grant.token);
            const retry = this.rate.blocked(account);
            if (retry) throw limited(account, retry);
            this.rate.record(account, path, caller);
            response = await call(grant.token);
          }
        }
      }
      if (response.status === 403 || response.status === 429) {
        const body = await (typeof response.clone === 'function' ? response.clone() : response).json().catch(() => undefined);
        if (this.rate.observe(key, response, body)) throw limited(key, this.rate.blocked(key));
      } else this.rate.observe(key, response);
      if (response.status >= 300 && response.status < 400) throw unavailable();
      if (response.status === 401 || response.status === 403) throw failure(read ? 503 : 403, 'GitHub pull request authorization failed; sign in again.');
      if (response.status === 404) throw failure(read ? 503 : 404, 'GitHub pull request or repository not found.');
      if (response.status === 422) throw failure(409, 'GitHub pull request target conflicts with existing state.');
      if (!response.ok) throw failure(503, 'GitHub pull request service is unavailable.');
      return { data: await response.json(), link: response.headers?.get?.('link') };
    } catch (error) { if (error instanceof ServiceError) throw error; throw failure(503, 'GitHub pull request service is unavailable.'); }
  }
  async open(value) {
    this.allowed(value, value.actor);
    const token = await this.credential(value.actor);
    const head = (await this.request(token, `/repos/${value.repository}/git/ref/heads/${encodeURIComponent(value.head)}`)).data;
    if (!object(head?.object) || !sha(head.object.sha)) throw unavailable();
    if (head.ref !== undefined && head.ref !== `refs/heads/${value.head}` || head.object.type !== undefined && head.object.type !== 'commit' || !sameSha(head.object.sha, value.headSha)) throw headChanged();
    const response = (await this.request(token, `/repos/${value.repository}/pulls`, { method: 'POST', body: JSON.stringify({ base: value.base, head: value.head, title: value.title, ...(Object.hasOwn(value, 'body') ? { body: value.body } : {}) }) })).data;
    if (!object(response?.head) || !sha(response.head.sha)) throw unavailable();
    if (!sameSha(response.head.sha, value.headSha)) throw headChanged();
    return link(response, value.repository);
  }
  async find(value) {
    this.allowed(value, value.actor);
    const token = await this.credential(value.actor);
    const [owner] = value.repository.split('/');
    let result;
    try { result = await this.request(token, `/repos/${value.repository}/pulls?state=all&base=${encodeURIComponent(value.base)}&head=${encodeURIComponent(`${owner}:${value.head}`)}&per_page=100`); }
    catch (error) { if (error.status === 404) throw unavailable(); throw error; }
    const list = result.data;
    if (!Array.isArray(list) || list.length >= 100 || typeof result.link === 'string' && /(?:^|[;,])\s*rel\s*=\s*"?next"?/i.test(result.link)) throw unavailable();
    const matches = [];
    for (const item of list) {
      if (!object(item) || typeof item.title !== 'string' || !object(item.head) || !sha(item.head.sha) || item.body != null && typeof item.body !== 'string') throw unavailable();
      const pr = link(item, value.repository);
      if (item.title !== value.title || !sameSha(item.head.sha, value.headSha)) continue;
      if (item.base?.ref !== undefined && item.base.ref !== value.base || item.head.ref !== undefined && item.head.ref !== value.head || item.base?.repo?.full_name !== undefined && item.base.repo.full_name !== value.repository || item.head.repo?.full_name !== undefined && item.head.repo.full_name !== value.repository) throw conflict();
      if (Object.hasOwn(value, 'body') ? (item.body ?? '') === value.body : item.body == null || item.body === '') matches.push({ ...pr, repository: value.repository, base: value.base, head: value.head, headSha: value.headSha, title: value.title, ...(Object.hasOwn(value, 'body') ? { body: value.body } : {}) });
    }
    if (matches.length > 1) throw conflict();
    return { matches };
  }
  async observe(value) {
    this.allowed(value, value.actor);
    const token = await this.credential(value.actor);
    const pr = (await this.request(token, `/repos/${value.repository}/pulls/${value.number}`, { read: true, caller: 'observer' })).data;
    if (!object(pr?.head) || !sha(pr.head.sha)) throw unavailable();
    if (!sameSha(pr.head.sha, value.headSha)) return { state: 'head_changed', headSha: pr.head.sha };
    if (!this.policy.checks(value.repository)) return { state: 'unknown', ci: 'unknown', headSha: value.headSha };
    const checks = (await this.request(token, `/repos/${value.repository}/commits/${value.headSha}/check-runs?per_page=100`, { read: true, caller: 'observer' })).data;
    const ci = checkCI(checks, value.headSha);
    return { state: ci, ci, headSha: value.headSha };
  }
  async status(value, exactReview = false) {
    this.allowed(value, value.actor);
    const token = await this.credential(value.actor);
    const caller = value.caller || 'status';
    const pr = page(await this.request(token, `/repos/${value.repository}/pulls/${value.number}`, { read: true, caller }));
    if (!object(pr.head) || !sha(pr.head.sha)) throw unavailable();
    if (!sameSha(pr.head.sha, value.headSha)) return { state: 'head_changed', headSha: pr.head.sha };
    if (pr.base?.ref !== undefined && pr.base.ref !== value.base || pr.head.ref !== undefined && pr.head.ref !== value.head || pr.base?.repo?.full_name !== undefined && pr.base.repo.full_name !== value.repository) throw unavailable();
    const state = pr.merged === true || pr.merged_at ? 'merged' : pr.state === 'closed' ? 'closed' : pr.state === 'open' ? pr.draft === true ? 'draft' : 'open' : 'unknown';
    const [rawChecks, rawReviews, rawRequests] = await Promise.all([
      this.policy.checks(value.repository) ? this.request(token, `/repos/${value.repository}/commits/${value.headSha}/check-runs?per_page=100`, { read: true, caller }) : undefined,
      this.request(token, `/repos/${value.repository}/pulls/${value.number}/reviews?per_page=100`, { read: true, caller }),
      this.request(token, `/repos/${value.repository}/pulls/${value.number}/requested_reviewers`, { read: true, caller })
    ]);
    let checks = []; let ci = 'unknown';
    if (rawChecks) {
      const data = page(rawChecks);
      if (data.total_count !== undefined && (!Number.isSafeInteger(data.total_count) || data.total_count < 0 || data.total_count > data.check_runs?.length)) throw unavailable();
      if (!Array.isArray(data.check_runs) || data.check_runs.length >= 100 || typeof rawChecks.link === 'string' && /(?:^|[;,])\s*rel\s*=\s*"?next"?/i.test(rawChecks.link)) throw unavailable();
      ci = checkCI(data, value.headSha);
      for (const run of data.check_runs) {
        if (!object(run) || typeof run.name !== 'string' || !run.name.trim() || run.name.length > 255 || Object.hasOwn(run, 'head_sha') && !sha(run.head_sha)) throw unavailable();
        if (run.head_sha && !sameSha(run.head_sha, value.headSha)) continue;
        const state = run.head_sha ? checkState(run) : 'unknown';
        if (!run.head_sha && ci === 'passing') ci = 'unknown';
        checks.push({ name: run.name, state, required: requiredCheck(run.name), ...(typeof run.status === 'string' ? { status: run.status } : {}), ...(typeof run.conclusion === 'string' ? { conclusion: run.conclusion } : {}), ...(run.head_sha ? { headSha: value.headSha } : {}) });
      }
    }
    const data = page(rawReviews, true);
    const latest = new Map();
    for (const review of data) {
      if (!object(review) || typeof review.user?.login !== 'string' || !reviewState(review.state) || Object.hasOwn(review, 'commit_id') && review.commit_id !== null && !sha(review.commit_id)) throw unavailable();
      if (review.state === 'APPROVED' && (exactReview && !sha(review.commit_id) || sha(review.commit_id) && !sameSha(review.commit_id, value.headSha))) continue;
      if (review.state === 'COMMENTED' && latest.has(review.user.login)) continue;
      latest.set(review.user.login, { author: review.user.login, state: review.state, ...(Number.isSafeInteger(review.id) && review.id > 0 ? { id: String(review.id) } : {}), ...(sha(review.commit_id) ? { headSha: review.commit_id } : {}), ...(review.state === 'CHANGES_REQUESTED' && typeof review.body === 'string' && review.body ? { body: review.body } : {}) });
    }
    const reviews = [...latest.values()];
    const requests = page(rawRequests);
    if (!Array.isArray(requests.users) || requests.teams !== undefined && !Array.isArray(requests.teams) || requests.users.length + (requests.teams?.length || 0) > 100) throw unavailable();
    const reviewRequests = [];
    for (const user of requests.users) {
      if (typeof user?.login !== 'string') throw unavailable();
      reviewRequests.push({ login: user.login });
    }
    for (const team of requests.teams || []) {
      if (typeof team?.name !== 'string' && typeof team?.slug !== 'string') throw unavailable();
      reviewRequests.push({ name: team.name || team.slug, type: 'team' });
    }
    const result = { state, headSha: value.headSha, ci, checks, reviews, reviewRequests, ...(typeof pr.mergeable === 'boolean' ? { mergeable: pr.mergeable } : {}), ...(typeof pr.mergeable_state === 'string' ? { mergeableState: pr.mergeable_state } : {}) };
    return { ...result, gateBlockers: gates({ ...value, state }, checks, reviews, reviewRequests, pr, this.policy) };
  }
  reviewConfig(value) {
    this.allowed(value, value.actor);
    if (!reviewerLogin(this.reviewer)) throw unavailable();
    if (value.reviewer && value.reviewer !== this.reviewer || value.actor?.login?.toLowerCase() === this.reviewer.toLowerCase()) throw failure(403, 'The configured reviewer cannot be overridden or impersonated.');
    return this.reviewer;
  }
  async reviewHead(token, value) {
    if (!Number.isSafeInteger(value.number) || value.number < 1) throw unavailable();
    const pr = page(await this.request(token, `/repos/${value.repository}/pulls/${value.number}`, { read: true }));
    if (!object(pr.head) || !sha(pr.head.sha)) throw unavailable();
    if (!sameSha(pr.head.sha, value.headSha) || pr.base?.ref !== undefined && pr.base.ref !== value.base || pr.head.ref !== undefined && pr.head.ref !== value.head || pr.base?.repo?.full_name !== undefined && pr.base.repo.full_name !== value.repository || pr.head.repo?.full_name !== undefined && pr.head.repo.full_name !== value.repository) throw headChanged();
    if (pr.state === 'closed' || pr.merged === true || pr.merged_at) throw conflict();
    return pr;
  }
  async reviewRequestFind(value) {
    const reviewer = this.reviewConfig(value);
    const token = await this.credential(value.actor);
    await this.reviewHead(token, value);
    const data = page(await this.request(token, `/repos/${value.repository}/pulls/${value.number}/requested_reviewers`, { read: true }));
    if (!Array.isArray(data.users) || data.teams !== undefined && !Array.isArray(data.teams) || data.users.length > 100 || data.teams?.length > 100) throw unavailable();
    if (data.users.some(user => typeof user?.login !== 'string')) throw unavailable();
    return { reviewer, requested: data.users.some(user => user.login.toLowerCase() === reviewer.toLowerCase()), definitive: true };
  }
  async reviewRequest(value) {
    const reviewer = this.reviewConfig(value);
    const token = await this.credential(value.actor);
    await this.reviewHead(token, value);
    const data = page(await this.request(token, `/repos/${value.repository}/pulls/${value.number}/requested_reviewers`, { method: 'POST', body: JSON.stringify({ reviewers: [reviewer] }) }));
    if (data.requested_reviewers === undefined) return { reviewer, state: 'pending' };
    if (!Array.isArray(data.requested_reviewers)) throw unavailable();
    if (data.requested_reviewers.some(user => typeof user?.login !== 'string')) throw unavailable();
    return { reviewer, ...(data.requested_reviewers.some(user => user.login.toLowerCase() === reviewer.toLowerCase()) ? { requested: true } : { state: 'pending' }) };
  }
  async mergeStatus(value) {
    this.allowed(value, value.actor);
    const status = await this.status(value, true);
    if (status.state === 'head_changed') return status;
    const token = await this.credential(value.actor);
    const [owner, name] = value.repository.split('/');
    const query = 'query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100,after:$after){pageInfo{hasNextPage,endCursor}nodes{id isResolved isOutdated path comments(first:1){nodes{body author{login}}}}}}}}';
    let after; let unresolved = false; const seen = new Set(); const threadsFound = [];
    for (let index = 0; index < 10; index++) {
      const data = page(await this.request(token, '/graphql', { method: 'POST', read: true, body: JSON.stringify({ query, variables: { owner, name, number: value.number, ...(after ? { after } : {}) } }) }));
      const threads = data.data?.repository?.pullRequest?.reviewThreads;
      if (data.errors || !object(threads) || !Array.isArray(threads.nodes) || !object(threads.pageInfo) || typeof threads.pageInfo.hasNextPage !== 'boolean') throw unavailable();
      if (threads.nodes.some(thread => !object(thread) || typeof thread.isResolved !== 'boolean')) throw unavailable();
      unresolved ||= threads.nodes.some(thread => thread.isResolved === false);
      for (const thread of threads.nodes) if (thread.isResolved === false && typeof thread.id === 'string' && /^PRRT_[A-Za-z0-9_-]{1,100}$/.test(thread.id)) {
        const comment = thread.comments?.nodes?.[0];
        threadsFound.push({ id: thread.id, ...(typeof thread.path === 'string' ? { path: thread.path } : {}), ...(typeof comment?.body === 'string' ? { body: comment.body } : {}), ...(typeof comment?.author?.login === 'string' ? { author: comment.author.login } : {}) });
      }
      if (!threads.pageInfo.hasNextPage) return { ...status, blockingThreads: unresolved, gateBlockers: [...(status.gateBlockers || []), ...(unresolved ? ['blocking_threads'] : [])], threads: threadsFound };
      if (typeof threads.pageInfo.endCursor !== 'string' || !threads.pageInfo.endCursor || seen.has(threads.pageInfo.endCursor)) throw unavailable();
      after = threads.pageInfo.endCursor; seen.add(after);
    }
    throw unavailable();
  }
  async merge(value) {
    this.allowed(value, value.actor);
    if (!Number.isSafeInteger(value.number) || value.number < 1 || !sha(value.headSha)) throw unavailable();
    const token = await this.credential(value.actor);
    const data = page(await this.request(token, `/repos/${value.repository}/pulls/${value.number}/merge`, { method: 'PUT', body: JSON.stringify({ sha: value.headSha }) }));
    if (data.merged === false) return { merged: false };
    if (data.merged !== true || !sha(data.sha)) throw unavailable();
    return { merged: true, headSha: value.headSha, mergedSha: data.sha };
  }
  async mergeFind(value) {
    this.allowed(value, value.actor);
    if (!Number.isSafeInteger(value.number) || value.number < 1) throw unavailable();
    const token = await this.credential(value.actor);
    const pr = page(await this.request(token, `/repos/${value.repository}/pulls/${value.number}`, { read: true }));
    if (!object(pr.head) || !sha(pr.head.sha)) throw unavailable();
    const identity = link(pr, value.repository);
    if (identity.number !== value.number || value.url && identity.url !== value.url || pr.base?.ref !== undefined && pr.base.ref !== value.base || pr.head.ref !== undefined && pr.head.ref !== value.head || pr.base?.repo?.full_name !== undefined && pr.base.repo.full_name !== value.repository || pr.head.repo?.full_name !== undefined && pr.head.repo.full_name !== value.repository) throw conflict();
    if (!sameSha(pr.head.sha, value.headSha)) throw headChanged();
    if (pr.merged === true || pr.merged_at) {
      if (!sha(pr.merge_commit_sha)) throw unavailable();
      return { found: true, merged: true, ...identity, headSha: pr.head.sha, mergedSha: pr.merge_commit_sha };
    }
    if (pr.state === 'open' || pr.state === 'closed') return { found: false, definitive: true };
    throw unavailable();
  }
  async commentFind(value) {
    this.allowed(value, value.actor);
    if (!Number.isSafeInteger(value.number) || value.number < 1 || typeof value.comment !== 'string') throw unavailable();
    const token = await this.credential(value.actor);
    await this.reviewHead(token, value);
    if (value.threadId) return this.threadFind(token, value);
    const response = await this.request(token, `/repos/${value.repository}/issues/${value.number}/comments?per_page=100`, { read: true });
    const data = page(response, true);
    if (data.length >= 100 || typeof response.link === 'string' && /(?:^|[;,])\s*rel\s*=\s*"?next"?/i.test(response.link)) throw unavailable();
    const found = data.filter(item => {
      if (!object(item) || typeof item.body !== 'string' || typeof item.user?.login !== 'string' || !Number.isSafeInteger(item.id) || item.id < 1) throw unavailable();
      return item.user.login.toLowerCase() === value.actor.login?.toLowerCase() && item.body === value.comment;
    });
    return found.length ? { found: true, id: found[0].id } : { found: false, definitive: true };
  }
  async comment(value) {
    this.allowed(value, value.actor);
    if (!Number.isSafeInteger(value.number) || value.number < 1 || typeof value.comment !== 'string') throw unavailable();
    const token = await this.credential(value.actor);
    await this.reviewHead(token, value);
    if (value.threadId) {
      const query = 'mutation($threadId:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$threadId,body:$body}){comment{databaseId body author{login}}}}';
      const data = page(await this.request(token, '/graphql', { method: 'POST', body: JSON.stringify({ query, variables: { threadId: value.threadId, body: value.comment } }) }));
      const comment = data.data?.addPullRequestReviewThreadReply?.comment;
      if (data.errors || !object(comment)) throw unavailable();
      if (typeof comment.author?.login === 'string' && comment.author.login.toLowerCase() !== value.actor.login?.toLowerCase()) { await safety(this.identity?.store, 'attribution'); throw failure(503, 'GitHub pull request attribution failed; writes are suspended.'); }
      if (!Number.isSafeInteger(comment.databaseId) || comment.databaseId < 1 || comment.body !== value.comment || comment.author?.login?.toLowerCase() !== value.actor.login?.toLowerCase()) throw unavailable();
      return { id: comment.databaseId };
    }
    const data = page(await this.request(token, `/repos/${value.repository}/issues/${value.number}/comments`, { method: 'POST', body: JSON.stringify({ body: value.comment }) }));
    if (typeof data.user?.login === 'string' && data.user.login.toLowerCase() !== value.actor.login?.toLowerCase()) { await safety(this.identity?.store, 'attribution'); throw failure(503, 'GitHub pull request attribution failed; writes are suspended.'); }
    if (!Number.isSafeInteger(data.id) || data.id < 1 || data.body !== value.comment || data.user?.login?.toLowerCase() !== value.actor.login?.toLowerCase()) throw unavailable();
    return { id: data.id };
  }
  async threadFind(token, value) {
    const query = 'query($id:ID!,$after:String){node(id:$id){... on PullRequestReviewThread{id isResolved pullRequest{number url} comments(first:100,after:$after){pageInfo{hasNextPage endCursor}nodes{databaseId body author{login}}}}}}';
    let after; const seen = new Set();
    for (let index = 0; index < 10; index++) {
      const data = page(await this.request(token, '/graphql', { method: 'POST', read: true, body: JSON.stringify({ query, variables: { id: value.threadId, ...(after ? { after } : {}) } }) }));
      const thread = data.data?.node;
      if (data.errors || !object(thread) || thread.id !== value.threadId || thread.pullRequest?.number !== value.number || thread.pullRequest?.url !== value.url || typeof thread.isResolved !== 'boolean' || !Array.isArray(thread.comments?.nodes) || !object(thread.comments.pageInfo) || typeof thread.comments.pageInfo.hasNextPage !== 'boolean') throw unavailable();
      const found = thread.comments.nodes.filter(comment => {
        if (!object(comment) || typeof comment.body !== 'string' || typeof comment.author?.login !== 'string' || !Number.isSafeInteger(comment.databaseId) || comment.databaseId < 1) throw unavailable();
        return comment.author.login.toLowerCase() === value.actor.login?.toLowerCase() && comment.body === value.comment;
      });
      if (found.length) return { found: true, id: found[0].databaseId, resolved: thread.isResolved, definitive: true };
      if (!thread.comments.pageInfo.hasNextPage) return { found: false, resolved: thread.isResolved, definitive: true };
      if (typeof thread.comments.pageInfo.endCursor !== 'string' || !thread.comments.pageInfo.endCursor || seen.has(thread.comments.pageInfo.endCursor)) throw unavailable();
      after = thread.comments.pageInfo.endCursor; seen.add(after);
    }
    throw unavailable();
  }
  async threadResolve(value) {
    this.allowed(value, value.actor);
    if (!Number.isSafeInteger(value.number) || value.number < 1 || typeof value.threadId !== 'string') throw unavailable();
    const token = await this.credential(value.actor);
    await this.reviewHead(token, value);
    const query = 'mutation($threadId:ID!){resolveReviewThread(input:{threadId:$threadId}){thread{id isResolved pullRequest{number url}}}}';
    const data = page(await this.request(token, '/graphql', { method: 'POST', body: JSON.stringify({ query, variables: { threadId: value.threadId } }) }));
    const thread = data.data?.resolveReviewThread?.thread;
    if (data.errors || !object(thread) || thread.id !== value.threadId || thread.pullRequest?.number !== value.number || thread.pullRequest?.url !== value.url || typeof thread.isResolved !== 'boolean') throw unavailable();
    return { resolved: thread.isResolved };
  }
}

export class PullRequests {
  constructor(store, githubPR, redactor, options = {}) { this.store = store; this.githubPR = githubPR; this.redactor = redactor || store?.redactor; this.options = options; this.policy = githubPR?.policy || repositoryPolicy(options.policy); }
  currentRedactor() { return this.redactor?.get ? this.redactor.get() || this.store?.redactor : this.redactor || this.store?.redactor; }
  async follow(input, scope) {
    const args = followArguments(input);
    if (!scope?.sessionId || !scope?.runId || !scope?.actor?.id) throw failure(403, 'Pull request runtime scope is required.');
    if (!scope.shared || !this.store?.prFollowAccess) throw failure(503, 'Pull request follow requires shared PostgreSQL.');
    const key = `pr-follow:${scope.sessionId}:${args.intentId}`;
    const lock = this.store.prOperationLock ? operation => this.store.prOperationLock(key, operation) : operation => operation();
    return this.store.prLock(() => lock(async () => {
      let result; let changed = false;
      await this.store.prFollowAccess(scope, async data => {
        const prior = data.follows.find(item => item.requestId === args.requestId);
        if (prior) {
          if (prior.intentId !== args.intentId || prior.actor?.id !== scope.actor.id) throw conflict();
          if (prior.generation !== (scope.generation || 0) || prior.state === 'cancelled' || data.run.followId !== prior.id) throw stale();
          result = prior; return;
        }
        const parent = data.entries.find(item => item.id === args.intentId && item.sessionId === scope.sessionId && item.operation === 'pr_open');
        if (!parent) throw failure(404, 'Pull request intent not found.');
        if (parent.runId !== scope.runId || parent.actor?.id !== scope.actor.id) throw failure(403, 'Only the original pull request run author may follow.');
        if (data.follows.some(item => item.intentId === args.intentId) || data.follows.length && data.run.followId) throw conflict();
        if (!parent.pr) throw failure(409, 'Pull request is not linked.');
        if (!data.active || data.run.followId) throw stale();
        const headSha = parent.headSha;
        const observedHeadSha = parent.lifecycle?.observedHeadSha || parent.observation?.observedHeadSha || parent.lifecycle?.headSha || parent.observation?.headSha || headSha;
        result = { id: randomUUID(), sessionId: scope.sessionId, runId: scope.runId, intentId: parent.id, requestId: args.requestId, actor: actor(parent.actor), pr: { number: parent.pr.number, url: parent.pr.url }, generation: scope.generation || 0, headSha, observedHeadSha, dueAt: followDue(this.options.now), state: 'waiting', blocker: null, createdAt: new Date(typeof this.options.now === 'function' ? this.options.now() : this.options.now ?? Date.now()).toISOString() };
        data.follows.push(result); data.run.followId = result.id; data.run.state = 'waiting';
        await data.save(); changed = true;
      });
      if (changed && scope.releaseModel) await scope.releaseModel();
      return protectFollow(result);
    }));
  }
  async poll(filter = {}) {
    if (!this.store?.prFollowClaim) return [];
    const results = [];
    for (let index = 0; index < 100; index++) {
      const claim = await this.store.prFollowClaim({ now: followTime(this.options.now), lease: 30000, ...(filter.sessionId ? { sessionId: filter.sessionId } : {}) });
      if (!claim) break;
      if (claim.skipped) continue;
      const { follow } = claim;
      let parent = claim.parent;
      const scope = { sessionId: follow.sessionId, runId: follow.runId, generation: follow.generation, actor: follow.actor, shared: true, checkAdmission: () => this.options.admission?.()?.(follow.actor) };
      const validate = async () => {
        if (this.options.admission) await this.options.admission()?.(follow.actor);
        const grant = this.options.credential ? await this.options.credential(follow.actor) : undefined;
        if (this.options.credential && !grant?.token) throw failure(503, 'GitHub pull request authorization is unavailable.');
        if (grant?.scopes && !grant.scopes.includes('repo') && !grant.scopes.includes('public_repo')) throw failure(503, 'GitHub pull request authorization is unavailable.');
        await this.store.prFollowAccess(scope, data => {
          const current = data.follows.find(item => item.id === follow.id);
          if (data.run.state !== 'waiting' || data.run.followId !== follow.id || current?.generation !== follow.generation || !['waiting', 'blocked'].includes(current?.state)) throw stale();
        });
      };
      const automatic = parent?.actor?.id === follow.actor?.id && this.policy.automatic(parent.actor, parent.repository);
      const mergeScope = () => ({ ...scope, followId: follow.id, automatic: true, allowWaiting: true, validate });
      const uncertain = async () => {
        if (!automatic) return false;
        let pending = false;
        await this.store.prAccess(mergeScope(), data => {
          pending = data.entries.some(item => item.intentId === follow.intentId && item.runId === follow.runId && item.actor?.id === follow.actor.id && mergeOperation(item) && item.state === 'pending' && (item.dispatched || item.automatic));
        });
        return pending;
      };
      const save = async outcome => {
        try { return await this.store.prFollowSave(claim, outcome); }
        catch (error) { if (error instanceof ServiceError && error.status === 503) throw error; throw unavailable(); }
      };
      let outcome; let observedParent;
      try {
        await validate();
        if (!parent?.pr || parent.id !== follow.intentId || parent.sessionId !== follow.sessionId || parent.runId !== follow.runId || parent.actor?.id !== follow.actor?.id || parent.pr.number !== follow.pr.number || parent.pr.url !== follow.pr.url || parent.headSha !== follow.headSha) throw conflict();
        await this.store.prAccess({ ...scope, allowWaiting: true }, data => { parent = effectiveParent(data.entries, parent); });
        if (typeof this.githubPR?.status !== 'function') throw unavailable();
        const value = { intentId: parent.id, repository: parent.repository, base: parent.base, head: parent.head, number: parent.pr.number, url: parent.pr.url, headSha: parent.repairedHeadSha || parent.headSha, actor: parent.actor, caller: 'poller' };
        let remote;
        try { remote = await this.githubPR.status(value); }
        catch (error) {
          if (await uncertain()) remote = undefined;
          else throw error;
        }
        const safe = (await protectPR({ lifecycle: lifecycle(remote, value.headSha) }, this.currentRedactor())).lifecycle;
        if (!this.policy.checks(parent.repository)) {
          safe.ci = 'unknown'; safe.checks = []; safe.gateBlockers = safe.gateBlockers.filter(item => !item.startsWith('checks_'));
        }
        if (remote?.reviewerIneligible === true || remote?.reviewerEligible === false || safe.gateBlockers.includes('reviewer_ineligible') || !this.policy.reviewerEligible(parent.repository, this.githubPR.reviewer)) {
          if (!safe.gateBlockers.includes('reviewer_ineligible')) safe.gateBlockers.push('reviewer_ineligible');
        }
        if (safe.state === 'draft' || safe.state === 'closed') {
          if (!safe.gateBlockers.includes('pr_not_open')) safe.gateBlockers.push('pr_not_open');
        }
        if (safe.state === 'open' && this.policy.checks(parent.repository) && safe.ci === 'failing' && !safe.gateBlockers.includes('checks_failing')) safe.gateBlockers.push('checks_failing');
        if (safe.state === 'open' && this.policy.checks(parent.repository) && safe.ci === 'pending' && !safe.gateBlockers.includes('checks_pending')) safe.gateBlockers.push('checks_pending');
        await validate();
        const timestamp = new Date(followTime(this.options.now)).toISOString();
        outcome = followOutcome(follow, safe, claim.failures || 0, this.options.now);
        outcome.parent = { ...parent, lifecycle: { ...safe, observedAt: timestamp }, observation: { state: safe.state === 'head_changed' ? 'head_changed' : safe.ci, ci: safe.ci, headSha: value.headSha, ...(safe.observedHeadSha ? { observedHeadSha: safe.observedHeadSha } : {}), observedAt: timestamp } };
        observedParent = outcome.parent;
        const canMerge = automatic && typeof this.githubPR.merge === 'function' && typeof (this.githubPR.mergeFind || this.githubPR.findMerge) === 'function' && typeof (this.githubPR.mergeStatus || this.githubPR.status) === 'function';
        if (canMerge && (safe.state === 'open' || safe.state === 'merged' || await uncertain())) {
          try {
            const merged = await this.merge({ intentId: parent.id, requestId: followMergeRequest(follow, parent), headSha: value.headSha }, mergeScope());
            if (merged.state === 'confirmed') {
              outcome = followOutcome(follow, { ...safe, state: 'merged', headSha: value.headSha }, 0, this.options.now);
              outcome.parent = { ...parent, lifecycle: { ...safe, state: 'merged', observedAt: timestamp }, observation: { state: safe.ci, ci: safe.ci, headSha: value.headSha, observedAt: timestamp } };
            } else if (merged.state === 'blocked') {
              const blockers = [...new Set([...(safe.gateBlockers || []), ...(merged.gateBlockers || [])])];
              if (safe.state === 'merged') {
                outcome = followOutcome(follow, { state: 'unknown', ci: 'unknown' }, claim.failures || 0, this.options.now);
                outcome.parent = { ...parent, lifecycle: { ...safe, state: 'unknown', ci: 'unknown', observedAt: timestamp }, observation: { state: 'unknown', ci: 'unknown', headSha: value.headSha, observedAt: timestamp } };
              } else {
                outcome = followOutcome(follow, { ...safe, ...(merged.threads ? { threads: merged.threads } : {}), ...(blockers.includes('head_changed') ? { state: 'head_changed' } : {}), gateBlockers: blockers }, 0, this.options.now);
                outcome.parent = observedParent;
                if (outcome.parent) outcome.parent.lifecycle.gateBlockers = blockers;
                if (outcome.parent && merged.threads) outcome.parent.lifecycle.threads = merged.threads;
              }
            } else {
              outcome = followOutcome(follow, { state: 'unknown', ci: 'unknown' }, claim.failures || 0, this.options.now);
              outcome.parent = parent;
            }
          } catch (error) {
            if (error instanceof ServiceError) console.error('PR follow merge failed:', error.status, error.message);
            if (error instanceof ServiceError && error.status === 403 && /not admitted|authorization expired/i.test(error.message)) throw error;
            const changed = error instanceof ServiceError && error.status === 409 && /head changed/i.test(error.message);
            outcome = followOutcome(follow, changed ? { state: 'head_changed', headSha: parent.headSha } : { state: 'unknown', ci: 'unknown' }, claim.failures || 0, this.options.now);
            outcome.parent = parent;
          }
        }
      } catch (error) {
        if (error instanceof ServiceError && error.status === 409 && error.message === conflict().message) throw error;
        const revoked = error instanceof ServiceError && error.status === 403 && (error.message === 'Not admitted.' || /authorization expired/i.test(error.message));
        const timestamp = new Date(followTime(this.options.now)).toISOString();
        outcome = revoked ? { follow: { ...follow, state: 'blocked', blocker: 'revoked', nextAction: 'signin', dueAt: new Date(followTime(this.options.now) + 30000).toISOString(), observedAt: timestamp }, failures: 0 } : followOutcome(follow, { state: 'unknown', ci: 'unknown' }, claim.failures || 0, this.options.now);
        if (Number.isFinite(error.retryAt)) outcome.follow.dueAt = new Date(Math.max(Date.parse(outcome.follow.dueAt), error.retryAt)).toISOString();
        if (revoked) {
          try { await validate(); } catch { /* revalidation is fenced again by Store */ }
        }
      }
      if (await save(outcome)) results.push(protectFollow(outcome.follow));
    }
    return results;
  }
  async list(input, scope) {
    const bounds = options(input);
    if (!scope?.sessionId) throw failure(403, 'Pull request reader scope is required.');
    if (!this.store?.pullRequestsSupported) throw failure(503, 'Pull requests are unavailable for this Store.');
    return this.store.prReaderAccess(scope, async data => {
      const values = data.entries.filter(entry => entry.sessionId === scope.sessionId && entry.operation === 'pr_open');
      return Promise.all(values.slice(bounds.offset, bounds.offset + bounds.limit).map(async entry => menuMetadata(await protectPR(entry, this.currentRedactor()), data.follows || [], data.entries)));
    });
  }
  async observeReaders(readers) {
    if (!this.store?.pullRequestsSupported || !this.githubPR?.status) return;
    const now = Date.now();
    for (const [sessionId, reader] of readers) {
      if (now - reader.at > 120000) { readers.delete(sessionId); continue; }
      try {
        await this.store.prReaderAccess(reader.scope, async data => {
          const linked = data.entries.filter(entry => entry.sessionId === sessionId && entry.operation === 'pr_open' && entry.state === 'linked' && entry.pr && !data.follows.some(follow => follow.intentId === entry.id && follow.state === 'waiting')).slice(0, 20);
          let count = 0;
          for (const entry of linked) {
            const headSha = entry.repairedHeadSha || entry.headSha;
            const key = `${sessionId}:${entry.id}:${headSha}`;
            if (this.readerObservations?.get(key) > now - 30000) continue;
            if (count >= 5) break;
            count++;
            if (!this.readerObservations) this.readerObservations = new Map();
            if (this.readerObservations.size > 1000) this.readerObservations.delete(this.readerObservations.keys().next().value);
            this.readerObservations.set(key, now);
            try {
              const remote = await this.githubPR.status({ intentId: entry.id, repository: entry.repository, base: entry.base, head: entry.head, number: entry.pr.number, url: entry.pr.url, headSha, actor: entry.actor, caller: 'reader' });
              const safe = (await protectPR({ lifecycle: lifecycle(remote, headSha) }, this.currentRedactor())).lifecycle;
              if (safe.state === 'unknown' && safe.ci === 'unknown' && !safe.gateBlockers.length) continue;
              const timestamp = new Date().toISOString();
              entry.lifecycle = { ...safe, observedAt: timestamp };
              entry.observation = { state: safe.state === 'head_changed' ? 'head_changed' : safe.ci, ci: safe.ci, headSha, ...(safe.observedHeadSha ? { observedHeadSha: safe.observedHeadSha } : {}), observedAt: timestamp };
              await data.save();
            } catch (error) {
              if (!(error instanceof ServiceError)) throw error;
            }
          }
        });
      } catch (error) {
        if (!(error instanceof ServiceError)) throw error;
      }
    }
  }
  async observe(input, scope) {
    return this.refresh(input, scope, 'observe');
  }
  async status(input, scope) {
    return this.refresh(input, scope, 'status');
  }
  async reviewer(scope) {
    const value = this.githubPR?.reviewer;
    if (!reviewerLogin(value)) throw unavailable();
    if (await sanitized(value, this.currentRedactor()) !== value) throw unavailable();
    if (scope.actor?.login?.toLowerCase() === value.toLowerCase()) throw failure(403, 'The configured reviewer cannot be impersonated.');
    return value;
  }
  async merge(input, scope) {
    const args = mergeArguments(input);
    if (!scope?.sessionId || !scope?.runId || !scope?.actor?.id) throw failure(403, 'Pull request runtime scope is required.');
    if (!this.store?.pullRequestsSupported) throw failure(503, 'Pull requests are unavailable for this Store.');
    scope = { ...scope, allowWaiting: true };
    if (scope.automatic && !scope.followId) throw failure(403, 'Automatic pull request merge requires a follow.');
    const key = `pr-lifecycle:${scope.sessionId}:${args.intentId}`;
    const lock = this.store.prOperationLock ? operation => this.store.prOperationLock(key, operation) : operation => operation();
    return this.store.prLock(() => lock(async () => {
      let parent; let entry; let action; let waiting = false; let remote;
      await this.store.prAccess(scope, async data => {
        entry = data.entries.find(item => item.sessionId === scope.sessionId && item.runId === scope.runId && mergeOperation(item) && item.requestId === args.requestId);
        const shared = data.entries.filter(item => item.sessionId === scope.sessionId && item.runId === scope.runId && item.intentId === args.intentId && mergeOperation(item) && item.actor?.id === scope.actor.id && sameSha(item.headSha, args.headSha));
        const sharedEntry = () => shared.find(item => item.state === 'confirmed') || shared.find(item => item.state === 'pending' && item.dispatched) || shared.find(item => item.state === 'pending') || shared.find(item => item.automatic) || shared[0];
        if (scope.automatic || shared.some(item => item.automatic)) {
          if (!entry || !entry.automatic && shared.some(item => item.automatic)) entry = sharedEntry() || entry;
        }
        if (entry) {
          if (entry.actor?.id !== scope.actor.id || entry.intentId !== args.intentId || !sameSha(entry.headSha, args.headSha)) throw conflict();
          parent = data.entries.find(item => item.sessionId === scope.sessionId && item.id === entry.intentId && item.operation === 'pr_open');
          if (scope.automatic && !entry.automatic) { entry.automatic = true; await data.save(); }
          if (entry.state === 'confirmed') { action = 'done'; return; }
        } else parent = data.entries.find(item => item.sessionId === scope.sessionId && item.id === args.intentId && item.operation === 'pr_open');
        if (!parent) throw failure(404, 'Pull request intent not found.');
        parent = effectiveParent(data.entries, parent);
        if (parent.runId !== scope.runId || parent.actor?.id !== scope.actor.id) throw failure(403, 'Only the original pull request run author may merge.');
        if (scope.automatic && !this.policy.automatic(parent.actor, parent.repository)) throw failure(403, 'Automatic pull request merge is not configured for this author and repository.');
        if (!parent.pr) throw failure(409, 'Pull request is not linked.');
        if (!sameSha(parent.repairedHeadSha || parent.headSha, args.headSha)) throw conflict();
        if (!data.active) throw stale();
        if (!entry) {
          entry = { id: randomUUID(), sessionId: scope.sessionId, runId: scope.runId, operation: 'pr_merge', requestId: args.requestId, intentId: parent.id, actor: actor(scope.actor), headSha: args.headSha, fieldsHash: taskHash(JSON.stringify([parent.id, args.headSha.toLowerCase()])), state: 'pending', ...(scope.automatic ? { automatic: true } : {}), createdAt: new Date().toISOString() };
          data.entries.push(entry); await data.save();
        }
      });
      if (action === 'done') return publicMerge(await protectPR(entry, this.currentRedactor()));
      const adapter = this.githubPR;
      const find = adapter?.mergeFind || adapter?.findMerge;
      const status = adapter?.mergeStatus || adapter?.status;
      const send = adapter?.merge;
      if (typeof find !== 'function' || typeof status !== 'function' || typeof send !== 'function') throw unavailable();
      const value = { intentId: parent.id, requestId: entry.requestId, repository: parent.repository, base: parent.base, head: parent.head, headSha: parent.repairedHeadSha || parent.headSha, number: parent.pr.number, url: parent.pr.url, actor: parent.actor };
      try {
        if (scope.wait) { await scope.wait(); waiting = true; }
        try { remote = await find.call(adapter, value); }
        catch (error) { if (error instanceof ServiceError && error.status === 409) { if (!entry.dispatched || /head changed/i.test(error.message)) await this.mergeBlock(entry, scope); throw error; } throw unavailable(); }
        const found = mergeRemote(remote, { ...parent, headSha: value.headSha }, true);
        if (found.found) return await this.mergeConfirm(entry, scope, found.mergedSha);
        if (found.found === undefined) return publicMerge(await protectPR(entry, this.currentRedactor()));
        if (scope.automatic && !this.policy.automatic(parent.actor, parent.repository)) throw failure(403, 'Automatic pull request merge is not configured for this author and repository.');
        let gates;
        try { gates = await status.call(adapter, value); }
        catch (error) { if (error instanceof ServiceError && error.status === 409) { await this.mergeBlock(entry, scope); throw error; } throw unavailable(); }
        const blockers = mergeGates(gates, { ...parent, headSha: value.headSha }, !!scope.automatic, this.policy);
        if (blockers.length) return this.mergeBlock(entry, scope, blockers, gates.threads);
        if (scope.validate) await scope.validate();
        await this.store.prAccess(scope, async data => {
          if (!data.active) throw stale();
          const current = data.entries.find(item => item.id === entry.id);
          if (!current || current.state === 'confirmed') { if (current?.state === 'confirmed') entry = current; else throw conflict(); return; }
          current.dispatched = true; current.state = 'pending'; delete current.gateBlockers; await data.save(); entry = current;
        });
        if (entry.state === 'confirmed') return publicMerge(await protectPR(entry, this.currentRedactor()));
        if (scope.validate) await scope.validate();
        let response;
        try { response = await send.call(adapter, value); }
        catch (error) {
          if (error instanceof ServiceError && [403, 409, 503].includes(error.status)) {
            if (error.status === 409 && (!entry.dispatched || /head changed/i.test(error.message))) await this.mergeBlock(entry, scope);
            throw error;
          }
          return publicMerge(await protectPR(entry, this.currentRedactor()));
        }
        const result = mergeRemote(response, { ...parent, headSha: value.headSha });
        if (result.found) return await this.mergeConfirm(entry, scope, result.mergedSha);
        return publicMerge(await protectPR(entry, this.currentRedactor()));
      } catch (error) {
        if (error instanceof ServiceError && error.status === 409 && error.message === conflict().message && !entry.dispatched && !remote?.ambiguous && remote?.state !== 'ambiguous') await this.mergeBlock(entry, scope);
        throw error;
      } finally { if (waiting) await scope.release?.(); }
    }));
  }
  async mergeConfirm(entry, scope, mergedSha) {
    if (!sha(mergedSha)) throw conflict();
    let confirmed;
    await this.store.prAccess(scope, async data => {
      if (!data.active && !scope.recovery) throw stale();
      const current = data.entries.find(item => item.id === entry.id);
      if (!current) throw conflict();
      if (current.actor?.id !== entry.actor?.id || current.intentId !== entry.intentId || !sameSha(current.headSha, entry.headSha)) throw conflict();
      if (current.state === 'confirmed' && current.mergedSha !== mergedSha) throw conflict();
      if (current.state !== 'confirmed') {
        current.state = 'confirmed'; current.mergedSha = mergedSha; current.confirmedAt = new Date().toISOString(); delete current.gateBlockers; await data.save();
      }
      confirmed = current;
    });
    return publicMerge(await protectPR(confirmed, this.currentRedactor()));
  }
  async mergeBlock(entry, scope, blockers, threads) {
    let blocked;
    await this.store.prAccess(scope, async data => {
      if (!data.active && !scope.recovery) { if (!blockers) return; throw stale(); }
      const current = data.entries.find(item => item.id === entry.id);
      if (!current || current.state === 'confirmed') { blocked = current; return; }
      current.state = 'blocked';
      if (blockers) current.gateBlockers = blockers;
      else delete current.gateBlockers;
      if (threads) current.threads = threads;
      else if (blockers && !blockers.includes('blocking_threads')) delete current.threads;
      await data.save(); blocked = current;
    });
    return blocked ? publicMerge(await protectPR(blocked, this.currentRedactor())) : undefined;
  }
  async reviewRequest(input, scope) {
    const args = reviewArguments(input);
    if (!scope?.sessionId || !scope?.runId || !scope?.actor?.id) throw failure(403, 'Pull request runtime scope is required.');
    if (!this.store?.pullRequestsSupported) throw failure(503, 'Pull requests are unavailable for this Store.');
    scope = { ...scope, allowWaiting: true };
    const reviewer = await this.reviewer(scope);
    const key = `pr-lifecycle:${scope.sessionId}:${args.intentId}`;
    const lock = this.store.prOperationLock ? operation => this.store.prOperationLock(key, operation) : operation => operation();
    return this.store.prLock(() => lock(async () => {
      let parent; let entry; let action; let waiting = false;
      await this.store.prAccess(scope, async data => {
        entry = data.entries.find(item => item.sessionId === scope.sessionId && item.runId === scope.runId && reviewOperation(item) && item.requestId === args.requestId);
        if (entry) {
          if (entry.actor?.id !== scope.actor.id || entry.intentId !== args.intentId || entry.reviewer?.toLowerCase() !== reviewer.toLowerCase()) throw conflict();
          parent = data.entries.find(item => item.sessionId === scope.sessionId && item.id === entry.intentId && item.operation === 'pr_open');
          if (entry.state === 'confirmed') { action = 'done'; return; }
        } else {
          parent = data.entries.find(item => item.sessionId === scope.sessionId && item.id === args.intentId && item.operation === 'pr_open');
        }
        if (!parent) throw failure(404, 'Pull request intent not found.');
        if (parent.runId !== scope.runId || parent.actor?.id !== scope.actor.id) throw failure(403, 'Only the original pull request run author may request a reviewer.');
        if (!parent.pr) throw failure(409, 'Pull request is not linked.');
        if (!data.active) throw stale();
        if (!entry) {
          entry = { id: randomUUID(), sessionId: scope.sessionId, runId: scope.runId, operation: 'pr_review_request', requestId: args.requestId, intentId: parent.id, actor: actor(scope.actor), reviewer, fieldsHash: taskHash(JSON.stringify([parent.id, reviewer.toLowerCase()])), state: 'pending', createdAt: new Date().toISOString() };
          data.entries.push(entry);
          await data.save();
        }
      });
      if (action === 'done') return publicReview(await protectPR(entry, this.currentRedactor()));
      const adapter = this.githubPR;
      const find = adapter.reviewRequestFind || adapter.findReviewRequest;
      const send = adapter.reviewRequest || adapter.requestReview;
      if (typeof find !== 'function' || typeof send !== 'function') throw unavailable();
      const value = { intentId: parent.id, requestId: entry.requestId, repository: parent.repository, base: parent.base, head: parent.head, headSha: parent.headSha, number: parent.pr.number, url: parent.pr.url, actor: parent.actor, reviewer };
      try {
        if (scope.wait) { await scope.wait(); waiting = true; }
        let remote;
        try { remote = await find.call(adapter, value); }
        catch (error) { if (error instanceof ServiceError && error.status === 409) { await this.reviewBlock(entry, scope); throw error; } throw unavailable(); }
        const found = reviewResult(remote, reviewer, true);
        if (found.requested) return await this.reviewConfirm(entry, scope);
        await this.store.prAccess(scope, async data => {
          if (!data.active) throw stale();
          const current = data.entries.find(item => item.id === entry.id);
          if (!current || current.state === 'confirmed') { if (current?.state === 'confirmed') entry = current; else throw conflict(); return; }
          current.dispatched = true; current.state = 'pending'; await data.save(); entry = current;
        });
        if (entry.state === 'confirmed') return publicReview(await protectPR(entry, this.currentRedactor()));
        let response;
        try { response = await send.call(adapter, value); }
        catch (error) {
          if (error instanceof ServiceError && [403, 409, 503].includes(error.status)) {
            if (error.status === 409) await this.reviewBlock(entry, scope);
            throw error;
          }
          return publicReview(await protectPR(entry, this.currentRedactor()));
        }
        const result = reviewResult(response, reviewer);
        if (result.requested) return await this.reviewConfirm(entry, scope);
        return publicReview(await protectPR(entry, this.currentRedactor()));
      } catch (error) {
        if (error instanceof ServiceError && error.status === 409) {
          if (error.message === conflict().message) await this.reviewBlock(entry, scope);
        }
        throw error;
      } finally { if (waiting) await scope.release?.(); }
    }));
  }
  async reviewConfirm(entry, scope) {
    let confirmed;
    await this.store.prAccess(scope, async data => {
      if (!data.active && !scope.recovery) throw stale();
      const current = data.entries.find(item => item.id === entry.id);
      if (!current) throw conflict();
      if (current.actor?.id !== entry.actor?.id || current.intentId !== entry.intentId || current.reviewer !== entry.reviewer) throw conflict();
      if (current.state !== 'confirmed') { current.state = 'confirmed'; current.confirmedAt = new Date().toISOString(); await data.save(); }
      confirmed = current;
    });
    return publicReview(await protectPR(confirmed, this.currentRedactor()));
  }
  async reviewBlock(entry, scope) {
    await this.store.prAccess(scope, async data => {
      if (!data.active && !scope.recovery) return;
      const current = data.entries.find(item => item.id === entry.id);
      if (!current || current.state === 'confirmed') return;
      current.state = 'blocked'; await data.save();
    });
  }
  async repair(input, scope) {
    const args = repairArguments(input);
    if (!scope?.sessionId || !scope?.runId || !scope?.actor?.id) throw failure(403, 'Pull request runtime scope is required.');
    if (!this.store?.pullRequestsSupported) throw failure(503, 'Pull requests are unavailable for this Store.');
    if (args.comment !== undefined) return this.comment(args, scope);
    scope = { ...scope, allowWaiting: true };
    const key = `pr-lifecycle:${scope.sessionId}:${args.intentId}`;
    const lock = this.store.prOperationLock ? operation => this.store.prOperationLock(key, operation) : operation => operation();
    return this.store.prLock(() => lock(async () => {
      let parent; let entry; let target; let action; let waiting = false; let replay = false;
      await this.store.prAccess(scope, async data => {
        entry = data.entries.find(item => item.sessionId === scope.sessionId && item.runId === scope.runId && repairOperation(item) && item.requestId === args.requestId);
        parent = data.entries.find(item => item.sessionId === scope.sessionId && item.id === args.intentId && item.operation === 'pr_open');
        if (entry) {
          replay = true;
          repairKeys(entry, scope, parent, args);
          if (entry.state !== 'pending' || !entry.targetId && !(entry.codeHash && args.edits && ['checks_failing', 'changes_requested', 'blocking_threads'].includes(entry.failure))) { action = 'done'; return; }
        }
        if (!parent) throw failure(404, 'Pull request intent not found.');
        if (parent.runId !== scope.runId || parent.actor?.id !== scope.actor.id) throw failure(403, 'Only the original pull request run author may repair.');
        if (!parent.pr) throw failure(409, 'Pull request is not linked.');
        if (!data.active) throw stale();
        parent = effectiveParent(data.entries, parent);
        target = entry?.targetId ? data.entries.find(item => item.id === entry.targetId) : repairTarget(data.entries, parent);
        if (entry && target?.state === 'confirmed') { action = 'done'; return; }
        if (!entry) {
          const attempts = repairAttempts(data.entries, parent);
          if (attempts.length >= 3 && !args.continuationOf) {
            entry = { id: randomUUID(), sessionId: scope.sessionId, runId: scope.runId, operation: 'pr_repair', requestId: args.requestId, intentId: parent.id, prUrl: parent.pr.url, actor: actor(scope.actor), fieldsHash: taskHash(JSON.stringify([parent.id, parent.pr.url])), state: 'blocked', attempt: 3, failure: 'attempt_limit', nextAction: 'Review the remaining failure; an operator must decide whether to authorize further work.', createdAt: new Date().toISOString() };
            data.entries.push(entry); await data.save(); action = 'done';
          }
        }
        if (args.blocker && entry?.state !== 'confirmed') {
          if (!entry) entry = { id: randomUUID(), sessionId: scope.sessionId, runId: scope.runId, operation: 'pr_repair', requestId: args.requestId, intentId: parent.id, prUrl: parent.pr.url, actor: actor(scope.actor), fieldsHash: taskHash(JSON.stringify([parent.id, parent.pr.url])), createdAt: new Date().toISOString(), ...(data.entries.some(item => repairOperation(item) && item.intentId === parent.id && item.attempted) ? { attempt: repairAttempts(data.entries, parent).length } : {}) };
          if (!data.entries.some(item => item.id === entry.id)) data.entries.push(entry);
          entry.state = 'blocked'; entry.failure = args.blocker;
          entry.nextAction = args.blocker === 'out_of_scope' ? 'Reviewer must narrow the request to the original task and repository; no code was changed.' : 'Resolve the external blocker and retry explicitly; no automatic repair is safe.';
          await data.save(); action = 'done';
        }
      });
      if (action === 'done') {
        if (target?.state === 'confirmed' && entry.state === 'pending') return this.repairFinish(entry, scope, 'confirmed');
        return publicRepair(await protectPR(entry, this.currentRedactor()));
      }
      const adapter = this.githubPR;
      if (scope.wait) { await scope.wait(); waiting = true; }
      try {
        if (target) {
          if (target.runId !== parent.runId || target.actor?.id !== parent.actor?.id) throw conflict();
          if (reviewOperation(target)) {
            if (typeof adapter?.reviewRequestFind !== 'function' && typeof adapter?.findReviewRequest !== 'function') throw unavailable();
            if (typeof adapter?.reviewRequest !== 'function' && typeof adapter?.requestReview !== 'function') throw unavailable();
          } else if (typeof adapter?.mergeFind !== 'function' && typeof adapter?.findMerge !== 'function' || typeof adapter?.mergeStatus !== 'function' && typeof adapter?.status !== 'function' || typeof adapter?.merge !== 'function') throw unavailable();
        } else if (typeof adapter?.status !== 'function') throw unavailable();
        const value = { intentId: parent.id, requestId: target?.requestId || args.requestId, repository: parent.repository, base: parent.base, head: parent.head, headSha: parent.repairedHeadSha || parent.headSha, number: parent.pr.number, url: parent.pr.url, actor: parent.actor, ...(reviewOperation(target || {}) ? { reviewer: target.reviewer } : {}) };
        if (reviewOperation(target || {}) && !reviewerLogin(value.reviewer)) throw unavailable();
        if (entry?.targetId && target?.state === 'confirmed') return this.repairFinish(entry, scope, 'confirmed');
        const known = target ? (mergeOperation(target) ? target.gateBlockers?.includes('checks_failing') ? 'checks_failing' : target.gateBlockers?.find(item => ['changes_requested', 'blocking_threads', 'head_changed'].includes(item)) : undefined) : undefined;
        const edit = async knownFailure => {
          if (!['checks_failing', 'changes_requested'].includes(knownFailure) && !(knownFailure === 'blocking_threads' && args.threadId)) throw failure(409, 'Pull request feedback does not require a code repair.');
          if (!scope.codeRepair) throw failure(503, 'Worktree code repair is unavailable.');
          if (scope.release) { await scope.release(); waiting = false; }
          const repaired = await scope.codeRepair({ edits: args.edits, requestId: args.requestId, repository: parent.repository, branch: parent.head, base: parent.base, number: parent.pr.number, sync: parent.lifecycle?.gateBlockers?.includes('branch_behind') || target?.gateBlockers?.includes('branch_behind') || false });
          if (repaired?.failure === 'test') return this.repairFinish(entry, scope, 'blocked', 'code_test_failed');
          if (!sha(repaired?.headSha)) throw unavailable();
          return this.repairFinish(entry, scope, 'confirmed', undefined, repaired.headSha);
        };
        if (!entry) {
          if (!target) {
            let remote;
            try { remote = await adapter.status(value); } catch (error) { if (error instanceof ServiceError && error.status === 403) throw failure(403, 'GitHub pull request target is outside the author scratch repository or c5 branch.'); throw unavailable(); }
            const safe = (await protectPR({ lifecycle: lifecycle(remote, parent.repairedHeadSha || parent.headSha) }, this.currentRedactor())).lifecycle;
            parent.lifecycle = safe;
            const knownFailure = repairFailure(safe);
            if (!knownFailure) throw failure(409, 'No known pull request lifecycle failure to repair.');
            entry = await this.repairBegin(parent, scope, args, target, knownFailure);
            if (entry.state === 'blocked') return publicRepair(await protectPR(entry, this.currentRedactor()));
            if (args.edits) return edit(knownFailure);
            return this.repairFinish(entry, scope, 'blocked', knownFailure);
          }
          entry = await this.repairBegin(parent, scope, args, target, known);
        }
        if (entry.state === 'blocked') return publicRepair(await protectPR(entry, this.currentRedactor()));
        if (args.edits) {
          if (!target && (['checks_failing', 'changes_requested'].includes(entry.failure) || entry.failure === 'blocking_threads' && args.threadId)) return edit(entry.failure);
          if (target && mergeOperation(target) && (['checks_failing', 'changes_requested'].includes(known) || known === 'blocking_threads' && args.threadId)) return edit(known);
          throw failure(409, 'Code repair cannot target a pending reviewer or merge operation.');
        }
        if (reviewOperation(target)) {
          const find = adapter.reviewRequestFind || adapter.findReviewRequest;
          let remote;
          try { remote = await find.call(adapter, value); } catch (error) { if (error instanceof ServiceError && error.status === 409) { await this.repairTargetBlock(target, scope); return this.repairFinish(entry, scope, 'blocked', 'review_request'); } throw unavailable(); }
          const found = reviewResult(remote, value.reviewer, true);
          if (found.requested) { await this.reviewConfirm(target, scope); return this.repairFinish(entry, scope, 'confirmed'); }
          if (found.requested === undefined) return this.repairFinish(entry, scope, 'blocked', 'review_request');
          if (replay) return this.repairFinish(entry, scope, 'pending');
          await this.repairDispatch(target, scope);
          const send = adapter.reviewRequest || adapter.requestReview;
          let response;
          try { response = await send.call(adapter, value); } catch (error) { if (error instanceof ServiceError && [403, 409, 503].includes(error.status)) { if (error.status === 409) await this.repairTargetBlock(target, scope); throw error; } return this.repairFinish(entry, scope, 'pending'); }
          if (reviewResult(response, value.reviewer).requested) { await this.reviewConfirm(target, scope); return this.repairFinish(entry, scope, 'confirmed'); }
          return this.repairFinish(entry, scope, 'pending');
        }
        const find = adapter.mergeFind || adapter.findMerge;
        let remote;
        try { remote = await find.call(adapter, value); } catch (error) { if (error instanceof ServiceError && error.status === 409) { await this.repairTargetBlock(target, scope); return this.repairFinish(entry, scope, 'blocked', 'merge'); } throw unavailable(); }
        const found = mergeRemote(remote, parent, true);
        if (found.found) { await this.mergeConfirm(target, scope, found.mergedSha); return this.repairFinish(entry, scope, 'confirmed'); }
        if (found.found === undefined) return this.repairFinish(entry, scope, 'pending');
        if (replay) return this.repairFinish(entry, scope, 'pending');
        const status = adapter.mergeStatus || adapter.status;
        let gates;
        try { gates = await status.call(adapter, value); } catch (error) { if (error instanceof ServiceError && error.status === 409) { await this.repairTargetBlock(target, scope); return this.repairFinish(entry, scope, 'blocked', 'merge'); } throw unavailable(); }
        const blockers = mergeGates(gates, parent, false, this.policy);
        if (blockers.length) { await this.mergeBlock(target, scope, blockers); return this.repairFinish(entry, scope, 'blocked', blockers[0]); }
        await this.repairDispatch(target, scope);
        let response;
        try { response = await adapter.merge(value); } catch (error) { if (error instanceof ServiceError && [403, 409, 503].includes(error.status)) { if (error.status === 409) await this.repairTargetBlock(target, scope); throw error; } return this.repairFinish(entry, scope, 'pending'); }
        const result = mergeRemote(response, parent);
        if (result.found) { await this.mergeConfirm(target, scope, result.mergedSha); return this.repairFinish(entry, scope, 'confirmed'); }
        return this.repairFinish(entry, scope, 'pending');
      } finally { if (waiting) await scope.release?.(); }
    }));
  }
  async comment(args, scope) {
    if (typeof this.githubPR?.commentFind !== 'function' || typeof this.githubPR?.comment !== 'function') throw unavailable();
    if (args.resolve && typeof this.githubPR?.threadResolve !== 'function') throw unavailable();
    const safe = await sanitized(args.comment, this.currentRedactor());
    if (safe !== args.comment) throw failure(403, 'Pull request comment contains sensitive content.');
    const hash = taskHash(JSON.stringify([args.intentId, args.comment, args.threadId || null, !!args.resolve]));
    const key = `pr-comment:${scope.sessionId}:${args.intentId}`;
    const lock = this.store.prOperationLock ? operation => this.store.prOperationLock(key, operation) : operation => operation();
    const publicComment = entry => ({ intentId: entry.intentId, requestId: entry.requestId, state: entry.state, ...(entry.commentId ? { id: entry.commentId } : {}) });
    return this.store.prLock(() => lock(async () => {
      let entry; let parent; let replay = false;
      await this.store.prAccess(scope, async data => {
        entry = data.entries.find(item => item.sessionId === scope.sessionId && item.runId === scope.runId && item.operation === 'pr_comment' && item.requestId === args.requestId);
        parent = data.entries.find(item => item.sessionId === scope.sessionId && item.id === args.intentId && item.operation === 'pr_open');
        if (entry) {
          if (entry.intentId !== args.intentId || entry.actor?.id !== scope.actor.id || entry.fieldsHash !== hash) throw conflict();
          if (entry.state === 'confirmed') { replay = true; return; }
        }
        if (!parent) throw failure(404, 'Pull request intent not found.');
        if (parent.runId !== scope.runId || parent.actor?.id !== scope.actor.id) throw failure(403, 'Only the original pull request run author may comment.');
        if (!parent.pr) throw failure(409, 'Pull request is not linked.');
        if (!data.active) throw stale();
        parent = effectiveParent(data.entries, parent);
        if (!entry) {
          entry = { id: randomUUID(), sessionId: scope.sessionId, runId: scope.runId, operation: 'pr_comment', requestId: args.requestId, intentId: parent.id, actor: actor(scope.actor), fieldsHash: hash, body: safe, state: 'pending', ...(args.threadId ? { threadId: args.threadId } : {}), ...(args.resolve ? { resolve: true } : {}), createdAt: new Date().toISOString() };
          data.entries.push(entry); await data.save();
        }
      });
      if (replay) return publicComment(entry);
      const value = { repository: parent.repository, base: parent.base, head: parent.head, headSha: parent.repairedHeadSha || parent.headSha, number: parent.pr.number, url: parent.pr.url, actor: parent.actor, comment: args.comment, ...(args.threadId ? { threadId: args.threadId } : {}) };
      let remote;
      try { remote = await this.githubPR.commentFind(value); } catch (error) { if (error instanceof ServiceError && [403, 409].includes(error.status)) throw error; throw unavailable(); }
      if (remote?.found === true && Number.isSafeInteger(remote.id) && remote.id > 0) return this.commentResult(entry, scope, remote.id, args.resolve, value, remote.resolved);
      if (remote?.found !== false || remote.definitive !== true) throw unavailable();
      let result;
      try { result = await this.githubPR.comment(value); } catch (error) { if (error instanceof ServiceError && [403, 409].includes(error.status)) throw error; throw unavailable(); }
      if (!Number.isSafeInteger(result?.id) || result.id < 1) throw unavailable();
      return this.commentResult(entry, scope, result.id, args.resolve, value);
    }));
  }
  async commentResult(entry, scope, id, resolve, value, resolved) {
    if (!resolve) return this.commentConfirm(entry, scope, id);
    await this.store.prAccess(scope, async data => {
      if (!data.active) throw stale();
      const current = data.entries.find(item => item.id === entry.id);
      if (!current || current.state === 'confirmed') { if (current?.state === 'confirmed' && current.commentId === id) return; throw conflict(); }
      if (current.commentId && current.commentId !== id) throw conflict();
      current.commentId = id; await data.save();
    });
    if (resolved !== true) {
      let result;
      try { result = await this.githubPR.threadResolve(value); } catch (error) { if (error instanceof ServiceError && [403, 409].includes(error.status)) throw error; throw unavailable(); }
      if (result?.resolved !== true) throw unavailable();
    }
    return this.commentConfirm(entry, scope, id);
  }
  async commentConfirm(entry, scope, id) {
    let result;
    await this.store.prAccess(scope, async data => {
      if (!data.active && !scope.recovery) throw stale();
      const current = data.entries.find(item => item.id === entry.id);
      if (!current) throw conflict();
      if (current.state === 'confirmed' && current.commentId !== id) throw conflict();
      current.state = 'confirmed'; current.commentId = id; await data.save(); result = current;
    });
    return { intentId: result.intentId, requestId: result.requestId, state: result.state, id };
  }
  async repairBegin(parent, scope, args, target, failure) {
    let entry;
    await this.store.prAccess(scope, async data => {
      if (!data.active) throw stale();
      const existing = data.entries.find(item => item.sessionId === scope.sessionId && item.runId === scope.runId && repairOperation(item) && item.requestId === args.requestId);
      if (existing) { repairKeys(existing, scope, parent, args); entry = existing; return; }
      const attempts = repairAttempts(data.entries, parent);
      let previous;
      if (args.continuationOf) {
        previous = data.entries.find(item => item.sessionId === scope.sessionId && item.runId === scope.runId && repairOperation(item) && item.requestId === args.continuationOf && item.prUrl === parent.pr.url && item.actor?.id === parent.actor?.id && item.state === 'confirmed' && item.codeHash && item.threadId && !item.continuationOf);
        if (!previous || !args.threadId || !args.edits || !['blocking_threads', 'changes_requested'].includes(failure) || data.entries.some(item => repairOperation(item) && item.continuationOf === args.continuationOf)) throw conflict();
      }
      if (attempts.length >= 3 && !previous) {
        entry = { id: randomUUID(), sessionId: scope.sessionId, runId: scope.runId, operation: 'pr_repair', requestId: args.requestId, intentId: parent.id, prUrl: parent.pr.url, actor: actor(scope.actor), fieldsHash: taskHash(JSON.stringify([parent.id, parent.pr.url])), state: 'blocked', attempt: 3, failure: 'attempt_limit', createdAt: new Date().toISOString() };
      } else {
        entry = { id: randomUUID(), sessionId: scope.sessionId, runId: scope.runId, operation: 'pr_repair', requestId: args.requestId, intentId: parent.id, prUrl: parent.pr.url, actor: actor(scope.actor), fieldsHash: taskHash(JSON.stringify([parent.id, parent.pr.url])), state: 'pending', attempt: previous?.attempt || attempts.length + 1, ...(previous ? { continuationOf: args.continuationOf } : { attempted: true }), ...(target ? { targetId: target.id } : {}), ...(failure ? { failure } : {}), ...(args.threadId ? { threadId: args.threadId } : {}), ...(args.edits ? { codeHash: taskHash(JSON.stringify(args.edits)) } : {}), createdAt: new Date().toISOString() };
      }
      data.entries.push(entry); await data.save();
    });
    return entry;
  }
  async repairFinish(entry, scope, state, failure, headSha) {
    let result;
    await this.store.prAccess(scope, async data => {
      if (!data.active && !scope.recovery) throw stale();
      const current = data.entries.find(item => item.id === entry.id);
      if (!current) throw conflict();
      if (current.state === 'confirmed' || current.state === 'blocked') { result = current; return; }
      current.state = state;
      if (failure) current.failure = failure;
      if (headSha) current.headSha = headSha;
      if (state === 'confirmed') current.confirmedAt = new Date().toISOString();
      if (state === 'confirmed' && headSha && current.codeHash) {
        const parent = data.entries.find(item => item.id === current.intentId && item.operation === 'pr_open' && item.pr?.url === current.prUrl && item.actor?.id === current.actor?.id);
        if (parent) { parent.repairedHeadSha = headSha; delete parent.lifecycle; delete parent.observation; }
      }
      await data.save(); result = current;
    });
    return publicRepair(await protectPR(result, this.currentRedactor()));
  }
  async repairDispatch(entry, scope) {
    await this.store.prAccess(scope, async data => {
      if (!data.active) throw stale();
      const current = data.entries.find(item => item.id === entry.id);
      if (!current || current.state === 'confirmed') { if (current?.state === 'confirmed') return; throw conflict(); }
      current.state = 'pending'; current.dispatched = true; delete current.gateBlockers; await data.save();
    });
  }
  async repairTargetBlock(entry, scope) {
    if (mergeOperation(entry)) return this.mergeBlock(entry, scope);
    return this.reviewBlock(entry, scope);
  }
  async refresh(input, scope, method) {
    const id = observeArguments(input);
    if (!scope?.sessionId || !scope?.runId || !scope?.actor?.id) throw failure(403, 'Pull request runtime scope is required.');
    if (!this.store?.pullRequestsSupported) throw failure(503, 'Pull requests are unavailable for this Store.');
    return this.store.prLock(async () => {
      let entry;
      await this.store.prReaderAccess(scope, async data => {
        if (!data.active) throw stale();
        entry = data.entries.find(item => item.sessionId === scope.sessionId && item.id === id && item.operation === 'pr_open');
        if (!entry) throw failure(404, 'Pull request intent not found.');
        entry = effectiveParent(data.entries, entry);
      });
      if (!entry.pr) return publicPR(await protectPR(entry, this.currentRedactor()));
      if (typeof this.githubPR?.[method] !== 'function') throw unavailable();
      let remote;
      const headSha = entry.repairedHeadSha || entry.headSha;
      try { remote = await this.githubPR[method]({ intentId: entry.id, repository: entry.repository, base: entry.base, head: entry.head, number: entry.pr.number, url: entry.pr.url, headSha, actor: entry.actor }); }
      catch (error) { if (error instanceof ServiceError && error.status === 403) throw failure(403, 'GitHub pull request target is outside the author scratch repository or c5 branch.'); throw unavailable(); }
      const safe = method === 'status' ? (await protectPR({ lifecycle: lifecycle(remote, headSha) }, this.currentRedactor())).lifecycle : remoteObservation(remote, headSha);
      if (method === 'status' && entry.lifecycle?.threads && sameSha(entry.lifecycle.headSha, headSha)) safe.threads = entry.lifecycle.threads;
      let updated;
      await this.store.prReaderAccess(scope, async data => {
        if (!data.active) throw stale();
        const current = data.entries.find(item => item.sessionId === scope.sessionId && item.id === id && item.operation === 'pr_open');
        if (!current || !current.pr) throw failure(404, 'Pull request intent not found.');
        if (current.pr.number !== entry.pr.number || current.pr.url !== entry.pr.url || current.headSha !== entry.headSha) throw conflict();
        if (entry.repairedHeadSha) current.repairedHeadSha = entry.repairedHeadSha;
        const timestamp = new Date().toISOString();
        if (method === 'status') {
          current.lifecycle = { ...safe, observedAt: timestamp };
          const state = safe.state === 'head_changed' ? 'head_changed' : safe.ci;
          current.observation = { state, ci: safe.ci, headSha, ...(safe.observedHeadSha ? { observedHeadSha: safe.observedHeadSha } : {}), observedAt: timestamp };
        } else {
          current.observation = { ...safe, observedAt: timestamp };
          if (current.lifecycle) {
            if (safe.state === 'head_changed') current.lifecycle = { ...current.lifecycle, state: 'head_changed', ci: 'unknown', observedHeadSha: safe.observedHeadSha || current.lifecycle.observedHeadSha, checks: [], reviews: [], reviewRequests: [], gateBlockers: ['head_changed'], observedAt: timestamp };
            else if (current.lifecycle.state === 'head_changed' && safe.state !== 'unknown') current.lifecycle = undefined;
            else if (current.lifecycle.ci !== safe.ci) current.lifecycle = { ...current.lifecycle, ci: safe.ci, observedAt: timestamp };
          }
        }
        await data.save();
        updated = current;
      });
      return publicPR(await protectPR(updated, this.currentRedactor()), true);
    });
  }
  async open(input, scope) {
    const original = argumentsFor(input);
    if (!scope?.sessionId || !scope?.runId || !scope?.actor?.id) throw failure(403, 'Pull request runtime scope is required.');
    if (scope.repository && scope.repository.toLowerCase() !== original.repository.toLowerCase()) throw failure(403, `Selected repository is ${scope.repository}; pull request repository ${original.repository} is outside this run.`);
    if (!this.store?.pullRequestsSupported) throw failure(503, 'Pull requests are unavailable for this Store.');
    if (typeof this.githubPR?.open !== 'function' && typeof this.githubPR?.find !== 'function') throw unavailable();
    const originalHash = hash(original);
    const safe = await protectPR({ ...original, actor: actor(scope.actor) }, this.currentRedactor());
    const external = Object.fromEntries(fields.filter(key => Object.hasOwn(safe, key)).map(key => [key, safe[key]]));
    return this.store.prLock(async () => {
      let entry; let action; let previous;
      await this.store.prAccess(scope, async data => {
        entry = data.entries.find(item => owned(item, scope) && item.requestId === input.requestId);
        if (entry) {
          if (entry.actor?.id !== scope.actor.id || entry.fieldsHash !== originalHash) throw conflict();
          if (entry.pr) { previous = true; return; }
          if (!data.active) throw stale();
          if (typeof this.githubPR.find !== 'function') throw unavailable();
          action = 'find';
          return;
        }
        if (!data.active) throw stale();
        if (priorConflict(data.entries, { id: null, fieldsHash: originalHash })) throw conflict();
        if (typeof this.githubPR.open !== 'function') throw unavailable();
        entry = { id: randomUUID(), sessionId: scope.sessionId, runId: scope.runId, operation: 'pr_open', requestId: input.requestId, actor: actor(scope.actor), ...safe, fieldsHash: originalHash, state: 'pending', createdAt: new Date().toISOString() };
        data.entries.push(entry);
        await data.save();
        action = 'open';
      });
      if (previous) return publicPR(await protectPR(entry, this.currentRedactor()));
      if (action === 'find') {
        let found;
        try { found = await this.lookup(entry, external, original); }
        catch (error) { if (error.status === 409) await this.block(entry, scope); throw error; }
        if (found) return this.link(entry, found, scope);
        if (typeof this.githubPR.open !== 'function') throw unavailable();
      }
      const response = await this.dispatch(entry, external, scope, original);
      if (!response) return publicPR(await protectPR(entry, this.currentRedactor()));
      if (response.blocked) return this.block(entry, scope);
      return this.link(entry, response, scope);
    });
  }
  async lookup(entry, external, original) {
    let value;
    try { value = await this.githubPR.find({ intentId: entry.id, requestId: entry.requestId, ...external, actor: entry.actor }); }
    catch (error) { if (error?.status === 409) throw conflict(); throw unavailable(); }
    const items = matches(value);
    if (items.length > 1) throw conflict();
    if (!items.length) return undefined;
    return association(remote(items[0]), external, false, this.currentRedactor(), original);
  }
  async dispatch(entry, external, scope, original) {
    await this.store.prAccess(scope, async data => {
      if (!data.active || !data.entries.some(item => item.id === entry.id)) throw stale();
      const current = data.entries.find(item => item.id === entry.id);
      current.dispatched = true;
      current.state = 'pending';
      await data.save();
      entry.dispatched = true; entry.state = 'pending';
    });
    try {
      const value = await this.githubPR.open({ intentId: entry.id, requestId: entry.requestId, ...external, actor: scope.actor });
      if (value?.state === 'pending') return undefined;
      if (value?.state === 'blocked') return { blocked: true };
      if (!value || (object(value) && !value.number && !value.pr)) return undefined;
      return await association(remote(value), external, true, this.currentRedactor(), original);
    } catch (error) {
      if (error instanceof ServiceError && error.status === 409) throw error;
      if (error instanceof ServiceError && error.status === 503) throw error;
      return undefined;
    }
  }
  async block(entry, scope) {
    let blocked;
    await this.store.prAccess(scope, async data => {
      if (!data.active && !scope.recovery) throw stale();
      const current = data.entries.find(item => item.id === entry.id);
      if (!current || current.pr) { blocked = current; return; }
      current.state = 'blocked';
      await data.save();
      blocked = current;
    });
    return publicPR(await protectPR(blocked, this.currentRedactor()));
  }
  async link(entry, pr, scope) {
    let linked;
    await this.store.prAccess(scope, async data => {
      if (!data.active && !scope.recovery) throw stale();
      const current = data.entries.find(item => item.id === entry.id);
      if (!current) throw conflict();
      if (current.pr) { if (current.pr.number !== pr.number || current.pr.url !== pr.url) throw conflict(); linked = current; return; }
      if (data.entries.some(item => item.id !== entry.id && item.pr?.url === pr.url)) throw conflict();
      current.pr = pr; current.state = 'linked'; current.linkedAt = new Date().toISOString();
      await data.save();
      linked = current;
    });
    return publicPR(await protectPR(linked, this.currentRedactor()));
  }
  async recover() {
    if (!this.store?.pullRequestsSupported) return;
    const pending = await this.store.prPending();
    for (const entry of pending) {
      try {
        const key = `${entry.operation === 'pr_comment' ? 'pr-comment' : 'pr-lifecycle'}:${entry.sessionId}:${entry.intentId}`;
        const run = async () => {
          const admission = this.options.admission?.();
          const scope = { sessionId: entry.sessionId, runId: entry.runId, actor: entry.actor, recovery: true, ...(mergeOperation(entry) || entry.operation === 'pr_comment' ? { recoverFollow: true } : {}), ...(admission ? { checkAdmission: () => admission(entry.actor) } : {}) };
          let current;
          await this.store.prAccess(scope, async data => {
            current = data.entries.find(item => item.id === entry.id);
            if (!current || current.pr || current.state !== 'pending' || !data.recoverable) { current = undefined; return; }
          });
          if (!current) return;
          if (current.operation === 'pr_comment') {
            if (typeof this.githubPR?.commentFind !== 'function' || typeof current.body !== 'string') return;
            let parent;
            await this.store.prAccess(scope, async data => { parent = effectiveParent(data.entries, data.entries.find(item => item.id === current.intentId && item.operation === 'pr_open' && item.pr)); });
            if (!parent || parent.runId !== current.runId || parent.actor?.id !== current.actor?.id) return;
            const value = { repository: parent.repository, base: parent.base, head: parent.head, headSha: parent.repairedHeadSha || parent.headSha, number: parent.pr.number, url: parent.pr.url, actor: parent.actor, comment: current.body, ...(current.threadId ? { threadId: current.threadId } : {}) };
            const remote = await this.githubPR.commentFind(value);
            if (remote?.found === true && Number.isSafeInteger(remote.id) && remote.id > 0) {
              if (current.resolve) {
                if (remote.resolved !== true) {
                  if (typeof this.githubPR.threadResolve !== 'function') return;
                  const resolved = await this.githubPR.threadResolve(value);
                  if (resolved?.resolved !== true) return;
                }
              }
              await this.commentConfirm(current, scope, remote.id);
            }
            return;
          }
          if (repairOperation(current)) {
            if (!current.targetId) { if (current.failure) await this.repairFinish(current, scope, 'blocked', current.failure); return; }
            let parent; let target;
            await this.store.prAccess(scope, async data => {
              parent = data.entries.find(item => item.id === current.intentId && item.operation === 'pr_open' && item.pr);
              target = data.entries.find(item => item.id === current.targetId && (reviewOperation(item) || mergeOperation(item)));
            });
            if (!parent || !target || parent.runId !== current.runId || parent.actor?.id !== current.actor?.id || target.runId !== parent.runId || target.actor?.id !== parent.actor?.id) return;
            if (target.state === 'confirmed') { await this.repairFinish(current, scope, 'confirmed'); return; }
            const value = { intentId: parent.id, requestId: target.requestId, repository: parent.repository, base: parent.base, head: parent.head, headSha: parent.headSha, number: parent.pr.number, url: parent.pr.url, actor: parent.actor, ...(reviewOperation(target) ? { reviewer: target.reviewer } : {}) };
            if (reviewOperation(target)) {
              const find = this.githubPR?.reviewRequestFind || this.githubPR?.findReviewRequest;
              if (typeof find !== 'function' || !reviewerLogin(target.reviewer) || target.reviewer.toLowerCase() !== this.githubPR.reviewer?.toLowerCase()) return;
              if (reviewResult(await find.call(this.githubPR, value), target.reviewer, true).requested) { await this.reviewConfirm(target, scope); await this.repairFinish(current, scope, 'confirmed'); }
            } else {
              const find = this.githubPR?.mergeFind || this.githubPR?.findMerge;
              if (typeof find !== 'function') return;
              const found = mergeRemote(await find.call(this.githubPR, value), parent, true);
              if (found.found) { await this.mergeConfirm(target, scope, found.mergedSha); await this.repairFinish(current, scope, 'confirmed'); }
            }
            return;
          }
          if (mergeOperation(current)) {
            const find = this.githubPR?.mergeFind || this.githubPR?.findMerge;
            if (typeof find !== 'function') return;
            let parent;
            await this.store.prAccess(scope, async data => { parent = data.entries.find(item => item.id === current.intentId && item.operation === 'pr_open' && item.pr); });
            if (!parent || parent.runId !== current.runId || parent.actor?.id !== current.actor?.id || !sameSha(parent.headSha, current.headSha)) return;
            const value = await find.call(this.githubPR, { intentId: parent.id, requestId: current.requestId, repository: parent.repository, base: parent.base, head: parent.head, headSha: parent.headSha, number: parent.pr.number, url: parent.pr.url, actor: parent.actor });
            const found = mergeRemote(value, parent, true);
            if (found.found) await this.mergeConfirm(current, scope, found.mergedSha);
            return;
          }
          if (reviewOperation(current)) {
            const find = this.githubPR?.reviewRequestFind || this.githubPR?.findReviewRequest;
            if (typeof find !== 'function' || !reviewerLogin(this.githubPR.reviewer) || current.reviewer?.toLowerCase() !== this.githubPR.reviewer.toLowerCase()) return;
            let parent;
            await this.store.prAccess(scope, async data => { parent = data.entries.find(item => item.id === current.intentId && item.operation === 'pr_open' && item.pr); });
            if (!parent || parent.runId !== current.runId || parent.actor?.id !== current.actor?.id) return;
            const value = await find.call(this.githubPR, { intentId: parent.id, requestId: current.requestId, repository: parent.repository, base: parent.base, head: parent.head, headSha: parent.headSha, number: parent.pr.number, url: parent.pr.url, actor: parent.actor, reviewer: current.reviewer });
            if (reviewResult(value, current.reviewer, true).requested) await this.reviewConfirm(current, scope);
            return;
          }
          if (typeof this.githubPR?.find !== 'function') return;
          const original = Object.fromEntries(fields.filter(key => Object.hasOwn(current, key)).map(key => [key, current[key]]));
          const found = await this.lookup(current, original);
          if (found) await this.link(current, found, scope);
        };
        await this.store.prLock(() => (reviewOperation(entry) || mergeOperation(entry) || repairOperation(entry) || entry.operation === 'pr_comment') && this.store.prOperationLock ? this.store.prOperationLock(key, run) : run());
      } catch { /* Recovery never restarts execution or exposes adapter failures. */ }
    }
  }
}
