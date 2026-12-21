import { createHash, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ServiceError, safetyGate } from '../store/common.js';
import { repositoryPolicy } from './repositories.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const accountId = value => (typeof value === 'string' || typeof value === 'number') && String(value).trim() && String(value).length <= 100 ? String(value) : null;
const safe = (status, message) => new ServiceError(status, message);
const grantValue = (value, now) => {
  const number = key => Number.isFinite(Number(value[key])) && Number(value[key]) > 0 ? Number(value[key]) : undefined;
  return { token: value.access_token, scopes: typeof value.scope === 'string' ? value.scope.split(/[ ,]+/).filter(Boolean) : [], type: value.token_type || 'bearer',
    expiryKnown: !!number('expires_in'), ...(number('expires_in') ? { expiresAt: new Date(now() + number('expires_in') * 1000).toISOString() } : {}),
    ...(typeof value.refresh_token === 'string' && value.refresh_token ? { refreshToken: value.refresh_token } : {}),
    ...(number('refresh_token_expires_in') ? { refreshExpiresAt: new Date(now() + number('refresh_token_expires_in') * 1000).toISOString() } : {}) };
};

export async function grantCipher(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, 'identity-grant.key');
  let key;
  try { key = await readFile(path); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    try { await writeFile(path, randomBytes(32), { flag: 'wx', mode: 0o600 }); }
    catch (writeError) { if (writeError.code !== 'EEXIST') throw writeError; }
    key = await readFile(path);
  }
  if (key.length !== 32) throw new Error('Identity grant key is invalid.');
  return {
    seal(value) {
      const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
    },
    open(value) {
      const data = Buffer.from(value, 'base64');
      if (data.length < 29) throw new Error('Invalid encrypted grant.');
      const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      cipher.setAuthTag(data.subarray(12, 28));
      return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8'));
    }
  };
}

