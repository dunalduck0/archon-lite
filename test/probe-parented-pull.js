import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';

const author = '51274745';
const login = 'dunalduck0';
const repository = 'dunalduck0/archon-lite-arena';
const branch = 'c2/v115-probe';
const head = 'cc04307d00ff51b0973c8a08786ac66c7e94b86e';
const unsafe = /bearer|token|gho_|github_pat|password|secret|https?:|@/i;

export function publicLine(result) {
  if (!result?.ok || result.signIn === true || result.blocker === true || result.git !== 0) return null;
  if (!Number.isInteger(result.number) || result.number <= 0) return null;
  if (!['created', 'existing', 'reconciled'].includes(result.observed)) return null;
  if (result.repository !== repository || result.branch !== branch || result.head !== head) return null;
  const line = `${author} ${repository} ${branch} ${head} ${result.observed} ${result.number}`;
  return unsafe.test(line) ? null : line;
}

function safeStop(result) {
  const reason = result?.signIn === true ? 'sign-in' : (result?.stopped || result?.denial || 'stopped');
  const status = Number.isInteger(result?.status) ? String(result.status) : '';
  const number = Number.isInteger(result?.number) && result.number > 0 ? `number ${result.number}` : '';
  const line = [author, repository, branch, head, String(reason), status, number].filter(Boolean).join(' ');
  return unsafe.test(line) ? 'stopped' : line;
}

export async function runAliceParentedPull(options = {}) {
  let app;
  let outcome = { exitCode: 1, line: null, stop: 'stopped' };
  try {
    if (options.api || options.fetch || options.token || options.url || options.factory || options.base ||
        options.head || options.destination || options.spawn) {
      return { exitCode: 1, line: null, stop: 'unavailable' };
    }
    if (options.rehearse === true) {
      if (options.login || options.repository) return { exitCode: 1, line: null, stop: 'unavailable' };
    } else if (process.platform !== 'linux' || !process.version.startsWith('v24.') || options.failCleanup ||
        options.login || options.repository) {
      return { exitCode: 1, line: null, stop: 'unavailable' };
    } else {
      const password = readFileSync(`${homedir()}/arena/c2/c2-grants/db.pass`, 'utf8').trim();
      if (!password) return { exitCode: 1, line: null, stop: 'unavailable' };
      process.env.PGHOST = '127.0.0.1';
      process.env.PGPORT = '4202';
      process.env.PGUSER = 'c2grants';
      process.env.PGDATABASE = 'c2grants';
      process.env.PGPASSWORD = password;
      process.env.PGSSLMODE = 'disable';
    }
    process.env.C2_FINGERPRINT_KEY ??= 'a'.repeat(64);
    const { sessions, githubProduct } = await import('../src/sessions/index.js');
    app = await sessions(githubProduct({ env: process.env, exclusive: true }));
    if (options.failCleanup === true) {
      const real = app.close.bind(app);
      app.close = async () => {
        await real();
        throw Error('cleanup');
      };
    }
    const result = await app.proveParentedPull({
      author, login, repository, listOnly: options.listOnly === true
    });
    const line = publicLine(result);
    outcome = line
      ? { exitCode: 0, line, stop: null, result }
      : { exitCode: 1, line: null, stop: safeStop(result), result };
  } catch {
    outcome = { exitCode: 1, line: null, stop: 'stopped' };
  } finally {
    try {
      if (app) await app.close();
    } catch {
      outcome = { exitCode: 1, line: outcome.line ?? null, stop: 'cleanup', result: outcome.result };
    }
  }
  return outcome;
}

async function main() {
  const once = process.argv.includes('--alice-once');
  const list = process.argv.includes('--list-only');
  if (once === list) {
    console.error('unavailable');
    process.exitCode = 1;
    return;
  }
  const outcome = await runAliceParentedPull({ listOnly: list });
  if (outcome.exitCode === 0 && outcome.line) console.log(outcome.line);
  else console.error(outcome.stop || 'stopped');
  process.exitCode = outcome.exitCode === 0 ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
