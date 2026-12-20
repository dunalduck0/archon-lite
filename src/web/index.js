import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { sessions } from '../sessions/index.js';

async function route(req, res, app, host, lan) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const json = (code, value) => res.writeHead(code, { 'Content-Type': 'application/json' })
    .end(JSON.stringify(value));
  if (req.headers.host !== host) return json(403, 'Forbidden');
  if (lan) {
    const supplied = Buffer.from(req.headers['x-c2-key'] ?? '');
    if (supplied.length !== lan.token.length || !timingSafeEqual(supplied, lan.token)) {
      return json(403, 'Forbidden');
    }
  }
  if (!app) return json(503, 'Starting Sessions.');
  try {
    if (req.method === 'GET') {
      if (req.url === '/runs') return json(200, await app.list());
      if (/^\/runs\/[\w-]{1,100}$/.test(req.url)) return json(200, await app.history(req.url.slice(6)));
      const asset = new Map([['/', 'index.html'], ['/app.js', 'app.js'], ['/style.css', 'style.css']]).get(req.url);
      if (asset) {
        const data = readFileSync(new URL(asset, import.meta.url));
        const mime = asset.endsWith('.js') ? 'javascript' : asset.split('.')[1];
        return res.writeHead(200, { 'Content-Type': `text/${mime}; charset=utf-8` }).end(data);
      }
    }
    if (req.method === 'POST' && req.url === '/runs') {
      if (req.headers.origin !== `${lan ? 'https' : 'http'}://${host}`) return json(403, 'Forbidden');
      if (req.headers['content-type'] !== 'application/json') return json(415, 'Expected JSON');
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 65536) return json(413, 'Submit shorter text.');
      }
      let input;
      try { input = JSON.parse(body); } catch { return json(400, 'Invalid JSON'); }
      return json(202, await app.submit(input));
    }
    return json(404, 'Missing');
  } catch (error) {
    const status = new Map([['Invalid', 400], ['Missing', 404], ['Conflict', 409]]).get(error.message);
    return status ? json(status, error.message) : json(503, 'Check storage and restart Sessions.');
  }
}

export async function start(createClient, lan) {
  process.title = 'c2-sessions';
  if (lan && (!Buffer.isBuffer(lan.token) || lan.token.length < 32)) throw Error('Missing LAN key');
  const address = lan ? '192.168.1.55' : '127.0.0.1';
  let app, shutdown;
  const server = lan ? createSecureServer(lan.tls) : createServer();
  server.on('request', (req, res) => route(req, res, app, `${address}:4201`, lan));
  server.listen(4201, address);
  await once(server, 'listening');
  function close() {
    if (!shutdown) {
      const stopped = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      shutdown = Promise.all([stopped, app?.close()]);
    }
    return shutdown;
  }
  try {
    app = await sessions(createClient, () => {
      console.error('Storage unavailable. Check PostgreSQL and restart Sessions.');
      void close();
    });
    return close;
  } catch (error) {
    await close();
    throw error;
  }
}
