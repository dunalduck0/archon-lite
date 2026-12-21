import { eligible, feedback } from './content.js';
import { readRevision } from './workspace.js';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { repairPassing, repairRepository, repairVerifiedAuthor } from '../identity/index.js';
import { runCheck } from './container.js';

export function validateEffect(check) {
  return (target, body, previous) => {
    const invalid = () => { throw Error('Conflicting service evidence'); };
    if (!body) {
      if (previous.head !== previous.evidence.head ||
          !isDeepStrictEqual(feedback(check, previous.evidence), previous.evidence)) invalid();
      return;
    }
    const { before, after, operation, author, repository, branch, head } = body;
    if (after.author !== author || after.repository !== repository || after.branch !== branch)
      throw Error('Isolation failed');
    if (after.head !== head || previous?.merged || !isDeepStrictEqual(previous,
        before && { ...before, evidence: previous?.evidence })) invalid();
    if (operation === 'push') {
      if (after.number !== before?.number || after.merged || !isDeepStrictEqual(after.evidence, pending(head))) invalid();
    } else {
      if (before?.head !== head || after.evidence.head !== head) invalid();
      if (operation === 'open') {
        if (before.number || !Number.isSafeInteger(after.number) || after.number < 1 ||
            !isDeepStrictEqual(after, { ...before, number: after.number })) invalid();
      } else if (operation === 'merge') {
        if (!before.number || !eligible(feedback(check, before.evidence), head) ||
            !isDeepStrictEqual(after, { ...before, merged: head, evidence: { ...before.evidence, open: false } })) invalid();
      } else if (operation !== 'reply' || !before.number ||
          !isDeepStrictEqual(before, { ...after, evidence: before.evidence })) invalid();
    }
    const revision = [target, ...target.delivery.published].find(r => r.revision === body.revision && r.digest === head);
    if (!revision) invalid();
    readRevision({ ...revision, workspace: target.workspace }, check);
  };
}

const block = error => ({ blocked: true, error });
const pending = head => ({ head, open: true, draft: false, rules: true, ci: 'pending', review: 'pending', threads: [] });

// Called inside the fenced planning transaction. Only a confirmed push adds
// to published; the editable revision may be ahead of the simulated branch.
export function decision(target, state, check, author) {
  const d = target.delivery;
  const head = target.digest;
  if (d.ambiguous) return block('Ambiguous effect. Inspect simulated records before retrying.');
  if (state?.number !== d.pr?.number || (state && (state.branch !== d.branch ||
      state.repository !== target.repositoryId || state.author !== author)))
    return block('PR identity changed. Restore the original simulated branch and PR.');
  if (state?.number) d.pr = state;
  if (state?.merged) {
    if (state.merged !== head || d.pr.head !== head || d.confirmedMerge !== head)
      return block('Unconfirmed merge. Inspect the simulated branch.');
    return { revision: target.revision, reply: `Simulated merge confirmed for ${head}.` };
  }
  if (state?.head !== d.head) {
    const known = d.published.find(item => item.digest === state?.head);
    if (!known || d.repair) return block('Unknown or conflicting head. Restore the tested branch.');
    Object.assign(target, known, { build: 'not-run', test: 'not-run', phase: 'Rechecking changed head' });
    delete d.verified;
    d.head = known.digest;
    return { verify: true };
  }
  if (d.verified !== target.revision) {
    if (d.repair && (d.repair.base === target.revision || target.phase === 'editing'))
      return { generate: true, repair: d.repair };
    if (!state && target.phase === 'editing') return { generate: true };
    return { verify: true };
  }
  readRevision(target, check);
  if (!state || d.repair) {
    if (d.repair && head === state.head) return block('Unresolved changes. Supply a distinct fix.');
    if (state && !state.evidence.open) return block('PR closed. Reopen before retrying.');
    return { operation: 'push', after: { ...state, author, repository: target.repositoryId,
      branch: d.branch, head, evidence: pending(head) } };
  }
  if (!state.number) return { operation: 'open', after: { ...state } };
  const event = feedback(check, state.evidence);
  if (event.head !== head) return { wait: true };
  if (!event.open) return block('PR closed. Reopen before retrying.');
  if (event.threads.some(t => ['outside', 'unresolved'].includes(t.kind)))
    return block('Unresolved or out-of-scope changes. Clarify scope before retrying.');
  const questions = event.threads.filter(t => t.kind === 'question');
  if (questions.length) {
    const threads = event.threads.filter(t => t.kind !== 'question');
    const change = questions.map(({ text }) => ({ question: text,
      answer: check(`Build and test passed on ${head}. Changed: ${target.paths.join(', ')}.`) }));
    return { operation: 'reply', change, after: { ...state, evidence: { ...event, threads } } };
  }
  if (event.ci === 'failed' || event.review === 'changes' || event.threads.length) {
    if (d.attempts >= 3) return block('Three repairs exhausted. Review remaining findings manually.');
    d.repair = { attempt: ++d.attempts, base: target.revision, findings: event };
    target.phase = 'Repair charged';
    delete target.fence;
    delete d.verified;
    return { generate: true, repair: d.repair };
  }
  if (!eligible(event, head)) return { wait: true };
  return { operation: 'merge', after: { ...state, merged: head, evidence: { ...event, open: false } } };
}

