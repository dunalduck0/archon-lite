import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pushRemote } from '../src/identity/push.js';

function basic(header) {
  if (typeof header !== 'string' || !header.startsWith('Basic ')) return null;
  let decoded;
  try { decoded = Buffer.from(header.slice(6), 'base64').toString('utf8'); }
  catch { return null; }
  const split = decoded.indexOf(':');
  if (split < 0) return null;
  return { username: decoded.slice(0, split), password: decoded.slice(split + 1) };
}

function packet(line) {
  const body = Buffer.from(line);
  return Buffer.concat([Buffer.from((body.length + 4).toString(16).padStart(4, '0')), body]);
}

const flush = Buffer.from('0000');

function refs(bare) {
  try {
    return execFileSync('git', ['--git-dir', bare, 'show-ref'], { encoding: 'utf8' })
      .split(/\r?\n/).filter(Boolean).map(line => {
        const [sha, ref] = line.split(' ');
        return { sha, ref };
      });
  } catch {
    return [];
  }
}

function advertisement(bare) {
  const listed = refs(bare);
  const chunks = [packet('# service=git-receive-pack\n'), flush];
  if (listed.length === 0) {
    chunks.push(packet(`0000000000000000000000000000000000000000 capabilities^{}\0report-status ofs-delta\n`));
  } else {
    listed.forEach((item, index) => {
      const caps = index === 0 ? '\0report-status ofs-delta' : '';
      chunks.push(packet(`${item.sha} ${item.ref}${caps}\n`));
    });
  }
  chunks.push(flush);
  return Buffer.concat(chunks);
}

function commands(body) {
  const lines = [];
  let offset = 0;
  while (offset + 4 <= body.length) {
    const size = Number.parseInt(body.toString('ascii', offset, offset + 4), 16);
    if (!Number.isFinite(size)) break;
    if (size === 0) {
      offset += 4;
      break;
    }
    if (size < 4 || offset + size > body.length) break;
    lines.push(body.toString('utf8', offset + 4, offset + size).replace(/\0[\s\S]*$/, '').replace(/\n$/, ''));
    offset += size;
  }
  return { lines, pack: body.subarray(offset) };
}

function accept(bare, body, ref = 'refs/heads/c2/v113-probe') {
  const parsed = commands(body);
  const updates = [];
  for (const line of parsed.lines) {
    const [oldSha, newSha, name] = line.split(' ');
    if (!/^[0-9a-f]{40}$/.test(oldSha ?? '') || !/^[0-9a-f]{40}$/.test(newSha ?? '') || !name) continue;
    updates.push({ oldSha, newSha, ref: name });
  }
  if (updates.length !== 1 || updates[0].ref !== ref) {
    return Buffer.concat([packet('unpack ok\n'), packet(`ng ${ref} denied\n`), flush]);
  }
  const update = updates[0];
  const current = refs(bare).find(item => item.ref === update.ref);
  if (current || update.oldSha !== '0'.repeat(40)) {
    return Buffer.concat([packet('unpack ok\n'), packet(`ng ${update.ref} already exists\n`), flush]);
  }
  if (!parsed.pack.includes(Buffer.from('PACK'))) {
    return Buffer.concat([packet('unpack index-pack failed\n'), flush]);
  }
  const packPath = join(bare, 'c2-pack');
  writeFileSync(packPath, parsed.pack);
  try {
    execFileSync('git', ['--git-dir', bare, 'index-pack', '--stdin', '--fix-thin'], { input: parsed.pack, stdio: ['pipe', 'pipe', 'pipe'] });
    execFileSync('git', ['--git-dir', bare, 'update-ref', update.ref, update.newSha], { stdio: 'ignore' });
  } catch {
    return Buffer.concat([packet('unpack index-pack failed\n'), flush]);
  } finally {
    rmSync(packPath, { force: true });
  }
  return Buffer.concat([packet('unpack ok\n'), packet(`ok ${update.ref}\n`), flush]);
}

