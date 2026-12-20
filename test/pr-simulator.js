import { createHash } from 'node:crypto';
import { redact } from '../src/store/common.js';

const keys = ['repository', 'base', 'head', 'headSha', 'title', 'body'];
const values = input => Object.fromEntries(keys.filter(key => Object.hasOwn(input, key)).map(key => [key, ['title', 'body'].includes(key) ? redact(input[key]) : input[key]]));
const digest = input => createHash('sha256').update(JSON.stringify(keys.map(key => Object.hasOwn(input, key) ? [key, input[key]] : [key]))).digest('hex');

export function createPRSimulator() {
  const state = { calls: [], entries: new Map(), number: 0, loss: false, lookup: 'normal', ci: 'unknown' };
  const evidence = (operation, input) => state.calls.push({ operation, intentId: input.intentId, requestId: input.requestId, repository: input.repository, headSha: input.headSha, ...(input.actor ? { actor: input.actor } : {}), ...(Object.hasOwn(input, 'number') ? { number: input.number } : {}), ...(Object.hasOwn(input, 'title') ? { title: redact(input.title) } : {}), ...(Object.hasOwn(input, 'body') ? { body: redact(input.body) } : {}) });
  return {
    state,
    async open(input) {
      evidence('open', input);
      const fields = values(input);
      const prior = state.entries.get(input.intentId);
      if (prior) return prior;
      const existing = [...state.entries.values()].find(entry => digest(entry) === digest(fields));
      if (existing) return existing;
      const number = ++state.number;
      const result = { ...fields, number, url: `https://github.com/${input.repository}/pull/${number}` };
      state.entries.set(input.intentId, result);
      if (state.loss) { state.loss = false; throw new Error('simulated lost response'); }
      return result;
    },
    async find(input) {
      evidence('find', input);
      if (state.lookup === 'unavailable') throw new Error('simulated unavailable lookup');
      const entry = state.entries.get(input.intentId);
      if (state.lookup === 'absence' || !entry) return { matches: [] };
      if (state.lookup === 'multiple') return { matches: [entry, { ...entry, number: entry.number + 1 }] };
      if (state.lookup === 'disagree') return { matches: [{ ...entry, headSha: 'b'.repeat(40) }] };
      if (digest(entry) !== digest(input) && digest(entry) !== input.fieldsHash) return { matches: [] };
      return { matches: [entry] };
    },
    async observe(input) {
      evidence('observe', input);
      if (state.observeUnavailable) throw new Error('simulated unavailable observation');
      if (state.observation) return structuredClone(state.observation);
      const entry = state.entries.get(input.intentId);
      if (!entry || entry.number !== input.number || entry.url !== input.url || entry.repository !== input.repository) return { state: 'unknown' };
      return { headSha: state.headSha || entry.headSha, ci: state.ci };
    },
    async status(input) {
      evidence('status', input);
      if (state.statusUnavailable) throw new Error('simulated unavailable status');
      if (state.lifecycle) return structuredClone(state.lifecycle);
      const entry = state.entries.get(input.intentId);
      if (!entry || entry.number !== input.number || entry.url !== input.url || entry.repository !== input.repository) return { state: 'unknown' };
      const headSha = state.headSha || entry.headSha;
      if (headSha !== input.headSha) return { state: 'head_changed', headSha };
      return { state: 'open', headSha, ci: state.ci, checks: [], reviews: [], reviewRequests: [], gateBlockers: [] };
    }
  };
}
