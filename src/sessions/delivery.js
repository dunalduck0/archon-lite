import { eligible, feedback } from './content.js';
import { readRevision } from './workspace.js';
import { isDeepStrictEqual } from 'node:util';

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
