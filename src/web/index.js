import express from 'express';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ServiceError } from '../sessions/index.js';
import { browserCookie, cookie } from '../identity/index.js';
import { sdkFileHeaders } from '../artifacts/files.js';
import { listener } from './tls.js';

const web = fileURLToPath(new URL('../../web/', import.meta.url));
const asyncRoute = fn => (req, res, next) => Promise.resolve().then(() => fn(req, res, next)).catch(next);
const listQuery = (query, label = 'artifact') => {
  const invalid = () => new ServiceError(400, `Invalid ${label} limit or offset.`);
  if (Object.keys(query).some(key => !['limit', 'offset'].includes(key))) throw invalid();
  const options = {};
  for (const key of ['limit', 'offset']) if (query[key] !== undefined) {
    if (typeof query[key] !== 'string' || !/^\d+$/.test(query[key])) throw invalid();
    options[key] = Number(query[key]);
  }
  return options;
};
export function createApp(sessions, identity) {
  if (identity) sessions.attachIdentity?.(identity);
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' https://avatars.githubusercontent.com; frame-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    res.set('Cache-Control', 'no-store');
    if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  app.get('/health', asyncRoute(async (req, res) => {
    await sessions.health?.();
    res.json({ ok: true });
  }));
  app.use('/assets', express.static(join(web, 'assets')));
  if (identity) {
    const origin = req => identity.origin || `${req.protocol}://${req.get('host')}`;
    const secure = req => req.secure || origin(req).startsWith('https:');
    const actor = async req => identity.actor(browserCookie(req.get('cookie')));
    const protectedRoute = asyncRoute(async (req, res, next) => {
      try { req.actor = await actor(req); next(); }
      catch (error) {
        if (error.status === 401 && req.method === 'GET' && !req.originalUrl.startsWith('/api/')) return res.status(401).sendFile(join(web, 'signin.html'));
        if (error.status === 403 && req.method === 'GET' && !req.originalUrl.startsWith('/api/')) return res.status(403).sendFile(join(web, 'denied.html'));
        throw error;
      }
    });
    const mutation = (req, res, next) => {
      if (req.get('origin') !== origin(req)) return next(new ServiceError(403, 'Cross-origin mutation rejected.'));
      if (req.get('sec-fetch-site') && req.get('sec-fetch-site') !== 'same-origin' && req.get('sec-fetch-site') !== 'none') return next(new ServiceError(403, 'Cross-origin mutation rejected.'));
      next();
    };
    app.get('/auth/login', asyncRoute(async (req, res) => {
      const flow = await identity.begin(origin(req), req.query.account);
      res.set('Set-Cookie', cookie('c5_oauth', flow.state, { secure: secure(req), maxAge: 900 }));
      res.redirect(flow.url);
    }));
    app.get('/auth/device', asyncRoute(async (req, res) => {
      const flow = await identity.device(req.query.state, origin(req), browserCookie(req.get('cookie'), 'c5_oauth') || '');
      res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>GitHub sign-in</title><script src="/assets/theme.js"></script><link rel="stylesheet" href="/assets/style.css"><script src="/assets/rail.js" defer></script></head><body><div class="app-shell"><aside id="rail" aria-label="Navigation"><div class="theme-picker" role="group" aria-label="Theme"><span>Theme</span><button type="button" data-theme-choice="system" aria-pressed="true">System</button><button type="button" data-theme-choice="light" aria-pressed="false">Light</button><button type="button" data-theme-choice="dark" aria-pressed="false">Dark</button></div></aside><main><header><button id="rail-toggle" type="button" aria-controls="rail" aria-expanded="true">Collapse navigation</button><h1>Sign in with GitHub</h1></header><p>Open <a href="${flow.verificationUri}" target="_blank" rel="noopener">${flow.verificationUri}</a> and enter:</p><h2>${flow.userCode}</h2><p id="status" data-interval="${Math.max(5, Number(flow.interval) || 5)}">Waiting for authorization.</p></main></div><script src="/assets/device.js"></script></body></html>`);
    }));
    app.get('/auth/device/poll', asyncRoute(async (req, res) => {
      const result = await identity.devicePoll(req.query.state, origin(req), browserCookie(req.get('cookie'), 'c5_oauth') || '');
      if (result.pending) return res.json(result);
      res.set('Set-Cookie', [cookie('c5_session', result.token, { secure: secure(req), maxAge: 604800 }), cookie('c5_oauth', '', { secure: secure(req), maxAge: 0 })]);
      res.json({ account: result.account });
    }));
    app.get('/auth/standin', (req, res) => {
      if (!identity.oauth.standIn) return res.status(404).json({ error: 'Not found.' });
      if (typeof req.query.state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(req.query.state) || req.query.state !== browserCookie(req.get('cookie'), 'c5_oauth')) return res.status(403).json({ error: 'Invalid GitHub sign-in state.' });
      const account = req.query.account || 'alice';
      if (!['alice', 'bob', 'outsider'].includes(account)) return res.status(403).json({ error: 'Invalid stand-in account.' });
      const url = new URL(`${origin(req)}/auth/callback`);
      if (typeof req.query.code !== 'string' || req.query.code !== `${account}.${req.query.code_challenge}`) return res.status(403).json({ error: 'Invalid stand-in PKCE.' });
      url.searchParams.set('state', req.query.state); url.searchParams.set('code', req.query.code);
      res.redirect(url.pathname + url.search);
    });
    app.get('/auth/callback', asyncRoute(async (req, res) => {
      let result;
      try { result = await identity.callback(req.query.state, req.query.code, origin(req), browserCookie(req.get('cookie'), 'c5_oauth') || ''); }
      catch (error) { if (error.status === 403) return res.status(403).sendFile(join(web, error.message === 'Not admitted.' ? 'denied.html' : 'oauth-error.html')); throw error; }
      res.set('Set-Cookie', [cookie('c5_session', result.token, { secure: secure(req), maxAge: 604800 }), cookie('c5_oauth', '', { secure: secure(req), maxAge: 0 })]);
      res.redirect('/');
    }));
    app.post('/auth/logout', mutation, asyncRoute(async (req, res) => {
      await identity.logout(browserCookie(req.get('cookie')));
      res.set('Set-Cookie', cookie('c5_session', '', { secure: secure(req), maxAge: 0 }));
      res.json({ ok: true });
    }));
    app.get('/', protectedRoute, (req, res) => res.sendFile(join(web, 'index.html')));
    app.get('/sessions/:id', protectedRoute, (req, res) => res.sendFile(join(web, 'index.html')));
    app.get('/sessions/:id/artifacts', protectedRoute, asyncRoute(async (req, res) => { await sessions.artifactReader(req.params.id, req.actor); res.sendFile(join(web, 'index.html')); }));
    app.get('/sessions/:id/artifacts/:artifactId', protectedRoute, asyncRoute(async (req, res) => { await sessions.readArtifact(req.params.id, req.params.artifactId, req.actor); res.sendFile(join(web, 'index.html')); }));
    app.get('/sessions/:id/files', protectedRoute, asyncRoute(async (req, res) => { await sessions.listFiles(req.params.id, req.actor); res.sendFile(join(web, 'index.html')); }));
    app.get('/sessions/:id/files/:fileId', protectedRoute, asyncRoute(async (req, res) => { await sessions.readFile(req.params.id, req.params.fileId, 'preview', req.actor); res.sendFile(join(web, 'index.html')); }));
    app.use('/api', protectedRoute);
    app.use('/api', (req, res, next) => req.method === 'GET' || req.method === 'HEAD' ? next() : mutation(req, res, next));
    app.get('/api/identity', asyncRoute(async (req, res) => res.json({ actor: req.actor, roster: await identity.roster() })));
  } else {
    app.get('/', (req, res) => res.sendFile(join(web, 'index.html')));
    app.get('/sessions/:id', (req, res) => res.sendFile(join(web, 'index.html')));
    app.get('/sessions/:id/artifacts', asyncRoute(async (req, res) => { await sessions.artifactReader(req.params.id); res.sendFile(join(web, 'index.html')); }));
    app.get('/sessions/:id/artifacts/:artifactId', asyncRoute(async (req, res) => { await sessions.readArtifact(req.params.id, req.params.artifactId); res.sendFile(join(web, 'index.html')); }));
    app.get('/sessions/:id/files', asyncRoute(async (req, res) => { await sessions.listFiles(req.params.id); res.sendFile(join(web, 'index.html')); }));
    app.get('/sessions/:id/files/:fileId', asyncRoute(async (req, res) => { await sessions.readFile(req.params.id, req.params.fileId, 'preview'); res.sendFile(join(web, 'index.html')); }));
  }
  app.get('/app.js', (req, res) => res.sendFile(join(web, 'app.js')));
  app.use(express.json({ limit: '16kb' }));
  app.get('/api/sessions', asyncRoute(async (req, res) => res.json({ sessions: await sessions.list(req.query, req.actor) })));
  app.post('/api/sessions', asyncRoute(async (req, res) => res.status(201).json(await sessions.create(req.actor))));
  app.get('/api/sessions/:id', asyncRoute(async (req, res) => res.json(await sessions.load(req.params.id))));
  app.get('/api/sessions/:id/replay', asyncRoute(async (req, res) => {
    if (Object.keys(req.query).some(key => !['cursor', 'limit'].includes(key)) || req.query.cursor === undefined) throw new ServiceError(400, 'Invalid replay cursor.');
    let limit;
    if (req.query.limit !== undefined) {
      if (typeof req.query.limit !== 'string' || !/^\d+$/.test(req.query.limit) || Number(req.query.limit) < 1 || Number(req.query.limit) > 100) throw new ServiceError(400, 'Invalid replay limit.');
      limit = Number(req.query.limit);
    }
    res.json(await sessions.replay(req.params.id, req.query.cursor, limit, req.actor));
  }));
  app.get('/api/sessions/:id/artifacts', asyncRoute(async (req, res) => res.json({ artifacts: await sessions.listArtifacts(req.params.id, listQuery(req.query), req.actor) })));
  app.get('/api/sessions/:id/artifacts/:artifactId', asyncRoute(async (req, res) => res.json(await sessions.readArtifact(req.params.id, req.params.artifactId, req.actor))));
  app.get('/api/sessions/:id/files', asyncRoute(async (req, res) => res.json({ files: await sessions.listFiles(req.params.id, req.actor) })));
  app.get('/api/sessions/:id/files/:fileId', asyncRoute(async (req, res) => {
    const mode = req.query.mode;
    if (Object.keys(req.query).some(key => key !== 'mode') || mode !== undefined && !['preview', 'source'].includes(mode)) throw new ServiceError(400, 'Invalid SDK file mode.');
    const file = await sessions.readFile(req.params.id, req.params.fileId, mode, req.actor);
    if (file.kind === 'image') { sdkFileHeaders(res, file, mode); res.send(file.content); }
    else res.json(file);
  }));
  app.get('/api/sessions/:id/pull-requests', asyncRoute(async (req, res) => {
    if (!sessions.listPullRequests) throw new ServiceError(503, 'Pull requests unavailable.');
    const options = listQuery(req.query, 'pull request');
    res.json({ pullRequests: await sessions.listPullRequests(req.params.id, options, req.actor) });
  }));
  app.post('/api/sessions/:id/tasks', asyncRoute(async (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) throw new ServiceError(400, 'Task must contain 1–4000 characters.');
    res.status(201).json(await sessions.submit(req.params.id, req.body.task, req.body.requestId, req.actor, req.body.repository));
  }));
  app.post('/api/sessions/:id/runs/:run/stop', asyncRoute(async (req, res) => {
    res.json(await sessions.stop(req.params.id, req.params.run, req.actor));
  }));
  app.post('/api/sessions/:id/runs/:run/resume', asyncRoute(async (req, res) => {
    res.json(await sessions.resume(req.params.id, req.params.run, req.actor));
  }));
  app.post('/api/sessions/:id/runs/:run/answer', asyncRoute(async (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).some(key => !['requestId', 'text'].includes(key))) throw new ServiceError(400, 'Invalid author answer.');
    res.json(await sessions.answer(req.params.id, req.params.run, req.body.requestId, req.body.text, req.actor));
  }));
  app.post('/api/sessions/:id/claim', asyncRoute(async (req, res) => {
    res.json(await sessions.claim(req.params.id, req.actor));
  }));
  app.use((req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof ServiceError) return res.status(error.status).json({ error: error.message, ...(error.reload ? { reload: true } : {}) });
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
export function listen({ sessions, identity, host = '127.0.0.1', port = 4500, ephemeral = false, tls }) {
  const config = ephemeral && port === 0 && ['127.0.0.1', '::1', 'localhost'].includes(host) ? { host, port } : validateListener(host, port);
  return new Promise((resolve, reject) => {
    const server = listener(createApp(sessions, identity), tls).listen(config.port, config.host, () => resolve(server));
    server.once('error', reject);
  });
}
