import crypto from 'node:crypto';
import {
  AllowlistDeniedError,
  ConfigError,
  UnauthorizedError,
  ValidationError,
  parseGithubUserId,
  redactOrWithhold,
  type GithubUserId,
  type RedactorFn,
  type SafeLogger,
} from '../shared/index.js';
import type { IdentityStore } from '../storage/index.js';

export interface GitHubSignInConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly callbackUrl: string;
  readonly authorizeBaseUrl?: string;
  readonly apiBaseUrl?: string;
  readonly initialMemberIds: readonly [GithubUserId, GithubUserId];
  readonly sessionTtlSeconds?: number;
  readonly stateTtlSeconds?: number;
  readonly cookieSecure?: boolean;
}

export interface VerifiedGitHubUser {
  readonly githubUserId: GithubUserId;
  readonly githubLogin: string;
}

export interface GitHubVerifier {
  verifyAuthorizationCode(input: {
    readonly code: string;
    readonly codeVerifier: string;
    readonly redirectUri: string;
  }): Promise<VerifiedGitHubUser>;
}

export interface AdmittedMember {
  readonly sessionId: string;
  readonly githubUserId: GithubUserId;
  readonly githubLogin: string;
}

export interface StartSignInResult {
  readonly authorizationUrl: string;
  readonly stateCookieHeader: string;
}

export interface CompleteSignInInput {
  readonly code: string | undefined;
  readonly state: string | undefined;
  readonly cookieHeader: string | undefined;
}

export interface CompleteSignInResult {
  readonly member: AdmittedMember;
  readonly sessionCookieHeader: string;
  readonly clearStateCookieHeader: string;
  readonly returnTo: string;
}

export interface IdentityService {
  initialize(): Promise<void>;
  startSignIn(returnTo?: string): Promise<StartSignInResult>;
  completeSignIn(input: CompleteSignInInput): Promise<CompleteSignInResult>;
  verifyAdmission(cookieHeader: string | undefined): Promise<AdmittedMember>;
  signOut(cookieHeader: string | undefined): Promise<{ readonly clearSessionCookieHeader: string }>;
}

const DEFAULT_AUTHORIZE_BASE = 'https://github.com';
const DEFAULT_API_BASE = 'https://api.github.com';
const DEFAULT_SESSION_TTL_SECONDS = 8 * 60 * 60;
const DEFAULT_STATE_TTL_SECONDS = 10 * 60;
const OAUTH_FETCH_TIMEOUT_MS = 10_000;
const RETURN_TO_BASE_ORIGIN = 'https://archon.invalid';

function hasUnsafeReturnToChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x5c) {
      return true;
    }
  }
  return false;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

function pkceChallenge(verifier: string): string {
  return crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

function sanitizeReturnTo(returnTo: string | undefined): string {
  if (
    !returnTo ||
    !returnTo.startsWith('/') ||
    returnTo.startsWith('//') ||
    hasUnsafeReturnToChar(returnTo)
  ) {
    return '/sessions';
  }
  try {
    const parsed = new URL(returnTo, RETURN_TO_BASE_ORIGIN);
    if (
      parsed.origin !== RETURN_TO_BASE_ORIGIN ||
      !parsed.pathname.startsWith('/') ||
      parsed.pathname.startsWith('//')
    ) {
      return '/sessions';
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return '/sessions';
  }
}

export function parseCookies(cookieHeader: string | undefined): ReadonlyMap<string, string> {
  const cookies = new Map<string, string>();
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key.length > 0 && !cookies.has(key)) {
      cookies.set(key, val);
    }
  }
  return cookies;
}

