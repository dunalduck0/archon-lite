import { createServer } from 'node:http';

// Test-only GitHub device, token and user double. Not a product stand-in and not a live fake.
export function deviceDouble(script) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method, url: req.url, body, authorization: req.headers.authorization ?? '' });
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
      res.writeHead(step.status ?? 200, {
        'Content-Type': step.type ?? 'application/json',
        ...(step.headers ?? {})
      });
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
      const sha = state.tips?.[repository] ?? state.tip ?? 'tip';
      if (branch === 'main') return { body: JSON.stringify({ object: { sha } }) };
      if (branch === 'c2/v15-probe' && state.refs.has(repository)) {
        return { body: JSON.stringify({ object: { sha } }) };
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

// Test-only pull protocol. Paths, title and body are the §3 literals, not product imports.
export function pullProtocol(state = {}) {
  state.posts = state.posts ?? [];
  state.pulls = state.pulls ?? new Map();
  state.calls = state.calls ?? [];
  return request => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const match = /^\/repos\/([^/]+\/[^/]+)\/pulls$/.exec(url.pathname);
    if (!match) return null;
    const repository = match[1];
    const authorization = request.headers.authorization ?? request.headers.Authorization ?? '';
    state.calls.push({ method: request.method, path: `${url.pathname}${url.search}`, authorization });
    if (state.drop?.method === request.method) {
      state.drop = null;
      if (request.method === 'POST') state.posts.push(request.body);
      return { drop: true };
    }
    if (request.method === 'GET') {
      const page = Number(url.searchParams.get('page') ?? '1');
      if (state.incomplete && page === 1) {
        return { body: JSON.stringify(Array.from({ length: 100 }, (_, index) => ({
          number: index + 1,
          head: { ref: 'other', sha: 'a'.repeat(40), repo: { full_name: repository } }
        }))) };
      }
      const pages = state.pages?.get(repository) ?? [state.pulls.get(repository) ?? []];
      const body = pages[page - 1] ?? [];
      const headers = page < pages.length
        ? { Link: `<${url.pathname}?state=all&per_page=100&page=${page + 1}>; rel="next"` }
        : {};
      return { body: JSON.stringify(body), headers };
    }
    if (state.reject && request.method === 'POST') {
      const status = state.reject;
      state.reject = null;
      state.posts.push(JSON.parse(request.body || '{}'));
      return { status, body: '{}' };
    }
    if (request.method === 'POST') {
      const payload = JSON.parse(request.body || '{}');
      state.posts.push(payload);
      const number = (state.number ?? 0) + 1;
      state.number = number;
      const sha = state.sha?.[repository];
      const created = {
        number, title: payload.title, body: payload.body,
        head: { ref: payload.head, sha, repo: { full_name: repository } },
        base: { ref: payload.base, repo: { full_name: repository, default_branch: state.defaultBranch ?? payload.base } }
      };
      if (!state.delay) {
        const list = state.pulls.get(repository) ?? [];
        list.push(created);
        state.pulls.set(repository, list);
      }
      return { status: 201, body: JSON.stringify(created) };
    }
    return { status: 404, body: '{}' };
  };
}

// Test-only v1.14 pull double. Not a product option and not a live GitHub stand-in.
export function openPullProtocol(state = {}) {
  const repository = state.binding?.repository ?? 'dunalduck0/archon-lite-arena';
  const branch = state.binding?.branch ?? 'c2/v113-probe';
  const head = state.binding?.head ?? 'a51560c77551d02f0d93816a937599da1b2da8c9';
  state.sha = state.sha ?? { [repository]: head };
  const pulls = pullProtocol(state);
  return request => {
    const path = request.url.split('?')[0];
    if (state.forceStatus) {
      const status = state.forceStatus;
      state.forceStatus = null;
      return { status, body: '{}' };
    }
    if (request.method === 'GET' && path === `/repos/${repository}`) {
      state.repoReads = (state.repoReads ?? 0) + 1;
      return { status: 404, body: '{}' };
    }
    if (request.method === 'GET' && path === `/repos/${repository}/git/ref/heads/${branch}`) {
      if (state.refStatus) return { status: state.refStatus, body: '{}' };
      return { body: JSON.stringify({ object: { sha: state.ref ?? head } }) };
    }
    return pulls(request) ?? { status: 404, body: '{}' };
  };
}

