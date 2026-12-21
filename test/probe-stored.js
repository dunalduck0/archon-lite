import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { recordedRepositoryResult } from '../src/identity/stored.js';

const author = recordedRepositoryResult.author;
const login = recordedRepositoryResult.login;
const unsafe = /bearer|token|gho_|github_pat|password|secret|https?:|@/i;

export function publicLine(result) {
  if (!result?.matched || result.calls !== 0 || result.signIn === true) return null;
  if (result.author !== author || result.branch !== recordedRepositoryResult.branch ||
      result.sha !== recordedRepositoryResult.sha || result.readme !== recordedRepositoryResult.readme) return null;
  const line = `${result.author} ${result.approved} ${result.denied} ${result.invocations} ${result.permission} match ${result.branch} ${result.sha} ${result.readme}`;
  return unsafe.test(line) ? null : line;
}

function safeStop(result) {
  const reason = result?.signIn === true ? 'sign-in' : (result?.reason || result?.stopped || 'stopped');
  const line = String(reason);
  return unsafe.test(line) ? 'stopped' : line;
}

export async function runAliceStored(options = {}) {
  let app;
  let outcome = { exitCode: 1, line: null, stop: 'stopped' };
  try {
    if (options.rehearse === true) {
      if (options.api || typeof options.factory !== 'function') {
        outcome = { exitCode: 1, line: null, stop: 'unavailable' };
        return;
      }
    } else if (process.platform !== 'linux' || !process.version.startsWith('v24.') || options.api ||
        options.factory || options.skipPrepare || options.failCleanup) {
      outcome = { exitCode: 1, line: null, stop: 'unavailable' };
      return;
    } else {
      const password = readFileSync(`${homedir()}/arena/c2/c2-grants/db.pass`, 'utf8').trim();
      if (!password) {
        outcome = { exitCode: 1, line: null, stop: 'unavailable' };
        return;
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
    const { liveClient } = await import('../src/model/index.js');
    app = await sessions(githubProduct({
      env: process.env,
      exclusive: true,
      factory: options.rehearse === true ? options.factory : (_id, clientOptions) => liveClient(clientOptions)
    }));
    if (options.failCleanup === true) {
      const real = app.close.bind(app);
      app.close = async () => {
        await real();
        throw Error('cleanup');
      };
    }
    if (options.skipPrepare !== true) await app.prepareStored({ author, login });
    const result = await app.proveStored({ author, login });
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
  const outcome = await runAliceStored();
  if (outcome.exitCode === 0 && outcome.line) console.log(outcome.line);
  else console.error(outcome.stop || 'stopped');
  process.exitCode = outcome.exitCode === 0 ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