let heldRepairs = 0;
export function repairCapacity() { return heldRepairs; }

function blankRepair(saved) {
  return {
    attempts: 0, head: null, finding: null, state: 'idle', intent: null, expected: null,
    live: false, liveUsed: false, author: null, fence: 0, stopped: false, ...(saved ?? {})
  };
}

// Sessions owns the shared count. Identity only supplies safe observations.
export function applyRepair(saved, observation, command = {}) {
  const row = blankRepair(saved);
  const none = (reason, extra = {}) => ({ row, effect: 'none', reason, held: false, ...extra });
  if (command.action === 'stop') {
    return { row: { ...row, stopped: true, state: 'stopped', fence: row.fence + 1 }, effect: 'none', reason: 'stopped', held: false };
  }
  if (row.stopped) return none('stopped');
  if (command.action === 'resume') {
    if (row.author && command.author !== row.author) return none('denied');
    return { row: { ...row, stopped: false, state: row.attempts ? 'charged' : 'idle' }, effect: 'none', reason: 'resumed', held: false };
  }
  if (observation?.denial) return none('denied');
  if (observation?.mergedProbe) return none('merged-probe');
  if (observation?.pending) {
    return {
      row: { ...row, state: row.state === 'accepted' || row.state === 'blocked' ? row.state : 'waiting', head: observation.sha ?? row.head },
      effect: 'wait', reason: 'pending', held: false
    };
  }
  if (observation?.closed) return none('closed');
  if (observation?.insufficient) return none('insufficient');
  if (observation?.scope === 'out' && !observation.actionable) return none('out-of-scope');
  if (observation?.unrelated && !observation.attributed) return none('unrelated');
  if (row.state === 'unresolved' && row.intent) {
    if (observation?.contentKind === 'passing' && observation.sha && observation.sha !== row.expected) {
      return {
        row: { ...row, state: 'accepted', head: observation.sha, intent: null, liveUsed: row.live === true },
        effect: 'none', reason: 'reconciled', held: false
      };
    }
    if (observation?.contentKind === 'failing' && observation.sha === row.expected) {
      if (command.action !== 'fix') return none('outstanding');
      return { row, effect: 'commit', reason: 'retry-same', held: true };
    }
    return { row: { ...row, state: 'blocked' }, effect: 'none', reason: 'ambiguous', held: false };
  }
  if (observation?.checkState === 'success' && observation?.reviewState === 'pending' && !observation.actionable) {
    return {
      row: { ...row, state: row.state === 'accepted' || row.state === 'blocked' ? row.state : 'waiting', head: observation.sha ?? row.head },
      effect: 'wait', reason: 'review-wait', held: false
    };
  }
  if (observation?.checkState === 'success' && !observation.actionable && observation.sha && observation.sha === row.head) return none('passed');
  if (observation?.checkState === 'success' && !observation.actionable) return none('withheld');
  if (!observation?.actionable) return none(observation?.observed ?? 'withheld');
  const live = command.live === true || row.live === true;
  if (live && !observation.attributed) return none('withheld');
  if (observation.finding && observation.finding === row.finding) return none('poll');
  if (row.expected && observation.sha === row.expected && row.attempts > 0) return none('poll');
  if (command.action !== 'fix') return none(observation.observed ?? 'observed');
  if (live && row.attempts >= 1) return none('live-spent');
  if (row.attempts >= 3) {
    return { row: { ...row, state: 'blocked' }, effect: 'none', reason: 'exhausted', remaining: 'test', next: 'manual review', held: false };
  }
  return {
    row: {
      ...row, attempts: row.attempts + 1, finding: observation.finding, head: observation.sha, expected: observation.sha,
      state: 'unresolved', intent: 'fix', author: command.author ?? row.author, live
    },
    effect: 'commit', reason: 'repair', held: true
  };
}