export function identitySelection(env = process.env, { fixture = false } = {}) {
  const mode = env.IDENTITY_MODE ?? 'shared';
  if (!['shared', 'standalone'].includes(mode)) throw new Error('IDENTITY_MODE must be shared or standalone.');
  const backend = env.STORE_BACKEND ?? (mode === 'shared' ? 'postgres' : 'disk');
  if (!['disk', 'postgres'].includes(backend)) throw new Error('STORE_BACKEND must be disk or postgres.');
  if (mode === 'shared' && backend !== 'postgres') throw new Error('Shared identity requires PostgreSQL; set STORE_BACKEND=postgres or explicitly select IDENTITY_MODE=standalone.');
  const agent = env.AGENT_MODE ?? (mode === 'shared' ? 'sdk' : 'auto');
  if (!['auto', 'sdk', 'fixture'].includes(agent) || (agent === 'fixture' && !fixture)) throw new Error('AGENT_MODE must be auto or sdk; fixture requires test injection.');
  if (mode === 'shared' && agent === 'auto') throw new Error('Shared identity rejects AGENT_MODE=auto; select sdk.');
  if (mode === 'shared' && ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'].some(key => env[key])) throw new Error('Shared identity rejects global credentials; Identity resolves per-account credentials.');
  return { mode, backend, agent };
}

export function operatorRoster(value) {
  if (value === undefined || value === '') return [];
  let parsed;
  try { parsed = JSON.parse(value); } catch { throw new Error('IDENTITY_ROSTER must be JSON containing at most 10 account IDs.'); }
  if (!Array.isArray(parsed) || parsed.length > 10) throw new Error('IDENTITY_ROSTER must contain at most 10 accounts.');
  const ids = new Set();
  return parsed.map(item => {
    const id = accountId(typeof item === 'object' && item !== null ? item.id : item);
    const login = typeof item === 'object' && item !== null ? item.login : undefined;
    if (!id || ids.has(id) || (login !== undefined && (typeof login !== 'string' || login.length > 100))) throw new Error('IDENTITY_ROSTER account IDs must be stable and unique.');
    ids.add(id);
    return { id, login: login || id };
  });
}

export class GitHubOAuth {
  constructor({ device = false, clientId, clientSecret, callback, fetcher = fetch, now = () => Date.now() } = {}) {
    this.device = device; this.clientId = clientId; this.clientSecret = clientSecret; this.callback = callback; this.fetcher = fetcher; this.now = now;
  }
  configure(origin) {
    const fixed = this.callback || `${origin}/auth/callback`;
    try {
      const url = new URL(fixed);
      if (!['http:', 'https:'].includes(url.protocol) || url.origin !== new URL(origin).origin || url.pathname !== '/auth/callback' || url.search || url.hash) throw new Error();
    } catch { throw safe(503, 'GitHub OAuth callback is not configured for this origin.'); }
    if (!this.clientId || (!this.device && !this.clientSecret)) throw safe(503, 'GitHub OAuth is not configured by the operator.');
    return fixed;
  }
  async deviceStart(origin) {
    if (!this.clientId) throw safe(503, 'GitHub OAuth is not configured by the operator.');
    try {
      const response = await this.fetcher('https://github.com/login/device/code', { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: this.clientId, scope: 'repo read:user workflow' }), signal: AbortSignal.timeout(8000) });
      const value = await response.json();
      if (!response.ok || !value.device_code || !value.user_code || !value.verification_uri || value.verification_uri !== 'https://github.com/login/device' || !Number.isFinite(value.expires_in) || !Number.isFinite(value.interval)) throw new Error();
      return { deviceCode: value.device_code, userCode: value.user_code, verificationUri: value.verification_uri, interval: value.interval, expires: new Date(this.now() + value.expires_in * 1000).toISOString() };
    } catch { throw safe(503, 'GitHub device sign-in is unavailable.'); }
  }
  async devicePoll(code) {
    try {
      const response = await this.fetcher('https://github.com/login/oauth/access_token', { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: this.clientId, device_code: code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }), signal: AbortSignal.timeout(8000) });
      const value = await response.json();
      if (!response.ok) throw new Error();
      if (value.error === 'authorization_pending' || value.error === 'slow_down') return { pending: true, interval: value.interval || 5 };
      if (value.error) throw safe(403, 'GitHub device sign-in expired or was denied.');
      if (typeof value.access_token !== 'string' || !value.access_token) throw new Error();
      return grantValue(value, this.now);
    } catch (error) { if (error instanceof ServiceError) throw error; throw safe(503, 'GitHub device sign-in is unavailable.'); }
  }
  async refresh(grant) {
    if (!grant?.refreshToken) return undefined;
    const body = new URLSearchParams({ client_id: this.clientId, grant_type: 'refresh_token', refresh_token: grant.refreshToken, ...(this.clientSecret ? { client_secret: this.clientSecret } : {}) });
    try {
      const response = await this.fetcher('https://github.com/login/oauth/access_token', { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(8000) });
      const value = await response.json();
      if (value?.error) {
        if (['bad_refresh_token', 'invalid_grant', 'incorrect_client_credentials', 'invalid_client', 'access_denied'].includes(value.error) || response.status === 400 || response.status === 401 || response.status === 403) throw safe(403, 'GitHub authorization expired; sign in again.');
        throw safe(503, 'GitHub grant refresh is unavailable.');
      }
      if (!response.ok || typeof value?.access_token !== 'string' || !value.access_token) {
        if ([400, 401, 403].includes(response.status)) throw safe(403, 'GitHub authorization expired; sign in again.');
        throw safe(503, 'GitHub grant refresh is unavailable.');
      }
      return { ...grantValue(value, this.now), ...(value.refresh_token ? {} : { refreshToken: grant.refreshToken, ...(grant.refreshExpiresAt ? { refreshExpiresAt: grant.refreshExpiresAt } : {}) }) };
    } catch (error) { if (error instanceof ServiceError) throw error; throw safe(503, 'GitHub grant refresh is unavailable.'); }
  }
  async account(grant) {
    try {
      const response = await this.fetcher('https://api.github.com/user', { headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${grant.token}`, 'User-Agent': 'Archon-Lite' }, signal: AbortSignal.timeout(8000) });
      if (response.status === 401) throw safe(401, 'GitHub stored grant was rejected (401).');
      if (!response.ok) throw new Error();
      const user = await response.json();
      if (!accountId(user.id) || typeof user.login !== 'string' || !user.login) throw new Error();
      return { id: accountId(user.id), login: user.login };
    } catch (error) { if (error instanceof ServiceError) throw error; throw safe(403, 'GitHub sign-in failed.'); }
  }
  authorize(origin, state, verifier) {
    const redirect = this.configure(origin);
    const url = new URL('https://github.com/login/oauth/authorize');
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('redirect_uri', redirect);
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'));
    url.searchParams.set('code_challenge_method', 'S256');
    return url.href;
  }
  async exchange({ code, verifier, origin }) {
    const redirect = this.configure(origin);
    try {
      const tokenResponse = await this.fetcher('https://github.com/login/oauth/access_token', { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: this.clientId, client_secret: this.clientSecret, code, code_verifier: verifier, redirect_uri: redirect }), signal: AbortSignal.timeout(8000) });
      if (!tokenResponse.ok) throw new Error();
      const value = await tokenResponse.json();
      if (typeof value.access_token !== 'string' || !value.access_token) throw new Error();
      const userResponse = await this.fetcher('https://api.github.com/user', { headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${value.access_token}`, 'User-Agent': 'Archon-Lite' }, signal: AbortSignal.timeout(8000) });
      if (!userResponse.ok) throw new Error();
      const user = await userResponse.json();
      if (!accountId(user.id) || typeof user.login !== 'string' || !user.login) throw new Error();
      return { id: accountId(user.id), login: user.login, grant: grantValue(value, this.now) };
    } catch { throw safe(403, 'GitHub sign-in failed.'); }
  }
}

