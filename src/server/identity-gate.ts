import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const cookieName = '__Host-c4';
const correlationName = '__Host-c4-flow';
const lifetime = 8 * 60 * 60 * 1_000;
const cap = 16;
const challengeLifetime = 5 * 60 * 1_000;
const exchangeLimit = 2_000;
const opaque = () => randomBytes(32).toString('base64url');
export const fixtureField = /^[A-Za-z0-9_-]{43}$/;
export const fixtureCallback = 'https://192.168.1.55:4434/auth/fixture/callback';
const validSecret = (value: unknown): value is string =>
  typeof value === 'string' && /^[!-~]{32,512}$/.test(value);
const digest = (input: string) => createHash('sha256').update(input).digest();
export const browserCookie = (value: string) => `${cookieName}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict`;
export const correlationCookie = (value: string) => `${correlationName}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax`;

export function parseBrowserSecrets(text: string) {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2 ||
      !('alice' in value) || !validSecret(value.alice) ||
      !('bob' in value) || !validSecret(value.bob) || value.alice === value.bob) {
    throw new Error('Invalid browser provisioning');
  }
  return { alice: value.alice, bob: value.bob };
}

function cookies(headers: string[]) {
  if (headers.length > 1) return undefined;
  const result: { session?: string; correlation?: string } = {};
  for (const field of (headers[0] ?? '').split(';')) {
    const separator = field.indexOf('=');
    const name = (separator === -1 ? field : field.slice(0, separator)).trim();
    const key = name === cookieName ? 'session' : name === correlationName ? 'correlation' : undefined;
    if (!key) continue;
    const value = field.slice(separator + 1);
    if (separator === -1 || result[key] !== undefined || !fixtureField.test(value)) return undefined;
    result[key] = value;
  }
  return result;
}

export const unambiguousBrowserCookies = (headers: string[]) => cookies(headers) !== undefined;

type Actor = 'alice' | 'bob';
function browserSessions(now: () => number) {
  const sessions = new Map<string, { actor: Actor; expires: number }>();
  return {
    issue(actor: Actor, replace?: string) {
      const time = now();
      for (const [token, session] of sessions) if (session.expires <= time) sessions.delete(token);
      if (replace) sessions.delete(replace);
      if (sessions.size >= cap) return { status: 'full' } as const;
      let token: string;
      do { token = opaque(); } while (sessions.has(token) || token === replace);
      sessions.set(token, { actor, expires: time + lifetime });
      return { status: 'ok', token } as const;
    },
    actor(headers: string[]) {
      const token = cookies(headers)?.session;
      if (!token) return undefined;
      const session = sessions.get(token);
      if (!session) return undefined;
      if (session.expires > now()) return session.actor;
      sessions.delete(token);
      return undefined;
    },
    signOut(headers: string[]) {
      const token = cookies(headers)?.session;
      if (token) sessions.delete(token);
    },
  };
}

export function provisionBrowserIdentity(secrets: ReturnType<typeof parseBrowserSecrets>, now = Date.now) {
  const alice = digest(secrets.alice);
  const bob = digest(secrets.bob);
  const { issue, ...sessions } = browserSessions(now);
  return {
    ...sessions,
    mode: 'arena' as const,
    signIn(provided: string) {
      const candidate = digest(provided);
      const matchesAlice = timingSafeEqual(candidate, alice);
      const matchesBob = timingSafeEqual(candidate, bob);
      if (!matchesAlice && !matchesBob) return { status: 'forbidden' } as const;
      return issue(matchesAlice ? 'alice' : 'bob');
    },
  };
}

type Authorization = Readonly<{ state: string; callback: typeof fixtureCallback; expires: number }>;
export interface ProviderFixture {
  authorize(authorization: Authorization, signal: AbortSignal): string | undefined;
  exchange(code: string, authorization: Authorization, signal: AbortSignal): Promise<string | undefined>;
}
type Challenge = {
  authorization: Authorization; controller: AbortController; exchanging: boolean;
};

export function provisionFixtureIdentity(provider: ProviderFixture, now = Date.now) {
  const sessions = browserSessions(now);
  const challenges = new Map<string, Challenge>();
  function cancel(key: string, challenge: Challenge) {
    if (challenges.get(key) === challenge) challenges.delete(key);
    challenge.controller.abort();
  }
  function purge() {
    const time = now();
    for (const [key, challenge] of challenges) if (challenge.authorization.expires <= time) cancel(key, challenge);
  }
  return {
    mode: 'fixture' as const,
    actor: sessions.actor,
    begin(headers: string[]) {
      const supplied = cookies(headers);
      if (!supplied) return undefined;
      purge();
      let correlation = supplied.correlation ?? opaque();
      // Only reuse a correlation that is currently known to this process.
      const previous = supplied.correlation ? challenges.get(supplied.correlation) : undefined;
      if (previous) cancel(correlation, previous);
      else while (challenges.has(correlation) || correlation === supplied.correlation) correlation = opaque();
      if (challenges.size >= cap) return undefined;
      const authorization = Object.freeze({ state: opaque(), callback: fixtureCallback, expires: now() + challengeLifetime });
      const controller = new AbortController();
      try {
        const code = provider.authorize(authorization, controller.signal);
        if (code && fixtureField.test(code)) {
          challenges.set(correlation, { authorization, controller, exchanging: false });
          return { correlation, state: authorization.state, code };
        }
      } catch {
        // Provider errors never cross the browser boundary.
      }
      controller.abort();
    },
    async finish(headers: string[], state: string, code: string, request: AbortSignal,
      isMember: (actor: Actor, allowed: () => boolean) => Promise<boolean>) {
      const supplied = cookies(headers);
      const key = supplied?.correlation;
      if (!key || !fixtureField.test(state) || !fixtureField.test(code)) return undefined;
      purge();
      const challenge = challenges.get(key);
      if (!challenge || challenge.exchanging || challenge.authorization.state !== state) return undefined;
      challenge.exchanging = true;
      const deadline = performance.now() + exchangeLimit;
      const signal = AbortSignal.any([challenge.controller.signal, request, AbortSignal.timeout(exchangeLimit)]);
      const allowed = () => !signal.aborted && performance.now() < deadline &&
        now() < challenge.authorization.expires && challenges.get(key) === challenge;
      if (!allowed()) {
        cancel(key, challenge);
        return undefined;
      }
      const aborted = Promise.withResolvers<undefined>();
      const onAbort = () => aborted.resolve(undefined);
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        const subject = await Promise.race([provider.exchange(code, challenge.authorization, signal), aborted.promise]);
        const actor = subject === 'fixture-alice' ? 'alice' : subject === 'fixture-bob' ? 'bob' : undefined;
        if (!actor || !allowed() ||
            !await Promise.race([isMember(actor, allowed), aborted.promise]) || !allowed()) return undefined;
        const issued = sessions.issue(actor, supplied.session);
        return issued.status === 'ok' ? issued.token : undefined;
      } catch {
        return undefined;
      } finally {
        signal.removeEventListener('abort', onAbort);
        cancel(key, challenge);
      }
    },
    signOut(headers: string[]) {
      sessions.signOut(headers);
      const key = cookies(headers)?.correlation;
      const challenge = key && challenges.get(key);
      if (key && challenge) cancel(key, challenge);
    },
  };
}