function safeResult(result) {
  const reason = String(result?.reason ?? result?.observed ?? result?.stopped ?? result?.denial ?? 'unavailable');
  const safe = {
    ok: result?.ok === true,
    reason: reason === 'Repository denied' ? 'denied' : reason,
    repository: typeof result?.repository === 'string' ? result.repository : null,
    number: Number.isInteger(result?.number) ? result.number : null,
    sha: /^[0-9a-f]{40}$/.test(result?.sha ?? '') ? result.sha : null,
    check: Number.isInteger(result?.check) ? result.check : null,
    conclusion: ['failure', 'success', 'pending'].includes(result?.conclusion) ? result.conclusion : null,
    attempts: Number.isInteger(result?.attempts) ? result.attempts : 0,
    signIn: result?.signIn === true,
    pending: result?.pending === true || reason === 'pending' || reason === 'review-wait',
    calls: Number.isInteger(result?.calls) ? result.calls : 0,
    remaining: result?.remaining === 'test' ? 'test' : null,
    next: result?.next === 'manual review' ? 'manual review' : null,
    held: false
  };
  if (/bearer|token|gho_|github_pat|password/i.test(JSON.stringify(safe))) {
    return { ok: false, reason: 'unavailable', repository: null, number: null, sha: null, check: null,
      conclusion: null, attempts: 0, signIn: false, pending: false, calls: 0, remaining: null, next: null, held: false };
  }
  return safe;
}

async function isolatedRetest(source) {
  const controller = new AbortController();
  return runCheck(`c2-${randomUUID()}`, 'test', {
    'c2/v18-repair.test.js': source,
    'test.js': "import { spawnSync } from 'node:child_process';\nconst child = spawnSync(process.execPath, ['--test', 'c2/v18-repair.test.js'], { stdio: 'ignore' });\nprocess.exit(child.status === 0 ? 0 : 1);\n"
  }, controller.signal, async () => {});
}

