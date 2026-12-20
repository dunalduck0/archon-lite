import { createServer } from 'node:http';

// Test-only GitHub device, token and user double. Not a product stand-in and not a live fake.
export function deviceDouble(script) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method, url: req.url, body });
      let step;
      try { step = script({ method: req.method, url: req.url, body, headers: req.headers }); }
      catch (error) {
        res.writeHead(500, { 'Content-Type': 'text/plain' }).end('script refused');
        return;
      }
      if (step?.drop) {
        req.socket.destroy();
        return;
      }
      if (!step) {
        res.writeHead(500, { 'Content-Type': 'text/plain' }).end('unscripted');
        return;
      }
      res.writeHead(step.status ?? 200, { 'Content-Type': step.type ?? 'application/json' });
      res.end(step.body ?? '');
    });
  });
  return {
    requests,
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
    }),
    close: () => new Promise(resolve => server.close(resolve))
  };
}

// Test-only probe protocol. Paths and body are the §3 literals, not product imports.
export function probeProtocol(state = {}) {
  state.refs = state.refs ?? new Set();
  state.files = state.files ?? new Map();
  state.calls = state.calls ?? [];
  return request => {
    const path = request.url.split('?')[0];
    const match = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(path);
    if (!match) return null;
    const repository = match[1];
    const rest = match[2] ?? '';
    const authorization = request.headers.authorization ?? request.headers.Authorization ?? '';
    state.calls.push({ method: request.method, path, authorization });
    if (state.drop && state.drop.method === request.method && (state.drop.rest === undefined || rest === state.drop.rest)) {
      state.drop = null;
      return { drop: true };
    }
    if (request.method === 'GET' && rest === '') {
      return { body: JSON.stringify({ default_branch: 'main' }) };
    }
    if (request.method === 'GET' && rest.startsWith('/git/ref/heads/')) {
      const branch = rest.slice('/git/ref/heads/'.length);
      if (branch === 'main') return { body: JSON.stringify({ object: { sha: state.tip ?? 'tip' } }) };
      if (branch === 'c2/v15-probe' && state.refs.has(repository)) {
        return { body: JSON.stringify({ object: { sha: state.tip ?? 'tip' } }) };
      }
      return { status: 404, body: JSON.stringify({ message: 'Not Found' }) };
    }
    if (request.method === 'POST' && rest === '/git/refs') {
      state.created = JSON.parse(request.body || '{}');
      state.refs.add(repository);
      return { status: 201, body: JSON.stringify({ ref: state.created.ref, object: { sha: state.created.sha } }) };
    }
    if (request.method === 'PUT' && rest === '/contents/c2/v15-probe.txt') {
      state.put = JSON.parse(request.body || '{}');
      state.files.set(repository, state.put.content);
      return { status: 201, body: JSON.stringify({ commit: { sha: state.sha ?? 'written' } }) };
    }
    if (request.method === 'GET' && rest === '/contents/c2/v15-probe.txt') {
      if (state.readback) return { status: 200, body: JSON.stringify(state.readback) };
      const content = state.files.get(repository);
      if (!content) return { status: 404, body: JSON.stringify({ message: 'Not Found' }) };
      return { status: 200, body: JSON.stringify({ content, encoding: 'base64', size: 26 }) };
    }
    return { status: 404, body: JSON.stringify({ message: 'Not Found' }) };
  };
}
