import type { GithubUserId } from '../schemas.js';

export interface StartOAuthLoginInput {
  readonly requestedOrigin: string;
  readonly returnTo?: string;
}

export interface StartOAuthLoginResult {
  readonly authorizationUrl: string;
  readonly stateCookieHeader: string;
  readonly expiresAt: string;
}

export interface CompleteOAuthCallbackInput {
  readonly requestedOrigin: string;
  readonly code: string;
  readonly state: string;
  readonly stateCookieValue?: string;
  readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
}

export interface AuthenticatedBrowserSession {
  readonly browserSessionId: string;
  readonly githubUserId: GithubUserId;
  readonly githubLogin: string;
  readonly csrfToken: string;
  readonly authEpoch: number;
  readonly expiresAt: string;
}

export interface CompleteOAuthCallbackResult {
  readonly session: AuthenticatedBrowserSession;
  readonly sessionCookieHeader: string;
  readonly csrfCookieHeader: string;
  readonly clearStateCookieHeader: string;
}

export interface AuthWebPort {
  startOAuthLogin(input: StartOAuthLoginInput): Promise<StartOAuthLoginResult>;
  completeOAuthCallback(input: CompleteOAuthCallbackInput): Promise<CompleteOAuthCallbackResult>;
  authenticateSessionCookie(
    cookieHeader: string | undefined,
    headers?: Readonly<Record<string, string | string[] | undefined>>,
  ): Promise<AuthenticatedBrowserSession>;
  verifyCsrfToken(
    session: AuthenticatedBrowserSession,
    csrfHeaderToken: string | undefined,
  ): Promise<void>;
  invalidateSessionsAndCapabilities(options?: {
    readonly browserSessionId?: string;
    readonly githubUserId?: GithubUserId;
    readonly invalidateAll?: boolean;
  }): Promise<void>;
  validateCliDevMode(
    bindHost: string,
    bindPort: number,
    headers: Readonly<Record<string, string | string[] | undefined>>,
  ): Promise<AuthenticatedBrowserSession>;
}
