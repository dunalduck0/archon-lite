import { readFile } from 'node:fs/promises';
import { createHash, randomBytes, timingSafeEqual, X509Certificate } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createConversation, validTranscriptText } from '../conversation/index.ts';

type Conversation = ReturnType<typeof createConversation>;
type Hosted = { cert: Buffer; key: Buffer; secret: string };
export const hostedAddress = '192.168.1.55';
export const hostedPort = 4434;
const cookieName = '__Host-c4';
const digest = (input: string) => createHash('sha256').update(input).digest();
const cookie = (value: string) => `${cookieName}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict`;
const ports = [...Array.from({ length: 99 }, (_, index) => 4401 + index), 4400];
const maxBodyBytes = 64 * 1024;
const assets = [
  ['/', 'index.html', 'text/html'],
  ['/chat.js', 'chat.js', 'text/javascript'],
] as const;

function protect(res: ServerResponse) {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
}

function json(res: ServerResponse, status: number, body: object) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readInput(req: IncomingMessage, key: string): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk)) return undefined;
    length += chunk.length;
    if (length > maxBodyBytes) {
      req.resume();
      return undefined;
    }
    chunks.push(chunk);
  }
  try {
    const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    if (typeof body === 'object' && body !== null && Object.keys(body).length === 1 && Object.hasOwn(body, key)) {
      const value: unknown = Reflect.get(body, key);
      if (typeof value === 'string' && value.trim()) return value;
    }
  } catch {
    // Invalid JSON or UTF-8 is rejected before admission.
  }
  return undefined;
}

function isJson(req: IncomingMessage) {
  const types = req.headersDistinct['content-type'] ?? [];
  return types.length === 1 && /^application\/json(?: *; *charset *= *utf-8)?$/i.test(types[0] ?? '') &&
    req.headersDistinct['content-encoding'] === undefined;
}

