import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';

const heads = Object.freeze({
  'dunalduck0/archon-lite-arena': 'fd15aeb796cd86d3d15f318c400e66f5e8c3f569',
  'dunalduck2/archon-lite-arena-bob': '18e519341cb1112a6d04952fffea2eff8637cf3d'
});

function safe(reason) {
  if (reason === 'sign-in' || reason === 'outstanding' || reason === 'response-lost') return 'outstanding';
  if (reason === 'different-head' || reason === 'extra' || reason === 'mismatch' || reason === 'binding') return 'blocked';
  return 'unavailable';
}

export async function runProbePull(store, options = {}) {
  try {
    if (!store || typeof store.probePull !== 'function' || typeof store.listProbeAuthors !== 'function' ||
        typeof options.resolve !== 'function') return { ok: false, reason: 'unavailable' };
    const authors = await store.listProbeAuthors();
    if (!Array.isArray(authors) || authors.some(row => !row || row.token || row.login === undefined)) {
      return { ok: false, reason: 'unavailable' };
    }
    const byLogin = new Map(authors.map(row => [row.login, row.author]));
    const alice = byLogin.get('dunalduck0');
    const bob = byLogin.get('dunalduck2');
    if (!alice || !bob) return { ok: false, reason: 'unavailable' };
    const denial = await store.probePull(alice, 'dunalduck2/archon-lite-arena-bob', {
      api: options.api, listOnly: true
    }, options.resolve);
    if (denial?.calls !== 0 || denial?.denial !== 'Repository denied' || denial?.signIn) {
      return { ok: false, reason: 'binding', denialCalls: denial?.calls ?? null };
    }
    const results = [];
    for (const repository of Object.keys(heads)) {
      const login = repository.split('/')[0];
      const result = await store.probePull(byLogin.get(login), repository, {
        api: options.api, listOnly: options.listOnly === true
      }, options.resolve);
      const item = {
        repository,
        sha: heads[repository],
        number: Number.isInteger(result?.number) ? result.number : null,
        observed: result?.observed ?? result?.stopped ?? result?.denial ?? 'unavailable',
        signIn: result?.signIn === true,
        calls: Number.isInteger(result?.calls) ? result.calls : null
      };
      results.push(item);
      if (item.signIn) return { ok: false, reason: 'sign-in', denialCalls: 0, results };
      if (result?.blocker || result?.stopped === 'response-lost' || result?.stopped === 'outstanding') {
        return { ok: false, reason: result.stopped ?? item.observed, denialCalls: 0, results };
      }
    }
    const ready = results.every(item => item.number || item.observed === 'absent' || item.observed === 'existing' ||
      item.observed === 'created' || item.observed === 'reconciled');
    return { ok: ready, reason: ready ? 'ready' : 'incomplete', denialCalls: 0, results };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}

function emit(kind, item) {
  const number = item.number ? `number ${item.number}` : item.observed;
  const line = `${kind} ${item.repository} ${item.sha} ${number}`;
  if (/bearer|token|gho_|github_pat|password/i.test(line)) return;
  console.log(line);
}

async function main() {
  const open = process.argv.includes('--open-once');
  const list = process.argv.includes('--list-only');
  if (open === list || !process.version.startsWith('v24.')) {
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
    const { githubPolicy, pullVerifiedAuthor, probeHeads, probePullTitle, probePullBody } = await import('../src/identity/index.js');
    if (probePullTitle !== 'c2 v1.6 probe' || probePullBody !== 'archon-lite c2 v1.6 probe') throw Error('unavailable');
    for (const [repository, sha] of Object.entries(heads)) {
      if (probeHeads[repository] !== sha) throw Error('unavailable');
    }
    store = await openStore(() => {}, githubPolicy());
    const preview = await runProbePull(store, { listOnly: true, resolve: pullVerifiedAuthor });
    if (preview.reason === 'sign-in') {
      console.error('sign-in');
      process.exitCode = 1;
      return;
    }
    if (!preview.ok) {
      console.error(safe(preview.reason));
      process.exitCode = 1;
      return;
    }
    for (const item of preview.results) emit('read', item);
    if (!open) {
      if (!preview.results.every(item => item.number)) {
        console.error('outstanding');
        process.exitCode = 1;
      }
      return;
    }
    if (preview.results.every(item => item.number)) {
      for (const item of preview.results) emit('existing', item);
      return;
    }
    const opened = await runProbePull(store, { listOnly: false, resolve: pullVerifiedAuthor });
    for (const item of opened.results ?? []) emit(item.observed === 'created' ? 'created' : 'recorded', item);
    if (!opened.ok || !opened.results?.every(item => item.number)) {
      console.error(opened.reason === 'sign-in' ? 'sign-in' : safe(opened.reason));
      process.exitCode = 1;
    }
  } catch {
    console.error('unavailable');
    process.exitCode = 1;
  } finally {
    if (store) await store.close().catch(() => {});
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
