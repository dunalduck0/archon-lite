import { readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const author = '51274745';
const login = 'dunalduck0';
const repository = 'dunalduck0/archon-lite-arena-c2';
const archiveName = 'c2-read.zip';
const unsafe = /bearer|token|gho_|github_pat|password|secret|https?:|@/i;

export function publicLine(result) {
  if (!result?.ok || result.readme !== true) return null;
  if (typeof result.branch !== 'string' || typeof result.sha !== 'string') return null;
  if (!/^[A-Za-z0-9._/-]+$/.test(result.branch) || result.branch.includes('..')) return null;
  if (!/^[0-9a-f]{40}$/.test(result.sha)) return null;
  const line = `read ${result.branch} ${result.sha} README.md`;
  return unsafe.test(line) ? null : line;
}

function safeStop(result) {
  const reason = result?.signIn === true ? 'sign-in' : (result?.stopped || result?.denial || 'stopped');
  const status = Number.isInteger(result?.status) ? String(result.status) : '';
  const line = [String(reason), status].filter(Boolean).join(' ');
  return unsafe.test(line) ? 'stopped' : line;
}

export async function runAliceRead(options = {}) {
  const archive = join(process.cwd(), archiveName);
  let app;
  try {
    rmSync(archive, { force: true });
    if (options.rehearse === true) {
      if (typeof options.api !== 'string' || !options.api.startsWith('http://127.0.0.1:')) {
        return { exitCode: 1, line: null, stop: 'unavailable' };
      }
    } else {
      if (process.platform !== 'linux' || !process.version.startsWith('v24.') || options.api) {
        return { exitCode: 1, line: null, stop: 'unavailable' };
      }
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
    const result = await app.proveRead({
      author, login, repository, ...(options.rehearse === true ? { api: options.api } : {})
    });
    const line = publicLine(result);
    if (!line) return { exitCode: 1, line: null, stop: safeStop(result), result };
    return { exitCode: 0, line, stop: null, result };
  } catch {
    return { exitCode: 1, line: null, stop: 'stopped' };
  } finally {
    rmSync(archive, { force: true });
    if (app) await app.close().catch(() => {});
  }
}

async function main() {
  if (process.argv[2] !== '--alice-once') {
    console.error('unavailable');
    process.exitCode = 1;
    return;
  }
  const outcome = await runAliceRead();
  if (outcome.exitCode === 0 && outcome.line) console.log(outcome.line);
  else console.error(outcome.stop || 'stopped');
  process.exitCode = outcome.exitCode === 0 ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