// Test-only review and merge protocol. Paths are the §3 literals, not product imports.
export function mergeProtocol(state = {}) {
  state.merges = state.merges ?? [];
  state.updates = state.updates ?? [];
  state.calls = state.calls ?? [];
  const probeFile = Buffer.from('archon-lite c2 v1.5 probe\n').toString('base64');
  return request => {
    if (state.enabled === false) return null;
    const url = new URL(request.url, 'http://127.0.0.1');
    const match = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(url.pathname);
    if (!match) return null;
    const repository = match[1];
    if (state.repository && repository !== state.repository) return null;
    const rest = match[2] ?? '';
    const authorization = request.headers.authorization ?? request.headers.Authorization ?? '';
    state.calls.push({ method: request.method, path: `${url.pathname}${url.search}`, authorization });
    if (state.forceStatus) {
      const status = state.forceStatus;
      state.forceStatus = null;
      return { status, body: '{}' };
    }
    if (state.reject && request.method === 'PUT' && rest.endsWith('/merge')) {
      const status = state.reject;
      state.reject = null;
      return { status, body: '{}' };
    }
    if (state.drop && state.drop.method === request.method && (state.drop.rest === undefined || rest === state.drop.rest)) {
      if (state.drop.apply && request.method === 'PUT' && rest.endsWith('/merge')) {
        state.merged = true;
        state.merges.push(request.body);
      }
      if (state.drop.apply && request.method === 'PUT' && rest.endsWith('/update-branch')) {
        state.head = state.nextHead ?? state.head;
        state.mergeable_state = 'clean';
        state.updates.push(request.body);
      }
      state.drop = null;
      return { drop: true };
    }
    if (request.method === 'GET' && rest === '') {
      return { body: JSON.stringify({ default_branch: state.defaultBranch ?? 'main' }) };
    }
    if (request.method === 'GET' && rest === `/pulls/${state.number ?? 0}`) {
      return { body: JSON.stringify({
        number: state.number, state: state.closed ? 'closed' : 'open', merged: state.merged === true,
        mergeable: state.mergeable === undefined ? true : state.mergeable,
        mergeable_state: state.mergeable_state ?? 'clean',
        head: { ref: 'c2/v15-probe', sha: state.head, repo: { full_name: repository } },
        base: { ref: state.defaultBranch ?? 'main', sha: state.baseSha ?? 'b'.repeat(40) }
      }) };
    }
    if (request.method === 'PUT' && rest === `/pulls/${state.number ?? 0}/merge`) {
      const payload = JSON.parse(request.body || '{}');
      if (payload.sha !== state.head) return { status: 409, body: JSON.stringify({ message: 'sha' }) };
      if (state.mergeable === false) return { status: 405, body: JSON.stringify({ message: 'not mergeable' }) };
      state.merges.push(request.body);
      state.merged = true;
      return { body: JSON.stringify({ sha: state.mergeSha ?? 'm'.repeat(40), merged: true, message: 'merged' }) };
    }
    if (request.method === 'PUT' && rest === `/pulls/${state.number ?? 0}/update-branch`) {
      const payload = JSON.parse(request.body || '{}');
      state.updates.push(request.body);
      if (payload.expected_head_sha !== state.head) return { status: 422, body: JSON.stringify({ message: 'expected' }) };
      state.head = state.nextHead ?? state.head;
      state.mergeable_state = state.afterState ?? 'clean';
      state.mergeable = true;
      return { status: 202, body: JSON.stringify({ message: 'Updating pull request branch.' }) };
    }
    if (request.method === 'GET' && rest.startsWith('/compare/')) {
      const spec = decodeURIComponent(rest.slice('/compare/'.length));
      const scripted = state.compares?.[spec];
      if (scripted) return { body: JSON.stringify(scripted) };
      const [base, head] = spec.split('...');
      const moved = head === state.nextHead || (head === state.head && head !== state.original);
      if (base === state.original && moved) {
        return { body: JSON.stringify({ status: 'ahead', behind_by: 0, commits: state.commits ?? [] }) };
      }
      if (base === (state.baseSha ?? 'b'.repeat(40)) && (head === state.head || head === state.nextHead)) {
        const behind = state.mergeable_state === 'behind';
        return { body: JSON.stringify({ status: behind ? 'behind' : 'ahead', behind_by: behind ? 1 : 0, ahead_by: behind ? 0 : 1, commits: state.commits ?? [] }) };
      }
      return { body: JSON.stringify({ status: 'diverged', behind_by: 1, commits: [] }) };
    }
    if (request.method === 'GET' && rest.startsWith('/contents/c2/v15-probe.txt')) {
      return { body: JSON.stringify({ content: state.probe ?? probeFile, encoding: 'base64' }) };
    }
    if (request.method === 'GET' && rest.startsWith('/git/ref/heads/')) {
      return { body: JSON.stringify({ object: { sha: state.baseSha ?? 'b'.repeat(40) } }) };
    }
    if (request.method === 'GET' && /\/commits\/[^/]+\/check-runs$/.test(rest)) {
      const sha = rest.split('/')[2];
      return { body: JSON.stringify({ check_runs: state.checks?.[sha] ?? [] }) };
    }
    if (request.method === 'GET' && /\/commits\/[^/]+\/status$/.test(rest)) {
      const sha = rest.split('/')[2];
      return { body: JSON.stringify({ statuses: state.statuses?.[sha] ?? [] }) };
    }
    if (request.method === 'GET' && rest === `/pulls/${state.number ?? 0}/reviews`) {
      return { body: JSON.stringify(state.reviews ?? []) };
    }
    if (request.method === 'GET' && rest === '/actions/workflows/review.yml/runs') {
      return { body: JSON.stringify({ workflow_runs: state.runs ?? [] }) };
    }
    return null;
  };
}

