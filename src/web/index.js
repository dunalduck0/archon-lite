import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { sessions } from '../sessions/index.js';

const host = '127.0.0.1:4201';

async function route(req, res, app) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const json = (code, value) => res.writeHead(code, { 'Content-Type': 'application/json' })
    .end(JSON.stringify(value));
  if (req.headers.host !== host) return json(403, 'Forbidden');
  try {
    if (req.method === 'GET') {
      if (req.url === '/runs') return json(200, app.list());
      if (/^\/runs\/[\w-]{1,100}$/.test(req.url)) return json(200, app.history(req.url.slice(6)));
      const asset = new Map([['/', 'index.html'], ['/app.js', 'app.js'], ['/style.css', 'style.css']]).get(req.url);
      if (asset) {
        const data = readFileSync(new URL(asset, import.meta.url));
        const mime = asset.endsWith('.js') ? 'javascript' : asset.split('.')[1];
        return res.writeHead(200, { 'Content-Type': `text/${mime}; charset=utf-8` }).end(data);
      }
    }
    if (req.method === 'POST' && req.url === '/runs') {
      if (req.headers.origin !== `http://${host}`) return json(403, 'Forbidden');
      if (req.headers['content-type'] !== 'application/json') return json(415, 'Expected JSON');
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 65536) return json(413, 'Submit shorter text.');
      }
      let input;
      try { input = JSON.parse(body); } catch { return json(400, 'Invalid JSON'); }
      return json(202, app.submit(input));
    }
    return json(404, 'Missing');
  } catch (error) {
    const status = new Map([['Invalid', 400], ['Missing', 404], ['Conflict', 409]]).get(error.message);
    return status ? json(status, error.message) : json(503, 'Check storage and restart Sessions.');
  }
}

export async function start(path, createClient) {
  process.title = 'c2-sessions';
  let app;
  const server = createServer((req, res) => route(req, res, app));
  server.listen(4201, '127.0.0.1');
  await once(server, 'listening');
  try { app = sessions(path, createClient); }
  catch (error) { server.close(); throw error; }
  return async () => {
    server.close();
    await once(server, 'close');
    await app.close();
  };
}
