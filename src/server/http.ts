import { readFile } from 'node:fs/promises';
import { X509Certificate } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createConversation, sessionIdPattern, validSessionTitle, type createHostedWorkspace } from '../conversation/index.ts';
import { noteActions, type NoteFailure } from '../conversation/note-store.ts';
import { artifactActions, type ArtifactFailure } from '../conversation/artifact-store.ts';
import { browserCookie, type provisionBrowserIdentity } from './identity-gate.ts';

type Conversation = ReturnType<typeof createConversation>;
type Workspace = Awaited<ReturnType<typeof createHostedWorkspace>>;
type Hosted = { cert: Buffer; key: Buffer; identity: ReturnType<typeof provisionBrowserIdentity> };
export const hostedAddress = '192.168.1.55';
export const hostedPort = 4434;
const ports = [...Array.from({ length: 99 }, (_, index) => 4401 + index), 4400];
const maxBodyBytes = 64 * 1024;
const runErrors = {
  invalid_input: [400, 'invalid_request'],
  forbidden: [403, 'forbidden'],
  wrong_claimant: [403, 'wrong_claimant'],
  not_found: [404, 'not_found'],
  not_stoppable: [409, 'not_stoppable'],
  not_resumable: [409, 'not_resumable'],
  request_conflict: [409, 'request_conflict'],
  queue_full: [409, 'queue_full'],
  model_unavailable: [503, 'model_unavailable'],
  execution_blocked: [503, 'execution_blocked'],
} as const;
const textErrors = {
  invalid_request: 400, note_text_refused: 400, unauthorized: 401, forbidden: 403,
  not_found: 404, note_conflict: 409, note_limit: 409, revision_limit: 409,
  artifact_text_refused: 400, artifact_conflict: 409, artifact_limit: 409,
} satisfies Record<NoteFailure | ArtifactFailure, number>;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readObject(req: IncomingMessage) {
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
    if (isRecord(body)) return body;
  } catch {
    // Invalid JSON or UTF-8 is rejected before admission.
  }
  return undefined;
}

function input(body: object | undefined, key: string) {
  if (!body || Object.keys(body).length !== 1 || !Object.hasOwn(body, key)) return undefined;
  const value: unknown = Reflect.get(body, key);
  if (typeof value === 'string' && value.trim()) return value;
}

function isJson(req: IncomingMessage) {
  const types = req.headersDistinct['content-type'] ?? [];
  return types.length === 1 && /^application\/json(?: *; *charset *= *utf-8)?$/i.test(types[0] ?? '') &&
    req.headersDistinct['content-encoding'] === undefined;
}

export function listenConversation(chat = createConversation()) {
  return listen({ chat });
}

export function listenHosted(workspace: Workspace, hosted: Hosted) {
  return listen({ workspace, hosted });
}