// Test-only failed-check repair protocol. Paths and bodies are the §3 literals, not product imports.
export function repairProtocol(state = {}) {
  state.calls = state.calls ?? [];
  state.writes = state.writes ?? [];
  state.pulls = state.pulls ?? [];
  return request => {
    if (state.enabled === false) return null;
    const url = new URL(request.url, 'http://127.0.0.1');
    const match = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(url.pathname);
    if (!match) return null;
    const repository = match[1];
    if (state.repository && repository !== state.repository) return null;
    const rest = match[2] ?? '';
    state.calls.push({ method: request.method, path: `${url.pathname}${url.search}`, body: request.body });
    if (state.forceStatus) {
      const status = state.forceStatus;
      state.forceStatus = null;
      return { status, body: '{}' };
    }
    if (state.drop && state.drop.method === request.method && (state.drop.rest === undefined || rest === state.drop.rest)) {
      if (state.drop.apply && request.method === 'POST' && rest === '/git/refs') state.branch = state.tip;
      if (state.drop.apply && request.method === 'PUT') {
        const payload = JSON.parse(request.body || '{}');
        state.file = payload.content;
        state.head = state.fixedSha ?? state.head;
        state.branch = state.head;
      }
      if (state.drop.apply && request.method === 'POST' && rest === '/pulls') {
        const payload = JSON.parse(request.body || '{}');
        const number = state.number ?? 30;
        state.number = number;
        state.pulls.push({
          number, title: payload.title, body: payload.body, user: { id: Number(state.authorId) },
          head: { ref: payload.head, sha: state.head, repo: { full_name: repository } },
          base: { ref: payload.base }
        });
      }
      state.writes.push(request.body);
      state.drop = null;
      return { drop: true };
    }
    if (request.method === 'GET' && rest === '') return { body: JSON.stringify({ default_branch: state.defaultBranch ?? 'main' }) };
    if (request.method === 'GET' && rest.startsWith('/git/ref/heads/')) {
      const branch = decodeURIComponent(rest.slice('/git/ref/heads/'.length));
      if (branch === (state.defaultBranch ?? 'main')) return { body: JSON.stringify({ object: { sha: state.tip } }) };
      if (branch === 'c2/v18-repair' && state.branch) return { body: JSON.stringify({ object: { sha: state.branch } }) };
      return { status: 404, body: JSON.stringify({ message: 'Not Found' }) };
    }
    if (request.method === 'GET' && rest === '/pulls') {
      if (state.incomplete) return { body: JSON.stringify(Array.from({ length: 100 }, (_, index) => ({ number: index + 1, head: { ref: 'other', sha: 'a'.repeat(40), repo: { full_name: repository } } }))) };
      const page = Number(url.searchParams.get('page') ?? '1');
      const body = page === 1 ? state.pulls : [];
      return { body: JSON.stringify(body) };
    }
    if (request.method === 'POST' && rest === '/git/refs') {
      const payload = JSON.parse(request.body || '{}');
      state.writes.push(request.body);
      state.branch = payload.sha;
      return { status: 201, body: JSON.stringify({ ref: payload.ref, object: { sha: payload.sha } }) };
    }
    if (request.method === 'PUT' && rest === '/contents/c2/v18-repair.test.js') {
      const payload = JSON.parse(request.body || '{}');
      state.writes.push(request.body);
      if (state.file && payload.sha !== state.blob) return { status: 409, body: JSON.stringify({ message: 'sha' }) };
      state.file = payload.content;
      state.head = payload.message === 'c2 v1.8 repair fix' ? (state.fixedSha ?? state.head) : (state.createdSha ?? state.tip);
      state.branch = state.head;
      state.blob = state.blob ?? 'e'.repeat(40);
      return { status: payload.message === 'c2 v1.8 repair fix' ? 200 : 201, body: JSON.stringify({ content: { sha: state.blob }, commit: { sha: state.head } }) };
    }
    if (request.method === 'GET' && rest.startsWith('/contents/c2/v18-repair.test.js')) {
      if (!state.file) return { status: 404, body: JSON.stringify({ message: 'Not Found' }) };
      return { body: JSON.stringify({ content: state.file, encoding: 'base64', sha: state.blob ?? 'e'.repeat(40) }) };
    }
    if (request.method === 'POST' && rest === '/pulls') {
      const payload = JSON.parse(request.body || '{}');
      state.writes.push(request.body);
      const number = state.number ?? 30;
      const created = {
        number, title: payload.title, body: payload.body,
        user: { id: Number(state.authorId) },
        head: { ref: payload.head, sha: state.head, repo: { full_name: repository } },
        base: { ref: payload.base }
      };
      state.pulls.push(created);
      state.number = number;
      return { status: 201, body: JSON.stringify(created) };
    }
    if (request.method === 'GET' && rest === `/pulls/${state.number ?? 0}`) {
      if (!state.number) return { status: 404, body: JSON.stringify({ message: 'Not Found' }) };
      return { body: JSON.stringify({
        number: state.number, state: state.closed ? 'closed' : 'open', merged: state.merged === true,
        user: { id: Number(state.authorId) },
        head: { ref: state.ref ?? 'c2/v18-repair', sha: state.head, repo: { full_name: repository } },
        base: { ref: state.defaultBranch ?? 'main' }
      }) };
    }
    if (request.method === 'GET' && /\/commits\/[^/]+\/check-runs$/.test(rest)) {
      const sha = rest.split('/')[2];
      const pages = state.checkPages?.[sha];
      if (pages) {
        const page = Number(url.searchParams.get('page') ?? '1');
        const headers = page < pages.length ? { Link: `<${url.pathname}?per_page=100&page=${page + 1}>; rel="next"` } : {};
        return { body: JSON.stringify({ check_runs: pages[page - 1] ?? [] }), headers };
      }
      return { body: JSON.stringify({ check_runs: state.checks?.[sha] ?? [] }) };
    }
    if (request.method === 'GET' && /\/commits\/[^/]+\/status$/.test(rest)) {
      const sha = rest.split('/')[2];
      return { body: JSON.stringify({ statuses: state.statuses?.[sha] ?? [] }) };
    }
    if (request.method === 'GET' && /\/pulls\/\d+\/reviews$/.test(rest)) {
      const page = Number(url.searchParams.get('page') ?? '1');
      const pages = state.reviewPages ?? [state.reviews ?? []];
      const headers = page < pages.length ? { Link: `<${url.pathname}?per_page=100&page=${page + 1}>; rel="next"` } : {};
      return { body: JSON.stringify(pages[page - 1] ?? []), headers };
    }
      if (state.exclusive === false) return null;
    return { status: 404, body: JSON.stringify({ message: 'Not Found' }) };
  };
}

