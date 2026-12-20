import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const cookieName = '__Host-c4';
const lifetime = 8 * 60 * 60 * 1_000;
const cap = 16;
const validSecret = (value: unknown): value is string =>
  typeof value === 'string' && /^[!-~]{32,512}$/.test(value);
const digest = (input: string) => createHash('sha256').update(input).digest();
export const browserCookie = (value: string) => `${cookieName}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict`;

export function parseBrowserSecrets(text: string) {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2 ||
      !('alice' in value) || !validSecret(value.alice) ||
      !('bob' in value) || !validSecret(value.bob) || value.alice === value.bob) {
    throw new Error('Invalid browser provisioning');
  }
  return { alice: value.alice, bob: value.bob };
}

function presented(headers: string[]) {
  if (headers.length !== 1) return undefined;
  const prefix = `${cookieName}=`;
  const tokens = headers[0].split(';').map(value => value.trim()).filter(value => value.startsWith(prefix));
  const token = tokens.length === 1 ? tokens[0].slice(prefix.length) : undefined;
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : undefined;
}

export function provisionBrowserIdentity(secrets: ReturnType<typeof parseBrowserSecrets>, now = Date.now) {
  const alice = digest(secrets.alice);
  const bob = digest(secrets.bob);
  type Actor = 'alice' | 'bob';
  const sessions = new Map<string, { actor: Actor; expires: number }>();
  return {
    signIn(provided: string) {
      const candidate = digest(provided);
      const matchesAlice = timingSafeEqual(candidate, alice);
      const matchesBob = timingSafeEqual(candidate, bob);
      if (!matchesAlice && !matchesBob) return { status: 'forbidden' } as const;
      const time = now();
      for (const [token, session] of sessions) if (session.expires <= time) sessions.delete(token);
      if (sessions.size >= cap) return { status: 'full' } as const;
      let token: string;
      do { token = randomBytes(32).toString('base64url'); } while (sessions.has(token));
      sessions.set(token, { actor: matchesAlice ? 'alice' : 'bob', expires: time + lifetime });
      return { status: 'ok', token } as const;
    },
    actor(headers: string[]) {
      const token = presented(headers);
      if (!token) return undefined;
      const session = sessions.get(token);
      if (!session) return undefined;
      if (session.expires > now()) return session.actor;
      sessions.delete(token);
      return undefined;
    },
    signOut(headers: string[]) {
      const token = presented(headers);
      if (token) sessions.delete(token);
    },
  };
}
