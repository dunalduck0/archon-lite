import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  ArchonError,
  createSafeLogger,
  redactOrWithhold,
  type RedactorFn,
  type SafeLogger,
} from '../shared/index.js';
import type { AdmittedMember, IdentityService } from '../auth/index.js';

export interface WebServerOptions {
  readonly identity: IdentityService;
  readonly logger?: SafeLogger;
  readonly redactor?: RedactorFn;
}

export interface WebServerHandle {
  readonly server: http.Server;
  listen(port?: number, host?: string): Promise<{ readonly host: string; readonly port: number; readonly baseUrl: string }>;
  close(): Promise<void>;
}

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
};

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function sendHtml(
  res: ServerResponse,
  statusCode: number,
  body: string,
  extraHeaders?: Readonly<Record<string, string | readonly string[]>>,
): void {
  const headers: Record<string, string | string[]> = {
    ...SECURITY_HEADERS,
    'Content-Type': 'text/html; charset=utf-8',
  };
  if (extraHeaders) {
    for (const [key, val] of Object.entries(extraHeaders)) {
      headers[key] = typeof val === 'string' ? val : [...val];
    }
  }
  res.writeHead(statusCode, headers);
  res.end(body);
}

function sendRedirect(
  res: ServerResponse,
  location: string,
  cookies?: readonly string[],
): void {
  const headers: Record<string, string | string[]> = {
    ...SECURITY_HEADERS,
    Location: location,
  };
  if (cookies && cookies.length > 0) {
    headers['Set-Cookie'] = [...cookies];
  }
  res.writeHead(302, headers);
  res.end();
}

function renderLoginPage(): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head><meta charset="utf-8"><title>Sign in — Archon-Lite</title></head>',
    '<body>',
    '  <main>',
    '    <h1>Archon-Lite</h1>',
    '    <p>Sign in with your admitted GitHub account to open Sessions.</p>',
    '    <p><a href="/auth/github/start">Sign in with GitHub</a></p>',
    '  </main>',
    '</body>',
    '</html>',
  ].join('\n');
}

function renderSessionsPage(member: AdmittedMember, redactor?: RedactorFn): string {
  const safeLogin = redactOrWithhold(member.githubLogin, redactor).text;
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head><meta charset="utf-8"><title>Sessions — Archon-Lite</title></head>',
    '<body>',
    '  <header>',
    '    <h1>Sessions</h1>',
    `    <p data-member-id="${escapeHtml(String(member.githubUserId))}">Signed in as ${escapeHtml(safeLogin)} (#${escapeHtml(String(member.githubUserId))})</p>`,
    '    <form method="post" action="/logout"><button type="submit">Sign out</button></form>',
    '  </header>',
    '  <main id="sessions-surface">',
    '    <p>No sessions yet.</p>',
    '  </main>',
    '</body>',
    '</html>',
  ].join('\n');
}

function renderErrorPage(title: string, message: string): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    `<head><meta charset="utf-8"><title>${escapeHtml(title)} — Archon-Lite</title></head>`,
    '<body>',
    '  <main>',
    `    <h1>${escapeHtml(title)}</h1>`,
    `    <p>${escapeHtml(message)}</p>`,
    '    <p><a href="/login">Return to sign in</a></p>',
    '  </main>',
    '</body>',
    '</html>',
  ].join('\n');
}

export function createWebServer(options: WebServerOptions): WebServerHandle {
  const { identity, redactor } = options;
  const logger =
    options.logger ??
    createSafeLogger(() => undefined, redactor);

  const sendSafeError = (
    res: ServerResponse,
    statusCode: number,
    title: string,
    rawMessage: string,
    logEvent: string,
  ): void => {
    const safe = redactOrWithhold(rawMessage, redactor);
    logger.error(logEvent, rawMessage);
    sendHtml(res, statusCode, renderErrorPage(title, safe.text));
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = (req.method ?? 'GET').toUpperCase();
    const requestUrl = new URL(req.url ?? '/', 'http://localhost');
    const pathname = requestUrl.pathname;

    if (method === 'GET' && pathname === '/healthz') {
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
      });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }

    if (method === 'GET' && pathname === '/') {
      try {
        await identity.verifyAdmission(req.headers.cookie);
        sendRedirect(res, '/sessions');
      } catch {
        sendRedirect(res, '/login');
      }
      return;
    }

    if (method === 'GET' && pathname === '/login') {
      sendHtml(res, 200, renderLoginPage());
      return;
    }

    if (method === 'GET' && pathname === '/auth/github/start') {
      const returnTo = requestUrl.searchParams.get('returnTo') ?? undefined;
      const started = await identity.startSignIn(returnTo);
      sendRedirect(res, started.authorizationUrl, [started.stateCookieHeader]);
      return;
    }

    if (method === 'GET' && pathname === '/auth/github/callback') {
      const providerError = requestUrl.searchParams.get('error');
      if (providerError) {
        const desc = requestUrl.searchParams.get('error_description') ?? providerError;
        sendSafeError(
          res,
          401,
          'Sign-in failed',
          `GitHub sign-in was not completed: ${desc}`,
          'web.auth.callback_provider_error',
        );
        return;
      }

      const code = requestUrl.searchParams.get('code') ?? undefined;
      const state = requestUrl.searchParams.get('state') ?? undefined;
      const completed = await identity.completeSignIn({
        code,
        state,
        cookieHeader: req.headers.cookie,
      });
      sendRedirect(res, completed.returnTo, [
        completed.sessionCookieHeader,
        completed.clearStateCookieHeader,
      ]);
      return;
    }

    if (method === 'POST' && pathname === '/logout') {
      const signedOut = await identity.signOut(req.headers.cookie);
      sendRedirect(res, '/login', [signedOut.clearSessionCookieHeader]);
      return;
    }

    if (method === 'GET' && pathname === '/sessions') {
      const member = await identity.verifyAdmission(req.headers.cookie);
      sendHtml(res, 200, renderSessionsPage(member, redactor));
      return;
    }

    sendSafeError(res, 404, 'Not found', 'The requested resource does not exist.', 'web.not_found');
  };

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof ArchonError) {
        const title = err.httpStatus === 403 ? 'Access denied' : 'Sign-in required';
        sendSafeError(res, err.httpStatus, title, err.message, `web.error.${err.code.toLowerCase()}`);
        return;
      }
      const rawMessage = err instanceof Error ? err.message : 'Unexpected server error.';
      sendSafeError(res, 500, 'Server error', rawMessage, 'web.error.internal');
    });
  });

  return {
    server,
    listen(port = 0, host = '127.0.0.1') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          const addr = server.address() as AddressInfo | null;
          if (!addr) {
            reject(new Error('Failed to determine bound server address.'));
            return;
          }
          resolve({
            host: addr.address,
            port: addr.port,
            baseUrl: `http://${addr.address}:${addr.port}`,
          });
        });
      });
    },
    close() {
      return new Promise((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    },
  };
}
