import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';

const author = '51274745';
const login = 'dunalduck0';
const repository = 'dunalduck0/archon-lite-arena-c2';
const branch = 'c2/v115-probe';
const unsafe = /bearer|token|gho_|github_pat|password|secret|https?:|@/i;

export function publicLine(result) {
  if (!result?.ok || result.askpass !== true || result.pushes !== 1 || result.fetches !== 1 || result.signIn === true || result.calls !== 0) return null;
  if (result.branch !== branch || !/^[0-9a-f]{40}$/.test(result.sha ?? '') || !/^[0-9a-f]{40}$/.test(result.parent ?? '')) return null;
  if (result.sha === result.parent) return null;
  const line = `${author} ${result.branch} ${result.parent} ${result.sha} askpass 1`;
  return unsafe.test(line) ? null : line;
}

function safeStop(result) {
  const reason = result?.signIn === true ? 'sign-in' : (result?.stopped || result?.denial || 'stopped');
  const status = Number.isInteger(result?.status) ? String(result.status) : '';
  const line = [String(reason), status].filter(Boolean).join(' ');
  return unsafe.test(line) ? 'stopped' : line;
}

export async function runAliceParented(options = {}) {
  let app;
  let outcome = { exitCode: 1, line: null, stop: 'stopped' };
  try {
    if (options.rehearse === true) {
      if (options.api || options.factory || options.destination || options.url || options.token || options.base || options.endpoint) {
        outcome = { exitCode: 1, line: null, stop: 'unavailable' };
        return outcome;
      }
      if (options.spawn !== undefined && typeof options.spawn !== 'function') {
        outcome = { exitCode: 1, line: null, stop: 'unavailable' };
        return outcome;
      }
    } else if (process.platform !== 'linux' || !process.version.startsWith('v24.') || options.spawn ||
        options.failCleanup || options.removeDirectory || options.login || options.repository) {
      outcome = { exitCode: 1, line: null, stop: 'unavailable' };
      return outcome;
    } else {
      const password = readFileSync(`${homedir()}/arena/c2/c2-grants/db.pass`, 'utf8').trim();
      if (!password) {
        outcome = { exitCode: 1, line: null, stop: 'unavailable' };
        return outcome;
      }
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
    const result = await app.proveParented({
      author,
      login: options.login ?? login,
      repository: options.repository ?? repository,
      ...(options.rehearse === true && options.spawn ? { spawn: options.spawn } : {}),
      ...(typeof options.removeDirectory === 'function' ? { removeDirectory: options.removeDirectory } : {})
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
      outcome = { exitCode: 1, line: null, stop: 'cleanup', result: outcome.result };
    }
  }
  return outcome;
}

async function main() {
  if (process.argv[2] !== '--alice-once') {
    console.error('unavailable');
    process.exitCode = 1;
    return;
  }
  const outcome = await runAliceParented();
  if (outcome.exitCode === 0 && outcome.line) console.log(outcome.line);
  else console.error(outcome.stop || 'stopped');
  process.exitCode = outcome.exitCode === 0 ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
