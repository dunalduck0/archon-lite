export const verificationUrl = 'https://github.com/login/device';
const codeUrl = 'https://github.com/login/device/code';
const tokenUrl = 'https://github.com/login/oauth/access_token';
const userUrl = 'https://api.github.com/user';

type Device = { deviceCode: string; userCode: string; interval: number; lifetime: number };
type Exchange = { status: 'granted'; token: string; expiresAt?: number } |
  { status: 'pending' | 'slow' | 'denied' | 'expired' | 'unavailable'; delay?: number };
type Account = { status: 'verified'; id: number; login?: string } | { status: 'rejected' | 'unavailable' };
type OAuthScope = '' | 'public_repo';
export type OAuthProvider = {
  begin(signal: AbortSignal): Promise<Device | undefined>;
  exchange(code: string, signal: AbortSignal): Promise<Exchange>;
  account(token: string, signal: AbortSignal): Promise<Account>;
};

async function payload(response: Response) {
  if (!response.body) return undefined;
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0, text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 64 * 1024) return undefined;
      text += decoder.decode(value, { stream: true });
    }
    const obj: unknown = JSON.parse(text + decoder.decode());
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) return Object.entries(obj);
  } catch {
    return undefined;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

const seconds = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value * 1000 : undefined;
const validToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_]{1,2048}$/.test(value);

export function requireOAuthClientId(value: unknown): string {
  if (typeof value !== 'string' || value.length > 128 || !/^[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)?$/.test(value))
    throw new Error('Missing or invalid C4_OAUTH_CLIENT_ID');
  return value;
}

async function send(request: typeof fetch, url: string, signal: AbortSignal, form?: URLSearchParams, token?: string) {
  try {
    return await request(url, {
      method: form ? 'POST' : 'GET', body: form, redirect: 'error', cache: 'no-store',
      headers: {
        Accept: token ? 'application/vnd.github+json' : 'application/json',
        ...(token ? { Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' } : {}),
      },
      signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
    });
  } catch {
    return undefined;
  }
}

export function githubAccount(request: typeof fetch = fetch, scope: OAuthScope = ''): OAuthProvider['account'] {
  return async (token, signal) => {
    if (!validToken(token)) return { status: 'rejected' };
    const response = await send(request, userUrl, signal, undefined, token);
    if (!response?.ok) {
      await response?.body?.cancel().catch(() => undefined);
      return { status: response?.status === 401 ? 'rejected' : 'unavailable' };
    }
    const scopes = response.headers.get('x-oauth-scopes');
    if (scope && scopes === null) {
      await response.body?.cancel().catch(() => undefined);
      return { status: 'unavailable' };
    }
    if ((scopes?.trim() ?? '') !== scope) {
      await response.body?.cancel().catch(() => undefined);
      return { status: 'rejected' };
    }
    const data = new Map<string, unknown>(await payload(response));
    const id = data.get('id'), login = data.get('login');
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return { status: 'unavailable' };
    return typeof login === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(login)
      ? { status: 'verified', id, login } : { status: 'verified', id };
  };
}

export function githubOAuth(value: string | undefined, request: typeof fetch = fetch, scope: OAuthScope = ''): OAuthProvider {
  const clientId = requireOAuthClientId(value);
  return {
    async begin(signal) {
      const form = new URLSearchParams({ client_id: clientId });
      if (scope) form.set('scope', scope);
      const response = await send(request, codeUrl, signal, form);
      if (!response?.ok) {
        await response?.body?.cancel().catch(() => undefined);
        return undefined;
      }
      const data = new Map<string, unknown>(await payload(response));
      const deviceCode = data.get('device_code'), userCode = data.get('user_code');
      const interval = seconds(data.get('interval')), lifetime = seconds(data.get('expires_in'));
      if (typeof deviceCode === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(deviceCode) &&
          typeof userCode === 'string' && /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(userCode) &&
          data.get('verification_uri') === verificationUrl && interval && lifetime && interval < lifetime) {
        return { deviceCode, userCode, interval, lifetime: Math.min(lifetime, 900_000) };
      }
    },
    async exchange(deviceCode, signal) {
      const requestedAt = Date.now();
      const response = await send(request, tokenUrl, signal, new URLSearchParams({
        client_id: clientId, device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }));
      if (!response) return { status: 'unavailable' };
      const retry = response.headers.get('retry-after');
      const date = retry && !/^\d+$/.test(retry) ? Date.parse(retry) : NaN;
      const delay = retry ? (Number.isFinite(date) ? Math.max(0, date - Date.now()) : seconds(Number(retry))) : undefined;
      const data = new Map<string, unknown>(await payload(response));
      if (!response.ok && response.status !== 400) return { status: 'unavailable', delay };
      switch (data.get('error')) {
        case 'authorization_pending': return { status: 'pending', delay };
        case 'slow_down': return { status: 'slow', delay };
        case 'access_denied': return { status: 'denied' };
        case 'expired_token': return { status: 'expired' };
        case undefined: break;
        default: return { status: 'unavailable', delay };
      }
      const token = data.get('access_token');
      const expiry = seconds(data.get('expires_in'));
      const expiresAt = expiry === undefined ? undefined : requestedAt + expiry;
      if (response.ok && data.get('token_type') === 'bearer' && data.get('scope') === scope && validToken(token) &&
          !data.has('refresh_token') && (!data.has('expires_in') || Number.isSafeInteger(expiresAt))) {
        return { status: 'granted', token, expiresAt };
      }
      return { status: 'denied' };
    },
    account: githubAccount(request, scope),
  };
}
