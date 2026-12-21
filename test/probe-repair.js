import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { repairRepository, repairVerifiedAuthor } from '../src/identity/repair.js';
import { runRepair } from '../src/sessions/delivery.js';

const authorLogin = 'dunalduck0';

export async function runProbeRepair(store, options = {}) {
  try {
    const mode = options.mode;
    if (!store || typeof store.repairGate !== 'function' || typeof store.listProbeAuthors !== 'function' ||
        typeof options.resolve !== 'function' || !['open', 'status', 'fix'].includes(mode)) {
      return { ok: false, reason: 'unavailable' };
    }
    const listed = await store.listProbeAuthors();
    if (!Array.isArray(listed) || listed.some(row => !row || row.token || row.login === undefined)) {
      return { ok: false, reason: 'unavailable' };
    }
    const author = listed.find(row => row.login === authorLogin)?.author;
    if (!author) return { ok: false, reason: 'unavailable' };
    const result = await runRepair(store, author, repairRepository, {
      api: options.api, mode, live: true, resolve: options.resolve, number: options.number
    });
    return {
      ok: result?.ok === true,
      reason: result?.reason ?? 'unavailable',
      repository: result?.repository ?? repairRepository,
      number: Number.isInteger(result?.number) ? result.number : null,
      sha: /^[0-9a-f]{40}$/.test(result?.sha ?? '') ? result.sha : null,
      check: Number.isInteger(result?.check) ? result.check : null,
      conclusion: result?.conclusion ?? null,
      attempts: Number.isInteger(result?.attempts) ? result.attempts : 0,
      signIn: result?.signIn === true,
      pending: result?.pending === true,
      calls: Number.isInteger(result?.calls) ? result.calls : 0
    };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}

function emit(item) {
  const parts = [item.reason, item.repository, item.number, item.sha, item.check ? `check ${item.check}` : '',
    item.conclusion ?? '', item.attempts ? `attempts ${item.attempts}` : ''].filter(part => part != null && part !== '');
  const line = parts.join(' ');
  if (/bearer|token|gho_|github_pat|password/i.test(line)) return;
  console.log(line);
}

async function main() {
  const mode = process.argv[2];
  if (!['open', 'status', 'fix'].includes(mode) || !process.version.startsWith('v24.')) {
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
    const { githubPolicy } = await import('../src/identity/index.js');
    store = await openStore(() => {}, githubPolicy());
    const result = await runProbeRepair(store, { mode, resolve: repairVerifiedAuthor });
    emit(result);
    if (result.signIn) process.exitCode = 1;
    else if (result.pending || result.reason === 'pending' || result.reason === 'review-wait') process.exitCode = 2;
    else if (!result.ok) process.exitCode = 1;
  } catch {
    console.error('unavailable');
    process.exitCode = 1;
  } finally {
    if (store) await store.close().catch(() => {});
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
