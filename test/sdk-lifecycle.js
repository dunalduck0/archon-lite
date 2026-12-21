import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { CopilotClient } from '@github/copilot-sdk';
import { temporary } from './helpers.js';

const root = await temporary(); const base = join(root, 'home'); const cwd = join(root, 'work');
const stages = []; const clients = []; const sessions = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL|AUTH|COPILOT_|GH_HOST|GITHUB_HOST|XDG_/i.test(key)));
env.HOME = cwd; env.USERPROFILE = cwd;
const bounded = async (name, operation) => {
  let timer;
  try { return await Promise.race([operation(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${name} timed out`)), 15000); })]); }
  finally { clearTimeout(timer); }
};
const client = () => {
  const value = new CopilotClient({ mode: 'empty', baseDirectory: base, workingDirectory: cwd, useLoggedInUser: false, env, logLevel: 'error' });
  clients.push(value); return value;
};
const config = { availableTools: [], excludedTools: ['builtin:*', 'mcp:*', 'custom:*'], onPermissionRequest: () => ({ kind: 'reject' }), streaming: true };
const cleanup = async (value, name) => {
  try { await bounded(name, () => value[name]()); stages.push(name); } catch { stages.push(`${name}:failed`); }
};
let failed;
try {
  await mkdir(base, { recursive: true }); await mkdir(cwd, { recursive: true });
  const version = JSON.parse(await readFile(new URL('../node_modules/@github/copilot-sdk/package.json', import.meta.url), 'utf8')).version;
  assert.equal(version, '1.0.34');
  const first = client(); await bounded('first start', () => first.start()); stages.push('first start');
  const original = await bounded('create', () => first.createSession({ ...config, name: 'Archon-Lite lifecycle probe' })); sessions.push(original); stages.push('create');
  assert.match(original.sessionId, /^[A-Za-z0-9_-]{1,80}$/);
  await cleanup(original, 'disconnect');
  await cleanup(first, 'stop');
  const second = client(); await bounded('second start', () => second.start()); stages.push('second start');
  const resumed = await bounded('resume', () => second.resumeSession(original.sessionId, config)); sessions.push(resumed); stages.push('resume');
  assert.equal(resumed.sessionId, original.sessionId); stages.push('exact ID');
  let unknown;
  try { const wrong = await bounded('unknown', () => second.resumeSession('c5-unknown-sdk-session', config)); if (wrong) sessions.push(wrong); }
  catch (error) { unknown = error; stages.push('unknown rejected'); }
  assert.ok(unknown, 'Unknown SDK ID must reject without creation');
  assert.equal(await bounded('unknown metadata', () => second.getSessionMetadata('c5-unknown-sdk-session')), undefined);
  console.log(JSON.stringify({ version, stages, equal: resumed.sessionId === original.sessionId }));
} catch (error) {
  failed = error;
  console.error(JSON.stringify({ stages, failure: String(error?.message || '').replace(/(?:[A-Za-z]:)?[\\/][^\s"']+/g, '[PATH]') }));
} finally {
  for (const session of sessions.reverse()) if (session.disconnect) await cleanup(session, 'disconnect');
  for (const value of clients.reverse()) if (value.stop) await cleanup(value, 'stop');
  await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  const clean = !existsSync(root); console.log(JSON.stringify({ cleanup: clean }));
  assert.equal(clean, true);
}
if (failed) process.exitCode = 1;
