import { createHash } from 'node:crypto';

const api = 'https://api.github.com';
const fallback = 60_000;

function milliseconds(value: string | null) {
  if (!value || !/^\d+$/.test(value)) return;
  const ms = Number(value) * 1000;
  if (Number.isSafeInteger(ms)) return ms;
}

function cooldown(response: Response, now: number) {
  const exhausted = response.headers.get('x-ratelimit-remaining') === '0';
  const retry = response.headers.get('retry-after');
  if (!exhausted && response.status !== 429 && !(retry && [403, 503].includes(response.status))) return;
  const seconds = milliseconds(retry);
  const retryAt = seconds === undefined ? Date.parse(retry ?? '') : now + seconds;
  const reset = exhausted ? milliseconds(response.headers.get('x-ratelimit-reset')) : undefined;
  const until = Math.max(Number.isSafeInteger(retryAt) ? retryAt : 0, reset ?? 0);
  return until > now ? until : now + fallback;
}

export function githubQuotaFetch(request: typeof fetch = fetch, now = Date.now): typeof fetch {
  const grants = new Map<string, { inFlight: number; until: number }>();
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== api) return request(input, init);
    const authorization = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
      .get('authorization');
    if (!authorization) return request(input, init);
    const key = createHash('sha256').update(authorization).digest('hex');
    const time = now();
    for (const [id, entry] of grants) {
      if (!entry.inFlight && entry.until <= time) grants.delete(id);
    }
    let entry = grants.get(key);
    if (entry ? entry.until > time || entry.inFlight >= 4 : grants.size >= 128)
      throw new Error('GitHub API request deferred');
    if (!entry) {
      entry = { inFlight: 0, until: 0 };
      grants.set(key, entry);
    }
    entry.inFlight++;
    try {
      const response = await request(input, init);
      entry.until = Math.max(entry.until, cooldown(response, now()) ?? 0);
      return response;
    } finally {
      if (--entry.inFlight === 0 && entry.until <= now()) grants.delete(key);
    }
  };
}
