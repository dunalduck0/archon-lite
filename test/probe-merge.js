import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';

const authors = Object.freeze({
  alice: { login: 'dunalduck0', repository: 'dunalduck0/archon-lite-arena' },
  bob: { login: 'dunalduck2', repository: 'dunalduck2/archon-lite-arena-bob' }
});

export async function runProbeMerge(store, options = {}) {
  try {
    const spec = authors[options.who];
    if (!store || typeof store.probeMerge !== 'function' || typeof store.listProbeAuthors !== 'function' ||
        typeof options.resolve !== 'function' || !spec) return { ok: false, reason: 'unavailable' };
    if (options.mode !== 'status' && options.mode !== 'merge' && options.mode !== 'update') {
      return { ok: false, reason: 'unavailable' };
    }
    const listed = await store.listProbeAuthors();
    if (!Array.isArray(listed) || listed.some(row => !row || row.token || row.login === undefined)) {
      return { ok: false, reason: 'unavailable' };
    }
    const author = listed.find(row => row.login === spec.login)?.author;
    if (!author) return { ok: false, reason: 'unavailable' };
    const result = await store.probeMerge(author, spec.repository, { api: options.api, mode: options.mode }, options.resolve);
    const item = {
      ok: result?.ok === true, repository: spec.repository,
      number: Number.isInteger(result?.number) ? result.number : null,
      sha: /^[0-9a-f]{40}$/.test(result?.sha ?? '') ? result.sha : null,
      observed: result?.observed ?? result?.stopped ?? result?.denial ?? 'unavailable',
      signIn: result?.signIn === true,
      pending: result?.pending === true,
      blocker: result?.blocker === true,
      calls: Number.isInteger(result?.calls) ? result.calls : null,
      check: Number.isInteger(result?.check) ? result.check : null,
      review: Number.isInteger(result?.review) ? result.review : null,
      workflow: Number.isInteger(result?.workflow) ? result.workflow : null
    };
    if (item.signIn) return { ...item, ok: false, reason: 'sign-in' };
    if (item.pending || item.observed === 'pending') return { ...item, ok: false, reason: 'pending' };
    if (item.blocker || item.observed === 'blocked' || item.observed === 'rejected' || item.observed === 'unrelated') {
      return { ...item, ok: false, reason: item.observed };
    }
    if (item.observed === 'response-lost' || item.observed === 'outstanding') return { ...item, ok: false, reason: item.observed };
    const ready = item.ok || item.observed === 'behind' || item.observed === 'eligible' || item.observed === 'existing' ||
      item.observed === 'withheld';
    return { ...item, ok: ready, reason: ready ? item.observed : 'unavailable' };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}

function emit(item) {
  const parts = [item.reason, item.repository, item.number, item.sha, item.check ? `check ${item.check}` : '',
    item.review ? `review ${item.review}` : '', item.workflow ? `workflow ${item.workflow}` : ''].filter(part => part != null && part !== '');
  const line = parts.join(' ');
  if (/bearer|token|gho_|github_pat|password/i.test(line)) return;
  console.log(line);
}

async function main() {
  const [who, mode] = process.argv.slice(2);
  if (!authors[who] || !['status', 'merge', 'update'].includes(mode) || !process.version.startsWith('v24.')) {
    console.error('unavailable');
    process.exitCode = 1;
    return;
  }
  let store;
  try {
    const password = readFileSync(`${homedir()}/arena/c2/c2-grants/db.pass`, 'utf8').trim();
    if (!password) throw Error('unavailable');
    process.env.PGHOST = '127.0.0.1';
    process.env.PGPORT = '4202';
    process.env.PGUSER = 'c2grants';
    process.env.PGDATABASE = 'c2grants';
    process.env.PGPASSWORD = password;
    process.env.PGSSLMODE = 'disable';
    const { openStore } = await import('../src/store/index.js');
    const { githubPolicy, mergeVerifiedAuthor, probeHeads, probePullNumbers, probeReviewBody } = await import('../src/identity/index.js');
    if (probeReviewBody !== 'c2 v1.7 probe review') throw Error('unavailable');
    if (probeHeads[authors[who].repository] == null || probePullNumbers[authors[who].repository] == null) throw Error('unavailable');
    store = await openStore(() => {}, githubPolicy());
    const result = await runProbeMerge(store, { who, mode, resolve: mergeVerifiedAuthor });
    emit(result);
    if (result.reason === 'pending') process.exitCode = 2;
    else if (!result.ok) process.exitCode = 1;
  } catch {
    console.error('unavailable');
    process.exitCode = 1;
  } finally {
    if (store) await store.close().catch(() => {});
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