export async function receivePack(options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'c2-receive-'));
  const project = 'archon-lite-arena.git';
  const bare = join(root, project);
  execFileSync('git', ['init', '--bare', '--template=', bare], { stdio: 'ignore' });
  if (options.existing === true) {
    const seed = mkdtempSync(join(tmpdir(), 'c2-seed-'));
    try {
      execFileSync('git', ['init', '--template=', '-b', 'c2/v113-probe', seed], { stdio: 'ignore' });
      writeFileSync(join(seed, 'c2-v113-probe.txt'), 'existing\n');
      execFileSync('git', ['-C', seed, 'add', '--', 'c2-v113-probe.txt'], { stdio: 'ignore' });
      execFileSync('git', ['-C', seed, 'commit', '-m', 'existing'], {
        stdio: 'ignore',
        env: { ...process.env, GIT_AUTHOR_NAME: 'c2', GIT_AUTHOR_EMAIL: 'c2@localhost', GIT_COMMITTER_NAME: 'c2', GIT_COMMITTER_EMAIL: 'c2@localhost' }
      });
      execFileSync('git', ['-C', seed, 'push', bare, 'HEAD:refs/heads/c2/v113-probe'], { stdio: 'ignore' });
    } finally {
      rmSync(seed, { recursive: true, force: true });
    }
  }
  const state = { posts: 0, challenges: 0, matched: 0, terminal: 0 };
  const server = createServer((req, res) => {
    if (options.redirect === true) {
      res.writeHead(302, { Location: 'http://127.0.0.1:9/redirected', 'Content-Length': '0' });
      res.end();
      return;
    }
    const auth = basic(req.headers.authorization);
    const matched = auth?.username === 'x-access-token' && auth.password === options.token;
    if (options.challenge !== false && !auth) {
      state.challenges += 1;
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="GitHub"', 'Content-Length': '0' });
      res.end();
      return;
    }
    if (auth && !matched) {
      state.terminal += 1;
      res.writeHead(401, { 'Content-Type': 'text/plain' });
      res.end('The requested URL returned error: 401');
      return;
    }
    if (matched && options.reject === '401') {
      state.terminal += 1;
      res.writeHead(401, { 'Content-Type': 'text/plain' });
      res.end('The requested URL returned error: 401');
      return;
    }
    if (matched && options.reject === 'ambiguous') {
      state.terminal += 1;
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('unavailable');
      return;
    }
    if (matched) state.matched += 1;
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname.endsWith('/info/refs')) {
      const body = advertisement(bare);
      res.writeHead(200, {
        'Content-Type': 'application/x-git-receive-pack-advertisement',
        'Cache-Control': 'no-cache',
        'Content-Length': body.length
      });
      res.end(body);
      return;
    }
    if (req.method === 'POST' && url.pathname.endsWith('/git-receive-pack')) {
      state.posts += 1;
      if (options.drop === true) {
        req.socket.destroy();
        return;
      }
      const chunks = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        const body = accept(bare, Buffer.concat(chunks));
        res.writeHead(200, {
          'Content-Type': 'application/x-git-receive-pack-result',
          'Cache-Control': 'no-cache',
          'Content-Length': body.length
        });
        res.end(body);
      });
      return;
    }
    res.writeHead(404, { 'Content-Length': '0' });
    res.end();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/${project}`,
    bare,
    state,
    async close() {
      await new Promise(resolve => server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    }
  };
}

export function routeGit(receiver, state) {
  return (command, args, options) => {
    const recorded = (args ?? []).map(item => String(item));
    state.commands.push({ command, args: recorded, env: { ...options?.env } });
    if (recorded.includes('push')) state.pushes += 1;
    const rewritten = recorded.map(arg => arg === pushRemote ? receiver.url : arg);
    return spawn(command, rewritten, options);
  };
}

function serveUpload(req, res, bare, advertise) {
  const args = ['upload-pack', '--stateless-rpc'];
  if (advertise) args.push('--advertise-refs');
  args.push(bare);
  const child = spawn('git', args, { stdio: ['pipe', 'pipe', 'pipe'] });
  const chunks = [];
  const body = [];
  let finished = false;
  const fail = () => {
    if (finished) return;
    finished = true;
    try { child.kill(); } catch { /* already gone */ }
    if (!res.headersSent) res.writeHead(500, { 'Content-Length': '0' });
    res.end();
  };
  child.stdout.on('data', chunk => chunks.push(chunk));
  child.on('error', fail);
  req.on('data', chunk => body.push(chunk));
  req.on('error', fail);
  req.on('end', () => {
    try { child.stdin.end(advertise ? undefined : Buffer.concat(body)); }
    catch { fail(); }
  });
  child.on('exit', () => {
    if (finished) return;
    finished = true;
    let out = Buffer.concat(chunks);
    if (advertise) out = Buffer.concat([packet('# service=git-upload-pack\n'), flush, out]);
    res.writeHead(200, {
      'Content-Type': advertise ? 'application/x-git-upload-pack-advertisement' : 'application/x-git-upload-pack-result',
      'Cache-Control': 'no-cache',
      'Content-Length': out.length
    });
    res.end(out);
  });
}

export async function parentedPack(options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'c2-parented-'));
  const project = 'archon-lite-arena.git';
  const bare = join(root, project);
  execFileSync('git', ['init', '--bare', '--template=', bare], { stdio: 'ignore' });
  let tip = null;
  let base = null;
  if (options.empty !== true) {
    const seed = mkdtempSync(join(tmpdir(), 'c2-parent-seed-'));
    try {
      execFileSync('git', ['init', '--template=', '-b', 'release', seed], { stdio: 'ignore' });
      writeFileSync(join(seed, 'README.md'), 'kept\n');
      writeFileSync(join(seed, 'gone.txt'), 'gone\n');
      const identity = {
        ...process.env,
        GIT_AUTHOR_NAME: 'c2',
        GIT_AUTHOR_EMAIL: 'c2@localhost',
        GIT_COMMITTER_NAME: 'c2',
        GIT_COMMITTER_EMAIL: 'c2@localhost'
      };
      execFileSync('git', ['-C', seed, 'add', '--', 'README.md', 'gone.txt'], { stdio: 'ignore' });
      execFileSync('git', ['-C', seed, 'commit', '-m', 'base'], { stdio: 'ignore', env: identity });
      writeFileSync(join(seed, 'README.md'), 'kept-changed\n');
      writeFileSync(join(seed, 'docs.txt'), 'note\n');
      execFileSync('git', ['-C', seed, 'add', '--', 'README.md', 'docs.txt'], { stdio: 'ignore' });
      execFileSync('git', ['-C', seed, 'rm', '--', 'gone.txt'], { stdio: 'ignore' });
      execFileSync('git', ['-C', seed, 'commit', '-m', 'tip'], { stdio: 'ignore', env: identity });
      execFileSync('git', ['-C', seed, 'push', bare, 'HEAD:refs/heads/release'], { stdio: 'ignore' });
      base = execFileSync('git', ['-C', seed, 'rev-parse', 'HEAD~1'], { encoding: 'utf8' }).trim();
      tip = execFileSync('git', ['-C', seed, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    } finally {
      rmSync(seed, { recursive: true, force: true });
    }
    execFileSync('git', ['--git-dir', bare, 'update-ref', 'refs/heads/main', base], { stdio: 'ignore' });
    execFileSync('git', ['--git-dir', bare, 'update-ref', 'refs/heads/c2/v113-probe', base], { stdio: 'ignore' });
    execFileSync('git', ['--git-dir', bare, 'symbolic-ref', 'HEAD', 'refs/heads/release'], { stdio: 'ignore' });
    if (options.existing === true) {
      execFileSync('git', ['--git-dir', bare, 'update-ref', 'refs/heads/c2/v115-probe', tip], { stdio: 'ignore' });
    }
  }
  const state = {
    routes: [], fetchAuth: 0, pushAuth: 0, fetchGets: 0, fetchPosts: 0, pushGets: 0, pushPosts: 0,
    challenges: 0, matched: 0, terminal: 0, advertisement: ''
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    state.routes.push(`${req.method} ${url.pathname}${url.search}`);
    if (options.redirect === true) {
      res.writeHead(302, { Location: 'http://127.0.0.1:9/redirected', 'Content-Length': '0' });
      res.end();
      return;
    }
    const upload = url.searchParams.get('service') === 'git-upload-pack' || url.pathname.endsWith('/git-upload-pack');
    const receive = url.searchParams.get('service') === 'git-receive-pack' || url.pathname.endsWith('/git-receive-pack');
    if (!upload && !receive) {
      res.writeHead(404, { 'Content-Length': '0' });
      res.end();
      return;
    }
    if (upload) {
      if (req.headers.authorization) state.fetchAuth += 1;
      if (req.method === 'GET') state.fetchGets += 1;
      if (req.method === 'POST') state.fetchPosts += 1;
      if (options.fetchChallenge === true) {
        state.challenges += 1;
        res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="GitHub"', 'Content-Length': '0' });
        res.end();
        return;
      }
      if (options.drop === 'fetch') {
        req.socket.destroy();
        return;
      }
      serveUpload(req, res, bare, req.method === 'GET');
      if (!state.advertisement && req.method === 'GET') {
        const chunks = [];
        const original = res.write;
        const originalEnd = res.end;
        res.write = (chunk, ...rest) => { if (chunk) chunks.push(Buffer.from(chunk)); return original.call(res, chunk, ...rest); };
        res.end = (chunk, ...rest) => {
          if (chunk) chunks.push(Buffer.from(chunk));
          state.advertisement = Buffer.concat(chunks).toString('utf8');
          return originalEnd.call(res, chunk, ...rest);
        };
      }
      return;
    }
    const auth = basic(req.headers.authorization);
    const matched = auth?.username === 'x-access-token' && auth.password === options.token;
    if (req.headers.authorization) state.pushAuth += 1;
    if (options.challenge !== false && !auth) {
      state.challenges += 1;
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="GitHub"', 'Content-Length': '0' });
      res.end();
      return;
    }
    if (auth && !matched) {
      state.terminal += 1;
      res.writeHead(401, { 'Content-Type': 'text/plain' });
      res.end('The requested URL returned error: 401');
      return;
    }
    if (matched && options.reject === '401') {
      state.terminal += 1;
      res.writeHead(401, { 'Content-Type': 'text/plain' });
      res.end('The requested URL returned error: 401');
      return;
    }
    if (matched && options.reject === 'ambiguous') {
      state.terminal += 1;
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('unavailable');
      return;
    }
    if (matched) state.matched += 1;
    if (req.method === 'GET' && url.pathname.endsWith('/info/refs')) {
      state.pushGets += 1;
      const body = advertisement(bare);
      res.writeHead(200, {
        'Content-Type': 'application/x-git-receive-pack-advertisement',
        'Cache-Control': 'no-cache',
        'Content-Length': body.length
      });
      res.end(body);
      return;
    }
    if (req.method === 'POST' && url.pathname.endsWith('/git-receive-pack')) {
      state.pushPosts += 1;
      if (options.drop === 'push' || options.drop === true) {
        req.socket.destroy();
        return;
      }
      const chunks = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        const body = accept(bare, Buffer.concat(chunks), 'refs/heads/c2/v115-probe');
        res.writeHead(200, {
          'Content-Type': 'application/x-git-receive-pack-result',
          'Cache-Control': 'no-cache',
          'Content-Length': body.length
        });
        res.end(body);
      });
      return;
    }
    res.writeHead(404, { 'Content-Length': '0' });
    res.end();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/${project}`,
    bare,
    tip,
    base,
    headRef: 'refs/heads/release',
    state,
    async close() {
      await new Promise(resolve => server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    }
  };
}

export function refSha(bare, ref) {
  try {
    return execFileSync('git', ['--git-dir', bare, 'rev-parse', ref], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

export function bareTip(bare) {
  try {
    const sha = execFileSync('git', ['--git-dir', bare, 'rev-parse', 'refs/heads/c2/v113-probe'], { encoding: 'utf8' }).trim();
    const blob = execFileSync('git', ['--git-dir', bare, 'cat-file', '-p', 'refs/heads/c2/v113-probe:c2-v113-probe.txt'], { encoding: 'utf8' });
    const files = execFileSync('git', ['--git-dir', bare, 'ls-tree', '-r', '--name-only', 'refs/heads/c2/v113-probe'], { encoding: 'utf8' }).trim();
    const commit = execFileSync('git', ['--git-dir', bare, 'cat-file', '-p', 'refs/heads/c2/v113-probe'], { encoding: 'utf8' });
    const heads = execFileSync('git', ['--git-dir', bare, 'show-ref'], { encoding: 'utf8' });
    return { sha, blob, files, commit, heads };
  } catch {
    return null;
  }
}