export async function listenConversation(chat: Conversation = createConversation(), hosted?: Hosted) {
  const bind = hosted ? hostedAddress : '127.0.0.1';
  const secret = hosted && digest(hosted.secret);
  let session: string | undefined;
  if (hosted) {
    const cert = new X509Certificate(hosted.cert);
    if (hosted.secret.length < 32 || !cert.checkIP(bind) || !cert.checkIssued(cert) || !cert.verify(cert.publicKey) ||
        Date.now() < Date.parse(cert.validFrom) || Date.now() >= Date.parse(cert.validTo)) {
      throw new Error('Invalid hosted inputs');
    }
  }
  const routes = hosted ? [...assets, ['/login', 'login.html', 'text/html'], ['/login.js', 'login.js', 'text/javascript']] as const : assets;
  const staticFiles = new Map<string, { type: string; body: Buffer }>(await Promise.all(routes.map(async ([route, filename, type]) =>
    [route, { type, body: await readFile(new URL(`../web/${filename}`, import.meta.url)) }] as const)));
  let host = '';
  let origin = '';
  function serve(res: ServerResponse, path: string) {
    const file = staticFiles.get(path);
    if (!file) return json(res, 404, { error: { code: 'invalid_request' } });
    res.writeHead(200, { 'Content-Type': `${file.type}; charset=utf-8` });
    res.end(file.body);
  }
  function authorized(req: IncomingMessage) {
    const headers = req.headersDistinct.cookie ?? [];
    if (!session || headers.length !== 1) return false;
    const tokens = headers[0].split(';').map(value => value.trim()).filter(value => value.startsWith(`${cookieName}=`));
    return tokens.length === 1 && timingSafeEqual(digest(tokens[0]), digest(`${cookieName}=${session}`));
  }
  async function route(req: IncomingMessage, res: ServerResponse) {
    const method = req.method;
    const hosts = req.headersDistinct.host ?? [];
    const origins = req.headersDistinct.origin ?? [];
    if (hosts.length !== 1 || hosts[0] !== host || origins.length > 1 ||
        (origins.length === 1 && origins[0] !== origin) || (method === 'POST' && origins.length !== 1) ||
        (hosted && Object.keys(req.headersDistinct).some(name => name === 'forwarded' || name.startsWith('x-forwarded-')))) {
      return json(res, 403, { error: { code: 'forbidden' } });
    }
    if (secret) {
      if (method === 'POST' && req.url === '/api/login') {
        if (!isJson(req)) return json(res, 415, { error: { code: 'invalid_request' } });
        const provided = await readInput(req, 'secret');
        if (provided === undefined || !timingSafeEqual(digest(provided), secret)) {
          return json(res, 403, { error: { code: 'forbidden' } });
        }
        session = randomBytes(32).toString('base64url');
        res.setHeader('Set-Cookie', cookie(session));
        return json(res, 200, { ok: true });
      }
      const authenticated = authorized(req);
      if (method === 'GET' && req.url === '/login.js') return serve(res, '/login.js');
      if (method === 'GET' && req.url === '/' && !authenticated) return serve(res, '/login');
      if (!authenticated) return json(res, 401, { error: { code: 'unauthorized' } });
      if (method === 'POST' && req.url === '/api/logout') {
        session = undefined;
        res.setHeader('Set-Cookie', `${cookie('')}; Max-Age=0`);
        return json(res, 200, { ok: true });
      }
    }
    if (method === 'GET' && req.url === '/api/conversation') return json(res, 200, chat.snapshot());
    if (method === 'POST' && req.url === '/api/turn') {
      if (!isJson(req)) return json(res, 415, { error: { code: 'invalid_request' } });
      const prompt = await readInput(req, 'prompt');
      if (prompt === undefined || (hosted && !validTranscriptText(prompt))) {
        return json(res, 400, { error: { code: 'invalid_request' } });
      }
      if (hosted && !authorized(req)) return json(res, 401, { error: { code: 'unauthorized' } });
      const result = await chat.submit(prompt);
      if (hosted && !authorized(req)) return json(res, 401, { error: { code: 'unauthorized' } });
      if (result.busy) return json(res, 409, { ...result.snapshot, error: { code: 'busy', contextLost: false } });
      return json(res, 200, result.snapshot);
    }
    if (method === 'GET' && (req.url === '/' || req.url === '/chat.js')) return serve(res, req.url);
    return json(res, 404, { error: { code: 'invalid_request' } });
  }
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    protect(res);
    void route(req, res).catch(() => {
      if (!res.headersSent && !res.destroyed) json(res, 500, { error: { code: 'invalid_request' } });
    });
  };
  const timeouts = { requestTimeout: 15_000, headersTimeout: 10_000 };
  const server = hosted ? createHttpsServer({ cert: hosted.cert, key: hosted.key, ...timeouts }, handler) : createServer(timeouts, handler);
  const connections = new Set<import('node:net').Socket>();
  if (hosted) {
    server.on('connection', socket => {
      connections.add(socket);
      socket.once('close', () => connections.delete(socket));
    });
  }
  for (const port of hosted ? [hostedPort] : ports) {
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, bind, () => {
          server.off('error', reject);
          host = `${bind}:${port}`;
          origin = `${hosted ? 'https' : 'http'}://${host}`;
          resolve();
        });
      });
      break;
    } catch (error) {
      server.removeAllListeners('listening');
      if (hosted || !(error instanceof Error) || !('code' in error) || error.code !== 'EADDRINUSE') throw error;
    }
  }
  if (!origin) throw new Error('No arena port is available');
  let closing: Promise<void> | undefined;
  return {
    origin,
    close() {
      if (closing) return closing;
      closing = Promise.all([
        new Promise<void>(resolve => server.close(() => resolve())), chat.close(),
      ]).then(() => {});
      for (const socket of connections) socket.destroy();
      return closing;
    },
  };
}
