import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { GitHubClient, type DeviceAuthorization, type GitHubAccount, type TokenPoll } from './github.js';
import { redactedLogger } from './redaction.js';
import { IdentityStore, identityDatabaseConfig, readConfigFile, sessionDays, type Member } from './store.js';

export type { Member } from './store.js';

/** The GitHub calls Identity needs; tests may substitute a fake GitHub. */
export type GitHubSignIn = {
  startDeviceFlow(): Promise<DeviceAuthorization>;
  pollToken(deviceCode: string): Promise<TokenPoll>;
  account(token: string): Promise<GitHubAccount>;
};

export type SignInProgress =
  | { status: 'pending'; userCode: string; verificationUri: string; refreshSeconds: number }
  | { status: 'signed-in'; sessionToken: string; maxAge: number }
  | { status: 'not-admitted' }
  | { status: 'failed' };

type PendingSignIn = {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  interval: number;
  nextPollAt: number;
  polling: Promise<SignInProgress> | null;
  /** The browser that started this sign-in, so signing that browser out cancels it. */
  browserId: string | null;
};

export type IdentityOptions = {
  store: IdentityStore;
  github: GitHubSignIn;
  log?: (line: string) => void;
  now?: () => number;
};

const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const maxPendingSignIns = 100;
export const sessionMaxAge = sessionDays * 24 * 60 * 60;

function newToken(): string {
  return randomBytes(32).toString('base64url');
}

function key(token: string): string {
  return createHash('sha256').update(token).digest('base64url');
}

/** Web → Identity → GitHub. Admits by verified GitHub account ID and owns browser sign-in state. */
export class Identity {
  private readonly pending = new Map<string, PendingSignIn>();
  /** Starts waiting for GitHub; each holds a pending slot so overlapping starts cannot exceed the limit. */
  private starting = 0;
  private readonly log: (message: string, secrets?: readonly string[]) => void;
  private readonly now: () => number;

  constructor(private readonly options: IdentityOptions) {
    this.log = redactedLogger(options.log);
    this.now = options.now ?? Date.now;
  }

  /**
   * Starts GitHub's device flow; the returned token binds the pending sign-in to this browser.
   * A browser's earlier pending sign-in, if any, is cancelled so restarting never takes another slot.
   * `browserId` identifies the browser across all its tabs, so sign-out can cancel every sign-in it started.
   */
  async beginSignIn(previousBrowserToken?: string, browserId?: string): Promise<{ browserToken: string; maxAge: number }> {
    if (previousBrowserToken) this.cancelSignIn(previousBrowserToken);
    const now = this.now();
    for (const [id, entry] of this.pending) if (entry.expiresAt <= now) this.pending.delete(id);
    if (this.pending.size + this.starting >= maxPendingSignIns) throw new Error('too many pending sign-ins');
    let device: DeviceAuthorization;
    this.starting += 1;
    try {
      device = await this.options.github.startDeviceFlow();
    } catch (error) {
      this.log(`identity: sign-in could not start: ${String(error)}`);
      throw new Error('sign-in could not start');
    } finally {
      this.starting -= 1;
    }
    const browserToken = newToken();
    this.pending.set(key(browserToken), {
      deviceCode: device.deviceCode,
      userCode: device.userCode,
      verificationUri: device.verificationUri,
      expiresAt: now + device.expiresIn * 1000,
      interval: device.interval,
      nextPollAt: now,
      polling: null,
      browserId: browserId && tokenPattern.test(browserId) ? browserId : null
    });
    return { browserToken, maxAge: device.expiresIn };
  }

  /** Checks GitHub at most once per interval and returns what the browser should see next. */
  async continueSignIn(browserToken: string): Promise<SignInProgress> {
    if (!tokenPattern.test(browserToken)) return { status: 'failed' };
    const id = key(browserToken);
    const entry = this.pending.get(id);
    if (!entry || entry.expiresAt <= this.now()) {
      this.pending.delete(id);
      return { status: 'failed' };
    }
    if (entry.polling) return entry.polling;
    if (this.now() < entry.nextPollAt) return this.view(entry);
    entry.polling = this.poll(id, entry).finally(() => { entry.polling = null; });
    return entry.polling;
  }