function buildCookieHeader(options: {
  readonly name: string;
  readonly value: string;
  readonly maxAge: number;
  readonly secure: boolean;
}): string {
  const parts = [
    `${options.name}=${options.value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${options.maxAge}`,
  ];
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export interface GitHubOAuthVerifierOptions {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly authorizeBaseUrl?: string;
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly redactor?: RedactorFn;
}

export function createGitHubOAuthVerifier(options: GitHubOAuthVerifierOptions): GitHubVerifier {
  const authorizeBase = (options.authorizeBaseUrl ?? DEFAULT_AUTHORIZE_BASE).replace(/\/+$/, '');
  const apiBase = (options.apiBaseUrl ?? DEFAULT_API_BASE).replace(/\/+$/, '');
  const fetchFn = options.fetchImpl ?? fetch;

  return {
    async verifyAuthorizationCode(input): Promise<VerifiedGitHubUser> {
      let tokenResponse: Response;
      try {
        tokenResponse = await fetchFn(`${authorizeBase}/login/oauth/access_token`, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'User-Agent': 'archon-lite',
          },
          body: JSON.stringify({
            client_id: options.clientId,
            client_secret: options.clientSecret,
            code: input.code,
            redirect_uri: input.redirectUri,
            code_verifier: input.codeVerifier,
          }),
          signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
        });
      } catch (err) {
        const raw = err instanceof Error ? err.message : 'GitHub token exchange failed';
        const safe = redactOrWithhold(raw, options.redactor);
        throw new UnauthorizedError(`GitHub sign-in verification failed: ${safe.text}`);
      }

      if (!tokenResponse.ok) {
        const body = await tokenResponse.text().catch(() => '');
        const safe = redactOrWithhold(body || `HTTP ${tokenResponse.status}`, options.redactor);
        throw new UnauthorizedError(`GitHub token exchange rejected: ${safe.text}`);
      }

      let tokenPayload: unknown;
      try {
        tokenPayload = await tokenResponse.json();
      } catch {
        throw new UnauthorizedError('GitHub token response was not valid JSON.');
      }

      if (
        !tokenPayload ||
        typeof tokenPayload !== 'object' ||
        typeof (tokenPayload as { access_token?: unknown }).access_token !== 'string' ||
        (tokenPayload as { access_token: string }).access_token.trim().length === 0
      ) {
        const errDesc =
          tokenPayload &&
          typeof tokenPayload === 'object' &&
          typeof (tokenPayload as { error_description?: unknown }).error_description === 'string'
            ? (tokenPayload as { error_description: string }).error_description
            : 'missing access token';
        const safe = redactOrWithhold(errDesc, options.redactor);
        throw new UnauthorizedError(`GitHub sign-in verification failed: ${safe.text}`);
      }

      const accessToken = (tokenPayload as { access_token: string }).access_token;

      let userResponse: Response;
      try {
        userResponse = await fetchFn(`${apiBase}/user`, {
          method: 'GET',
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${accessToken}`,
            'User-Agent': 'archon-lite',
          },
          signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
        });
      } catch (err) {
        const raw = err instanceof Error ? err.message : 'GitHub user lookup failed';
        const safe = redactOrWithhold(raw, options.redactor);
        throw new UnauthorizedError(`GitHub identity verification failed: ${safe.text}`);
      }

      if (!userResponse.ok) {
        const body = await userResponse.text().catch(() => '');
        const safe = redactOrWithhold(body || `HTTP ${userResponse.status}`, options.redactor);
        throw new UnauthorizedError(`GitHub user verification rejected: ${safe.text}`);
      }

      let userPayload: unknown;
      try {
        userPayload = await userResponse.json();
      } catch {
        throw new UnauthorizedError('GitHub user response was not valid JSON.');
      }

      if (!userPayload || typeof userPayload !== 'object') {
        throw new UnauthorizedError('GitHub user response was malformed.');
      }

      const rawId = (userPayload as { id?: unknown }).id;
      const rawLogin = (userPayload as { login?: unknown }).login;
      if (typeof rawId !== 'number' || typeof rawLogin !== 'string' || rawLogin.trim().length === 0) {
        throw new UnauthorizedError('GitHub user response lacked verified numeric id or login.');
      }

      let githubUserId: GithubUserId;
      try {
        githubUserId = parseGithubUserId(rawId);
      } catch {
        throw new UnauthorizedError('GitHub user response contained an invalid numeric id.');
      }

      return {
        githubUserId,
        githubLogin: rawLogin.trim(),
      };
    },
  };
}

export interface CreateIdentityServiceOptions {
  readonly config: GitHubSignInConfig;
  readonly store: IdentityStore;
  readonly verifier?: GitHubVerifier;
  readonly logger?: SafeLogger;
  readonly redactor?: RedactorFn;
}

export function createIdentityService(options: CreateIdentityServiceOptions): IdentityService {
  const { config, store } = options;

  if (!config.clientId.trim() || !config.clientSecret.trim()) {
    throw new ConfigError('GitHub sign-in requires non-empty clientId and clientSecret.');
  }
  let callbackUrl: URL;
  try {
    callbackUrl = new URL(config.callbackUrl);
  } catch {
    throw new ConfigError('GitHub sign-in callbackUrl must be a valid URL.');
  }
  if (callbackUrl.protocol !== 'https:' && callbackUrl.protocol !== 'http:') {
    throw new ConfigError('GitHub sign-in callbackUrl must use http or https.');
  }

  const [firstId, secondId] = config.initialMemberIds;
  const id1 = parseGithubUserId(firstId);
  const id2 = parseGithubUserId(secondId);
  if (id1 === id2) {
    throw new ValidationError('Initial two-ID roster must contain two distinct GitHub IDs.');
  }

  const authorizeBase = (config.authorizeBaseUrl ?? DEFAULT_AUTHORIZE_BASE).replace(/\/+$/, '');
  const sessionTtlSeconds = config.sessionTtlSeconds ?? DEFAULT_SESSION_TTL_SECONDS;
  const stateTtlSeconds = config.stateTtlSeconds ?? DEFAULT_STATE_TTL_SECONDS;
  const cookieSecure = config.cookieSecure ?? callbackUrl.protocol === 'https:';
  const sessionCookieName = cookieSecure ? '__Host-archon_session' : 'archon_session';
  const stateCookieName = cookieSecure ? '__Host-archon_oauth_state' : 'archon_oauth_state';

  const verifier =
    options.verifier ??
    createGitHubOAuthVerifier({
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      authorizeBaseUrl: config.authorizeBaseUrl,
      apiBaseUrl: config.apiBaseUrl,
      redactor: options.redactor,
    });

  return {
    async initialize(): Promise<void> {
      await store.ensureSchema();
      await store.seedInitialRoster([id1, id2]);
    },

    async startSignIn(returnTo?: string): Promise<StartSignInResult> {
      const state = randomToken(32);
      const stateCookie = randomToken(32);
      const codeVerifier = randomToken(32);
      const safeReturnTo = sanitizeReturnTo(returnTo);
      const expiresAt = new Date(Date.now() + stateTtlSeconds * 1000);

      await store.createOAuthState({
        stateHash: sha256Hex(state),
        cookieHash: sha256Hex(stateCookie),
        codeVerifier,
        returnTo: safeReturnTo,
        expiresAt,
      });

      const authorizeUrl = new URL(`${authorizeBase}/login/oauth/authorize`);
      authorizeUrl.searchParams.set('client_id', config.clientId);
      authorizeUrl.searchParams.set('redirect_uri', config.callbackUrl);
      authorizeUrl.searchParams.set('state', state);
      authorizeUrl.searchParams.set('code_challenge', pkceChallenge(codeVerifier));
      authorizeUrl.searchParams.set('code_challenge_method', 'S256');

      return {
        authorizationUrl: authorizeUrl.toString(),
        stateCookieHeader: buildCookieHeader({
          name: stateCookieName,
          value: stateCookie,
          maxAge: stateTtlSeconds,
          secure: cookieSecure,
        }),
      };
    },

    async completeSignIn(input: CompleteSignInInput): Promise<CompleteSignInResult> {
      const code = input.code?.trim();
      const state = input.state?.trim();
      const cookies = parseCookies(input.cookieHeader);
      const stateCookie = cookies.get(stateCookieName)?.trim();

      if (!code || !state || !stateCookie) {
        options.logger?.warn('identity.callback.invalid', 'Missing OAuth code, state, or state cookie.');
        throw new UnauthorizedError('Sign-in verification failed: invalid or missing OAuth state.');
      }

      const consumed = await store.consumeOAuthState(sha256Hex(state), sha256Hex(stateCookie));
      if (!consumed) {
        options.logger?.warn('identity.callback.state_rejected', 'OAuth state was invalid, expired, or already used.');
        throw new UnauthorizedError('Sign-in verification failed: state is invalid or expired.');
      }

      const verifiedUser = await verifier.verifyAuthorizationCode({
        code,
        codeVerifier: consumed.codeVerifier,
        redirectUri: config.callbackUrl,
      });

      const admitted = await store.isMemberAdmitted(verifiedUser.githubUserId);
      if (!admitted) {
        options.logger?.warn(
          'identity.admission.denied',
          `GitHub account ${verifiedUser.githubUserId} is not in the admitted roster.`,
        );
        throw new AllowlistDeniedError('Account is not admitted to this workspace.');
      }

      const sessionId = crypto.randomUUID();
      const sessionToken = randomToken(32);
      const expiresAt = new Date(Date.now() + sessionTtlSeconds * 1000);

      await store.createBrowserSession({
        sessionId,
        githubUserId: verifiedUser.githubUserId,
        githubLogin: verifiedUser.githubLogin,
        cookieHash: sha256Hex(sessionToken),
        expiresAt,
      });

      options.logger?.info(
        'identity.signin.admitted',
        `Admitted verified GitHub account ${verifiedUser.githubUserId}.`,
      );

      return {
        member: {
          sessionId,
          githubUserId: verifiedUser.githubUserId,
          githubLogin: verifiedUser.githubLogin,
        },
        sessionCookieHeader: buildCookieHeader({
          name: sessionCookieName,
          value: sessionToken,
          maxAge: sessionTtlSeconds,
          secure: cookieSecure,
        }),
        clearStateCookieHeader: buildCookieHeader({
          name: stateCookieName,
          value: '',
          maxAge: 0,
          secure: cookieSecure,
        }),
        returnTo: consumed.returnTo,
      };
    },

    async verifyAdmission(cookieHeader: string | undefined): Promise<AdmittedMember> {
      const cookies = parseCookies(cookieHeader);
      const sessionToken = cookies.get(sessionCookieName)?.trim();
      if (!sessionToken) {
        throw new UnauthorizedError('Sign-in required.');
      }

      const session = await store.findActiveBrowserSession(sha256Hex(sessionToken));
      if (!session) {
        throw new UnauthorizedError('Session is invalid or expired.');
      }

      // Check Identity's committed PostgreSQL roster on every protected request.
      const admitted = await store.isMemberAdmitted(session.githubUserId);
      if (!admitted) {
        options.logger?.warn(
          'identity.admission.revoked',
          `Account ${session.githubUserId} is no longer admitted to this workspace.`,
        );
        throw new AllowlistDeniedError('Account is not admitted to this workspace.');
      }

      return {
        sessionId: session.sessionId,
        githubUserId: session.githubUserId,
        githubLogin: session.githubLogin,
      };
    },

    async signOut(
      cookieHeader: string | undefined,
    ): Promise<{ readonly clearSessionCookieHeader: string }> {
      const cookies = parseCookies(cookieHeader);
      const sessionToken = cookies.get(sessionCookieName)?.trim();
      if (sessionToken) {
        await store.revokeBrowserSession(sha256Hex(sessionToken));
      }
      return {
        clearSessionCookieHeader: buildCookieHeader({
          name: sessionCookieName,
          value: '',
          maxAge: 0,
          secure: cookieSecure,
        }),
      };
    },
  };
}
