import crypto from 'node:crypto';
import {
  ConfigError,
  ValidationError,
  createSafeLogger,
  type SafeLogger,
} from '../shared/index.js';
import type {
  IdentityBrowserSessionRecord,
  IdentityRosterMember,
  IdentityStore,
  IdentitySuspensionState,
} from '../storage/index.js';

export interface IdentityServiceConfig {
  readonly initialRosterIds: readonly [number, number];
  readonly githubClientId: string;
  readonly githubClientSecret: string;
  readonly callbackUrl: string;
  readonly githubAuthorizeOrigin?: string;
  readonly githubApiOrigin?: string;
  readonly fetchImpl?: typeof fetch;
  readonly sessionTtlSeconds?: number;
  readonly oauthStateTtlSeconds?: number;
  readonly logger?: SafeLogger;
}

export interface StartSignInResult {
  readonly authorizeUrl: string;
  readonly stateCookie: string;
}

export type CompleteSignInResult =
  | {
      readonly ok: true;
      readonly sessionCookie: string;
      readonly csrfToken: string;
      readonly member: IdentityRosterMember;
    }
  | {
      readonly ok: false;
      readonly statusCode: 400 | 403 | 503;
      readonly reason: string;
      readonly publicMessage: string;
    };

export type ProtectedRequestCheckResult =
  | {
      readonly ok: true;
      readonly session: IdentityBrowserSessionRecord;
    }
  | {
      readonly ok: false;
      readonly statusCode: 401 | 403 | 503;
      readonly reason: string;
      readonly publicMessage: string;
    };

export interface IdentityService {
  readonly initialRosterIds: readonly [number, number];
  startSignIn(): Promise<StartSignInResult>;
  completeSignIn(input: {
    readonly code: string;
    readonly state: string;
    readonly stateCookie: string | undefined;
  }): Promise<CompleteSignInResult>;
  checkProtectedRequest(
    sessionCookie: string | undefined,
  ): Promise<ProtectedRequestCheckResult>;
  signOut(sessionCookie: string | undefined): Promise<void>;
  suspendAdmissions(reason: string): Promise<IdentitySuspensionState>;
}

const DEFAULT_GITHUB_AUTHORIZE_ORIGIN = 'https://github.com';
const DEFAULT_GITHUB_API_ORIGIN = 'https://api.github.com';
const DEFAULT_SESSION_TTL_SECONDS = 86_400;
const DEFAULT_OAUTH_STATE_TTL_SECONDS = 600;

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

function pkceChallenge(verifier: string): string {
  return crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

export function parseInitialRosterIds(
  raw: readonly unknown[],
): readonly [number, number] {
  if (!Array.isArray(raw) || raw.length !== 2) {
    throw new ValidationError(
      'Initial roster must contain exactly two verified numeric GitHub account IDs.',
    );
  }
  const parsed: number[] = [];
  for (const item of raw) {
    if (typeof item === 'number') {
      if (!Number.isSafeInteger(item) || item <= 0) {
        throw new ValidationError(
          'Initial roster entries must be positive safe integer GitHub account IDs.',
        );
      }
      parsed.push(item);
    } else if (typeof item === 'string' && /^[1-9]\d*$/.test(item.trim())) {
      const num = Number(item.trim());
      if (!Number.isSafeInteger(num) || num <= 0) {
        throw new ValidationError(
          'Initial roster entries must be positive safe integer GitHub account IDs.',
        );
      }
      parsed.push(num);
    } else {
      throw new ValidationError(
        'Initial roster entries must be numeric GitHub account IDs, not display names.',
      );
    }
  }
  if (parsed[0] === parsed[1]) {
    throw new ValidationError('Initial roster must contain two distinct GitHub account IDs.');
  }
  return [parsed[0]!, parsed[1]!];
}

function validateHttpsCallbackUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ConfigError('callbackUrl must be a valid HTTPS URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new ConfigError('callbackUrl must use https://.');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new ConfigError('callbackUrl must not contain embedded credentials.');
  }
  return parsed.toString();
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function validateOriginUrl(rawOrigin: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    throw new ConfigError(`${label} must be a valid URL origin.`);
  }
  if (parsed.protocol === 'https:') {
    return parsed.origin;
  }
  if (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname)) {
    return parsed.origin;
  }
  throw new ConfigError(`${label} must use https:// (http:// is allowed only for loopback test peers).`);
}

