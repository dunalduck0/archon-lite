import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { openOAuthGrantStore } from '../conversation/oauth-grant-store.ts';
import { oauthAccountActor } from '../conversation/workspace-store.ts';
import { verificationUrl, type OAuthProvider } from './oauth-provider.ts';

type Grants = Omit<Awaited<ReturnType<typeof openOAuthGrantStore>>, 'close'>;
type Result = { status: 'pending'; code: string; url: typeof verificationUrl } |
  { status: 'signed_in'; session: string; recovery: string; expiresAt: number } |
  { status: 'idle' | 'denied' | 'expired' | 'unavailable' | 'limited' };
type Attempt = { controller: AbortController; expiresAt: number; result: Result };
type Session = { browser: string; accountId: number; generation: string; recovery: string; expiresAt: number; checkedAt: number };
const appLifetime = 8 * 60 * 60 * 1000;
const proofLifetime = 5 * 60 * 1000;
const opaque = () => randomBytes(32).toString('base64url');
const pause = (ms: number, signal: AbortSignal) => sleep(ms, undefined, { signal });
const valid = /^[A-Za-z0-9_-]{43}$/;
const bindingName = '__Host-c4-oauth-browser';
const sessionName = '__Host-c4-oauth-session';
const recoveryName = '__Host-c4-oauth-recovery';

export function oauthCookies(headers: string[]) {
  const found = new Map<string, string>();
  for (const header of headers) for (const pair of header.split(';')) {
    const [name, value, extra] = pair.trim().split('=');
    if (name !== bindingName && name !== sessionName && name !== recoveryName) continue;
    if (extra !== undefined || !value || !valid.test(value) || found.has(name)) return undefined;
    found.set(name, value);
  }
  return { browser: found.get(bindingName), session: found.get(sessionName), recovery: found.get(recoveryName) };
}

const cookie = (name: string, value: string, age: number) =>
  `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${age}`;
export const newOAuthBrowser = () => cookie(bindingName, opaque(), 7 * 24 * 60 * 60);
export const oauthSessionCookies = (result: Extract<Result, { status: 'signed_in' }>) => [
  cookie(sessionName, result.session, appLifetime / 1000),
  cookie(recoveryName, result.recovery, Math.max(0, Math.floor((result.expiresAt - Date.now()) / 1000))),
];
export const clearOAuthCookies = () => [bindingName, sessionName, recoveryName].map(name => cookie(name, '', 0));

