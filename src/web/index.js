import express from 'express';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ServiceError } from '../sessions/index.js';

const web = fileURLToPath(new URL('../../web/', import.meta.url));
const asyncRoute = fn => (req, res, next) => Promise.resolve().then(() => fn(req, res)).catch(next);
export function createApp(sessions) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.get('/health', asyncRoute(async (req, res) => {
    await sessions.health?.();
    res.json({ ok: true });
  }));
  app.use('/assets', express.static(join(web, 'assets')));
  app.get('/', (req, res) => res.sendFile(join(web, 'index.html')));
  app.get('/sessions/:id', (req, res) => res.sendFile(join(web, 'index.html')));
  app.get('/app.js', (req, res) => res.sendFile(join(web, 'app.js')));
  app.use(express.json({ limit: '16kb' }));
  app.get('/api/sessions', asyncRoute(async (req, res) => res.json({ sessions: await sessions.list() })));
  app.post('/api/sessions', asyncRoute(async (req, res) => res.status(201).json(await sessions.create())));
  app.get('/api/sessions/:id', asyncRoute(async (req, res) => res.json(await sessions.load(req.params.id))));
  app.post('/api/sessions/:id/tasks', asyncRoute(async (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) throw new ServiceError(400, 'Task must contain 1–4000 characters.');
    res.status(201).json(await sessions.submit(req.params.id, req.body.task, req.body.requestId));
  }));
  app.post('/api/sessions/:id/runs/:run/stop', asyncRoute(async (req, res) => res.json(await sessions.stop(req.params.id, req.params.run))));
  app.use((req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof ServiceError) return res.status(error.status).json({ error: error.message });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large.' });
    res.status(500).json({ error: 'Service unavailable.' });
  });
  return app;
}

export function validateListener(host = '127.0.0.1', port = 4500) {
  if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost' && host !== '192.168.1.55') throw new Error('HOST must be loopback (127.0.0.1, ::1 or localhost) or exactly 192.168.1.55.');
  const number = Number(port);
  if (host === '192.168.1.55' && port !== 4501 && port !== '4501') throw new Error('PORT must be exactly 4501 for 192.168.1.55.');
  if (!Number.isInteger(number) || number < 4500 || number > 4599) throw new Error('PORT must be in 4500–4599.');
  return { host, port: number };
}
export function listen({ sessions, host = '127.0.0.1', port = 4500, ephemeral = false }) {
  const config = ephemeral && port === 0 && ['127.0.0.1', '::1', 'localhost'].includes(host) ? { host, port } : validateListener(host, port);
  return new Promise((resolve, reject) => {
    const server = createApp(sessions).listen(config.port, config.host, () => resolve(server));
    server.once('error', reject);
  });
}
