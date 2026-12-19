import crypto from 'node:crypto';
import http from 'node:http';
import type { GitHubOAuthClient, IdentityStore } from '../identity/index.js';
import {
  WITHHELD_PLACEHOLDER,
  redactForOutput,
  type RedactedLogger,
  type RedactionGateOptions,
} from '../redaction/index.js';
import {
  renderErrorPage,
  renderSessionsEntryPage,
  renderSignInPage,
} from './sessions-page.js';

export const SESSION_COOKIE_NAME = 'archon_session';
export const OAUTH_STATE_COOKIE_NAME = 'archon_oauth_state';

export interface AppServerDeps {
  readonly identityStore: IdentityStore;
  readonly oauthClient: GitHubOAuthClient;
  readonly logger: RedactedLogger;
  readonly redactionOptions?: RedactionGateOptions;
  readonly secureCookies?: boolean;
}

function parseCookies(cookieHeader: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!cookieHeader) {
    return cookies;
  }
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) {
      continue;
    }
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name.length > 0) {
      cookies.set(name, value);
    }
  }
  return cookies;
}

function formatCookie(
  name: string,
  value: string,
  options: { readonly secure: boolean; readonly maxAgeSeconds: number },
): string {
  const parts = [
    `${name}=${value}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${options.maxAgeSeconds}`,
  ];
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function sendRedactedResponse(
  res: http.ServerResponse,
  statusCode: number,
  contentType: string,
  body: string,
  redactionOptions?: RedactionGateOptions,
  extraHeaders?: Record<string, string | string[]>,
): void {
  const outcome = redactForOutput(body, redactionOptions);
  const effectiveStatus = outcome.withheld && statusCode < 500 ? 500 : statusCode;
  const effectiveContentType = outcome.withheld
    ? 'text/plain; charset=utf-8'
    : contentType;
  const payload = outcome.withheld ? WITHHELD_PLACEHOLDER : outcome.output;

  const headers: Record<string, string | string[]> = {
    'Content-Type': effectiveContentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(extraHeaders ?? {}),
  };

  res.writeHead(effectiveStatus, headers);
  res.end(payload);
}

function sendRedirect(
  res: http.ServerResponse,
  location: string,
  cookies?: string[],
): void {
  const headers: Record<string, string | string[]> = {
    Location: location,
    'Cache-Control': 'no-store',
  };
  if (cookies && cookies.length > 0) {
    headers['Set-Cookie'] = cookies;
  }
  res.writeHead(302, headers);
  res.end();
}

function isProtectedPath(pathname: string): boolean {
  return (
    pathname === '/sessions' ||
    pathname.startsWith('/sessions/') ||
    pathname === '/api' ||
    pathname.startsWith('/api/')
  );
}

export function createAppServer(deps: AppServerDeps): http.Server {
  const secureCookies = deps.secureCookies ?? false;

  const handleRequest = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> => {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = url.pathname;
    const cookies = parseCookies(req.headers.cookie);

    if (method === 'GET' && pathname === '/healthz') {
      sendRedactedResponse(
        res,
        200,
        'application/json; charset=utf-8',
        JSON.stringify({ status: 'ok' }),
        deps.redactionOptions,
      );
      return;
    }

    if (method === 'GET' && pathname === '/') {
      const token = cookies.get(SESSION_COOKIE_NAME);
      if (token) {
        const session = await deps.identityStore.resolveAdmittedSession(token);
        if (session.status === 'admitted') {
          sendRedirect(res, '/sessions');
          return;
        }
      }
      sendRedactedResponse(
        res,
        200,
        'text/html; charset=utf-8',
        renderSignInPage(),
        deps.redactionOptions,
      );
      return;
    }

    if (method === 'GET' && pathname === '/auth/github/start') {
      const state = await deps.identityStore.createOAuthState();
      const authorizeUrl = deps.oauthClient.buildAuthorizeUrl(state);
      const stateCookie = formatCookie(OAUTH_STATE_COOKIE_NAME, state, {
        secure: secureCookies,
        maxAgeSeconds: 600,
      });
      sendRedirect(res, authorizeUrl, [stateCookie]);
      return;
    }

    if (method === 'GET' && pathname === '/auth/github/callback') {
      const code = url.searchParams.get('code') ?? '';
      const state = url.searchParams.get('state') ?? '';
      const stateCookieValue = cookies.get(OAUTH_STATE_COOKIE_NAME) ?? '';
      const clearStateCookie = formatCookie(OAUTH_STATE_COOKIE_NAME, '', {
        secure: secureCookies,
        maxAgeSeconds: 0,
      });

      if (
        code.length === 0 ||
        state.length === 0 ||
        stateCookieValue.length === 0 ||
        !timingSafeEqualStrings(state, stateCookieValue)
      ) {
        deps.logger.warn('auth.github.callback_invalid_state', 'OAuth state mismatch or missing code.');
        sendRedactedResponse(
          res,
          400,
          'text/html; charset=utf-8',
          renderErrorPage('Sign-in failed', 'Invalid or expired sign-in state.'),
          deps.redactionOptions,
          { 'Set-Cookie': clearStateCookie },
        );
        return;
      }

      const stateConsumed = await deps.identityStore.consumeOAuthState(state);
      if (!stateConsumed) {
        deps.logger.warn('auth.github.callback_replayed_state', 'OAuth state expired or already used.');
        sendRedactedResponse(
          res,
          400,
          'text/html; charset=utf-8',
          renderErrorPage('Sign-in failed', 'Sign-in state expired or was already used.'),
          deps.redactionOptions,
          { 'Set-Cookie': clearStateCookie },
        );
        return;
      }

      try {
        const token = await deps.oauthClient.exchangeCodeForToken(code);
        const verifiedAccount = await deps.oauthClient.fetchVerifiedAccount(token.accessToken);
        const admitted = await deps.identityStore.isAdmitted(verifiedAccount.githubAccountId);

        if (!admitted) {
          deps.logger.warn(
            'auth.github.denied',
            `Denied sign-in for non-roster GitHub account ID ${verifiedAccount.githubAccountId}.`,
          );
          const clearSessionCookie = formatCookie(SESSION_COOKIE_NAME, '', {
            secure: secureCookies,
            maxAgeSeconds: 0,
          });
          sendRedactedResponse(
            res,
            403,
            'text/html; charset=utf-8',
            renderErrorPage(
              'Access denied',
              'This GitHub account is not admitted to this workspace.',
            ),
            deps.redactionOptions,
            { 'Set-Cookie': [clearStateCookie, clearSessionCookie] },
          );
          return;
        }

        await deps.identityStore.storeUserCredential({
          githubAccountId: verifiedAccount.githubAccountId,
          accessToken: token.accessToken,
          scope: token.scope,
        });

        const session = await deps.identityStore.createBrowserSession({
          githubAccountId: verifiedAccount.githubAccountId,
          githubLogin: verifiedAccount.login,
        });

        const sessionCookie = formatCookie(SESSION_COOKIE_NAME, session.sessionToken, {
          secure: secureCookies,
          maxAgeSeconds: 12 * 60 * 60,
        });

        deps.logger.info(
          'auth.github.admitted',
          `Admitted GitHub account ID ${verifiedAccount.githubAccountId} signed in.`,
        );
        sendRedirect(res, '/sessions', [clearStateCookie, sessionCookie]);
        return;
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : String(err);
        deps.logger.error('auth.github.callback_error', `GitHub sign-in error: ${detail}`);
        sendRedactedResponse(
          res,
          502,
          'text/html; charset=utf-8',
          renderErrorPage('Sign-in failed', `GitHub sign-in error: ${detail}`),
          deps.redactionOptions,
          { 'Set-Cookie': clearStateCookie },
        );
        return;
      }
    }

    if (method === 'POST' && pathname === '/auth/sign-out') {
      const token = cookies.get(SESSION_COOKIE_NAME);
      if (token) {
        await deps.identityStore.deleteBrowserSession(token);
      }
      const clearSessionCookie = formatCookie(SESSION_COOKIE_NAME, '', {
        secure: secureCookies,
        maxAgeSeconds: 0,
      });
      sendRedirect(res, '/', [clearSessionCookie]);
      return;
    }

    if (isProtectedPath(pathname)) {
      const token = cookies.get(SESSION_COOKIE_NAME);
      if (!token) {
        sendRedactedResponse(
          res,
          401,
          'text/html; charset=utf-8',
          renderErrorPage(
            'Sign in required',
            'Sign in with an admitted GitHub account to access Sessions.',
          ),
          deps.redactionOptions,
        );
        return;
      }

      const resolution = await deps.identityStore.resolveAdmittedSession(token);
      if (resolution.status === 'missing_or_expired') {
        const clearSessionCookie = formatCookie(SESSION_COOKIE_NAME, '', {
          secure: secureCookies,
          maxAgeSeconds: 0,
        });
        sendRedactedResponse(
          res,
          401,
          'text/html; charset=utf-8',
          renderErrorPage(
            'Sign in required',
            'Your session has expired. Please sign in again.',
          ),
          deps.redactionOptions,
          { 'Set-Cookie': clearSessionCookie },
        );
        return;
      }

      if (resolution.status === 'not_admitted') {
        deps.logger.warn(
          'auth.protected.not_admitted',
          `Refused protected request for non-admitted account ID ${resolution.githubAccountId}.`,
        );
        const clearSessionCookie = formatCookie(SESSION_COOKIE_NAME, '', {
          secure: secureCookies,
          maxAgeSeconds: 0,
        });
        sendRedactedResponse(
          res,
          403,
          'text/html; charset=utf-8',
          renderErrorPage(
            'Access denied',
            'This GitHub account is not admitted to this workspace.',
          ),
          deps.redactionOptions,
          { 'Set-Cookie': clearSessionCookie },
        );
        return;
      }

      if (method === 'GET' && pathname === '/sessions') {
        sendRedactedResponse(
          res,
          200,
          'text/html; charset=utf-8',
          renderSessionsEntryPage({
            githubAccountId: resolution.githubAccountId,
            githubLogin: resolution.githubLogin,
          }),
          deps.redactionOptions,
        );
        return;
      }

      sendRedactedResponse(
        res,
        404,
        'text/html; charset=utf-8',
        renderErrorPage('Not found', 'The requested Sessions resource does not exist.'),
        deps.redactionOptions,
      );
      return;
    }

    sendRedactedResponse(
      res,
      404,
      'text/html; charset=utf-8',
      renderErrorPage('Not found', 'The requested page does not exist.'),
      deps.redactionOptions,
    );
  };

  return http.createServer((req, res) => {
    void handleRequest(req, res).catch((err: unknown) => {
      const detail = err instanceof Error ? err.message : String(err);
      deps.logger.error('web.unhandled_error', `Unhandled server error: ${detail}`);
      if (!res.headersSent) {
        sendRedactedResponse(
          res,
          500,
          'text/plain; charset=utf-8',
          'Internal server error',
          deps.redactionOptions,
        );
      } else {
        res.end();
      }
    });
  });
}
