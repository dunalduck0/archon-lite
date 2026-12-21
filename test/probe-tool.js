import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';

const author = '51274745';
const login = 'dunalduck0';
const prompt = 'Call write_workspace_file exactly once. path is c2-v19-tool.txt. content is archon-lite c2 v1.9 tool followed by one newline. Then reply done.';

function emit(result) {
  const line = [
    result.author, result.approved, result.denied, result.invocations, result.permission, result.matched ? 'match' : 'mismatch', result.reason
  ].filter(part => part != null && part !== '').join(' ');
  if (/bearer|token|gho_|github_pat|password|secret/i.test(line)) return;
  console.log(line);
}

async function main() {
  if (process.argv[2] !== '--alice-once' || !process.version.startsWith('v24.')) {
    console.error('unavailable');
    process.exitCode = 1;
    return;
  }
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
    const { sessions, githubProduct } = await import('../src/sessions/index.js');
    const { liveClient } = await import('../src/model/index.js');
    app = await sessions(githubProduct({
      env: process.env,
      exclusive: true,
      factory: (_author, options) => liveClient(options)
    }));
    const result = await app.proveTool({ author, login, prompt });
    emit(result ?? { author, reason: 'stopped', matched: false });
    if (!result?.matched) process.exitCode = 1;
  } catch {
    console.error('stopped');
    process.exitCode = 1;
  } finally {
    if (app) await app.close().catch(() => {});
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