  /** Forgets this browser's pending sign-in, so it can no longer complete. */
  private cancelSignIn(browserToken: string): void {
    this.pending.delete(key(browserToken));
  }

  async authenticate(sessionToken: string): Promise<Member | null> {
    if (!tokenPattern.test(sessionToken)) return null;
    return this.options.store.sessionMember(sessionToken);
  }

  /** A per-session value that a page from another site cannot read, required to sign out. */
  signOutToken(sessionToken: string): string {
    return createHmac('sha256', sessionToken).update('archon-lite sign-out').digest('base64url');
  }

  /**
   * Ends this browser's sessions. Every sign-in the browser started, in any tab, is cancelled first, so one
   * still finishing cannot sign the browser back in; sessions it already saved for this browser are deleted too.
   */
  async signOut(sessionToken: string, proof: string, pendingBrowserToken?: string, browserId?: string): Promise<boolean> {
    if (!tokenPattern.test(sessionToken)) return false;
    const expected = Buffer.from(this.signOutToken(sessionToken));
    const actual = Buffer.from(proof);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return false;
    if (pendingBrowserToken) this.cancelSignIn(pendingBrowserToken);
    const browser = browserId && tokenPattern.test(browserId) ? browserId : null;
    if (browser) for (const [id, entry] of this.pending) if (entry.browserId === browser) this.pending.delete(id);
    await this.options.store.deleteSession(sessionToken, browser);
    return true;
  }

  private view(entry: PendingSignIn): SignInProgress {
    return {
      status: 'pending',
      userCode: entry.userCode,
      verificationUri: entry.verificationUri,
      refreshSeconds: Math.max(1, Math.ceil((entry.nextPollAt - this.now()) / 1000), entry.interval)
    };
  }

  /** Polls GitHub once. A refresh meanwhile joins this poll; the entry is removed only once it is decided. */
  private async poll(id: string, entry: PendingSignIn): Promise<SignInProgress> {
    let token: string | undefined;
    let done = true;
    try {
      const result = await this.options.github.pollToken(entry.deviceCode);
      switch (result.status) {
        case 'pending':
        case 'slow-down':
          if (result.status === 'slow-down') entry.interval = Math.max(entry.interval + 5, result.interval);
          entry.nextPollAt = this.now() + entry.interval * 1000;
          done = false;
          return this.view(entry);
        case 'denied':
        case 'expired':
          this.log(`identity: sign-in ended at GitHub: ${result.status}`);
          return { status: 'failed' };
        case 'token':
          token = result.token;
      }
      const account = await this.options.github.account(token);
      if (this.pending.get(id) !== entry) return { status: 'failed' }; // cancelled by sign-out meanwhile
      const sessionToken = newToken();
      if (await this.options.store.createSession(sessionToken, account.id, account.login, entry.browserId)) {
        if (this.pending.get(id) !== entry) {
          // Signed out while the session was being saved: revoke it instead of handing it over.
          await this.options.store.deleteSession(sessionToken);
          return { status: 'failed' };
        }
        this.log(`identity: signed in GitHub account ${account.id}`);
        return { status: 'signed-in', sessionToken, maxAge: sessionMaxAge };
      }
      this.log(`identity: GitHub account ${account.id} is not admitted`);
      return { status: 'not-admitted' };
    } catch (error) {
      this.log(`identity: sign-in failed: ${String(error)}`, token ? [token, entry.deviceCode] : [entry.deviceCode]);
      return { status: 'failed' };
    } finally {
      if (done && this.pending.get(id) === entry) this.pending.delete(id);
    }
  }
}

/** Builds Identity from deployment settings. Throws without revealing values when they are missing. */
export function identityFromEnvironment(env: NodeJS.ProcessEnv): Identity {
  const clientId = readConfigFile(env.GITHUB_CLIENT_ID_FILE, 'GITHUB_CLIENT_ID_FILE');
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(clientId)) throw new Error('GITHUB_CLIENT_ID_FILE is invalid');
  return new Identity({
    store: IdentityStore.fromConfig(identityDatabaseConfig(env)),
    github: new GitHubClient(clientId)
  });
}

export { GitHubClient };