export class Identity {
  constructor(store, { oauth, seed = [], now = () => Date.now(), origin, stateTtl = 300000, sessionTtl = 7 * 86400000, credentials, credential, cipher, policy } = {}) {
    this.store = store; this.oauth = oauth || new GitHubOAuth(); this.seed = seed; this.now = now; this.origin = origin; this.stateTtl = stateTtl; this.sessionTtl = sessionTtl; this.credentials = credentials || credential; this.cipher = cipher;
    this.refreshing = new Map();
    this.repositories = repositoryPolicy(policy);
  }
  async init() {
    for (const account of this.seed) {
      const id = accountId(account.id);
      if (!id) throw new Error('Identity roster account ID is invalid.');
      if (!(await this.store.account(id))?.admitted) await safetyGate(this.store);
      if (await this.store.admit({ id, login: account.login || id }) === false) throw new Error('Identity roster maximum is 10; owner approval is required for expansion.');
    }
  }
  async begin(origin, account) {
    if (this.origin) origin = this.origin;
    const state = token(); const verifier = token();
    this.oauth.configure(origin);
    if (this.oauth.device) {
      const device = await this.oauth.deviceStart(origin);
      await this.store.oauthState({ hash: hash(state), verifier, origin, expires: device.expires, device });
      return { state, verifier, device, url: `${origin}/auth/device?state=${state}` };
    }
    await this.store.oauthState({ hash: hash(state), verifier, origin, expires: new Date(this.now() + this.stateTtl).toISOString() });
    return { state, verifier, url: this.oauth.authorize(origin, state, verifier, account) };
  }
  async device(state, origin, cookie) {
    if (this.origin) origin = this.origin;
    if (typeof state !== 'string' || state.length > 200 || cookie !== state) throw safe(403, 'Invalid or expired GitHub sign-in state.');
    const saved = await this.store.peekOAuth(hash(state));
    if (!saved?.device || saved.origin !== origin || new Date(saved.expires).getTime() <= this.now()) throw safe(403, 'Invalid or expired GitHub sign-in state.');
    return { userCode: saved.device.userCode, verificationUri: saved.device.verificationUri, interval: saved.device.interval, expires: saved.expires };
  }
  async devicePoll(state, origin, cookie) {
    if (this.origin) origin = this.origin;
    if (typeof state !== 'string' || state.length > 200 || cookie !== state) throw safe(403, 'Invalid or expired GitHub sign-in state.');
    const saved = await this.store.peekOAuth(hash(state));
    if (!saved?.device || saved.origin !== origin || new Date(saved.expires).getTime() <= this.now()) throw safe(403, 'Invalid or expired GitHub sign-in state.');
    const grant = await this.oauth.devicePoll(saved.device.deviceCode);
    if (grant.pending) return grant;
    const verified = await this.oauth.account(grant);
    const consumed = await this.store.consumeOAuth(hash(state));
    if (!consumed) throw safe(403, 'Invalid or expired GitHub sign-in state.');
    return this.finish(verified, grant);
  }
  async finish(verified, grant) {
    const id = accountId(verified?.id);
    if (!id) throw safe(403, 'GitHub sign-in failed.');
    const account = await this.store.account(id);
    if (!account?.admitted) throw safe(403, 'Not admitted.');
    const login = typeof verified.login === 'string' && verified.login.trim() ? verified.login.slice(0, 100) : account.login;
    await this.store.accountLogin(id, login);
    if (grant) {
      if (!this.cipher || !this.store.saveGrant) throw safe(503, 'GitHub sign-in grant storage is unavailable.');
      await this.store.saveGrant(id, this.cipher.seal({ ...grant, version: hash(grant.token) }));
    }
    const browser = token();
    await this.store.createBrowser({ hash: hash(browser), account: id, expires: new Date(this.now() + this.sessionTtl).toISOString() });
    return { token: browser, account: { id, login } };
  }
  async callback(state, code, origin, cookie) {
    if (this.origin) origin = this.origin;
    if (typeof state !== 'string' || state.length > 200 || typeof code !== 'string' || !code || code.length > 1000 || cookie !== state) throw safe(403, 'Invalid or expired GitHub sign-in state.');
    const saved = await this.store.consumeOAuth(hash(state));
    if (!saved || saved.origin !== origin || new Date(saved.expires).getTime() <= this.now()) throw safe(403, 'Invalid or expired GitHub sign-in state.');
    let verified;
    try { verified = await this.oauth.exchange({ code, verifier: saved.verifier, origin }); }
    catch (error) { if (error instanceof ServiceError) throw error; throw safe(403, 'GitHub sign-in failed.'); }
    const { grant, ...account } = verified;
    return this.finish(account, grant);
  }
  async actor(browser) {
    if (typeof browser !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(browser)) throw safe(401, 'Sign in to continue.');
    const session = await this.store.browser(hash(browser));
    if (!session || new Date(session.expires).getTime() <= this.now()) throw safe(401, 'Sign in to continue.');
    const account = await this.store.account(session.account);
    if (!account?.admitted) throw safe(403, 'Not admitted.');
    return { id: account.id, login: account.login };
  }
  async roster() { return this.store.roster(); }
  async logout(browser) {
    if (typeof browser === 'string' && /^[A-Za-z0-9_-]{43}$/.test(browser)) await this.store.deleteBrowser(hash(browser));
  }
  async credential(account, { rejected } = {}) {
    if (!account || !(await this.store.account(account))?.admitted) throw safe(403, 'Not admitted.');
    if (this.cipher && this.store.grant) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const stored = await this.store.grant(account);
        if (!stored) break;
        let grant;
        try { grant = this.cipher.open(stored); if (!grant?.token) throw new Error(); } catch { throw safe(503, 'GitHub account grant is unavailable.'); }
        const expiryKnown = grant.expiryKnown === true || grant.expiryKnown === undefined && !!grant.refreshToken;
        const expired = expiryKnown && grant.expiresAt && new Date(grant.expiresAt).getTime() <= this.now() + 60000;
        if (!expired && (!rejected || rejected !== grant.token)) return grant;
        if (!grant.refreshToken || grant.refreshExpiresAt && new Date(grant.refreshExpiresAt).getTime() <= this.now()) throw safe(403, 'GitHub authorization expired; sign in again.');
        if (this.refreshing.has(account)) {
          const pending = this.refreshing.get(account);
          const refreshed = await pending;
          if (refreshed?.token && refreshed.token !== rejected) return refreshed;
          continue;
        }
        const operation = (async () => {
          const current = await this.store.grant(account);
          if (current !== stored) return undefined;
          if (typeof this.oauth.refresh !== 'function') throw safe(403, 'GitHub authorization expired; sign in again.');
          let refreshed;
          try { refreshed = await this.oauth.refresh(grant); } catch (error) { if (error instanceof ServiceError) throw error; throw safe(503, 'GitHub grant refresh is unavailable.'); }
          if (!refreshed?.token) throw safe(403, 'GitHub authorization expired; sign in again.');
          const next = { ...refreshed, version: hash(refreshed.token) };
          const encrypted = this.cipher.seal(next);
          if (this.store.updateGrant) { if (!await this.store.updateGrant(account, stored, encrypted)) return undefined; }
          else await this.store.saveGrant(account, encrypted);
          return next;
        })();
        this.refreshing.set(account, operation);
        try {
          const refreshed = await operation;
          if (refreshed?.token && refreshed.token !== rejected) return refreshed;
        } finally { if (this.refreshing.get(account) === operation) this.refreshing.delete(account); }
      }
      throw safe(503, 'GitHub account grant changed; retry.');
    }
    if (this.credentials) {
      const value = typeof this.credentials === 'function' ? await this.credentials(account) : typeof this.credentials.resolve === 'function' ? await this.credentials.resolve(account) : this.credentials instanceof Map ? await this.credentials.get(account) : await this.credentials[account];
      if (typeof value === 'string' && value) return { token: value, version: value };
      if (value && typeof value.token === 'string' && value.token) return { token: value.token, version: value.version ?? value.token };
    }
    throw safe(503, 'No per-account SDK credential is configured.');
  }
  async admitted(account) { return !!(account && (await this.store.account(account))?.admitted); }
}

export function browserCookie(header, name = 'c5_session') {
  return (header || '').split(';').map(item => item.trim()).find(item => item.startsWith(`${name}=`))?.slice(name.length + 1);
}
export function cookie(name, value, { secure = false, maxAge } = {}) {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}${maxAge === undefined ? '' : `; Max-Age=${maxAge}`}`;
}