// Test-only commits read. The raw path keeps slash encoding; this is not a product stand-in.
export function storedZip(names, text = 'archon-lite\n') {
  const data = Buffer.from(text);
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const name of names) {
    const named = Buffer.from(name);
    const local = Buffer.alloc(30 + named.length + data.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(named.length, 26);
    named.copy(local, 30);
    data.copy(local, 30 + named.length);
    const central = Buffer.alloc(46 + named.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(named.length, 28);
    central.writeUInt32LE(offset, 42);
    named.copy(central, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

export function readProtocol(state = {}) {
  const commits = commitsProtocol(state);
  state.calls = state.calls ?? [];
  return request => {
    const raw = String(request.url ?? '').split('?')[0];
    const authorization = request.headers.authorization ?? request.headers.Authorization ?? '';
    const repo = request.method === 'GET' ? /^\/repos\/([^/]+\/[^/]+)$/.exec(raw) : null;
    const zip = request.method === 'GET' ? /^\/repos\/([^/]+\/[^/]+)\/zipball\/(.+)$/.exec(raw) : null;
    if (repo || zip) {
      const stage = repo ? 'repo' : 'zip';
      state.calls.push({ method: 'GET', path: raw, authorization, stage });
      if (state.dropStage === stage) {
        state.dropStage = null;
        return { drop: true };
      }
      if (state.statusStage === stage) {
        const status = state.failStatus;
        state.statusStage = null;
        state.failStatus = null;
        return { status, body: '{}' };
      }
      if (repo && state.headerStage === 'repo') {
        const headers = state.headers;
        state.headerStage = null;
        state.headers = null;
        return { status: 302, headers, body: '' };
      }
      if (repo) {
        return { body: JSON.stringify({
          full_name: state.fullName ?? repo[1],
          default_branch: state.branch ?? null
        }) };
      }
      if (state.zipLocation) return { status: 302, headers: { Location: state.zipLocation }, body: '' };
      if (state.zip) return { status: 200, type: 'application/zip', body: state.zip };
      return { status: 404, body: '{}' };
    }
    return commits(request);
  };
}

export function commitsProtocol(state = {}) {
  state.calls = state.calls ?? [];
  return request => {
      const raw = String(request.url ?? '').split('?')[0];
      const match = /^\/repos\/([^/]+\/[^/]+)\/commits\/(.+)$/.exec(raw);
      if (!match || request.method !== 'GET') return null;
      const repository = match[1];
      const authorization = request.headers.authorization ?? request.headers.Authorization ?? '';
      state.calls.push({ method: request.method, path: raw, authorization });
      if (state.drop) {
        state.drop = null;
        return { drop: true };
      }
      if (state.status) {
        const status = state.status;
        const headers = state.headers;
        state.status = null;
        return { status, headers, body: state.body ?? '{}' };
      }
      let branch = match[2];
      try { branch = decodeURIComponent(branch); } catch { return { status: 400, body: '{}' }; }
      const expected = state.branches?.[repository] ?? state.branch;
      const sha = state.shas?.[repository] ?? state.sha;
      if (branch !== expected || typeof sha !== 'string') return { status: 404, body: '{}' };
      return { body: JSON.stringify({ sha }) };
  };
}
