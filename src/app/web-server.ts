import https from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  createSafeLogger,
  safeHtmlText,
  toSafePublicError,
  type RedactorFn,
  type SafeLogger,
} from '../shared/index.js';
import type { IdentityService } from '../auth/index.js';

export const OAUTH_STATE_COOKIE_NAME = '__Host-archon_oauth_state';
export const SESSION_COOKIE_NAME = '__Host-archon_session';

export interface WebServerTlsOptions {
  readonly cert: string | Buffer;
  readonly key: string | Buffer;
}

export interface WebServerOptions {
  readonly tls: WebServerTlsOptions;
  readonly identity: IdentityService;
  readonly logger?: SafeLogger;
  readonly host?: string;
  readonly port?: number;
  readonly redactor?: RedactorFn;
}

export interface RunningWebServer {
  readonly server: https.Server;
  readonly baseUrl: string;
  readonly host: string;
  readonly port: number;
  close(): Promise<void>;
}

function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) {
    return cookies;
  }
  for (const part of header.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const name = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (name.length > 0 && !(name in cookies)) {
      cookies[name] = val;
    }
  }
  return cookies;
}

function setSecurityHeaders(res: ServerResponse): void {
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
  );
}

function renderHtmlDocument(title: string, bodyContent: string): string {
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    `  <title>${title}</title>`,
    '</head>',
    '<body>',
    bodyContent,
    '</body>',
    '</html>',
  ].join('\n');
}

