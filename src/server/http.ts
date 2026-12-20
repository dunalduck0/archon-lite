import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createConversation } from '../conversation/index.ts';

type Conversation = ReturnType<typeof createConversation>;
const bind = '127.0.0.1';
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

async function readPrompt(req: IncomingMessage): Promise<string | undefined> {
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
    if (typeof body === 'object' && body !== null && Object.keys(body).length === 1 &&
        Object.hasOwn(body, 'prompt') && 'prompt' in body && typeof body.prompt === 'string' && body.prompt.trim()) {
      return body.prompt;
    }
  } catch {
    // Invalid JSON or UTF-8 is rejected before admission.
  }
  return undefined;
}

export async function listenConversation(chat: Conversation = createConversation()) {
  const staticFiles = new Map<string, { type: string; body: Buffer }>(await Promise.all(assets.map(async ([route, filename, type]) =>
    [route, { type, body: await readFile(new URL(`../web/${filename}`, import.meta.url)) }] as const)));
  let host = '';
  let origin = '';
  async function route(req: IncomingMessage, res: ServerResponse) {
    const hosts = req.headersDistinct.host ?? [];
    const origins = req.headersDistinct.origin ?? [];
    if (hosts.length !== 1 || hosts[0] !== host || origins.length > 1 ||
        (origins.length === 1 && origins[0] !== origin) || (req.method === 'POST' && origins.length !== 1)) {
      return json(res, 403, { error: { code: 'forbidden' } });
    }
    if (req.method === 'GET' && req.url === '/api/conversation') return json(res, 200, chat.snapshot());
    if (req.method === 'POST' && req.url === '/api/turn') {
      const contentTypes = req.headersDistinct['content-type'] ?? [];
      if (contentTypes.length !== 1 || !/^application\/json(?: *; *charset *= *utf-8)?$/i.test(contentTypes[0] ?? '') ||
          req.headersDistinct['content-encoding'] !== undefined) {
        return json(res, 415, { error: { code: 'invalid_request' } });
      }
      const prompt = await readPrompt(req);
      if (prompt === undefined) return json(res, 400, { error: { code: 'invalid_request' } });
      const result = await chat.submit(prompt);
      if (result.busy) return json(res, 409, { ...result.snapshot, error: { code: 'busy', contextLost: false } });
      return json(res, 200, result.snapshot);
    }
    const file = req.method === 'GET' && req.url ? staticFiles.get(req.url) : undefined;
    if (file) {
      res.writeHead(200, { 'Content-Type': `${file.type}; charset=utf-8` });
      return res.end(file.body);
    }
    return json(res, 404, { error: { code: 'invalid_request' } });
  }
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, (req, res) => {
    protect(res);
    void route(req, res).catch(() => {
      if (!res.headersSent && !res.destroyed) json(res, 500, { error: { code: 'invalid_request' } });
    });
  });
  for (const port of ports) {
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, bind, () => {
          server.off('error', reject);
          host = `${bind}:${port}`;
          origin = `http://${host}`;
          resolve();
        });
      });
      break;
    } catch (error) {
      server.removeAllListeners('listening');
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EADDRINUSE') throw error;
    }
  }
  if (!origin) throw new Error('No arena port is available');
  let closing: Promise<void> | undefined;
  return {
    origin,
    close() {
      return closing ??= Promise.all([
        new Promise<void>(resolve => server.close(() => resolve())), chat.close(),
      ]).then(() => {});
    },
  };
}
