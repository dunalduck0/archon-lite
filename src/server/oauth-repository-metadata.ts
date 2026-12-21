import { addAbortListener } from 'node:events';

export type RepositoryBinding = { repositoryId: number; repository: string };
const unavailable = 'Unavailable';
const maxBytes = 64 * 1024;
const deadlineMs = 8_000;
const positiveId = (id: unknown) => typeof id === 'number' && Number.isSafeInteger(id) && id > 0;
const fullName = /^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/;
const record = (data: unknown): data is Record<string, unknown> =>
  data !== null && typeof data === 'object' && !Array.isArray(data);

export async function checkRepositoryMetadata(binding: RepositoryBinding, token: string,
  requestSignal: AbortSignal, request: typeof fetch) {
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(deadlineMs)]);
  if (signal.aborted) return unavailable;
  const aborted = Promise.withResolvers<typeof unavailable>();
  const abort = addAbortListener(signal, () => aborted.resolve(unavailable));
  async function check() {
    try {
      const response = await request(`https://api.github.com/repos/${binding.repository}`, {
        method: 'GET', redirect: 'error', cache: 'no-store', signal,
        headers: {
          Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28',
        },
      });
      if (signal.aborted || response.redirected || response.status !== 200 || !response.body) {
        void response.body?.cancel().catch(() => undefined);
        return !signal.aborted && !response.redirected && response.status === 404 ? 'Not verified' : unavailable;
      }
      const reader = response.body.getReader();
      const cancel = () => { void reader.cancel().catch(() => undefined); };
      const reading = addAbortListener(signal, cancel);
      try {
        const decoder = new TextDecoder('utf-8', { fatal: true });
        let bytes = 0, text = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (signal.aborted) return unavailable;
          if (done) break;
          if ((bytes += value.byteLength) > maxBytes) return unavailable;
          text += decoder.decode(value, { stream: true });
        }
        const data: unknown = JSON.parse(text + decoder.decode());
        if (!record(data) || !positiveId(data.id) || typeof data.full_name !== 'string' ||
          !fullName.test(data.full_name)) return unavailable;
        if (data.id !== binding.repositoryId || data.full_name !== binding.repository) return 'Not verified';
        return record(data.permissions) && data.permissions.pull === true
          ? 'Matching metadata visible; GitHub reports pull permission' : 'Matching metadata visible';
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
