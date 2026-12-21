import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { openOAuthGrantStore } from '../conversation/oauth-grant-store.ts';
import { oauthAccountActor } from '../conversation/workspace-store.ts';
import { verificationUrl, type OAuthProvider } from './oauth-provider.ts';
import { checkRepositoryMetadata, type RepositoryBinding } from './oauth-repository-metadata.ts';
import { observePullRequest, positiveNumber, validPRBinding } from './oauth-pr-observation.ts';
import { createOAuthPendingRequests, type PendingAction, type PendingBinding } from './oauth-pending-requests.ts';
import type { createOAuthValidationSlot, OAuthValidationRuntimeStatus } from './oauth-validation-slot.ts';

export { decodePendingControl, decodePendingInput, maxPendingEnvelope } from './oauth-pending-requests.ts';
export type { PendingAction } from './oauth-pending-requests.ts';

type Grants = Omit<Awaited<ReturnType<typeof openOAuthGrantStore>>, 'close'>;
type RecoveryStage = 'missing-recovery-cookie' | 'attempt-limited' | 'recovery-record-unavailable' |
  'membership-denied' | 'provider-unavailable' | 'provider-rejected' | 'account-mismatch' |
  'authority-changed' | 'cancelled' | 'storage-unavailable' | 'session-issued' | 'session-limited';
type AccessOptions = {
  slot?: Pick<ReturnType<typeof createOAuthValidationSlot>, 'runProbe'>;
  observe?: (stage: 'account-verified' | `runtime-${OAuthValidationRuntimeStatus}`) => void;
  observeRecovery?: (stage: RecoveryStage) => void;
};
type AccessOutcome = { status: 'completed'; current: () => boolean } |
  { status: 'denied' | 'busy' | 'unavailable' };