export function oauthAdmission(provider: OAuthProvider, grants: Grants, roster: readonly number[],
  isMember: (actor: string) => Promise<boolean>, timing = { now: Date.now, pause }) {
  const ids = new Set(roster);
  if (!ids.size || ids.size > 10 || ids.size !== roster.length ||
      roster.some(id => !Number.isSafeInteger(id) || id < 1)) throw new Error('Invalid OAuth roster');
  const attempts = new Map<string, Attempt>();
  const sessions = new Map<string, Session>();
  const recoveries = new Map<string, AbortController>();
  const shutdown = new AbortController();
  const recentStarts: number[] = [];
  const now = timing.now;
  const allowed = (id: number) => ids.has(id) && isMember(oauthAccountActor(id));
  const active = (browser: string, attempt: Attempt) =>
    attempts.get(browser) === attempt && !attempt.controller.signal.aborted && now() < attempt.expiresAt;
  function revokeSessions(accountId: number, generation: string, keepGeneration = false) {
    for (const [token, session] of sessions) {
      if (session.accountId === accountId && (session.generation === generation) !== keepGeneration) sessions.delete(token);
    }
  }
  function sweep() {
    for (const [browser, attempt] of attempts) if (now() >= attempt.expiresAt) {
      attempt.controller.abort();
      attempts.delete(browser);
    }
    for (const [token, session] of sessions) if (now() >= session.expiresAt) sessions.delete(token);
    while (recentStarts.length && now() - recentStarts[0] >= 60_000) recentStarts.shift();
  }
  function issue(browser: string, accountId: number, generation: string, recovery: string, expiresAt: number): Result {
    sweep();
    for (const [token, session] of sessions) if (session.browser === browser) sessions.delete(token);
    if (sessions.size >= 128) return { status: 'limited' };
    const token = opaque();
    sessions.set(token, { browser, accountId, generation, recovery, expiresAt: now() + appLifetime, checkedAt: now() });
    return { status: 'signed_in', session: token, recovery, expiresAt };
  }

  async function poll(browser: string, attempt: Attempt, deviceCode: string, interval: number) {
    const signal = AbortSignal.any([attempt.controller.signal, shutdown.signal]);
    let delay = interval;
    try {
      while (active(browser, attempt)) {
        await timing.pause(Math.min(delay, attempt.expiresAt - now()), signal);
        if (!active(browser, attempt) || signal.aborted) break;
        const reply = await provider.exchange(deviceCode, signal);
        if (!active(browser, attempt) || signal.aborted) break;
        if (reply.status === 'granted') {
          const account = await provider.account(reply.token, signal);
          if (!active(browser, attempt) || signal.aborted) break;
          if (account.status === 'unavailable') {
            attempt.result = { status: 'unavailable' };
            break;
          }
          if (account.status !== 'verified' || !await allowed(account.id)) {
            if (active(browser, attempt)) attempt.result = { status: 'denied' };
            break;
          }
          if (!active(browser, attempt) || signal.aborted) break;
          const record = await grants.commit(account.id, reply.token, reply.expiresAt);
          revokeSessions(account.id, record.generation, true);
          if (!active(browser, attempt) || signal.aborted) {
            await grants.disable(account.id, record.generation);
            await grants.invalidate(record.secret);
            break;
          }
          attempt.result = issue(browser, account.id, record.generation, record.secret, record.expiresAt);
          if (attempt.result.status !== 'signed_in') await grants.invalidate(record.secret);
          break;
        }
        if (reply.status === 'denied' || reply.status === 'expired') {
          attempt.result = { status: reply.status };
          break;
        }
        if (reply.status === 'slow') interval += 5_000;
        delay = Math.max(interval, reply.delay ?? 0, reply.status === 'unavailable' ? Math.min(delay * 2, 60_000) : 0);
      }
    } catch {
      if (active(browser, attempt) && !signal.aborted) attempt.result = { status: 'unavailable' };
    }
    if (attempts.get(browser) === attempt && attempt.result.status === 'pending') attempt.result = { status: 'expired' };
  }

  function cancel(browser: string) {
    const attempt = attempts.get(browser);
    attempt?.controller.abort();
    attempts.delete(browser);
    recoveries.get(browser)?.abort();
    recoveries.delete(browser);
    return attempt?.result.status === 'signed_in' ? attempt.result.recovery : undefined;
  }

  return {
    async start(browser: string): Promise<Result> {
      sweep();
      if (shutdown.signal.aborted || recentStarts.length >= 16 ||
          [...attempts.values()].filter(item => item.result.status === 'pending' || item.result.status === 'idle').length >= 16)
        return { status: 'limited' };
      const previous = attempts.get(browser);
      if (previous?.result.status === 'pending' || previous?.result.status === 'idle' ||
          previous?.result.status === 'signed_in' || recoveries.has(browser)) return { status: 'limited' };
      const attempt: Attempt = { controller: new AbortController(), expiresAt: now() + 900_000, result: { status: 'idle' } };
      attempts.set(browser, attempt);
      recentStarts.push(now());
      const signal = AbortSignal.any([shutdown.signal, attempt.controller.signal]);
      try {
        const device = await provider.begin(signal);
        if (!active(browser, attempt) || signal.aborted) return { status: 'expired' };
        if (device) {
          attempt.expiresAt = Math.min(attempt.expiresAt, now() + device.lifetime);
          attempt.result = { status: 'pending', code: device.userCode, url: verificationUrl };
          void poll(browser, attempt, device.deviceCode, device.interval);
        } else attempt.result = { status: 'unavailable' };
      } catch {
        if (!active(browser, attempt) || signal.aborted) return { status: 'expired' };
        attempt.result = { status: 'unavailable' };
      }
      return attempt.result;
    },
    status(browser: string): Result {
      sweep();
      return attempts.get(browser)?.result ?? { status: 'idle' };
    },
    async cancel(browser: string) {
      const recovery = cancel(browser);
      if (recovery) {
        for (const [token, session] of sessions) if (session.recovery === recovery) sessions.delete(token);
        await grants.invalidate(recovery);
      }
    },
    async recover(browser: string, secret: string): Promise<Result> {
      if (shutdown.signal.aborted || recoveries.has(browser) || recoveries.size >= 16 || attempts.has(browser))
        return { status: 'limited' };
      const controller = new AbortController();
      recoveries.set(browser, controller);
      const signal = AbortSignal.any([shutdown.signal, controller.signal]);
      try {
        const record = await grants.recover(secret);
        if (!record || signal.aborted || !await allowed(record.accountId)) return { status: 'denied' };
        const proof = await provider.account(record.token, signal);
        if (signal.aborted) return { status: 'denied' };
        if (proof.status === 'unavailable') return { status: 'unavailable' };
        if (proof.status !== 'verified' || proof.id !== record.accountId) {
          revokeSessions(record.accountId, record.generation);
          await grants.disable(record.accountId, record.generation);
          return { status: 'denied' };
        }
        const current = await grants.recover(secret);
        if (!current || signal.aborted || current.generation !== record.generation ||
            !await allowed(record.accountId) || signal.aborted) return { status: 'denied' };
        return issue(browser, record.accountId, record.generation, secret, record.expiresAt);
      } catch {
        return { status: 'unavailable' };
      } finally {
        if (recoveries.get(browser) === controller) recoveries.delete(browser);
      }
    },
    async authorize(browser: string, token: string, signal: AbortSignal) {
      sweep();
      const session = sessions.get(token);
      const current = () => !signal.aborted && !shutdown.signal.aborted &&
        sessions.get(token) === session && !!session && now() < session.expiresAt;
      if (!session || session.browser !== browser || !current()) return { status: 'denied' } as const;
      try {
        const record = await grants.recover(session.recovery);
        if (!record || !current() || record.accountId !== session.accountId || record.generation !== session.generation ||
            !await allowed(session.accountId)) return { status: 'denied' } as const;
        if (now() - session.checkedAt >= proofLifetime) {
          const proof = await provider.account(record.token, signal);
          if (!current()) return { status: 'denied' } as const;
          if (proof.status === 'unavailable') return { status: 'unavailable' } as const;
          if (proof.status !== 'verified' || proof.id !== session.accountId) {
            revokeSessions(record.accountId, record.generation);
            await grants.disable(record.accountId, record.generation);
            return { status: 'denied' } as const;
          }
          session.checkedAt = now();
        }
        return current() ? { status: 'verified', actor: oauthAccountActor(session.accountId),
          current: () => current() && now() - session.checkedAt < proofLifetime } as const
          : { status: 'denied' } as const;
      } catch {
        return { status: 'unavailable' } as const;
      }
    },
    async signOut(browser: string, recovery?: string) {
      const pending = cancel(browser);
      for (const [token, session] of sessions) if (session.browser === browser) sessions.delete(token);
      const records = new Set([recovery, pending]);
      for (const record of records) if (record) await grants.invalidate(record);
    },
    close() {
      shutdown.abort();
      attempts.clear();
      recoveries.clear();
      sessions.clear();
    },
  };
}