export function createIdentityService(
  store: IdentityStore,
  config: IdentityServiceConfig,
): IdentityService {
  const initialRosterIds = parseInitialRosterIds(config.initialRosterIds);
  const callbackUrl = validateHttpsCallbackUrl(config.callbackUrl);
  const githubAuthorizeOrigin = validateOriginUrl(
    config.githubAuthorizeOrigin ?? DEFAULT_GITHUB_AUTHORIZE_ORIGIN,
    'githubAuthorizeOrigin',
  );
  const githubApiOrigin = validateOriginUrl(
    config.githubApiOrigin ?? DEFAULT_GITHUB_API_ORIGIN,
    'githubApiOrigin',
  );

  if (!config.githubClientId.trim() || !config.githubClientSecret.trim()) {
    throw new ConfigError('GitHub OAuth client ID and client secret are required.');
  }

  const fetchImpl = config.fetchImpl ?? fetch;
  const sessionTtlSeconds = config.sessionTtlSeconds ?? DEFAULT_SESSION_TTL_SECONDS;
  const oauthStateTtlSeconds = config.oauthStateTtlSeconds ?? DEFAULT_OAUTH_STATE_TTL_SECONDS;
  const logger = config.logger ?? createSafeLogger();

  return {
    initialRosterIds,

    async startSignIn(): Promise<StartSignInResult> {
      const state = randomToken(32);
      const stateCookie = randomToken(32);
      const codeVerifier = randomToken(32);
      const expiresAt = new Date(Date.now() + oauthStateTtlSeconds * 1000).toISOString();

      await store.createOAuthState({
        stateHash: sha256Hex(state),
        cookieHash: sha256Hex(stateCookie),
        codeVerifier,
        expiresAt,
      });

      const authorize = new URL('/login/oauth/authorize', githubAuthorizeOrigin);
      authorize.searchParams.set('client_id', config.githubClientId);
      authorize.searchParams.set('redirect_uri', callbackUrl);
      authorize.searchParams.set('state', state);
      authorize.searchParams.set('code_challenge', pkceChallenge(codeVerifier));
      authorize.searchParams.set('code_challenge_method', 'S256');
      authorize.searchParams.set('scope', 'read:user');

      return {
        authorizeUrl: authorize.toString(),
        stateCookie,
      };
    },

    async completeSignIn(input): Promise<CompleteSignInResult> {
      const code = input.code.trim();
      const state = input.state.trim();
      const stateCookie = input.stateCookie?.trim();

      if (!code || !state || !stateCookie) {
        return {
          ok: false,
          statusCode: 400,
          reason: 'missing_oauth_parameters',
          publicMessage: 'Sign-in request is incomplete or missing verification state.',
        };
      }

      let consumed: { readonly codeVerifier: string } | null;
      try {
        consumed = await store.consumeOAuthState(sha256Hex(state), sha256Hex(stateCookie));
      } catch {
        logger.error('oauth_state_check_failed', { stage: 'consume_state' });
        return {
          ok: false,
          statusCode: 503,
          reason: 'admission_check_failed',
          publicMessage: 'Unable to verify sign-in state.',
        };
      }

      if (!consumed) {
        logger.warn('oauth_state_rejected', { reason: 'invalid_or_replayed_state' });
        return {
          ok: false,
          statusCode: 403,
          reason: 'invalid_oauth_state',
          publicMessage: 'Sign-in state is invalid, expired, or already used.',
        };
      }

      let accessToken: string;
      try {
        const tokenRes = await fetchImpl(`${githubAuthorizeOrigin}/login/oauth/access_token`, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            client_id: config.githubClientId,
            client_secret: config.githubClientSecret,
            code,
            redirect_uri: callbackUrl,
            code_verifier: consumed.codeVerifier,
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!tokenRes.ok) {
          logger.warn('github_token_exchange_failed', { status: tokenRes.status });
          return {
            ok: false,
            statusCode: 403,
            reason: 'token_exchange_failed',
            publicMessage: 'GitHub sign-in verification failed.',
          };
        }
        const tokenPayload = (await tokenRes.json()) as { access_token?: unknown };
        if (typeof tokenPayload.access_token !== 'string' || tokenPayload.access_token.length === 0) {
          logger.warn('github_token_missing');
          return {
            ok: false,
            statusCode: 403,
            reason: 'token_missing',
            publicMessage: 'GitHub sign-in verification failed.',
          };
        }
        accessToken = tokenPayload.access_token;
      } catch {
        logger.error('github_token_exchange_error');
        return {
          ok: false,
          statusCode: 503,
          reason: 'github_peer_unavailable',
          publicMessage: 'GitHub sign-in service is temporarily unavailable.',
        };
      }

      let verifiedId: number;
      let verifiedLogin: string;
      try {
        const userRes = await fetchImpl(`${githubApiOrigin}/user`, {
          method: 'GET',
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${accessToken}`,
            'User-Agent': 'archon-lite-identity',
          },
          signal: AbortSignal.timeout(10_000),
        });
        if (!userRes.ok) {
          logger.warn('github_user_fetch_failed', { status: userRes.status });
          return {
            ok: false,
            statusCode: 403,
            reason: 'user_verification_failed',
            publicMessage: 'GitHub account verification failed.',
          };
        }
        const userPayload = (await userRes.json()) as { id?: unknown; login?: unknown };
        if (
          typeof userPayload.id !== 'number' ||
          !Number.isSafeInteger(userPayload.id) ||
          userPayload.id <= 0
        ) {
          logger.warn('github_user_id_invalid', { reason: 'non_numeric_id' });
          return {
            ok: false,
            statusCode: 403,
            reason: 'invalid_account_id',
            publicMessage: 'Verified numeric GitHub account ID is required.',
          };
        }
        verifiedId = userPayload.id;
        verifiedLogin =
          typeof userPayload.login === 'string' && userPayload.login.trim().length > 0
            ? userPayload.login.trim()
            : `user-${verifiedId}`;
      } catch {
        logger.error('github_user_fetch_error');
        return {
          ok: false,
          statusCode: 503,
          reason: 'github_peer_unavailable',
          publicMessage: 'GitHub account verification is temporarily unavailable.',
        };
      }

      try {
        const admission = await store.admitInitialAccount({
          githubUserId: verifiedId,
          githubLogin: verifiedLogin,
          initialRosterIds,
        });

        if (!admission.admitted) {
          await store
            .appendAuditEvent({
              githubUserId: verifiedId,
              eventType: 'signin_denied',
              message: `Admission denied: ${admission.reason}`,
            })
            .catch(() => undefined);
          logger.warn('signin_denied', {
            githubUserId: verifiedId,
            reason: admission.reason,
          });
          return {
            ok: false,
            statusCode: 403,
            reason: admission.reason,
            publicMessage:
              admission.reason === 'suspended'
                ? 'Admissions are currently suspended.'
                : 'This GitHub account is not admitted to this workspace.',
          };
        }

        const sessionId = crypto.randomUUID();
        const sessionCookie = randomToken(32);
        const csrfToken = randomToken(32);
        const expiresAt = new Date(Date.now() + sessionTtlSeconds * 1000).toISOString();

        await store.createBrowserSession({
          sessionId,
          githubUserId: admission.member.githubUserId,
          githubLogin: admission.member.githubLogin,
          cookieHash: sha256Hex(sessionCookie),
          csrfTokenHash: sha256Hex(csrfToken),
          expiresAt,
        });

        await store.appendAuditEvent({
          githubUserId: admission.member.githubUserId,
          eventType: 'signin_admitted',
          message: `Admitted account ${admission.member.githubUserId}`,
        });

        logger.info('signin_admitted', {
          githubUserId: admission.member.githubUserId,
        });

        return {
          ok: true,
          sessionCookie,
          csrfToken,
          member: admission.member,
        };
      } catch {
        logger.error('admission_persistence_failed', { githubUserId: verifiedId });
        return {
          ok: false,
          statusCode: 503,
          reason: 'admission_check_failed',
          publicMessage: 'Unable to complete account admission check.',
        };
      }
    },

    async checkProtectedRequest(
      sessionCookie: string | undefined,
    ): Promise<ProtectedRequestCheckResult> {
      const token = sessionCookie?.trim();
      if (!token) {
        return {
          ok: false,
          statusCode: 401,
          reason: 'unauthenticated',
          publicMessage: 'Authentication required.',
        };
      }

      try {
        const result = await store.verifyBrowserSession(sha256Hex(token), initialRosterIds);
        if (!result.admitted) {
          const statusCode = result.reason === 'unauthenticated' ? 401 : 403;
          return {
            ok: false,
            statusCode,
            reason: result.reason,
            publicMessage:
              result.reason === 'suspended'
                ? 'Admissions are currently suspended.'
                : 'Authentication or admission check failed.',
          };
        }
        return {
          ok: true,
          session: result.session,
        };
      } catch {
        logger.error('protected_request_admission_check_failed');
        return {
          ok: false,
          statusCode: 503,
          reason: 'admission_check_failed',
          publicMessage: 'Unable to verify account admission.',
        };
      }
    },

    async signOut(sessionCookie: string | undefined): Promise<void> {
      const token = sessionCookie?.trim();
      if (!token) {
        return;
      }
      await store.revokeBrowserSession(sha256Hex(token));
    },

    async suspendAdmissions(reason: string): Promise<IdentitySuspensionState> {
      const state = await store.suspendAdmissions(reason);
      logger.warn('admissions_suspended', { reason });
      return state;
    },
  };
}