async function listen(mode: { chat: Conversation } | { workspace: Workspace; hosted: Hosted }) {
  const hosted = 'hosted' in mode ? mode.hosted : undefined;
  const bind = hosted ? hostedAddress : '127.0.0.1';
  let storageBlocked = false;
  if ('workspace' in mode) mode.workspace.onLoss(() => { storageBlocked = true; });
  if (hosted) {
    const cert = new X509Certificate(hosted.cert);
    if (!cert.checkIP(bind) || !cert.checkIssued(cert) || !cert.verify(cert.publicKey) ||
        Date.now() < Date.parse(cert.validFrom) || Date.now() >= Date.parse(cert.validTo)) {
      throw new Error('Invalid hosted inputs');
    }
  }
  const routes = hosted ? [
    ['/', 'sessions.html', 'text/html'],
    ['/sessions.js', 'sessions.js', 'text/javascript'],
    ['/login', 'login.html', 'text/html'],
    ['/login.js', 'login.js', 'text/javascript'],
  ] as const : assets;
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
  const failure = (res: ServerResponse, status: number, code: string) => json(res, status, { error: { code } });
  async function routeHosted(req: IncomingMessage, res: ServerResponse, { workspace, hosted }: Extract<typeof mode, { hosted: Hosted }>) {
    const { identity } = hosted;
    const cookies = req.headersDistinct.cookie ?? [];
    if (req.method === 'POST' && req.url === '/api/login') {
      if (!isJson(req)) return failure(res, 415, 'invalid_request');
      const provided = input(await readObject(req), 'secret');
      if (!provided) return failure(res, 400, 'invalid_request');
      const result = identity.signIn(provided);
      if (result.status === 'forbidden') return failure(res, 403, 'forbidden');
      if (result.status === 'full') return failure(res, 429, 'sign_in_limit');
      res.setHeader('Set-Cookie', browserCookie(result.token));
      return json(res, 200, { ok: true });
    }
    const actor = identity.actor(cookies);
    const page = req.url?.split('/');
    if (req.method === 'GET') {
      if (req.url === '/login.js') return serve(res, '/login.js');
      if (req.url === '/' || (page?.length === 3 && page[1] === 'sessions' && sessionIdPattern.test(page[2]))) {
        return serve(res, actor ? '/' : '/login');
      }
      if (actor && req.url === '/sessions.js') return serve(res, '/sessions.js');
    }
    if (!actor) return failure(res, 401, 'unauthorized');
    if (req.method === 'POST' && req.url === '/api/logout') {
      if (!isJson(req)) return failure(res, 415, 'invalid_request');
      const body = await readObject(req);
      if (identity.actor(cookies) !== actor) return failure(res, 401, 'unauthorized');
      if (!body || Object.keys(body).length !== 0) return failure(res, 400, 'invalid_request');
      identity.signOut(cookies);
      res.setHeader('Set-Cookie', `${browserCookie('')}; Max-Age=0`);
      return json(res, 200, { ok: true });
    }
    const note = noteActions.find(action => req.url === `/api/notes/${action}`);
    const artifact = artifactActions.find(action => req.url === `/api/artifacts/${action}`);
    const execute = note ? workspace.notes.execute.bind(undefined, actor, note) :
      artifact ? workspace.artifacts.execute.bind(undefined, actor, artifact) : undefined;
    if (execute && req.method === 'POST') {
      const allowed = () => identity.actor(cookies) === actor;
      if (storageBlocked) return failure(res, 503, 'storage_unavailable');
      if (!isJson(req)) return failure(res, 415, 'invalid_request');
      const body = await readObject(req);
      if (!allowed()) return failure(res, 401, 'unauthorized');
      if (!body) return failure(res, 400, 'invalid_request');
      try {
        const result = await execute(body, allowed);
        if (!allowed()) return failure(res, 401, 'unauthorized');
        if (storageBlocked) return failure(res, 503, 'storage_unavailable');
        if (typeof result === 'string') return failure(res, textErrors[result], result);
        return json(res, note === 'create' || artifact === 'create' ? 201 : 200, result);
      } catch {
        return allowed() ? failure(res, 503, 'storage_unavailable') : failure(res, 401, 'unauthorized');
      }
    }
    const path = /^\/api\/sessions(?:\/([A-Za-z0-9_-]{24})(?:\/(?:(rename|claim|turn)|runs\/([^/]+)\/(stop|resume)))?)?$/.exec(req.url ?? '');
    if (!path) return failure(res, 404, 'invalid_request');
    const [, id, action, runId, control] = path;
    if (storageBlocked) return failure(res, 503, 'storage_unavailable');
    let result;
    let status = 200;
    try {
      if (req.method === 'GET' && !action && !control) {
        result = id ? await workspace.read(actor, id) : await workspace.list(actor);
      } else if (req.method === 'POST' && (!id || action || control)) {
        if (!isJson(req)) return failure(res, 415, 'invalid_request');
        const body = await readObject(req);
        if (identity.actor(cookies) !== actor) return failure(res, 401, 'unauthorized');
        if (storageBlocked) return failure(res, 503, 'storage_unavailable');
        if (!body) return failure(res, 400, 'invalid_request');
        const empty = Object.keys(body).length === 0;
        if (!id || action === 'rename') {
          const title = input(body, 'title');
          if (!(title && validSessionTitle(title)) && !(!id && empty)) return failure(res, 400, 'invalid_request');
          if (id && title) result = await workspace.rename(actor, id, title);
          else {
            result = await workspace.create(actor, title);
            status = 201;
          }
        } else if (action === 'claim' && empty) {
          result = await workspace.claim(actor, id);
        } else if (action === 'turn') {
          if (Object.keys(body).length !== 2 || !('prompt' in body) || typeof body.prompt !== 'string' ||
              !('requestId' in body) || typeof body.requestId !== 'string') return failure(res, 400, 'invalid_request');
          result = await workspace.submit(actor, id, body.requestId, body.prompt);
          status = 202;
        } else if (control === 'stop' && empty) {
          result = await workspace.stop(actor, id, runId);
        } else if (control === 'resume' && Object.keys(body).length === 1 &&
            'confirmed' in body && body.confirmed === true) {
          result = await workspace.resume(actor, id, runId, body.confirmed);
          status = 202;
        } else return failure(res, 400, 'invalid_request');
      } else return failure(res, 404, 'invalid_request');
    } catch {
      return identity.actor(cookies) === actor
        ? failure(res, 503, 'storage_unavailable') : failure(res, 401, 'unauthorized');
    }
    if (identity.actor(cookies) !== actor) return failure(res, 401, 'unauthorized');
    if (storageBlocked) return failure(res, 503, 'storage_unavailable');
    if (typeof result === 'string') {
      const [httpStatus, code] = runErrors[result];
      return failure(res, httpStatus, code);
    }
    if (!result) return failure(res, 403, 'forbidden');
    if (req.method === 'GET' && id && !action && !control) return json(res, status, { ...result, viewer: actor });
    return json(res, status, result);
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
    if ('hosted' in mode) return routeHosted(req, res, mode);
    const { chat } = mode;
    if (method === 'GET' && req.url === '/api/conversation') return json(res, 200, chat.snapshot());
    if (method === 'POST' && req.url === '/api/turn') {
      if (!isJson(req)) return json(res, 415, { error: { code: 'invalid_request' } });
      const prompt = input(await readObject(req), 'prompt');
      if (prompt === undefined) {
        return json(res, 400, { error: { code: 'invalid_request' } });
      }
      const result = await chat.submit(prompt);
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
      if (storageBlocked) throw new Error('Private workspace storage unavailable');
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
        new Promise<void>(resolve => server.close(() => resolve())), ('chat' in mode ? mode.chat : mode.workspace).close(),
      ]).then(() => {});
      for (const socket of connections) socket.destroy();
      return closing;
    },
  };
}
