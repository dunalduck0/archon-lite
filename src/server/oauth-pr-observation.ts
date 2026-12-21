import { addAbortListener } from 'node:events';
import type { RepositoryBinding } from './oauth-repository-metadata.ts';

type Observation = { status: 'Open' | 'Closed' | 'Merged'; url: string } | { status: 'Unavailable' };
const unavailable: Observation = { status: 'Unavailable' };
const coordinates = /^[A-Za-z0-9-]+\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/;
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
export const positiveNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
export const validPRBinding = (binding: RepositoryBinding) =>
  positiveNumber(binding.repositoryId) && coordinates.test(binding.repository);

export async function observePullRequest(binding: RepositoryBinding, number: number, token: string,
  requestSignal: AbortSignal, request: typeof fetch): Promise<Observation> {
  const { repository, repositoryId } = binding;
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(8_000)]);
  if (signal.aborted || !positiveNumber(number) || !validPRBinding(binding)) return unavailable;
  const aborted = Promise.withResolvers<Observation>();
  const abort = addAbortListener(signal, () => aborted.resolve(unavailable));
  async function check(): Promise<Observation> {
    try {
      const response = await request(`https://api.github.com/repos/${repository}/pulls/${number}`, {
        method: 'GET', redirect: 'error', cache: 'no-store', signal,
        headers: {
          Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28',
        },
      });
      if (signal.aborted || response.redirected || response.status !== 200 || !response.body) {
        void response.body?.cancel().catch(() => undefined);
        return unavailable;
      }
      const reader = response.body.getReader();
      const cancel = () => { void reader.cancel().catch(() => undefined); };
      const reading = addAbortListener(signal, cancel);
      try {
        const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
        let bytes = 0, text = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (signal.aborted) return unavailable;
          if (done) break;
          if ((bytes += value.byteLength) > 64 * 1024) return unavailable;
          text += decoder.decode(value, { stream: true });
        }
        const data: unknown = JSON.parse(text + decoder.decode());
        if (!object(data) || data.number !== number || !object(data.base) || !object(data.base.repo) ||
            data.base.repo.id !== repositoryId || data.base.repo.full_name !== repository ||
            typeof data.merged !== 'boolean') return unavailable;
        const status = data.state === 'closed' ? (data.merged ? 'Merged' : 'Closed')
          : data.state === 'open' && !data.merged ? 'Open' : undefined;
        return status ? { status, url: `https://github.com/${repository}/pull/${number}` } : unavailable;
      } finally {
        reading[Symbol.dispose]();
        cancel();
        reader.releaseLock();
      }
    } catch {
      return unavailable;
    }
  }
  try {
    return await Promise.race([check(), aborted.promise]);
  } finally {
    abort[Symbol.dispose]();
  }
}
