import { X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import type { Duplex } from 'node:stream';
import { type openOAuthWorkspaceReads, sessionIdPattern } from '../conversation/workspace-store.ts';
import { clearOAuthCookies, newOAuthBrowser, oauthCookies, oauthSessionCookies, type oauthAdmission } from './oauth-admission.ts';

type Reads = Awaited<ReturnType<typeof openOAuthWorkspaceReads>>;
export const oauthOrigin = 'https://192.168.1.55:4434';
const authority = new URL(oauthOrigin);
const detail = /^\/(api\/)?sessions\/([A-Za-z0-9_-]{24})$/;
const copilotAccess = /^\/api\/sessions\/([A-Za-z0-9_-]{24})\/copilot-access$/;
const headers = {
  'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

function json(res: ServerResponse, status: number, body: object) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
const fail = (res: ServerResponse, status: number, code: string) => json(res, status, { error: { code } });

export async function listenOAuth(reads: Reads, identity: ReturnType<typeof oauthAdmission>, cert: Buffer, key: Buffer) {
  const certificate = new X509Certificate(cert);
  if (!certificate.checkIP(authority.hostname) || !certificate.checkIssued(certificate) ||
      !certificate.verify(certificate.publicKey) || Date.now() < Date.parse(certificate.validFrom) ||
      Date.now() >= Date.parse(certificate.validTo)) throw new Error('Invalid OAuth TLS inputs');
  const [html, script] = await Promise.all(['oauth.html', 'oauth.js'].map(name =>
    readFile(new URL(`../web/${name}`, import.meta.url))));
  async function route(req: IncomingMessage, res: ServerResponse) {
    const request = req.headersDistinct;
    const method = req.method;
    const path = req.url ?? '';
    const origins = request.origin ?? [];
    if (request.host?.length !== 1 || request.host[0] !== authority.host || origins.length > 1 ||
        (origins.length === 1 && origins[0] !== oauthOrigin) || (method === 'POST' && origins.length !== 1) ||
        Object.keys(request).some(name => name === 'forwarded' || name.startsWith('x-forwarded-'))) {
      return fail(res, 403, 'forbidden');
    }
    if (request['transfer-encoding'] || request['content-encoding'] ||
        (request['content-length'] && request['content-length'].join() !== '0')) return fail(res, 400, 'invalid_request');
    const state = oauthCookies(request.cookie ?? []);
    if (!state) return fail(res, 401, 'unauthorized');
    if (method === 'GET' && path === '/oauth.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      return res.end(script);
    }
    const match = detail.exec(path);
    const id = match?.[2];
    if (method === 'GET' && (path === '/' || path === '/login' || (id && !match?.[1] && sessionIdPattern.test(id)))) {
      if (!state.browser) res.setHeader('Set-Cookie', newOAuthBrowser());
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }
    if (path === '/api/login' || path.startsWith('/auth/fixture/')) return fail(res, 404, 'invalid_request');
    if (!state.browser) return fail(res, 401, 'unauthorized');
    const browser = state.browser;
    if ((method === 'GET' && path === '/auth/device/status') || (method === 'POST' &&
        (path === '/auth/device/start' || path === '/auth/device/recover'))) {
      const result = path.endsWith('/status') ? identity.status(browser)
        : path.endsWith('/start') ? await identity.start(browser)
        : state.recovery ? await identity.recover(browser, state.recovery) : { status: 'denied' as const };
      if (res.destroyed) return;
      if (result.status === 'signed_in') {
        res.setHeader('Set-Cookie', oauthSessionCookies(result));
        return json(res, 200, { status: result.status });
      }
      if (result.status === 'unavailable') return fail(res, 503, 'identity_unavailable');
      if (result.status === 'limited') return fail(res, 429, 'sign_in_limit');
      return json(res, 200, result);
    }
    if (method === 'POST' && path === '/auth/device/cancel') {
      await identity.cancel(browser);
      return json(res, 200, { ok: true });
    }
    if (method === 'POST' && path === '/api/logout') {
      res.setHeader('Set-Cookie', clearOAuthCookies());
      await identity.signOut(browser, state.recovery);
      return json(res, 200, { ok: true });
    }
    const accessId = method === 'POST' ? copilotAccess.exec(path)?.[1] : undefined;
    if (!accessId && (method !== 'GET' || (path !== '/api/sessions' && (!match?.[1] || !id || !sessionIdPattern.test(id))))) {
      return fail(res, 404, 'invalid_request');
    }
    if (!state.session) return fail(res, 401, 'unauthorized');
    const abort = new AbortController();
    res.once('close', () => abort.abort());
    if (accessId) {
      const result = await identity.testAccess(browser, state.session,
        async actor => !!await reads.read(actor, accessId), abort.signal);
      if (res.destroyed) return;
      if (result.status === 'unavailable') return fail(res, 503, 'access_unavailable');
      if (result.status === 'busy') return fail(res, 409, 'access_busy');
      if (result.status !== 'completed' || !result.current()) return fail(res, 403, 'access_denied');
      return json(res, 200, { status: 'completed' });
    }
    const result = await identity.authorize(browser, state.session, abort.signal);
    if (res.destroyed) return;
    if (result.status === 'unavailable') return fail(res, 503, 'identity_unavailable');
    if (result.status !== 'verified') return fail(res, 401, 'unauthorized');
    const data = id ? await reads.read(result.actor, id) : await reads.list(result.actor);
    if (res.destroyed) return;
    if (!result.current()) return fail(res, 401, 'unauthorized');
    if (!data) return fail(res, 403, 'forbidden');
    return json(res, 200, { viewer: result.actor, data });
  }
  const server = createServer({ cert, key, requestTimeout: 15_000, headersTimeout: 10_000 }, (req, res) => {
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    void route(req, res).catch(() => {
      if (!res.headersSent && !res.destroyed) fail(res, 503, 'storage_unavailable');
      else if (!res.destroyed) res.destroy();
    });
  });
  const sockets = new Set<Duplex>();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(authority.port), authority.hostname, () => {
      server.off('error', reject);
      resolve();
    });
  });
  let stopping: Promise<void> | undefined;
  return {
    close() {
      if (stopping) return stopping;
      const retired = identity.close();
      const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      stopping = Promise.all([retired, closed]).then(() => {});
      for (const socket of sockets) socket.destroy();
      return stopping;
    },
  };
}