function sendHtml(
  res: ServerResponse,
  statusCode: number,
  html: string,
  extraCookies?: readonly string[],
): void {
  setSecurityHeaders(res);
  if (extraCookies && extraCookies.length > 0) {
    res.setHeader('Set-Cookie', [...extraCookies]);
  }
  res.writeHead(statusCode, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

function sendSafeErrorHtml(
  res: ServerResponse,
  statusCode: number,
  message: string,
  redactor?: RedactorFn,
  extraCookies?: readonly string[],
): void {
  const safeErr = toSafePublicError(statusCode, message, redactor ? { redactor } : undefined);
  const safeTitle = safeHtmlText('Archon-Lite Error', redactor ? { redactor } : undefined);
  const safeMsg = safeHtmlText(safeErr.message, redactor ? { redactor } : undefined);
  sendHtml(
    res,
    safeErr.statusCode,
    renderHtmlDocument(
      safeTitle,
      `  <main><h1>Access Denied</h1><p>${safeMsg}</p><p><a href="/signin">Return to sign in</a></p></main>`,
    ),
    extraCookies,
  );
}

function isTlsRequest(req: IncomingMessage): boolean {
  const socket = req.socket as { encrypted?: boolean } | null | undefined;
  return socket?.encrypted === true;
}

export async function handleWebRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: {
    readonly identity: IdentityService;
    readonly logger: SafeLogger;
    readonly redactor?: RedactorFn;
  },
): Promise<void> {
  if (!isTlsRequest(req)) {
    res.writeHead(426, {
      'Content-Type': 'text/plain; charset=utf-8',
      Upgrade: 'TLS/1.2',
      'Cache-Control': 'no-store',
    });
    res.end('HTTPS is required.');
    return;
  }

  const method = (req.method ?? 'GET').toUpperCase();
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(req.url ?? '/', 'https://localhost');
  } catch {
    sendSafeErrorHtml(res, 400, 'Invalid request URL.', deps.redactor);
    return;
  }

  const pathname = parsedUrl.pathname;
  const cookies = parseCookies(req.headers.cookie);
  const redactOpts = deps.redactor ? { redactor: deps.redactor } : undefined;

  try {
    if ((pathname === '/' || pathname === '/signin') && method === 'GET') {
      const html = renderHtmlDocument(
        safeHtmlText('Sign in — Archon-Lite', redactOpts),
        [
          '  <main>',
          '    <h1>Archon-Lite</h1>',
          '    <p>Sign in with an admitted GitHub account to open Sessions.</p>',
          '    <p><a href="/auth/github/start">Sign in with GitHub</a></p>',
          '  </main>',
        ].join('\n'),
      );
      sendHtml(res, 200, html);
      return;
    }

    if (pathname === '/auth/github/start' && method === 'GET') {
      const started = await deps.identity.startSignIn();
      setSecurityHeaders(res);
      res.setHeader('Set-Cookie', [
        `${OAUTH_STATE_COOKIE_NAME}=${started.stateCookie}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`,
      ]);
      res.writeHead(302, { Location: started.authorizeUrl });
      res.end();
      return;
    }

    if (pathname === '/auth/github/callback' && method === 'GET') {
      const code = parsedUrl.searchParams.get('code') ?? '';
      const state = parsedUrl.searchParams.get('state') ?? '';
      const stateCookie = cookies[OAUTH_STATE_COOKIE_NAME];
      const clearStateCookie = `${OAUTH_STATE_COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;

      const completed = await deps.identity.completeSignIn({
        code,
        state,
        stateCookie,
      });

      if (!completed.ok) {
        sendSafeErrorHtml(res, completed.statusCode, completed.publicMessage, deps.redactor, [
          clearStateCookie,
        ]);
        return;
      }

      setSecurityHeaders(res);
      res.setHeader('Set-Cookie', [
        clearStateCookie,
        `${SESSION_COOKIE_NAME}=${completed.sessionCookie}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=86400`,
      ]);
      res.writeHead(302, { Location: '/sessions' });
      res.end();
      return;
    }

    if (pathname === '/auth/logout' && method === 'POST') {
      await deps.identity.signOut(cookies[SESSION_COOKIE_NAME]);
      setSecurityHeaders(res);
      res.setHeader('Set-Cookie', [
        `${SESSION_COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`,
      ]);
      res.writeHead(302, { Location: '/signin' });
      res.end();
      return;
    }

    if (pathname === '/sessions' && method === 'GET') {
      const check = await deps.identity.checkProtectedRequest(cookies[SESSION_COOKIE_NAME]);
      if (!check.ok) {
        sendSafeErrorHtml(res, check.statusCode, check.publicMessage, deps.redactor);
        return;
      }

      const safeLogin = safeHtmlText(check.session.githubLogin, redactOpts);
      const safeId = safeHtmlText(String(check.session.githubUserId), redactOpts);
      const html = renderHtmlDocument(
        safeHtmlText('Sessions — Archon-Lite', redactOpts),
        [
          '  <main>',
          '    <header>',
          '      <h1>Sessions</h1>',
          `      <p>Signed in as <strong>${safeLogin}</strong> (GitHub ID: ${safeId})</p>`,
          '      <form method="POST" action="/auth/logout"><button type="submit">Sign out</button></form>',
          '    </header>',
          '    <section id="sessions-list">',
          '      <p>No sessions yet.</p>',
          '    </section>',
          '  </main>',
        ].join('\n'),
      );
      sendHtml(res, 200, html);
      return;
    }

    if (pathname.startsWith('/sessions/')) {
      const check = await deps.identity.checkProtectedRequest(cookies[SESSION_COOKIE_NAME]);
      if (!check.ok) {
        sendSafeErrorHtml(res, check.statusCode, check.publicMessage, deps.redactor);
        return;
      }
      sendSafeErrorHtml(res, 404, 'Not found.', deps.redactor);
      return;
    }

    sendSafeErrorHtml(res, 404, 'Not found.', deps.redactor);
  } catch {
    deps.logger.error('web_request_unhandled_error', { method, pathname });
    sendSafeErrorHtml(res, 500, 'An unexpected error occurred.', deps.redactor);
  }
}

export async function startWebServer(options: WebServerOptions): Promise<RunningWebServer> {
  const logger = options.logger ?? createSafeLogger();
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 0;

  const server = https.createServer(
    {
      cert: options.tls.cert,
      key: options.tls.key,
    },
    (req, res) => {
      void handleWebRequest(req, res, {
        identity: options.identity,
        logger,
        redactor: options.redactor,
      });
    },
  );

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  const boundPort = addr.port;
  const baseUrl = `https://${host}:${boundPort}`;

  logger.info('web_server_started', { host, port: boundPort });

  return {
    server,
    baseUrl,
    host,
    port: boundPort,
    async close(): Promise<void> {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
