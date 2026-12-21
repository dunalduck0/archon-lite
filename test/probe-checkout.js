import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const author = '51274745';
const login = 'dunalduck0';
const repository = 'dunalduck0/archon-lite-arena-c2';

function emit(branch, sha) {
  if (!/^[A-Za-z0-9._/-]+$/.test(branch ?? '') || !/^[0-9a-f]{40}$/.test(sha ?? '')) return false;
  const line = `askpass ${branch} ${sha}`;
  if (/bearer|token|gho_|github_pat|password|secret/i.test(line)) return false;
  console.log(line);
  return true;
}

async function main() {
  if (process.argv[2] !== '--alice-once' || !process.version.startsWith('v24.') || process.platform !== 'linux') {
    console.error('unavailable');
    process.exitCode = 1;
    return;
  }
  const git = spawnSync('git', ['--version'], { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] });
  if (git.status !== 0) {
    console.error('stopped');
    process.exitCode = 1;
    return;
  }
  const destination = join(process.cwd(), `c2-v110-${randomUUID()}`);
  let app;
  try {
    const password = readFileSync(`${homedir()}/arena/c2/c2-grants/db.pass`, 'utf8').trim();
    if (!password) throw Error('unavailable');
    process.env.PGHOST = '127.0.0.1';
    process.env.PGPORT = '4202';
    process.env.PGUSER = 'c2grants';
    process.env.PGDATABASE = 'c2grants';
    process.env.PGPASSWORD = password;
    process.env.PGSSLMODE = 'disable';
    process.env.C2_FINGERPRINT_KEY ??= 'a'.repeat(64);
    mkdirSync(destination, { mode: 0o700 });
    const { sessions, githubProduct } = await import('../src/sessions/index.js');
    app = await sessions(githubProduct({ env: process.env, exclusive: true }));
    const result = await app.proveCheckout({ author, login, repository, destination });
    if (!result?.ok || result.askpass !== true || !emit(result.branch, result.sha)) {
      const reason = [result?.stopped ?? 'stopped', Number.isInteger(result?.status) ? String(result.status) : '', result?.signIn === true ? 'sign-in' : '']
        .filter(Boolean).join(' ');
      console.error(/bearer|token|gho_|github_pat|password|secret/i.test(reason) ? 'stopped' : reason);
      process.exitCode = 1;
    }
  } catch {
    console.error('stopped');
    process.exitCode = 1;
  } finally {
    rmSync(destination, { recursive: true, force: true });
    if (app) await app.close().catch(() => {});
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
