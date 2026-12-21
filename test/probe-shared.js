import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { sharedPrompt } from '../src/sessions/shared-entry.js';

const author = '51274745';
const login = 'dunalduck0';
const unsafe = /bearer|token|gho_|github_pat|password|secret|https?:|@/i;

export function publicLine(result) {
  if (!result?.matched || result.signIn === true || result.calls !== 0 || result.git !== 0 || result.sends !== 1) return null;
  if (result.author !== author || result.asked !== true || result.approved !== 1 || result.invocations !== 1) return null;
  if (result.permission !== 'approve-once' || result.clients !== 1 || result.query !== true) return null;
  const line = `${result.author} ask ${result.approved} ${result.denied} ${result.invocations} ${result.permission} match`;
  return unsafe.test(line) ? null : line;
}

function safeStop(result) {
  const reason = result?.signIn === true ? 'sign-in' : (result?.reason || 'stopped');
  const line = String(reason);
  return unsafe.test(line) ? 'stopped' : line;
}

export async function runAliceShared(options = {}) {
  let app;
  let outcome = { exitCode: 1, line: null, stop: 'stopped' };
  try {
    const override = options.api || options.token || options.spawn || options.prompt || options.grant || options.fetch;
    const blocked = options.rehearse === true
      ? override || typeof options.factory !== 'function'
      : process.platform !== 'linux' || !process.version.startsWith('v24.') || options.factory || override || options.failCleanup;
    if (blocked) {
      outcome = { exitCode: 1, line: null, stop: 'unavailable' };
    } else {
      if (options.rehearse !== true) {
        const password = readFileSync(`${homedir()}/arena/c2/c2-grants/db.pass`, 'utf8').trim();
        if (!password) {
          outcome = { exitCode: 1, line: null, stop: 'unavailable' };
        } else {
          process.env.PGHOST = '127.0.0.1';
          process.env.PGPORT = '4202';
          process.env.PGUSER = 'c2grants';
          process.env.PGDATABASE = 'c2grants';
          process.env.PGPASSWORD = password;
          process.env.PGSSLMODE = 'disable';
        }
      }
      if (outcome.stop !== 'unavailable') {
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
        const result = await app.proveShared({ author, login });
        if (result?.text === sharedPrompt || result?.grant) {
          outcome = { exitCode: 1, line: null, stop: 'stopped', result };
        } else {
          const line = publicLine(result);
          outcome = line
            ? { exitCode: 0, line, stop: null, result }
            : { exitCode: 1, line: null, stop: safeStop(result), result };
        }
      }
    }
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
  const outcome = await runAliceShared();
  if (outcome.exitCode === 0 && outcome.line) console.log(outcome.line);
  else console.error(outcome.stop || 'stopped');
  process.exitCode = outcome.exitCode === 0 ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
