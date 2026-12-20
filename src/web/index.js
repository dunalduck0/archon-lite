import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { sessions } from '../sessions/index.js';
import { publicDeviceStatus, sessionMaxAge } from '../identity/index.js';
import { markdown, view } from './render.js';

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
  if (req.method === 'GET' && req.url === '/auth') return json(200, { github: !!app.github });
  const token = /(?:^|; *)c2=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
  const identity = () => app.single ? 'live' : app.browser.access(token);
  const cookie = value => res.setHeader('Set-Cookie',
    `c2=${value}; Path=/; HttpOnly; SameSite=Strict${lan ? '; Secure' : ''}${String(value).includes('Max-Age') ? '' : `; Max-Age=${sessionMaxAge}`}`);
  try {
    if (req.method === 'GET') {
      const asset = new Map([['/', 'index.html'], ['/app.js', 'app.js'], ['/theme.js', 'theme.js'],
        ['/sidebar.js', 'sidebar.js'],
        ['/home.js', 'home.js'], ['/file.js', 'file.js'], ['/style.css', 'style.css']]).get(req.url.split('?')[0]);
      if (asset) {
        const data = readFileSync(new URL(asset, import.meta.url));
        const mime = asset.endsWith('.js') ? 'javascript' : asset.split('.')[1];
        return res.writeHead(200, { 'Content-Type': `text/${mime}; charset=utf-8` }).end(data);
      }
      const author = token || app.single ? await identity() : undefined;
      const files = /^\/sessions\/([\w-]{1,100})\/files(?:\/(.*))?$/.exec(req.url);
      if (files) {
        // An opaque sandbox cannot send SameSite=Strict cookies on navigation.
        // Reveal nothing; only a user-opened tab can retry from our own origin.
        if (!author && !token && req.headers['sec-fetch-user'] === '?1' &&
            req.headers['sec-fetch-dest'] === 'document') {
          return res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' })
            .end('<!doctype html><script type="module" src="/file.js"></script>Unauthorized');
        }
        app.admit(author);
        const [, id, encoded] = files;
        if (encoded === undefined) return json(200, await app.files(author, id));
        let path;
        try { path = encoded.split('/').map(decodeURIComponent).join('/'); }
        catch { return json(404, 'not found'); }
        if (path.split('/').map(encodeURIComponent).join('/') !== encoded) return json(404, 'not found');
        const file = await app.files(author, id, path);
        if (!file?.image && file?.text === undefined) return json(404, 'not found');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src data:; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
        const page = view(path, req.url, file, app.admit(author));
        return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page);
      }
      if (app.github && req.url === '/github/device') {
        const flowId = /(?:^|; *)c2f=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
        if (!flowId) return json(404, { status: 'missing' });
        const full = await app.browser.poll(flowId);
        if (full.status === 'granted') {
          res.setHeader('Set-Cookie', [
            `c2=${full.sessionToken}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${sessionMaxAge}${lan ? '; Secure' : ''}`,
            `c2f=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${lan ? '; Secure' : ''}`
          ]);
        }
        return json(200, publicDeviceStatus(full));
      }
      if (req.url === '/me') return json(200, app.admit(author));
      if (req.url === '/repositories') return json(200, app.repositories(author));
      if (req.url === '/delivery') {
        app.admit(author);
        return json(200, app.delivery);
      }
      if (req.url === '/runs') return json(200, await app.list(author));
      const lookup = /^\/acceptance\/([\w-]{1,100})$/.exec(req.url);
      if (lookup) return json(200, await app.acceptance(author, lookup[1]));
      const conversation = /^\/runs\/([\w-]{1,100})\?markdown$/.exec(req.url);
      if (conversation) {
        const rows = await app.history(author, conversation[1]);
        return json(200, rows.map(row => ({
          ...row, prompt: markdown(row.text), reply: row.reply && markdown(row.reply),
          notes: row.notes.map(markdown),
          questions: row.questions.map(item => ({
            ...item, question: markdown(item.question), answer: item.answer && markdown(item.answer)
          }))
        })));
      }
      if (/^\/runs\/[\w-]{1,100}$/.test(req.url)) return json(200, await app.history(author, req.url.slice(6)));
    }
    if (req.method === 'POST') {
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
      if (app.github && req.url === '/github/device') {
        const issued = await app.browser.begin();
        res.setHeader('Set-Cookie',
          `c2f=${issued.flowId}; Path=/; HttpOnly; SameSite=Strict${lan ? '; Secure' : ''}`);
        return json(200, {
          verificationUri: issued.verificationUri, userCode: issued.userCode, interval: issued.interval
        });
      }
      if (!app.single && req.url === '/login') {
        if (!input?.account || Object.keys(input).length !== 1) return json(400, 'Invalid');
        const access = await app.browser.login(input.account, token);
        cookie(access.token);
        return json(200, access.author);
      }
      if (!app.single && req.url === '/logout') {
        await app.browser.logout(token);
        cookie('; Max-Age=0');
        return json(200, null);
      }
      if (!app.single && req.url === '/members') return json(200, await app.browser.change(await identity(), input));
      if (req.url === '/claim') return json(200, await app.claim(await identity(), input));
      if (req.url === '/control') return json(200, await app.control(await identity(), input));
      if (req.url === '/runs') return json(202, await app.submit(await identity(), input));
    }
    return json(404, 'Missing');
  } catch (error) {
    if (error.message === 'Repository denied') return json(403, 'Repository denied. Restore author access and retry.');
    const status = new Map([['Unauthorized', 401], ['Not owner', 403], ['Not holder', 403], ['Not author', 403],
      ['Invalid', 400], ['Content withheld', 422], ['Missing', 404], ['Conflict', 409],
      ['Provider unavailable', 502], ['Provider response rejected', 502]]).get(error.message);
    if (error.message === 'Provider unavailable' || error.message === 'Provider response rejected') {
      return json(status, 'Sign-in unavailable. Retry.');
    }
    return status ? json(status, error.message) : json(503, 'Check storage and restart Sessions.');
  }
}

export async function start(config, lan, privateListen) {
  process.title = 'c2-sessions';
  if (lan && (!Buffer.isBuffer(lan.token) || lan.token.length < 32)) throw Error('Missing LAN key');
  const address = lan ? '192.168.1.55' : '127.0.0.1';
  let app, shutdown, controls;
  const server = lan ? createSecureServer(lan.tls) : createServer();
  server.on('request', (req, res) => route(req, res, app, `${address}:4201`, lan));
  server.listen(4201, address);
  await once(server, 'listening');
  function close() {
    if (!shutdown) {
      const stopped = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      controls?.close();
      shutdown = Promise.all([stopped, app?.close()]);
    }
    return shutdown;
  }
  try {
    app = await sessions(config, () => {
      console.error('Storage unavailable. Check PostgreSQL and restart Sessions.');
      void close();
    });
    if (privateListen) controls = await privateListen(app);
    return close;
  } catch (error) {
    await close();
    throw error;
  }
}
