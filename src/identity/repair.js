export const repairBranch = 'c2/v18-repair';
export const repairPath = 'c2/v18-repair.test.js';
export const repairTitle = 'c2 v1.8 repair';
export const repairBody = 'archon-lite c2 v1.8 repair';
export const repairMessage = 'c2 v1.8 repair';
export const repairFixMessage = 'c2 v1.8 repair fix';
export const repairRepository = 'dunalduck0/archon-lite-arena-c2';
export const repairFailing = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('c2 v1.8 repair', () => {\n  assert.equal(1, 0);\n});\n";
export const repairPassing = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('c2 v1.8 repair', () => {\n  assert.equal(1, 1);\n});\n";

const mergedNumbers = new Set([8, 2]);

function repairOutcome(fields) {
  return {
    ok: false, denial: null, stopped: null, status: null, calls: 0, signIn: false,
    number: null, sha: null, blocker: false, pending: false, observed: null, repository: null,
    check: null, conclusion: null, attributed: false, actionable: false, finding: null,
    scope: null, insufficient: false, unrelated: false, closed: false, mergedProbe: false,
    contentKind: null, checkState: null, reviewState: null, review: null, mutated: false,
    branchExists: false, pullExists: false, base: null, tip: null, ...fields
  };
}

function decode(content) {
  try { return Buffer.from(String(content ?? '').replace(/\s/g, ''), 'base64').toString(); }
  catch { return null; }
}

function contentKind(text) {
  if (text === repairFailing) return 'failing';
  if (text === repairPassing) return 'passing';
  if (typeof text === 'string') return 'other';
  return 'unknown';
}

function outOfScope(body) {
  return /rename|different task|account|branch rule|ruleset|branch-rule/i.test(String(body ?? ''));
}

