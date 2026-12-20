import { pathToFileURL } from 'node:url';

const reports = [
  {
    repository: 'dunalduck0/archon-lite-arena', login: 'dunalduck0', id: 51274745,
    sha: 'fd15aeb796cd86d3d15f318c400e66f5e8c3f569'
  },
  {
    repository: 'dunalduck2/archon-lite-arena-bob', login: 'dunalduck2', id: 371530974,
    sha: '18e519341cb1112a6d04952fffea2eff8637cf3d'
  }
];
const blob = 'e54175c4c18fe8d7ebb9375eb1bd5669d27c338a';
const bodyText = 'archon-lite c2 v1.5 probe\n';
const message = 'c2 v1.5 probe';
const filePath = 'c2/v15-probe.txt';

function reason(value) {
  const error = Error(value);
  error.name = 'ProbeEvidenceError';
  return error;
}

function decode(content) {
  return Buffer.from(String(content ?? '').replace(/\s/g, ''), 'base64').toString();
}

async function get(fetchImpl, base, path) {
  let response;
  try {
    response = await fetchImpl(`${base}${path}`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'archon-lite' }
    });
  } catch {
    throw reason('unavailable');
  }
  if (!response || response.status === 403 || response.status === 429 || response.status >= 500) throw reason('unavailable');
  if (!response.ok) throw reason('conflict');
  try { return await response.json(); }
  catch { throw reason('unavailable'); }
}

export async function verifyProbeEvidence(fetchImpl = globalThis.fetch, base = 'https://api.github.com') {
  const root = String(base).replace(/\/$/, '');
  if (root !== 'https://api.github.com' && !root.startsWith('http://127.0.0.1:')) throw reason('unavailable');
  for (const report of reports) {
    const ref = await get(fetchImpl, root, `/repos/${report.repository}/git/ref/heads/c2/v15-probe`);
    if (ref?.object?.sha !== report.sha) throw reason('conflict');
    const commit = await get(fetchImpl, root, `/repos/${report.repository}/commits/${report.sha}`);
    if (commit?.sha !== report.sha || commit.commit?.message !== message) throw reason('conflict');
    if (commit.author?.login !== report.login || commit.author?.id !== report.id) throw reason('conflict');
    if (commit.committer?.login !== report.login || commit.committer?.id !== report.id) throw reason('conflict');
    if (!Array.isArray(commit.files) || commit.files.length !== 1 || commit.files[0].filename !== filePath ||
        commit.files[0].status !== 'added') throw reason('conflict');
    const file = await get(fetchImpl, root, `/repos/${report.repository}/contents/${filePath}?ref=c2/v15-probe`);
    if (file?.sha !== blob || file.size !== 26 || file.path !== filePath || decode(file.content) !== bodyText) {
      throw reason('conflict');
    }
    const stored = await get(fetchImpl, root, `/repos/${report.repository}/git/blobs/${blob}`);
    if (stored?.sha !== blob || stored.size !== 26 || decode(stored.content) !== bodyText) throw reason('conflict');
  }
}

async function offlineMismatch() {
  const { deviceDouble } = await import('./device.js');
  const doubled = deviceDouble(({ method, url, headers }) => {
    if (method !== 'GET' || headers.authorization || headers.Authorization) return { status: 405, body: '{}' };
    if (url.includes('/git/ref/heads/c2/v15-probe')) return { body: JSON.stringify({ object: { sha: '0'.repeat(40) } }) };
    return { status: 404, body: '{}' };
  });
  const base = await doubled.listen();
  let failed = false;
  try {
    await verifyProbeEvidence(globalThis.fetch, base);
  } catch (error) {
    failed = error.message === 'conflict';
  } finally {
    await doubled.close();
  }
  if (!failed) throw reason('unavailable');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.includes('--offline')) {
      await offlineMismatch();
      console.log('offline mismatch: pass');
    } else {
      await verifyProbeEvidence();
      console.log('public probe evidence: pass');
    }
  } catch (error) {
    console.error(error.message === 'conflict' || error.message === 'unavailable' ? error.message : 'unavailable');
    process.exitCode = 1;
  }
}