export async function runRepair(store, author, repository, options = {}) {
  if (!store || typeof store.repairGate !== 'function' || typeof options.resolve !== 'function' && options.resolve !== undefined) {
    return safeResult({ reason: 'unavailable' });
  }
  const resolve = options.resolve ?? repairVerifiedAuthor;
  try {
    const result = await store.repairGate(async hooks => {
      const github = extra => resolve(hooks.load, author, repository, {
        api: options.api, fetch: options.fetch, mode: extra.mode, number: extra.number,
        tip: extra.tip, baseSha: extra.baseSha, verified: extra.verified, cancelled: extra.cancelled
      });
      if (options.mode === 'open') {
        const seen = await github({ mode: 'inspect' });
        if (seen?.denial || seen?.signIn || seen?.ok !== true) {
          return { ...seen, reason: seen?.signIn ? 'http' : seen?.denial ? 'denied' : seen?.stopped ?? 'unavailable', attempts: 0 };
        }
        const prior = await hooks.readOpen(author, repository);
        if (prior?.state === 'unresolved') {
          if (seen.pullExists && Number.isInteger(seen.number) && /^[0-9a-f]{40}$/.test(seen.sha ?? '')) {
            await hooks.finishOpen(author, repository, seen.number, seen.sha);
          }
          return { ok: false, reason: seen.pullExists ? 'response-lost' : 'outstanding', number: seen.number, sha: seen.sha, calls: seen.calls, attempts: 0, repository };
        }
        if (prior?.state === 'accepted' || seen.branchExists || seen.pullExists) {
          return { ok: false, reason: 'existing', number: prior?.number ?? seen.number, sha: prior?.head ?? seen.sha, calls: seen.calls, attempts: 0, repository };
        }
        const claim = await hooks.claimOpen(author, repository);
        if (!claim?.claimed) return { ok: false, reason: 'outstanding', calls: seen.calls, attempts: 0, repository };
        const created = await github({ mode: 'open', tip: seen.tip });
        const calls = seen.calls + (created?.calls ?? 0);
        if (created?.ok !== true) return { ...created, calls, ok: false, reason: created?.stopped ?? 'unavailable', attempts: 0, repository };
        await hooks.finishOpen(author, repository, created.number, created.sha);
        return { ...created, calls, reason: 'created', attempts: 0, repository };
      }
      const opened = await hooks.readOpen(author, repository);
      if (opened?.number && options.number && opened.number !== options.number) return { ok: false, reason: 'denied', calls: 0, attempts: 0, repository };
      const number = options.number ?? opened?.number ?? null;
      if (!Number.isInteger(number)) return { ok: false, reason: 'unavailable', calls: 0, attempts: 0, repository };
      const saved = await hooks.readRepair(repository, number);
      if (options.mode === 'stop' || options.mode === 'resume') {
        if (options.mode === 'resume' && saved?.author && saved.author !== String(author)) {
          return { ok: false, reason: 'denied', calls: 0, attempts: saved.attempts ?? 0, number, repository };
        }
        const decision = applyRepair(saved, {}, { action: options.mode, author: String(author) });
        await hooks.saveRepair({ ...decision.row, repository, number });
        return { ok: options.mode === 'resume', reason: decision.reason, attempts: decision.row.attempts, calls: 0, number, repository };
      }
      if (saved?.author && saved.author !== String(author)) {
        return { ok: false, reason: 'denied', calls: 0, attempts: saved.attempts ?? 0, number, repository };
      }
      const observation = await github({ mode: 'status', number });
      if (observation?.denial || observation?.signIn || observation?.stopped && observation.ok !== true) {
        return { ...observation, reason: observation?.signIn ? 'http' : observation?.denial ? 'denied' : observation?.stopped ?? 'unavailable', attempts: saved?.attempts ?? 0, number, repository };
      }
      const decision = applyRepair(saved, observation, { action: options.mode, author: String(author), live: options.live === true });
      if (decision.effect !== 'commit') {
        if (decision.reason === 'pending' || decision.reason === 'review-wait' || decision.reason === 'exhausted' || decision.reason === 'reconciled') {
          await hooks.saveRepair({ ...decision.row, repository, number });
        }
        const observed = decision.reason === 'observed' && observation.attributed ? 'failed' : decision.reason;
        return {
          ok: observed === 'failed' || observed === 'passed' || observed === 'reconciled',
          reason: observed, attempts: decision.row.attempts, calls: observation.calls ?? 0, number,
          sha: observation.sha, check: observation.check, conclusion: observation.conclusion, repository,
          pending: decision.reason === 'pending' || decision.reason === 'review-wait',
          signIn: false, remaining: decision.remaining, next: decision.next
        };
      }
      const retest = options.retest ?? isolatedRetest;
      let tested;
      try { tested = await retest(repairPassing); }
      catch { return { ok: false, reason: 'isolation', calls: observation.calls ?? 0, attempts: saved?.attempts ?? 0, number, sha: observation.sha, repository }; }
      if (tested !== 'passed') return { ok: false, reason: 'retest', calls: observation.calls ?? 0, attempts: saved?.attempts ?? 0, number, sha: observation.sha, repository };
      const again = await github({ mode: 'status', number });
      if (again?.sha !== observation.sha) {
        return { ok: false, reason: 'drift', calls: (observation.calls ?? 0) + (again?.calls ?? 0), attempts: saved?.attempts ?? 0, number, sha: again?.sha, repository };
      }
      if (options.beforeCommit) await options.beforeCommit(hooks);
      const current = await hooks.readRepair(repository, number);
      if (current?.stopped || (current?.fence ?? 0) !== (saved?.fence ?? 0)) {
        return { ok: false, reason: 'stale', calls: (observation.calls ?? 0) + (again.calls ?? 0), attempts: saved?.attempts ?? 0, number, repository };
      }
      heldRepairs += 1;
      try {
        await hooks.saveRepair({ ...decision.row, repository, number });
        const written = await github({
          mode: 'fix', number, baseSha: observation.sha, verified: true,
          cancelled: async () => {
            const latest = await hooks.readRepair(repository, number);
            return latest?.stopped === true || (latest?.fence ?? 0) !== (decision.row.fence ?? 0);
          }
        });
        const calls = (observation.calls ?? 0) + (again.calls ?? 0) + (written?.calls ?? 0);
        if (written?.ok === true && written.observed === 'fixed') {
          const done = { ...decision.row, state: 'accepted', head: written.sha, intent: null, liveUsed: options.live === true || decision.row.live === true };
          await hooks.saveRepair({ ...done, repository, number });
          return { ok: true, reason: 'fixed', attempts: done.attempts, calls, number, sha: written.sha, check: observation.check, conclusion: observation.conclusion, repository };
        }
        return { ok: false, reason: written?.stopped ?? 'unavailable', calls, attempts: decision.row.attempts, number, sha: written?.sha ?? observation.sha, repository, signIn: written?.signIn === true };
      } finally { heldRepairs -= 1; }
    });
    return safeResult(result ?? { reason: 'unavailable' });
  } catch {
    return safeResult({ reason: 'unavailable' });
  }
}
