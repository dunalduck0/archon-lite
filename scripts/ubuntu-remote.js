import { spawn } from 'node:child_process';
import { closeSync, existsSync, openSync } from 'node:fs';
import { mkdir, readFile, readdir, readlink, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

const base = join(homedir(), 'arena', 'c5');
const host = '192.168.1.55';
const port = 4501;
const origin = `http://${host}:${port}`;
const id = process.argv[3];
if (!/^c5-[a-f0-9]{32}$/.test(id || '')) throw new Error('Invalid deployment ID.');
const root = join(base, id);
const source = join(root, 'source');
const data = join(base, `${id}-data`);
const statePath = join(root, 'state.json');
const action = process.argv[2];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const emit = value => console.log(`C5_JSON:${JSON.stringify(value)}`);
const fail = text => { throw new Error(text); };
const state = async () => { try { return JSON.parse(await readFile(statePath, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const socket = pid => {
  try { return readdir(`/proc/${pid}/fd`).then(async names => {
    const links = await Promise.all(names.map(name => readlink(`/proc/${pid}/fd/${name}`)));
    return links.filter(Boolean);
  }); } catch { return Promise.resolve([]); }
};
async function command(executable, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
    let text = ''; const limit = chunk => { text = (text + chunk).slice(-4000); };
    child.stdout?.on('data', limit); child.stderr?.on('data', limit);
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Remote operation timed out.')); }, options.timeout || 15000);
    child.once('error', reject);
    child.once('close', code => { clearTimeout(timer); resolve({ code, text }); });
  });
}
async function listeners() {
  const out = await command('ss', ['-H', '-eltnp', `sport = :${port}`]);
  if (out.code !== 0) fail('Cannot inspect Ubuntu listener.');
  return out.text.split('\n').filter(line => line.includes(`:${port} `)).map(line => ({ line, pids: [...line.matchAll(/pid=(\d+)/g)].map(match => Number(match[1])) }));
}
async function identity(pid) {
  try {
    const raw = await readFile(`/proc/${pid}/stat`, 'utf8');
    const fields = raw.slice(raw.lastIndexOf(')') + 2).split(' ');
    if (fields[0] === 'Z') return null;
    const ticks = fields[19];
    const cmd = (await readFile(`/proc/${pid}/cmdline`, 'utf8')).split('\0').filter(Boolean);
    const cwd = await readlink(`/proc/${pid}/cwd`);
    const uid = (await stat(`/proc/${pid}`)).uid;
    return { pid, ticks, cmd, cwd, uid };
  } catch (e) { if (e.code === 'ENOENT' || e.code === 'ESRCH') return null; throw e; }
}
function owns(value, current) {
  return !!current && current.pid === value.pid && current.ticks === value.ticks && current.cwd === source && current.uid === process.getuid() && current.cmd.length === 2 && current.cmd[0] === process.execPath && current.cmd[1] === 'src/web/server.js';
}
async function owned(value) {
  if (!value || value.id !== id || value.source !== source || value.data !== data || !Number.isSafeInteger(value.pid) || value.pid <= 1 || !/^\d+$/.test(value.ticks || '')) fail('Deployment ownership metadata mismatch.');
  const current = await identity(value.pid);
  if (current && !owns(value, current)) fail('Deployment process identity mismatch.');
  return current;
}
async function portFor(value) {
  const list = await listeners();
  if (!list.length) return false;
  if (list.length !== 1 || list[0].pids.length !== 1 || list[0].pids[0] !== value?.pid) fail('Port 4501 belongs to another process; no takeover.');
  const links = await socket(value.pid);
  const inode = list[0].line.match(/ino:(\d+)/)?.[1];
  if (!inode || !links.includes(`socket:[${inode}]`)) fail('Cannot tie port 4501 to owned process.');
  return true;
}
async function health() {
  try { const response = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(1500) }); return response.ok && (await response.json()).ok === true; } catch { return false; }
}
async function wait(check, ms = 15000) {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (await check()) return; await sleep(150); }
  fail('Timed out waiting for owned Ubuntu state.');
}
async function save(value) { await writeFile(statePath, JSON.stringify(value), { mode: 0o600 }); }
async function safeRoot() {
  if (existsSync(root)) {
    const value = await state();
    if (value && value.id !== id) fail('Deployment directory ownership mismatch.');
    const st = await stat(root);
    if (st.uid !== process.getuid() || !st.isDirectory()) fail('Deployment directory is not owned.');
  }
}
async function verify() {
  let manifest;
  try { manifest = JSON.parse(await readFile(join(source, 'c5-manifest.json'), 'utf8')); }
  catch { fail('Incomplete transfer manifest.'); }
  if (manifest.id !== id || !Array.isArray(manifest.files) || manifest.files.length < 10) fail('Incomplete transfer manifest.');
  for (const entry of manifest.files) {
    if (!/^(?:package(?:-lock)?\.json|(?:src|web|scripts|test)\/[A-Za-z0-9_./-]+\.js|web\/[A-Za-z0-9_./-]+\.(?:html|css))$/.test(entry.path) || entry.path.includes('..')) fail('Unexpected transfer path.');
    const hash = createHash('sha256').update(await readFile(join(source, entry.path))).digest('hex');
    if (hash !== entry.hash) fail('Incomplete transfer checksum.');
  }
  for (const name of ['package.json', 'package-lock.json', 'src/web/server.js', 'web/app.js', 'scripts/ubuntu-remote.js']) if (!manifest.files.some(entry => entry.path === name)) fail('Incomplete transfer file list.');
  return manifest.files.length;
}
async function preflight() {
  if (process.versions.node.split('.')[0] !== '24') fail('Ubuntu Node 24 is required.');
  await mkdir(base, { recursive: true });
  if ((await stat(base)).uid !== process.getuid()) fail('Ubuntu staging is not owned.');
  if ((await listeners()).length) fail('Port 4501 is occupied; no takeover.');
  if (existsSync(root) || existsSync(data)) fail('Deployment ID already exists.');
  await mkdir(root, { mode: 0o700 });
  emit({ id, root, data, node: process.version });
}
async function install() {
  const files = await verify();
  const out = await command('npm', ['ci', '--no-audit', '--no-fund'], { cwd: source, timeout: 120000 });
  if (out.code !== 0) fail('Ubuntu npm ci failed.');
  const installed = await command(process.execPath, ['-e', "require('express'); require('@github/copilot-sdk'); const fs=require('node:fs'); const path=require('node:path'); const root=path.join('node_modules','@github','copilot-sdk-linux-x64','prebuilds','linux-x64'); if (!fs.existsSync(path.join(root,'copilot-runtime')) || !fs.existsSync(path.join(root,'runtime.node'))) process.exit(1);"], { cwd: source });
  if (installed.code !== 0) fail('Ubuntu locked dependencies are incomplete.');
  emit({ id, files, node: process.version, installed: true, bundledRuntime: true });
}
async function start() {
  await safeRoot();
  const previous = await state();
  if (previous) fail('Deployment already has state; restart explicitly.');
  await verify();
  if ((await listeners()).length) fail('Port 4501 is occupied; no takeover.');
  const mode = process.argv[4];
  if (!['fixture', 'sdk'].includes(mode)) fail('Invalid agent mode.');
  const delay = process.argv[5] || '900';
  if (!/^\d{1,5}$/.test(delay)) fail('Invalid fixture delay.');
  const fixture = process.argv[6] || '';
  if (!['', 'fail'].includes(fixture)) fail('Invalid fixture failure.');
  await mkdir(data, { recursive: true, mode: 0o700 });
  const log = join(root, 'service.log');
  const output = openSync(log, 'a', 0o600);
  const child = spawn(process.execPath, ['src/web/server.js'], { cwd: source, detached: true, stdio: ['ignore', output, output], env: { ...process.env, HOST: host, PORT: String(port), DATA_DIR: data, AGENT_MODE: mode, FIXTURE_DELAY: delay, FIXTURE_FAIL: fixture } });
  if (!child.pid) fail('Ubuntu service did not start.');
  const current = await identity(child.pid);
  if (!current) fail('Ubuntu service identity unavailable.');
  const value = { id, source, data, pid: child.pid, ticks: current.ticks, mode, fixture, delay };
  await save(value);
  child.unref(); closeSync(output);
  await wait(async () => { if (child.exitCode !== null) fail('Ubuntu service exited during startup.'); return await health() && await portFor(value); });
  emit({ ...value, health: true });
}
async function stop() {
  const value = await state();
  if (!value) { if ((await listeners()).length) fail('Port 4501 is occupied without owned metadata.'); emit({ id, pid: null, listener: false }); return; }
  const current = await owned(value);
  if (current) {
    if (await portFor(value) === false && (await listeners()).length) fail('Port 4501 ownership changed.');
    process.kill(value.pid, 'SIGTERM');
    await wait(async () => !(await identity(value.pid)), 10000);
  } else if ((await listeners()).length) fail('Port 4501 ownership changed.');
  await wait(async () => !(await listeners()).length, 10000);
  await rm(statePath, { force: true });
  emit({ id, pid: value.pid, listener: false, exited: true });
}
async function status() {
  const value = await state();
  if (!value) { emit({ id, pid: null, listener: !!(await listeners()).length }); return; }
  const current = await owned(value);
  const listener = await portFor(value);
  emit({ ...value, live: !!current, listener, health: await health() });
}
async function observe() {
  const value = await state();
  if (!value || !(await owned(value))) fail('Observer requires an owned Ubuntu service.');
  if (!(await portFor(value))) fail('Observer requires the owned Ubuntu listener.');
  const session = process.argv[4];
  if (!/^[a-f0-9-]{36}$/.test(session || '')) fail('Invalid observed session ID.');
  const disk = JSON.parse(await readFile(join(data, 'sessions', `${session}.json`), 'utf8'));
  const response = await fetch(`${origin}/api/sessions/${session}`, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) fail('Ubuntu backend session is unavailable.');
  const backend = await response.json();
  emit({ disk, backend });
}
async function cleanup() {
  await safeRoot();
  if (await state()) await stop();
  const listener = !!(await listeners()).length;
  await rm(root, { recursive: true, force: true });
  await rm(data, { recursive: true, force: true });
  if (existsSync(root) || existsSync(data)) fail('Owned Ubuntu cleanup incomplete.');
  emit({ id, removed: true, listener, ownedListener: false });
}
try {
  switch (action) {
    case 'preflight': await preflight(); break;
    case 'install': await install(); break;
    case 'start': await start(); break;
    case 'stop': await stop(); break;
    case 'status': await status(); break;
    case 'observe': await observe(); break;
    case 'cleanup': await cleanup(); break;
    default: fail('Unknown deployment action.');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