type MetadataOptions = { binding: (accountId: number) => RepositoryBinding | undefined; request: typeof fetch };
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
  isMember: (actor: string) => Promise<boolean>, timing = { now: Date.now, pause }, access: AccessOptions = {},
  metadata?: MetadataOptions, pendingBinding?: PendingBinding, pendingEnabled = false) {
  const ids = new Set(roster);
  if (!ids.size || ids.size > 10 || ids.size !== roster.length ||
      roster.some(id => !Number.isSafeInteger(id) || id < 1)) throw new Error('Invalid OAuth roster');
  const attempts = new Map<string, Attempt>();
  const sessions = new Map<string, Session>();
  const recoveries = new Map<string, AbortController>();
  const shutdown = new AbortController();
  let activeAccess: { session: Session; controller: AbortController; done: Promise<AccessOutcome> } | undefined;
  const recentStarts: number[] = [];
  const now = timing.now;
  const pendingRequests = pendingBinding && createOAuthPendingRequests(grants, pendingBinding, pendingEnabled);
  const allowed = (id: number) => ids.has(id) && isMember(oauthAccountActor(id));
  const active = (browser: string, attempt: Attempt) =>
    attempts.get(browser) === attempt && !attempt.controller.signal.aborted && now() < attempt.expiresAt;
  function forgetSession(token: string, session: Session) {
    sessions.delete(token);
    if (activeAccess?.session === session) activeAccess.controller.abort();
  }
  function revokeSessions(accountId: number, generation: string, keepGeneration = false) {
    for (const [token, session] of sessions) {
      if (session.accountId === accountId && (session.generation === generation) !== keepGeneration) forgetSession(token, session);
    }
  }
  function sweep() {
    for (const [browser, attempt] of attempts) if (now() >= attempt.expiresAt) {
      attempt.controller.abort();
      attempts.delete(browser);
    }
    for (const [token, session] of sessions) if (now() >= session.expiresAt) forgetSession(token, session);
    while (recentStarts.length && now() - recentStarts[0] >= 60_000) recentStarts.shift();
  }
  function issue(browser: string, accountId: number, generation: string, recovery: string, expiresAt: number): Result {
    sweep();
    for (const [token, session] of sessions) if (session.browser === browser) forgetSession(token, session);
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

  function localAuthority(browser: string, token: string, recovery: string, signal: AbortSignal) {
    const session = sessions.get(token);
    if (!session || session.browser !== browser || session.recovery !== recovery) return undefined;
    const { accountId, generation, checkedAt, expiresAt } = session;
    const actor = oauthAccountActor(accountId);
    const fresh = () => {
      const time = now();
      return !signal.aborted && !shutdown.signal.aborted && sessions.get(token) === session && ids.has(accountId) &&
        time < expiresAt && time >= checkedAt && time - checkedAt < proofLifetime;
    };
    return { accountId, generation, actor, fresh };
  }

  async function readRepository<T>(browser: string, token: string, isSessionMember: (actor: string) => Promise<boolean>,
    request: AbortSignal, read: (binding: RepositoryBinding, token: string, signal: AbortSignal, transport: typeof fetch,
      recheck: () => Promise<(() => boolean) | undefined>) => Promise<T | undefined>,
    recoveryCookie?: string) {
    const pr = recoveryCookie !== undefined;
    const session = sessions.get(token);
    if (!session || session.browser !== browser || !metadata ||
        (pr && session.recovery !== recoveryCookie)) return;
    const { accountId, generation, recovery } = session;
    const selected = metadata.binding(accountId);
    if (!selected || (pr && !validPRBinding(selected))) return;
    const binding = { ...selected };
    const signal = AbortSignal.any([request, shutdown.signal]);
    const current = () => {
      const bound = metadata.binding(accountId);
      return !signal.aborted && ids.has(accountId) && sessions.get(token) === session && now() < session.expiresAt &&
        bound?.repositoryId === binding.repositoryId && bound.repository === binding.repository;
    };
    const actor = oauthAccountActor(accountId);
    async function recoverCurrent() {
      if (!current() || !await isSessionMember(actor) || !current()) return;
      const record = pr ? await grants.recoverForPR(recovery, accountId, generation) : await grants.recover(recovery);
      if (current() && record?.accountId === accountId && record.generation === generation) return record;
    }
    const record = await recoverCurrent();
    if (!record || !current()) return;
    const provedAt = now();
    if (pr && provedAt >= record.expiresAt) return;
    const fresh = () => {
      const time = now();
      const age = time - provedAt;
      return current() && age >= 0 && age < proofLifetime && (!pr || time < record.expiresAt);
    };
    const proof = await provider.account(record.token, signal);
    const recheck = async () => fresh() && (await recoverCurrent())?.token === record.token && fresh() ? fresh : undefined;
    if (!fresh() || proof.status !== 'verified' || proof.id !== accountId || !(await recheck())?.()) return;
    const outcome = await read(binding, record.token, signal, metadata.request, recheck);
    if (outcome === undefined || !(await recheck())?.()) return;
    return { status: 'checked', outcome, current: fresh } as const;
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
        for (const [token, session] of sessions) if (session.recovery === recovery) forgetSession(token, session);
        await grants.invalidate(recovery);
      }
    },
    async recover(browser: string, secret: string | undefined): Promise<Result> {
      const finish = (stage: RecoveryStage, result: Result) => {
        access.observeRecovery?.(stage);
        return result;
      };
      if (!secret) return finish('missing-recovery-cookie', { status: 'denied' });
      if (shutdown.signal.aborted || recoveries.has(browser) || recoveries.size >= 16 || attempts.has(browser))
        return finish('attempt-limited', { status: 'limited' });
      const controller = new AbortController();
      recoveries.set(browser, controller);
      const signal = AbortSignal.any([shutdown.signal, controller.signal]);
      try {
        const record = await grants.recover(secret);
        if (signal.aborted) return finish('cancelled', { status: 'denied' });
        if (!record) return finish('recovery-record-unavailable', { status: 'denied' });
        if (!await allowed(record.accountId)) return finish('membership-denied', { status: 'denied' });
        const proof = await provider.account(record.token, signal);
        if (signal.aborted) return finish('cancelled', { status: 'denied' });
        if (proof.status === 'unavailable') return finish('provider-unavailable', { status: 'unavailable' });
        if (proof.status !== 'verified' || proof.id !== record.accountId) {
          revokeSessions(record.accountId, record.generation);
          await grants.disable(record.accountId, record.generation);
          return finish(proof.status === 'verified' ? 'account-mismatch' : 'provider-rejected', { status: 'denied' });
        }
        const current = await grants.recover(secret);
        if (signal.aborted) return finish('cancelled', { status: 'denied' });
        if (!current || current.generation !== record.generation)
          return finish('authority-changed', { status: 'denied' });
        if (!await allowed(record.accountId)) return finish('membership-denied', { status: 'denied' });
        if (signal.aborted) return finish('cancelled', { status: 'denied' });
        const result = issue(browser, record.accountId, record.generation, secret, record.expiresAt);
        return finish(result.status === 'signed_in' ? 'session-issued' : 'session-limited', result);
      } catch {
        return finish('storage-unavailable', { status: 'unavailable' });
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
      const { accountId, generation, recovery } = session;
      try {
        const exact = (record: Awaited<ReturnType<Grants['recover']>>) =>
          record?.accountId === accountId && record.generation === generation;
        const record = await grants.recover(recovery);
        if (!record || !exact(record) || !current() || !await allowed(accountId) || !current())
          return { status: 'denied' } as const;
        const startedAt = now();
        if (startedAt - session.checkedAt >= proofLifetime) {
          const proof = await provider.account(record.token, signal);
          if (!current()) return { status: 'denied' } as const;
          if (proof.status === 'unavailable') return { status: 'unavailable' } as const;
          if (proof.status !== 'verified' || proof.id !== accountId) {
            revokeSessions(accountId, generation);
            await grants.disable(accountId, generation);
            return { status: 'denied' } as const;
          }
          if (!exact(await grants.recover(recovery)) || !current() || !await allowed(accountId) || !current())
            return { status: 'denied' } as const;
          session.checkedAt = Math.max(startedAt, session.checkedAt);
        }
        const fresh = () => current() && now() - session.checkedAt < proofLifetime;
        return fresh() ? { status: 'verified', actor: oauthAccountActor(accountId),
          binding: { accountId, generation }, current: fresh } as const : { status: 'denied' } as const;
      } catch {
        return { status: 'unavailable' } as const;
      }
    },
    async authorizeSearch(browser: string, token: string, recovery: string, signal: AbortSignal) {
      const authority = localAuthority(browser, token, recovery, signal);
      if (!authority) return undefined;
      const { accountId, generation, actor, fresh } = authority;
      if (!fresh() || !await isMember(actor) || !fresh()) return undefined;
      const validUntil = await grants.searchValidUntil(recovery, accountId, generation);
      const current = () => validUntil !== undefined && Date.now() < validUntil && fresh();
      return current() ? { actor, generation, current } : undefined;
    },
    memoryAuthority(browser: string, token: string, recovery: string, signal: AbortSignal) {
      const authority = localAuthority(browser, token, recovery, signal);
      if (!authority?.fresh()) return;
      const { actor, generation, accountId, fresh } = authority;
      return { actor, generation, fresh,
        validUntil: (connection: Parameters<Grants['memoryValidUntil']>[0]) =>
          grants.memoryValidUntil(connection, recovery, accountId, generation) };
    },
    async saveMemory(browser: string, token: string, recovery: string, signal: AbortSignal,
      operation: Parameters<Grants['saveMemory']>[1]) {
      const authority = localAuthority(browser, token, recovery, signal);
      if (!authority?.fresh()) return;
      return grants.saveMemory({ ...authority, secret: recovery }, operation);
    },
    async claimSession(browser: string, token: string, recovery: string, id: string, signal: AbortSignal) {
      const authority = localAuthority(browser, token, recovery, signal);
      if (!authority?.fresh()) return false;
      return grants.claimSession(recovery, authority.accountId, authority.generation, id, authority.fresh);
    },
    async pendingRequests(browser: string, token: string, recovery: string, id: string, signal: AbortSignal,
      action: PendingAction) {
      const authority = localAuthority(browser, token, recovery, signal);
      if (!authority?.fresh() || !pendingRequests) return;
      return pendingRequests({ ...authority, id, secret: recovery }, action);
    },
    async repositoryMetadata(browser: string, token: string, isSessionMember: (actor: string) => Promise<boolean>,
      request: AbortSignal) {
      return await readRepository(browser, token, isSessionMember, request, checkRepositoryMetadata) ??
        { status: 'denied' } as const;
    },
    async pullRequestObservation(browser: string, token: string, recovery: string, number: number,
      isSessionMember: (actor: string) => Promise<boolean>, request: AbortSignal) {
      if (!positiveNumber(number)) return;
      return readRepository(browser, token, isSessionMember, request,
        (binding, bearer, signal, transport, recheck) =>
          observePullRequest(binding, number, bearer, signal, transport, recheck), recovery);
    },
    async testAccess(browser: string, token: string, isSessionMember: (actor: string) => Promise<boolean>,
      request: AbortSignal): Promise<AccessOutcome> {
      sweep();
      const session = sessions.get(token);
      if (!session || session.browser !== browser || request.aborted || shutdown.signal.aborted) return { status: 'denied' };
      if (activeAccess) return { status: 'busy' };
      const { accountId, generation, recovery } = session;
      const controller = new AbortController();
      const signal = AbortSignal.any([request, shutdown.signal, controller.signal]);
      const bound = () => !signal.aborted && sessions.get(token) === session && ids.has(accountId) &&
        now() < session.expiresAt;
      const actor = oauthAccountActor(accountId);
      async function recoverCurrent(checkSignal: AbortSignal) {
        if (!bound() || checkSignal.aborted || !await isSessionMember(actor) || !bound() || checkSignal.aborted) return;
        const record = await grants.recover(recovery);
        if (bound() && !checkSignal.aborted && record?.accountId === accountId && record.generation === generation) return record;
      }

      let watch: ReturnType<typeof setTimeout> | undefined;
      const done = (async (): Promise<AccessOutcome> => {
        try {
          const record = await recoverCurrent(signal);
          if (!record) return { status: 'denied' };
          const provedAt = now();
          const proof = await provider.account(record.token, signal);
          const exact = async (checkSignal: AbortSignal) =>
            (await recoverCurrent(checkSignal))?.token === record.token;
          if (!await exact(signal)) return { status: 'denied' };
          if (proof.status === 'rejected' || (proof.status === 'verified' && proof.id !== record.accountId)) {
            revokeSessions(record.accountId, record.generation);
            await grants.disable(record.accountId, record.generation);
            return { status: 'denied' };
          }
          if (proof.status !== 'verified' || !proof.login) return { status: 'unavailable' };
          access.observe?.('account-verified');
          const run = access.slot?.runProbe;
          if (!run) return { status: 'unavailable' };
          const current = () => bound() && now() - provedAt < proofLifetime;
          let outage = false;
          const isCurrent = async (checkSignal: AbortSignal) => {
            if (checkSignal.aborted) return false;
            try {
              if (current() && await exact(checkSignal) && current() && !checkSignal.aborted) return true;
            } catch {
              if (current() && !checkSignal.aborted) outage = true;
            }
            if (!checkSignal.aborted) controller.abort();
            return false;
          };
          // Recheck asynchronously observable authority even while SDK work is blocked.
          const monitor = () => {
            watch = setTimeout(() => {
              void isCurrent(signal).then(ok => { if (ok && watch !== undefined) monitor(); });
            }, 1_000);
            watch.unref();
          };
          if (!await isCurrent(signal)) return { status: outage ? 'unavailable' : 'denied' };
          monitor();
          const result = await run({ token: record.token, login: proof.login, signal, isCurrent });
          if (result.status === 'busy') return { status: 'busy' };
          access.observe?.(`runtime-${result.status}`);
          if (result.status === 'completed' && result.retirement === 'confirmed' && await isCurrent(signal)) {
            return { status: 'completed', current };
          }
          if (outage || result.status === 'retirement-unconfirmed') return { status: 'unavailable' };
          return { status: signal.aborted || result.status === 'denied' ? 'denied' : 'unavailable' };
        } catch {
          return { status: signal.aborted ? 'denied' : 'unavailable' };
        }
      })().finally(() => {
        clearTimeout(watch);
        watch = undefined;
        activeAccess = undefined;
      });
      activeAccess = { session, controller, done };
      return done;
    },
    async signOut(browser: string, recovery?: string) {
      const pending = cancel(browser);
      for (const [token, session] of sessions) if (session.browser === browser) forgetSession(token, session);
      const records = new Set([recovery, pending]);
      for (const record of records) if (record) await grants.invalidate(record);
    },
    close() {
      shutdown.abort();
      attempts.clear();
      recoveries.clear();
      sessions.clear();
      return activeAccess?.done.then(() => {});
    },
  };
}