export async function authorRepair(row, repository, options = {}) {
  const number = Number.isInteger(options.number) ? options.number : null;
  const mergedProbe = mergedNumbers.has(number);
  if (!row || row.revoked || row.admitted === false || row.bound === false || repository !== repairRepository ||
      row.login !== 'dunalduck0' || mergedProbe) {
    return repairOutcome({ denial: 'Repository denied', repository, mergedProbe, number });
  }
  const mode = options.mode;
  if (!['inspect', 'open', 'status', 'fix'].includes(mode)) return repairOutcome({ denial: 'Repository denied', repository });
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const api = (options.api ?? 'https://api.github.com').replace(/\/$/, '');
  let calls = 0;
  let mutated = false;
  const stop = (stopped, status = null, extra = {}) => repairOutcome({
    stopped, status, calls, signIn: status === 401, repository, number: extra.number ?? number,
    sha: extra.sha ?? null, blocker: extra.blocker === true, pending: extra.pending === true,
    observed: extra.observed ?? stopped, mutated, ...extra, calls, signIn: status === 401, repository
  });
  const request = async (path, init = {}) => {
    calls += 1;
    let response;
    try {
      response = await fetchImpl(`${api}${path}`, {
        ...init,
        redirect: 'manual',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${row.token}`,
          'User-Agent': 'archon-lite',
          ...(init.headers ?? {})
        }
      });
    } catch {
      return { lost: true };
    }
    if (!response || typeof response.status !== 'number') return { lost: true };
    const link = response.headers?.get?.('link') ?? response.headers?.link ?? '';
    if (response.status === 0 || (response.status >= 300 && response.status < 400)) {
      return { status: response.status || 302, body: null, link: String(link) };
    }
    if (response.status === 204) return { status: 204, body: null, link: String(link) };
    let text = '';
    try { text = await response.text(); }
    catch {
      return response.status >= 200 && response.status < 300
        ? { lost: true, status: response.status }
        : { status: response.status, body: null, link: String(link) };
    }
    if (!text) return { status: response.status, body: null, link: String(link) };
    try { return { status: response.status, body: JSON.parse(text), link: String(link) }; }
    catch {
      return response.status >= 200 && response.status < 300
        ? { lost: true, status: response.status }
        : { status: response.status, body: null, link: String(link) };
    }
  };
  const failed = result => result?.lost
    ? stop('response-lost', result.status ?? null, { mutated })
    : stop('http', result?.status ?? null, { mutated });
  async function listed(path, pick) {
    const items = [];
    for (let page = 1; page <= 20; page++) {
      const joiner = path.includes('?') ? '&' : '?';
      const result = await request(`${path}${joiner}per_page=100&page=${page}`);
      if (result.lost || result.status !== 200 || result.body == null || typeof result.body !== 'object') {
        return { failed: failed(result) };
      }
      const batch = pick(result.body);
      if (!Array.isArray(batch) || batch.some(item => !item || typeof item !== 'object')) {
        return { failed: stop('read-failed', result.status, { insufficient: true }) };
      }
      items.push(...batch);
      if (/rel="?next"?/.test(result.link ?? '')) continue;
      if (batch.length === 100) return { failed: stop('read-failed', 200, { insufficient: true }) };
      return { items };
    }
    return { failed: stop('read-failed', 200, { insufficient: true }) };
  }
  const repo = await request(`/repos/${repository}`);
  if (repo.lost || repo.status !== 200 || typeof repo.body?.default_branch !== 'string' || !repo.body.default_branch) {
    return repo.lost || repo.status !== 200 ? failed(repo) : stop('read-failed', repo.status);
  }
  const base = repo.body.default_branch;
  const tip = await request(`/repos/${repository}/git/ref/heads/${base}`);
  if (tip.lost || tip.status !== 200 || !/^[0-9a-f]{40}$/.test(tip.body?.object?.sha ?? '')) {
    return tip.lost || tip.status !== 200 ? failed(tip) : stop('read-failed', tip.status);
  }
  const tipSha = tip.body.object.sha;
  const ref = await request(`/repos/${repository}/git/ref/heads/${repairBranch}`);
  if (ref.lost) return stop('response-lost', ref.status ?? null);
  if (ref.status !== 200 && ref.status !== 404) return stop('http', ref.status);
  const branchSha = ref.status === 200 ? ref.body?.object?.sha : null;
  const branchExists = ref.status === 200 && /^[0-9a-f]{40}$/.test(branchSha ?? '');
  if (ref.status === 200 && !branchExists) return stop('read-failed', 200);
  async function pulls() {
    return listed(`/repos/${repository}/pulls?state=all`, body => body);
  }
  function matching(items) {
    const hits = items.filter(pull => pull?.head?.ref === repairBranch && pull?.head?.repo?.full_name === repository &&
      Number.isInteger(pull.number) && pull.number > 0 && /^[0-9a-f]{40}$/.test(pull.head?.sha ?? ''));
    if (hits.length > 1) return { blocker: true };
    return { pull: hits[0] ?? null };
  }
  if (mode === 'inspect' || mode === 'open') {
    const found = await pulls();
    if (found.failed) return found.failed;
    const classified = matching(found.items);
    if (classified.blocker) return stop('extra', 200, { blocker: true, pullExists: true, branchExists, base, tip: tipSha });
    if (mode === 'inspect') {
      return repairOutcome({
        ok: true, calls, repository, branchExists, pullExists: !!classified.pull, base, tip: tipSha,
        number: classified.pull?.number ?? null, sha: classified.pull?.head?.sha ?? branchSha,
        observed: classified.pull ? 'existing' : branchExists ? 'branch-exists' : 'absent'
      });
    }
    if (branchExists || classified.pull) {
      return stop(classified.pull ? 'exists' : 'branch-exists', 200, {
        branchExists, pullExists: !!classified.pull, number: classified.pull?.number ?? null,
        sha: classified.pull?.head?.sha ?? branchSha, observed: 'existing'
      });
    }
    if (options.tip && options.tip !== tipSha) return stop('drift', 200, { observed: 'drift', tip: tipSha, base });
    mutated = true;
    const createdRef = await request(`/repos/${repository}/git/refs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: `refs/heads/${repairBranch}`, sha: tipSha })
    });
    if (createdRef.lost || createdRef.status !== 201) return failed(createdRef);
    const file = await request(`/repos/${repository}/contents/${repairPath}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: repairMessage,
        content: Buffer.from(repairFailing).toString('base64'),
        branch: repairBranch
      })
    });
    if (file.lost || file.status !== 201 || !/^[0-9a-f]{40}$/.test(file.body?.commit?.sha ?? '')) return failed(file);
    const sha = file.body.commit.sha;
    const opened = await request(`/repos/${repository}/pulls`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: repairTitle, body: repairBody, head: repairBranch, base })
    });
    if (opened.lost || opened.status == null) return stop('response-lost', opened.status ?? null, { mutated: true, sha });
    if (opened.status !== 201) return stop('http', opened.status, { mutated: true, sha });
    const pull = opened.body ?? {};
    if (pull.title !== repairTitle || pull.body !== repairBody || pull.head?.ref !== repairBranch ||
        pull.head?.sha !== sha || pull.head?.repo?.full_name !== repository || pull.base?.ref !== base ||
        String(pull.user?.id ?? '') !== String(row.author) || !Number.isInteger(pull.number) || pull.number <= 0) {
      return stop('mismatch', opened.status, { blocker: true, mutated: true, sha, number: pull.number ?? null });
    }
    return repairOutcome({
      ok: true, calls, repository, number: pull.number, sha, observed: 'created', mutated: true, base, status: 201
    });
  }
  if (!number) return stop('read-failed');
  const pull = await request(`/repos/${repository}/pulls/${number}`);
  if (pull.lost || pull.status !== 200) return pull.lost || pull.status !== 200 ? failed(pull) : stop('read-failed', pull.status);
  const body = pull.body ?? {};
  if (body.head?.ref === 'c2/v15-probe' || body.head?.ref !== repairBranch || body.head?.repo?.full_name !== repository ||
      body.base?.ref !== base || !/^[0-9a-f]{40}$/.test(body.head?.sha ?? '')) {
    return stop('read-failed', 200, { mergedProbe: body.head?.ref === 'c2/v15-probe' });
  }
  if (String(body.user?.id ?? '') !== String(row.author)) return stop('author', 200, { sha: body.head.sha });
  const sha = body.head.sha;
  const closed = body.state !== 'open' || body.merged === true;
  if (closed) return stop('closed', 200, { closed: true, sha, number, observed: 'closed' });
  const file = await request(`/repos/${repository}/contents/${repairPath}?ref=${sha}`);
  const kind = file.lost || file.status !== 200 ? 'unknown' : contentKind(decode(file.body?.content));
  if (mode === 'fix' && options.baseSha && options.baseSha !== sha) {
    return stop('drift', 200, { sha, number, contentKind: kind, observed: 'drift' });
  }
  if (typeof options.cancelled === 'function') {
    let cancelled = false;
    try { cancelled = await options.cancelled() === true; }
    catch { return stop('read-failed', 200, { sha, number }); }
    if (cancelled) return stop('stale', 200, { sha, number, observed: 'stale' });
  }
  const checks = await listed(`/repos/${repository}/commits/${sha}/check-runs`, item => item.check_runs);
  if (checks.failed) return checks.failed;
  const status = await request(`/repos/${repository}/commits/${sha}/status`);
  if (status.lost || (status.status !== 200 && status.status !== 404)) return failed(status);
  if (status.status !== 404 && !Array.isArray(status.body?.statuses)) return stop('read-failed', status.status, { insufficient: true, sha });
  const reviews = await listed(`/repos/${repository}/pulls/${number}/reviews`, item => item);
  if (reviews.failed) return reviews.failed;
  const onHead = value => !value.head_sha || value.head_sha === sha;
  const tests = [
    ...checks.items.filter(item => item.name === 'test' && onHead(item)),
    ...(status.status === 404 ? [] : status.body.statuses.filter(item => item.context === 'test'))
  ];
  const otherFailed = checks.items.some(item => item.name !== 'test' && onHead(item) &&
    item.status === 'completed' && item.conclusion && item.conclusion !== 'success' && item.conclusion !== 'skipped' && item.conclusion !== 'neutral');
  const pending = tests.some(item => item.status ? item.status !== 'completed' : item.state === 'pending');
  const failedTest = tests.find(item => (item.status === 'completed' && item.conclusion === 'failure') || item.state === 'failure' || item.state === 'error');
  const succeeded = tests.length > 0 && tests.every(item => (item.status === 'completed' && item.conclusion === 'success') || item.state === 'success');
  const headReviews = reviews.items.filter(item => !item.commit_id || item.commit_id === sha);
  const scoped = headReviews.find(item => item.state === 'CHANGES_REQUESTED' && !outOfScope(item.body) && Number.isInteger(item.id));
  const outside = headReviews.some(item => outOfScope(item.body));
  const reviewPending = headReviews.some(item => item.state === 'PENDING');
  const attributed = !!failedTest && kind === 'failing';
  const insufficient = !!failedTest && kind === 'unknown';
  const unrelated = (!!failedTest && kind === 'other') || (otherFailed && !attributed);
  const checkState = pending ? 'pending' : failedTest ? 'failure' : succeeded ? 'success' : 'missing';
  const reviewState = scoped ? 'changes' : reviewPending ? 'pending' : 'none';
  const scope = scoped ? 'code' : outside && !attributed && !scoped ? 'out' : null;
  const finding = attributed && scoped ? `${sha}:related:${failedTest.id ?? 0}:${scoped.id}`
    : attributed ? `${sha}:test:${failedTest.id ?? 0}`
      : scoped ? `${sha}:review:${scoped.id}` : null;
  const actionable = (attributed || !!scoped) && !insufficient;
  const check = Number.isInteger(failedTest?.id) ? failedTest.id : Number.isInteger(tests.find(item => Number.isInteger(item.id))?.id)
    ? tests.find(item => Number.isInteger(item.id)).id : null;
  const conclusion = checkState === 'failure' ? 'failure' : checkState === 'success' ? 'success' : checkState === 'pending' ? 'pending' : null;
  if (mode === 'status' || !actionable || pending || scope === 'out' || closed) {
    return repairOutcome({
      ok: true, calls, repository, number, sha, pending: pending === true, attributed, actionable: actionable && !pending && scope !== 'out',
      finding, scope, insufficient, unrelated, closed, contentKind: kind, checkState, reviewState,
      check, conclusion, review: scoped?.id ?? null,
      observed: pending ? 'pending' : scope === 'out' ? 'out-of-scope' : insufficient ? 'insufficient'
        : unrelated ? 'unrelated' : attributed ? 'failed' : checkState === 'success' ? 'passed' : 'withheld'
    });
  }
  if (options.verified !== true) return stop('retest', 200, { sha, number, observed: 'retest', attributed, finding, contentKind: kind });
  if (kind === 'passing') {
    return repairOutcome({ ok: true, calls, repository, number, sha, contentKind: kind, observed: 'passed', attributed, check, conclusion });
  }
  if (kind !== 'failing' || !/^[0-9a-f]{40}$/.test(file.body?.sha ?? '')) {
    return stop('read-failed', file.status ?? 200, { sha, number, insufficient: kind === 'unknown', contentKind: kind });
  }
  mutated = true;
  const written = await request(`/repos/${repository}/contents/${repairPath}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: repairFixMessage,
      content: Buffer.from(repairPassing).toString('base64'),
      branch: repairBranch,
      sha: file.body.sha
    })
  });
  if (written.lost || written.status == null) return stop('response-lost', written.status ?? null, { mutated: true, sha, number, attributed, finding });
  if (written.status !== 200 && written.status !== 201) return stop('http', written.status, { mutated: true, sha, number });
  const next = written.body?.commit?.sha;
  if (!/^[0-9a-f]{40}$/.test(next ?? '') || next === sha) return stop('mismatch', written.status, { mutated: true, sha, number });
  return repairOutcome({
    ok: true, calls, repository, number, sha: next, observed: 'fixed', mutated: true, attributed, finding,
    check, conclusion, status: written.status, contentKind: 'passing'
  });
}

export async function repairVerifiedAuthor(load, author, repository, options = {}) {
  const denied = repairOutcome({ denial: 'Repository denied', repository, mergedProbe: mergedNumbers.has(options.number) });
  if (typeof load !== 'function' || !/^[1-9]\d{0,19}$/.test(String(author ?? ''))) return denied;
  if (options.token || options.row || options.login) return denied;
  let row;
  try { row = await load(String(author)); }
  catch { return denied; }
  if (!row || String(row.author) !== String(author) || row.admitted !== true || row.bound !== true) return denied;
  return authorRepair({
    author: row.author, login: row.login, token: row.token, revoked: row.revoked === true, admitted: true, bound: true
  }, repository, options);
}
