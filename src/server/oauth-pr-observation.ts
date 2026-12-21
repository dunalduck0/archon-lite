import { addAbortListener } from 'node:events';
import type { RepositoryBinding } from './oauth-repository-metadata.ts';

type Checks = { sha: string; pending: number; completedSuccess: number; completedOther: number };
type Observation = { status: 'Open' | 'Closed' | 'Merged'; url: string; checks?: Checks } | { status: 'Unavailable' };
const unavailable: Observation = { status: 'Unavailable' };
const coordinates = /^[A-Za-z0-9-]+\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/;
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
export const positiveNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
export const validPRBinding = (binding: RepositoryBinding) =>
  positiveNumber(binding.repositoryId) && coordinates.test(binding.repository);

const headSha = /^[a-f0-9]{40}$/;
const pendingStatuses = new Set(['queued', 'in_progress', 'requested', 'waiting', 'pending']);
const conclusions = new Set(['success', 'failure', 'neutral', 'cancelled', 'skipped', 'timed_out',
  'action_required', 'startup_failure', 'stale']);

function projectChecks(data: unknown, sha: string): Checks | undefined {
  if (!object(data) || typeof data.total_count !== 'number' || !Number.isSafeInteger(data.total_count) ||
      data.total_count < 0 || !Array.isArray(data.check_runs) ||
      data.check_runs.length !== Math.min(data.total_count, 20)) return;
  const ids = new Set<number>();
  const counts = { sha, pending: 0, completedSuccess: 0, completedOther: 0 };
  for (const row of data.check_runs) {
    if (!object(row) || !positiveNumber(row.id) || ids.has(row.id) || row.head_sha !== sha) return;
    ids.add(row.id);
    if (row.status === 'completed' && typeof row.conclusion === 'string' && conclusions.has(row.conclusion)) {
      if (row.conclusion === 'success') counts.completedSuccess++;
      else counts.completedOther++;
    } else if (typeof row.status === 'string' && pendingStatuses.has(row.status) && row.conclusion === null) {
      counts.pending++;
    } else return;
  }
  return counts;
}

export async function observePullRequest(binding: RepositoryBinding, number: number, token: string,
  requestSignal: AbortSignal, request: typeof fetch,
  recheck: () => Promise<(() => boolean) | undefined>): Promise<Observation | undefined> {
  const { repository, repositoryId } = binding;
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(8_000)]);
  if (signal.aborted || !positiveNumber(number) || !validPRBinding(binding)) return unavailable;
  const aborted = Promise.withResolvers<undefined>();
  const abort = addAbortListener(signal, () => aborted.resolve(undefined));
  async function get(path: string): Promise<unknown> {
    try {
      const response = await request(`https://api.github.com/repos/${repository}/${path}`, {
        method: 'GET', redirect: 'error', cache: 'no-store', signal,
        headers: {
          Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28',
        },
      });
      if (signal.aborted || response.redirected || response.status !== 200 || !response.body) {
        void response.body?.cancel().catch(() => undefined);
        return;
      }
      const reader = response.body.getReader();
      const cancel = () => { void reader.cancel().catch(() => undefined); };
      const reading = addAbortListener(signal, cancel);
      try {
        const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
        let bytes = 0, text = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (signal.aborted) return;
          if (done) break;
          if ((bytes += value.byteLength) > 64 * 1024) return;
          text += decoder.decode(value, { stream: true });
        }
        return JSON.parse(text + decoder.decode());
      } finally {
        reading[Symbol.dispose]();
        cancel();
        reader.releaseLock();
      }
    } catch {
      return;
    }
  }
  try {
    const data = await Promise.race([get(`pulls/${number}`), aborted.promise]);
    if (signal.aborted || !object(data) || data.number !== number || !object(data.base) || !object(data.base.repo) ||
        data.base.repo.id !== repositoryId || data.base.repo.full_name !== repository ||
        typeof data.merged !== 'boolean') return unavailable;
    const status = data.state === 'closed' ? (data.merged ? 'Merged' : 'Closed')
      : data.state === 'open' && !data.merged ? 'Open' : undefined;
    if (!status) return unavailable;
    const pr = { status, url: `https://github.com/${repository}/pull/${number}` } as const;
    const sha = object(data.head) ? data.head.sha : undefined;
    if (typeof sha !== 'string' || !headSha.test(sha)) return pr;
    const current = await recheck();
    if (!current?.() || requestSignal.aborted) return;
    if (signal.aborted) return pr;
    const evidence = await Promise.race([get(`commits/${sha}/check-runs?filter=all&per_page=20`), aborted.promise]);
    if (requestSignal.aborted) return;
    const checks = !signal.aborted && projectChecks(evidence, sha);
    return checks ? { ...pr, checks } : pr;
  } finally {
    abort[Symbol.dispose]();
  }
}
