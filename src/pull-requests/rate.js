const value = (headers, key) => headers?.get?.(key);
const seconds = raw => typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : undefined;
const endpoint = path => path.split('?')[0].replace(/\/git\/ref\/heads\/.+$/, '/git/ref/heads/:ref').replace(/\/[a-f0-9]{40}(?=\/|$)/g, '/:sha').replace(/\/\d+(?=\/|$)/g, '/:number');

export class GitHubRateLimit {
  constructor(now = () => Date.now()) { this.now = now; this.until = new Map(); this.calls = new Map(); }
  blocked(key) {
    const until = this.until.get(key);
    if (until && until > this.now()) return until;
    if (until) this.until.delete(key);
  }
  record(key, path, caller) {
    const name = `${key}:${endpoint(path)}:${caller || 'other'}`;
    const entry = this.calls.get(name) || { actor: key, endpoint: endpoint(path), caller: caller || 'other', count: 0 };
    entry.count++; this.calls.set(name, entry);
  }
  stats() { return [...this.calls.values()]; }
  observe(key, response, body) {
    const remaining = seconds(value(response.headers, 'x-ratelimit-remaining'));
    const reset = seconds(value(response.headers, 'x-ratelimit-reset'));
    const retry = seconds(value(response.headers, 'retry-after'));
    const retryDate = value(response.headers, 'retry-after');
    const date = typeof retryDate === 'string' && !/^\d+$/.test(retryDate) ? Date.parse(retryDate) : undefined;
    const limited = response.status === 429 || response.status === 403 && (remaining === 0 || /rate limit|abuse detection/i.test(body?.message || ''));
    if (remaining !== 0 && !limited) return false;
    const current = this.now();
    const until = retry !== undefined ? current + retry * 1000 : Number.isFinite(date) ? date : reset !== undefined ? reset * 1000 : current + 60000;
    this.until.set(key, Math.max(this.until.get(key) || 0, until, current + 1000));
    return true;
  }
}
