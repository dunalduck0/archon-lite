import { spawn } from 'node:child_process';
import { closeSync, existsSync, openSync } from 'node:fs';
import { mkdir, readFile, readdir, readlink, rm, stat, writeFile } from 'node:fs/promises';
import { createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

const base = join(homedir(), 'arena', 'c5');
const host = '192.168.1.55';
const port = 4501;
let origin = process.env.PUBLIC_ORIGIN || `http://${host}:${port}`;
const id = process.argv[3];
if (!/^c5-[a-f0-9]{32}$/.test(id || '')) throw new Error('Invalid deployment ID.');
const root = join(base, id);
const source = join(root, 'source');
const data = join(base, `${id}-data`);
const statePath = join(root, 'state.json');
const databasePath = join(root, 'database.json');
const secretPath = join(root, 'database.secret');
const envPath = join(root, 'database.env');
const container = `c5-postgres-${id}`;
const volume = `${container}-data`;
const database = 'c5-postgres';
const databasePort = 4502;
const image = 'postgres:17-alpine';
const digest = 'sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325';
const memory = 1073741824;
const action = process.argv[2];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const emit = value => console.log(`C5_JSON:${JSON.stringify(value)}`);
const fail = text => { throw new Error(text); };
const state = async () => { try { return JSON.parse(await readFile(statePath, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const dbState = async () => { try { return JSON.parse(await readFile(databasePath, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
if (action !== 'start' && action !== 'preflight') origin = (await state())?.publicOrigin || origin;
const socket = pid => {
  try { return readdir(`/proc/${pid}/fd`).then(async names => {
    const links = await Promise.all(names.map(name => readlink(`/proc/${pid}/fd/${name}`).catch(error => {
      if (error.code === 'ENOENT' || error.code === 'ESRCH') return null;
      throw error;
    })));
    return links.filter(Boolean);
  }); } catch { return Promise.resolve([]); }
};
async function command(executable, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], ...options });
    let text = ''; const limit = chunk => { text = (text + chunk).slice(-(options.limit || 4000)); };
    child.stdout?.on('data', limit); child.stderr?.on('data', limit);
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Remote operation timed out.')); }, options.timeout || 15000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); resolve({ code, text }); });
    if (options.input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(options.input); }
  });
}
async function listeners(target = port) {
  const out = await command('ss', ['-H', '-eltnp', `sport = :${target}`]);
  if (out.code !== 0) fail('Cannot inspect Ubuntu listener.');
  return out.text.split('\n').filter(line => line.includes(`:${target} `)).map(line => ({ line, pids: [...line.matchAll(/pid=(\d+)/g)].map(match => Number(match[1])) }));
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
  return !!current && current.pid === value.pid && current.ticks === value.ticks && current.cwd === source && current.uid === process.getuid() && current.cmd.length === 2 && current.cmd[0] === process.execPath && current.cmd[1] === (value.mode === 'fixture' || value.oauth === 'standin' ? 'test/server.js' : 'src/web/server.js');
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
    const db = await dbState();
    if (db && db.id !== id) fail('Database ownership mismatch.');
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
  for (const name of ['package.json', 'package-lock.json', 'src/web/server.js', 'src/identity/index.js', 'web/app.js', 'web/signin.html', 'web/denied.html', 'web/oauth-error.html', 'scripts/ubuntu-remote.js', 'test/server.js', 'test/fixture.js', 'test/standins.js']) if (!manifest.files.some(entry => entry.path === name)) fail('Incomplete transfer file list.');
  return manifest.files.length;
}
async function preflight() {
  if (process.versions.node.split('.')[0] !== '24') fail('Ubuntu Node 24 is required.');
  await mkdir(base, { recursive: true });
  if ((await stat(base)).uid !== process.getuid()) fail('Ubuntu staging is not owned.');
  if (process.argv[4] !== 'database-only' && (await listeners()).length) fail('Port 4501 is occupied; no takeover.');
  if (existsSync(root) || existsSync(data)) fail('Deployment ID already exists.');
  if (process.argv[4] === 'database' || process.argv[4] === 'database-only') await dbPreflight();
  await mkdir(root, { mode: 0o700 });
  emit({ id, root, data, node: process.version });
}
async function docker(args, options = {}) {
  const result = await command('docker', args, { timeout: 20000, ...options });
  if (result.code !== 0) {
    let diagnostic = result.text;
    if (options.redact) diagnostic = diagnostic.replaceAll(options.redact, '[redacted]');
    for (const line of (options.input || '').split('\n')) {
      const value = line.split('=')[1];
      if (value) diagnostic = diagnostic.replaceAll(value, '[redacted]');
    }
    diagnostic = diagnostic.replace(/(?:password|token|credential)[^\n]*/gi, '[redacted]').trim();
    fail(`Ubuntu Docker ${args.slice(0, 2).join(' ')} operation failed${args[0] === 'run' && diagnostic ? `: ${diagnostic}` : '.'}`);
  }
  return result.text.trim();
}
async function inspect(kind, name) {
  const result = await command('docker', [kind, 'inspect', name], { timeout: 10000, limit: 50000 });
  if (result.code !== 0) {
    if (!/no such (?:object|container|volume)/i.test(result.text)) fail(`Cannot inspect owned Ubuntu Docker ${kind} resource (exit ${result.code}).`);
    return null;
  }
  try { return JSON.parse(result.text)[0]; } catch { fail(`Cannot parse owned Ubuntu Docker ${kind} resource (array=${result.text.trim().startsWith('[')}).`); }
}
const labels = value => ({ 'c5-owner': id, 'c5-token': value.token, 'c5-kind': 'postgres' });
function labelMatch(item, value) {
  return !!item && item.Config?.Labels?.['c5-owner'] === id && item.Config?.Labels?.['c5-token'] === value.token && item.Config?.Labels?.['c5-kind'] === 'postgres';
}
function volumeMatch(item, value) {
  return !!item && item.Labels?.['c5-owner'] === id && item.Labels?.['c5-token'] === value.token && item.Labels?.['c5-kind'] === 'postgres';
}
async function dbPreflight() {
  const version = await docker(['version', '--format', '{{.Server.Version}}']);
  if (!version.startsWith('29.')) fail('Ubuntu rootless Docker 29 is required.');
  const security = JSON.parse(await docker(['info', '--format', '{{json .SecurityOptions}}']));
  if (!security.some(item => item === 'name=rootless' || item === 'rootless')) fail('Ubuntu rootless Docker is required.');
  const images = JSON.parse(await docker(['image', 'inspect', image, '--format', '{{json .RepoDigests}}']));
  if (!images.some(value => value.split('@')[1] === digest)) fail('Cached postgres:17-alpine digest is unavailable; no pull or retag.');
  if ((await listeners(databasePort)).length) fail('Port 4502 is occupied; no takeover.');
  if (await inspect('container', container) || await inspect('volume', volume)) fail('Database allocation ownership mismatch; no takeover.');
}
async function dbResources(value) {
  const currentContainer = await inspect('container', container);
  const currentVolume = await inspect('volume', volume);
  if (currentContainer && (!value || !labelMatch(currentContainer, value))) fail('Database container ownership mismatch.');
  if (currentVolume && (!value || !volumeMatch(currentVolume, value))) fail('Database volume ownership mismatch.');
  if (currentContainer && currentContainer.Name !== `/${container}`) fail('Database container identity mismatch.');
  if (currentVolume && currentVolume.Name !== volume) fail('Database volume identity mismatch.');
  return { currentContainer, currentVolume };
}
async function dbOwner(expected) {
  if (expected && expected !== id) fail('Database ownership mismatch.');
  await safeRoot();
  const value = await dbState();
  if (value && (value.id !== id || value.container !== container || value.volume !== volume || value.database !== database || !/^[a-f0-9]{64}$/.test(value.token || ''))) fail('Database ownership mismatch.');
  return value;
}
async function saveDb(value) { await writeFile(databasePath, JSON.stringify(value), { mode: 0o600 }); }
async function secret(value) {
  if (!value) fail('Database credentials are unavailable.');
  const stored = await readFile(secretPath, 'utf8');
  const parsed = JSON.parse(stored);
  if (parsed.token !== value.token || !/^[a-f0-9]{64}$/.test(parsed.password || '')) fail('Database credentials ownership mismatch.');
  return parsed.password;
}
async function sql(value, query, wrong = false) {
  const password = wrong ? 'invalid-authentication-probe' : await secret(value);
  const result = await command('docker', psqlArgs(query), { input: `${password}\n`, timeout: 10000, limit: 1000000 });
  if (result.code !== 0) {
    if (wrong && /password authentication failed/i.test(result.text)) fail('Database authentication failed as expected.');
    if (wrong && /no password supplied|fe_sendauth/i.test(result.text)) fail('Database authentication probe received no input.');
    if (wrong) fail(`Database authentication probe did not reject invalid input (exit ${result.code}).`);
    fail('Ubuntu database SQL failed.');
  }
  if (wrong) fail('Database authentication probe unexpectedly succeeded.');
  return result.text.trim();
}
const psqlArgs = query => ['exec', '-i', container, 'sh', '-c', 'IFS= read -r PGPASSWORD; export PGPASSWORD; exec "$@"', 'sh', 'psql', '-X', '-w', '-h', '127.0.0.1', '-U', database, '-d', database, '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', query];
async function dbReady(value) {
  const info = await command('docker', psqlArgs("SELECT current_user, current_database(), current_setting('server_version_num')"), { input: `${await secret(value)}\n`, timeout: 5000 });
  if (info.code !== 0) return false;
  const fields = info.text.trim().split('|');
  return fields.length === 3 && fields[0] === database && fields[1] === database && /^17\d{4}$/.test(fields[2]);
}
function dbInfo(value, currentContainer, currentVolume, listener, ready = false) {
  const mapping = currentContainer?.HostConfig?.PortBindings?.['5432/tcp'] || [];
  return { id, container, volume, database, containerId: currentContainer?.Id || null, allocated: !!(currentContainer || currentVolume), running: currentContainer?.State?.Running === true, ready: !!ready, authenticated: !!ready, docker: '29', rootless: true, image: currentContainer?.Image ? (currentContainer.Config?.Image === image ? digest : null) : null, version: 17, memory: currentContainer?.HostConfig?.Memory || null, bindings: mapping.map(item => `${item.HostIp}:${item.HostPort}`), listener: !!listener.length, volumePresent: !!currentVolume };
}
async function dbStatus(expected) {
  const value = await dbOwner(expected);
  const { currentContainer, currentVolume } = await dbResources(value);
  const list = await listeners(databasePort);
  if (currentContainer && currentContainer.Config?.Image !== image) fail('Database image ownership mismatch.');
  if (currentContainer && currentContainer.Image !== value.imageId) fail('Database image identity mismatch.');
  if (currentVolume && currentVolume.Name !== volume) fail('Database volume identity mismatch.');
  if (currentContainer && (currentContainer.HostConfig?.Memory !== memory || JSON.stringify(currentContainer.HostConfig?.PortBindings?.['5432/tcp']) !== JSON.stringify([{ HostIp: '127.0.0.1', HostPort: String(databasePort) }]))) fail('Database listener or memory ownership mismatch.');
  if (list.length && (list.length !== 1 || !list[0].line.includes(`127.0.0.1:${databasePort} `) || !currentContainer?.State?.Running)) fail('Port 4502 ownership mismatch.');
  const ready = currentContainer?.State?.Running && !!list.length && await dbReady(value);
  return dbInfo(value, currentContainer, currentVolume, list, ready);
}
async function dbConfigure() {
  const script = 'sed -i "1i host all all 127.0.0.1/32 scram-sha-256\\nhost all all ::1/128 scram-sha-256" /var/lib/postgresql/data/pg_hba.conf && pg_ctl reload -D /var/lib/postgresql/data';
  await docker(['exec', '-u', 'postgres', container, 'sh', '-c', script]);
}
async function dbStart() {
  const previous = await dbOwner();
  if (previous) fail('Database already allocated; restart explicitly.');
  await dbPreflight();
  const value = { id, container, volume, database, token: randomBytes(32).toString('hex') };
  await saveDb(value);
  await writeFile(secretPath, JSON.stringify({ token: value.token, password: randomBytes(32).toString('hex') }), { mode: 0o600 });
  const tag = labels(value);
  const labelArgs = Object.entries(tag).flatMap(([key, entry]) => ['--label', `${key}=${entry}`]);
  await docker(['volume', 'create', ...labelArgs, volume]);
  const inspected = await inspect('volume', volume);
  if (!volumeMatch(inspected, value)) fail('Database volume ownership mismatch.');
  const imageInfo = JSON.parse(await docker(['image', 'inspect', image]));
  value.imageId = imageInfo[0].Id;
  if (!imageInfo[0].RepoDigests?.some(item => item.split('@')[1] === digest)) fail('Cached postgres:17-alpine digest is unavailable; no pull or retag.');
  await saveDb(value);
  const password = await secret(value);
  await writeFile(envPath, `POSTGRES_PASSWORD=${password}\n`, { mode: 0o600 });
  await docker(['run', '-d', '--name', container, ...labelArgs, '--memory', String(memory), '--memory-swap', String(memory), '--publish', `127.0.0.1:${databasePort}:5432`, '--mount', `type=volume,source=${volume},target=/var/lib/postgresql/data`, '--env', `POSTGRES_USER=${database}`, '--env', `POSTGRES_DB=${database}`, '--env', 'POSTGRES_HOST_AUTH_METHOD=scram-sha-256', '--env-file', envPath, image], { redact: password, timeout: 30000 });
  const current = await inspect('container', container);
  if (!labelMatch(current, value) || current.Id !== current.Id?.trim() || current.Image !== value.imageId) fail('Database container ownership mismatch.');
  const configured = Number(process.argv[4] || '30000');
  if (!Number.isInteger(configured) || configured < 1 || configured > 60000) fail('Invalid database readiness timeout.');
  try {
    await wait(async () => {
      const result = await command('docker', ['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', database, '-d', database], { timeout: 5000 });
      return result.code === 0;
    }, configured);
    await dbConfigure();
    await wait(async () => {
      const status = await dbStatus();
      if (!status.running) return false;
      return status.ready;
    }, configured);
  } catch (error) {
    if (error.message === 'Timed out waiting for owned Ubuntu state.') fail('Timed out waiting for database readiness after allocation.');
    throw error;
  }
  emit(await dbStatus());
}
async function dbRestart() {
  const value = await dbOwner();
  if (!value) fail('Database ownership metadata missing.');
  const { currentContainer, currentVolume } = await dbResources(value);
  if (!currentContainer || !currentVolume) fail('Database owned resources missing.');
  await dbStatus();
  if (currentContainer.State.Running) await docker(['stop', '--time', '10', container], { timeout: 20000 });
  await wait(async () => !(await listeners(databasePort)).length, 10000);
  if ((await listeners(databasePort)).length) fail('Port 4502 is occupied; no takeover.');
  await docker(['start', container], { timeout: 20000 });
  try { await wait(async () => (await dbStatus()).ready, 30000); } catch { fail('Timed out waiting for database readiness after restart.'); }
  emit(await dbStatus());
}
async function dbStop() {
  const value = await dbOwner();
  if (!value) { if ((await listeners(databasePort)).length) fail('Port 4502 is occupied without owned metadata.'); emit({ id, stopped: true, listener: false }); return; }
  const { currentContainer } = await dbResources(value);
  await dbStatus();
  if (currentContainer?.State?.Running) await docker(['stop', '--time', '10', container], { timeout: 20000 });
  await wait(async () => !(await listeners(databasePort)).length, 10000);
  emit({ id, stopped: true, listener: false, volume: !!(await inspect('volume', volume)) });
}
async function dbCleanup(expected) {
  const value = await dbOwner(expected);
  const { currentContainer, currentVolume } = await dbResources(value);
  if (currentContainer) await docker(['rm', '-f', container], { timeout: 20000 });
  if (currentVolume) await docker(['volume', 'rm', volume], { timeout: 20000 });
  if (value) {
    try { await wait(async () => !(await listeners(databasePort)).length, 10000); } catch { fail('Port 4502 remains after database cleanup.'); }
    await rm(secretPath, { force: true }); await rm(envPath, { force: true }); await rm(databasePath, { force: true });
  }
  const remaining = await dbResources(value);
  if (remaining.currentContainer || remaining.currentVolume) fail('Owned database cleanup incomplete.');
  emit({ id, removed: true, listener: !!(await listeners(databasePort)).length, container: !!remaining.currentContainer, volume: !!remaining.currentVolume });
}
async function dbSql() {
  const value = await dbOwner();
  const { currentContainer } = await dbResources(value);
  if (!value || !currentContainer?.State?.Running) fail('Database ownership metadata missing.');
  const query = process.argv[4];
  if (!query || query.length > 4000) fail('Invalid database SQL.');
  const output = await sql(value, query, process.argv[5] === 'wrong');
  emit({ id, ok: true, rows: output ? output.split('\n') : [] });
}
async function install() {
  const files = await verify();
  const out = await command('npm', ['ci', '--no-audit', '--no-fund'], { cwd: source, timeout: 120000 });
  if (out.code !== 0) fail('Ubuntu npm ci failed.');
  const installed = await command(process.execPath, ['-e', "require('express'); require('pg'); require('@github/copilot-sdk'); const fs=require('node:fs'); const path=require('node:path'); const root=path.join('node_modules','@github','copilot-sdk-linux-x64','prebuilds','linux-x64'); if (!fs.existsSync(path.join(root,'copilot-runtime')) || !fs.existsSync(path.join(root,'runtime.node'))) process.exit(1);"], { cwd: source });
  if (installed.code !== 0) fail('Ubuntu locked dependencies are incomplete.');
  emit({ id, files, node: process.version, installed: true, bundledRuntime: true });
}
async function databaseUrl() {
  const value = await dbOwner();
  if (!value || !(await dbStatus()).ready) fail('Database ownership or readiness unavailable.');
  return `postgresql://${database}:${await secret(value)}@127.0.0.1:${databasePort}/${database}`;
}
async function storeCheck() {
  await verify();
  const url = await databaseUrl();
  const output = await command(process.execPath, ['test/postgres.js'], { cwd: source, env: { ...process.env, DATABASE_URL: url, C5_DEPLOYMENT_ID: id }, timeout: 85000, limit: 12000 });
  if (output.code !== 0) fail(`Ubuntu Store integration failed: ${output.text.replaceAll(url, '[redacted]')}`);
  const line = output.text.split('\n').find(value => value.startsWith('STORE_PASS:'));
  if (!line) fail('Ubuntu Store integration returned no proof.');
  const transcript = output.text.split('\n').filter(value => value.startsWith('PROOF:')).map(value => value.slice(6).trim());
  const tls = process.argv[4];
  if (tls && tls !== 'https') fail('Invalid Store transport.');
  if (tls) {
    const proof = await command(process.execPath, ['--test', 'test/tls.test.js'], { cwd: source, timeout: 30000, limit: 12000 });
    if (proof.code !== 0 || !proof.text.includes('M-31 protected HTTPS')) fail('Ubuntu HTTPS integration failed.');
  }
  emit({ id, passed: true, evidence: line.slice(11), transcript, ...(tls ? { https: true } : {}) });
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
  const backend = process.argv[7] || 'disk';
  if (!['disk', 'postgres'].includes(backend)) fail('Invalid storage backend.');
  const identityMode = process.argv[8] || 'shared';
  if (!['shared', 'standalone'].includes(identityMode)) fail('Invalid identity mode.');
  if (identityMode === 'shared' && backend !== 'postgres') fail('Shared identity requires PostgreSQL.');
  const oauth = process.argv[9] || 'github';
  if (!['github', 'standin'].includes(oauth)) fail('Invalid OAuth mode.');
  const seed = process.argv[10] || '';
  if (seed && seed !== 'synthetic') fail('Invalid synthetic roster selection.');
  const clientId = process.argv[11] || '';
  const roster = process.argv[12] || '';
  const bobLogin = process.argv[13] || '';
  const bobRepository = process.argv[14] || '';
  const reviewer = process.argv[15] || '';
  const repositories = process.argv[16] || '';
  const tlsCert = process.argv[17] || ''; const tlsKey = process.argv[18] || ''; const publicOrigin = process.argv[19] || '';
  if (publicOrigin) origin = publicOrigin;
  if (clientId && !/^[A-Za-z0-9_]{1,100}$/.test(clientId)) fail('Invalid GitHub OAuth client ID.');
  if (roster) { try { const value = JSON.parse(roster); if (!Array.isArray(value) || value.length > 10 || value.some(item => !/^\d{1,100}$/.test(String(item.id)) || !/^[A-Za-z0-9_-]{1,100}$/.test(item.login))) fail(); } catch { fail('Invalid live roster.'); } }
  if (bobLogin && !/^[A-Za-z0-9_-]{1,100}$/.test(bobLogin) || bobRepository && !/^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(bobRepository)) fail('Invalid Bob repository configuration.');
  if (reviewer && !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?(?:\[bot\])?$/.test(reviewer)) fail('Invalid GitHub reviewer configuration.');
  const url = backend === 'postgres' ? await databaseUrl() : undefined;
  await mkdir(data, { recursive: true, mode: 0o700 });
  const log = join(root, 'service.log');
  const output = openSync(log, 'a', 0o600);
  let child;
  try {
    child = spawn(process.execPath, [mode === 'fixture' || oauth === 'standin' ? 'test/server.js' : 'src/web/server.js'], { cwd: source, detached: true, stdio: ['ignore', output, output], env: { ...process.env, HOST: host, PORT: String(port), DATA_DIR: data, STORE_BACKEND: backend, IDENTITY_MODE: identityMode, GITHUB_OAUTH_MODE: oauth, IDENTITY_SEED: seed, GITHUB_CLIENT_ID: clientId, IDENTITY_ROSTER: roster, GITHUB_REPOSITORIES: repositories, GITHUB_BOB_LOGIN: bobLogin, GITHUB_BOB_REPOSITORY: bobRepository, GITHUB_PR_REVIEWER: reviewer, ...(tlsCert ? { TLS_CERT_FILE: tlsCert, TLS_KEY_FILE: tlsKey, PUBLIC_ORIGIN: publicOrigin } : {}), ...(url ? { DATABASE_URL: url } : {}), AGENT_MODE: mode, FIXTURE_DELAY: delay, FIXTURE_FAIL: fixture } });
    if (!child.pid) fail('Ubuntu service did not start.');
    child.unref();
  } finally { closeSync(output); }
  let value;
  try {
    const current = await identity(child.pid);
    if (!current) fail('Ubuntu service identity unavailable.');
    value = { id, source, data, pid: child.pid, ticks: current.ticks, mode, fixture, delay, backend, identity: identityMode, oauth, seed, ...(reviewer ? { reviewer } : {}), ...(publicOrigin ? { publicOrigin } : {}) };
    await save(value);
  } catch (error) {
    child.kill('SIGTERM');
    throw error;
  }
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
  emit({ id, pid: value.pid, listener: false, exited: true, backend: value.backend });
}
async function status() {
  const value = await state();
  if (!value) { emit({ id, pid: null, listener: !!(await listeners()).length, database: !!(await dbState()) }); return; }
  const current = await owned(value);
  const listener = await portFor(value);
  emit({ ...value, live: !!current, listener, health: await health() });
}
async function observerCookie() {
  const cookie = (response, name) => response.headers.getSetCookie().find(value => value.startsWith(`${name}=`))?.split(';')[0];
  const redirect = async (path, headers) => {
    const response = await fetch(new URL(path, origin), { headers, redirect: 'manual', signal: AbortSignal.timeout(5000) });
    if (response.status !== 302 || !response.headers.get('location')) fail('Independent Ubuntu HTTP OAuth sign-in failed.');
    return response;
  };
  const login = await redirect('/auth/login?account=bob');
  const state = cookie(login, 'c5_oauth');
  if (!state) fail('Independent Ubuntu HTTP OAuth state is unavailable.');
  const standin = await redirect(login.headers.get('location'), { Cookie: state });
  const callback = await redirect(standin.headers.get('location'), { Cookie: state });
  const browser = cookie(callback, 'c5_session');
  if (!browser) fail('Independent Ubuntu HTTP OAuth browser session is unavailable.');
  return browser;
}
async function observerLogout(browser) {
  if (!browser) return;
  const logout = await fetch(`${origin}/auth/logout`, { method: 'POST', headers: { Cookie: browser, Origin: origin }, signal: AbortSignal.timeout(5000) });
  if (!logout.ok) fail('Independent Ubuntu HTTP observer logout failed.');
}
async function observe() {
  const value = await state();
  if (!value || !(await owned(value))) fail('Observer requires an owned Ubuntu service.');
  if (!(await portFor(value))) fail('Observer requires the owned Ubuntu listener.');
  const session = process.argv[4];
  if (!/^[a-f0-9-]{36}$/.test(session || '')) fail('Invalid observed session ID.');
  let browser;
  let backend;
  try {
    if (value.identity === 'shared') {
      if (value.oauth !== 'standin') fail('Ubuntu HTTP observer requires explicit test-only OAuth.');
      browser = await observerCookie();
    }
    const response = await fetch(`${origin}/api/sessions/${session}`, { headers: browser ? { Cookie: browser } : {}, signal: AbortSignal.timeout(5000) });
    if (!response.ok) fail('Ubuntu backend session is unavailable.');
    backend = await response.json();
  } finally {
    await observerLogout(browser);
  }
  if (value.backend === 'postgres') { emit({ backend, storage: 'postgres' }); return; }
  const disk = JSON.parse(await readFile(join(data, 'sessions', `${session}.json`), 'utf8'));
  emit({ disk, backend, storage: 'disk' });
}
async function observeArtifacts() {
  const value = await state();
  if (!value || !(await owned(value)) || !(await portFor(value))) fail('Artifact observer requires an owned Ubuntu service.');
  if (value.identity !== 'shared' || value.oauth !== 'standin') fail('Artifact observer requires explicit shared test-only OAuth.');
  const session = process.argv[4];
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(session || '')) fail('Invalid observed session ID.');
  const path = `/api/sessions/${session}/artifacts`;
  const browser = await observerCookie();
  try {
    const get = async path => {
      const response = await fetch(`${origin}${path}`, { headers: { Cookie: browser }, signal: AbortSignal.timeout(5000) });
      if (!response.ok) fail('Independent Ubuntu HTTP artifacts are unavailable.');
      return response.json();
    };
    const list = (await get(path)).artifacts;
    if (!Array.isArray(list)) fail('Independent Ubuntu HTTP artifact list is unavailable.');
    const artifacts = [];
    for (const item of list) {
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(item.id || '')) fail('Independent Ubuntu HTTP artifact ID is invalid.');
      artifacts.push(await get(`${path}/${item.id}`));
    }
    emit({ list, artifacts });
  } finally {
    await observerLogout(browser);
  }
}
const liveAccounts = [{ id: '51274745', login: 'dunalduck0', repository: 'dunalduck0/archon-lite-arena-c5', automaticMerge: true, ineligibleReviewers: ['dunalduck2'] }, { id: '371530974', login: 'dunalduck2', repository: 'dunalduck2/archon-lite-arena-bob', checks: false }];
async function liveIdentity(readOnly = false) {
  const value = await state();
  if (value && (value.identity !== 'shared' || value.backend !== 'postgres' || value.oauth !== 'github' || value.mode !== 'sdk')) fail('Live observation requires owned shared PostgreSQL, real DEVICE OAuth and SDK mode.');
  if (readOnly) {
    if (value) {
      const processState = await owned(value);
      const listener = await portFor(value);
      if (processState && (!listener || !await health())) fail('Owned Web listener or readiness is unavailable.');
    } else if ((await listeners()).length) fail('Port 4501 is occupied without owned metadata; no takeover.');
    if (!await dbState() || !(await dbStatus()).ready) fail('Follow preflight requires owned ready PostgreSQL and its preserved volume.');
  }
  const { GitHubOAuth, Identity, grantCipher } = await import(join(source, 'src', 'identity', 'index.js'));
  const { createStore } = await import(join(source, 'src', 'store', 'index.js'));
  const { GitHubPR } = await import(join(source, 'src', 'pull-requests', 'index.js'));
  const store = createStore({ backend: 'postgres', url: await databaseUrl() });
  try {
    if (!readOnly) await store.init();
    else await store.health();
    const oauth = new GitHubOAuth({ device: true });
    let cipher;
    if (readOnly) {
      let key;
      try { key = await readFile(join(data, 'identity-grant.key')); } catch { fail('Stored DEVICE grant key is unavailable; no key was created.'); }
      if (key.length !== 32) fail('Stored DEVICE grant key is invalid.');
      cipher = { open(value) {
        const raw = Buffer.from(value, 'base64');
        if (raw.length < 29) fail('Stored DEVICE grant is invalid.');
        const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
        decipher.setAuthTag(raw.subarray(12, 28));
        return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'));
      } };
    } else cipher = await grantCipher(data);
    const identity = new Identity(store, { oauth, seed: readOnly ? [] : liveAccounts, cipher, policy: liveAccounts });
    if (!readOnly) await identity.init();
    return { store, oauth, identity, github: new GitHubPR({ identity, policy: liveAccounts }) };
  } catch (error) { await store.close().catch(() => {}); throw error; }
}
async function livePreflight() {
  const input = JSON.parse(process.argv[4] || '{}');
  const deployment = await liveIdentity();
  try {
    const accounts = [];
    for (const [index, account] of liveAccounts.entries()) {
      const grant = await deployment.identity.credential(account.id);
      const verified = await deployment.oauth.account(grant);
      if (verified.id !== account.id || verified.login.toLowerCase() !== account.login) fail('Independent GitHub DEVICE identity mismatch.');
      const token = await deployment.github.credential(account);
      const repository = index ? 'dunalduck2/archon-lite-arena-bob' : 'dunalduck0/archon-lite-arena-c5';
      const target = (await deployment.github.request(token, `/repos/${repository}`, { read: true })).data;
      if (target.full_name?.toLowerCase() !== repository || target.default_branch !== 'main') fail('Independent GitHub scratch target mismatch.');
      const supplied = input[index ? 'bob' : 'alice'];
      if (supplied) {
        const head = (await deployment.github.request(token, `/repos/${repository}/git/ref/heads/${encodeURIComponent(supplied.head)}`, { read: true })).data;
        if (head.ref !== `refs/heads/${supplied.head}` || head.object?.type !== 'commit' || head.object?.sha?.toLowerCase() !== supplied.sha.toLowerCase()) fail('Independent GitHub scratch head SHA mismatch.');
      }
      accounts.push({ id: verified.id, login: verified.login, repository, ...(supplied ? { head: supplied.head, sha: supplied.sha } : {}) });
    }
    emit({ accounts });
  } finally { await deployment.store.close(); }
}
async function followPreflight() {
  const { followPreflightOptions, followGrantState, followGrantFailure, followScratch, followPreflightResult } = await import(join(source, 'scripts', 'ubuntu.js'));
  const raw = JSON.parse(process.argv[4] || '{}');
  if (raw.id && raw.id !== id) fail('Follow preflight deployment ID mismatch.');
  const input = followPreflightOptions(['--id', id, ...Object.entries(raw).flatMap(([key, value]) => key === 'id' ? [] : key === 'account' ? ['--account', value] : [`--${key}-head`, value.head, `--${key}-sha`, value.sha])]);
  const deployment = await liveIdentity(true);
  try {
    const accounts = [];
    for (const [index, account] of liveAccounts.entries()) {
      if (input.account && input.account !== (index ? 'bob' : 'alice')) continue;
      const repository = index ? 'dunalduck2/archon-lite-arena-bob' : 'dunalduck0/archon-lite-arena-c5';
      const stored = await deployment.store.account(account.id);
      if (stored && (stored.id !== account.id || stored.login?.toLowerCase() !== account.login || stored.admitted !== true)) fail('Stored DEVICE account ownership or admission mismatch.');
      const encrypted = stored ? await deployment.store.grant(account.id) : null;
      const grant = followGrantState(encrypted, deployment.identity.cipher);
      const value = { id: account.id, login: account.login, repository, grant };
      if (grant.state === 'valid') {
        let token;
        try {
          token = await deployment.github.credential(account);
          const verified = await deployment.oauth.account({ token });
          if (verified.id !== account.id || verified.login.toLowerCase() !== account.login) fail('Independent GitHub DEVICE identity mismatch.');
          value.verified = true;
        } catch (error) {
          if (error.message === 'Independent GitHub DEVICE identity mismatch.') throw error;
          value.grant = followGrantFailure(grant, error);
        }
        if (value.verified) {
          const supplied = input[index ? 'bob' : 'alice'];
          Object.assign(value, await followScratch({ github: deployment.github, token, account, repository, supplied, enumerate: !input.alice && !input.bob }));
        }
      }
      accounts.push(value);
    }
    const result = followPreflightResult(accounts);
    result.database = { ready: true, volume: (await dbStatus()).volume, volumePresent: true };
    emit(result);
  } finally { await deployment.store.close(); }
}
async function liveHttp() {
  const value = await state();
  if (!value || !(await owned(value)) || !(await portFor(value))) fail('Live HTTP observation requires an owned Ubuntu service.');
  const session = process.argv[4];
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(session || '')) fail('Invalid observed session ID.');
  const deployment = await liveIdentity();
  try {
    const result = {};
    for (const account of liveAccounts) {
      const browser = (await deployment.identity.finish(account)).token;
      try {
        const get = async path => {
          const response = await fetch(`${origin}${path}`, { headers: { Cookie: `c5_session=${browser}` }, signal: AbortSignal.timeout(5000) });
          if (!response.ok) fail('Independent authenticated Ubuntu HTTP is unavailable.');
          return response.json();
        };
        const identity = await get('/api/identity');
        if (identity.actor.id !== account.id || identity.actor.login.toLowerCase() !== account.login) fail('Independent authenticated Ubuntu HTTP identity mismatch.');
        const data = await get(`/api/sessions/${session}`);
        const prs = await get(`/api/sessions/${session}/pull-requests`);
        if (!Array.isArray(prs.pullRequests)) fail('Independent authenticated Ubuntu HTTP PR list is unavailable.');
        result[account.login] = { actor: identity.actor, session: data.id, runs: data.runs.map(run => ({ id: run.id, requestId: run.requestId, author: run.author, state: run.state, mode: run.mode, task: run.task })), pullRequests: prs.pullRequests };
      } finally { await observerLogout(`c5_session=${browser}`); }
    }
    emit(result);
  } finally { await deployment.store.close(); }
}
async function liveGithub() {
  const input = JSON.parse(process.argv[4] || '{}');
  if (!['alice', 'bob'].includes(input.account) || !['dunalduck0/archon-lite-arena-c5', 'dunalduck2/archon-lite-arena-bob'].includes(input.repository) || !Number.isSafeInteger(input.number) || input.number < 1) fail('Invalid live GitHub observation.');
  const deployment = await liveIdentity();
  try {
    const account = liveAccounts[input.account === 'alice' ? 0 : 1];
    const token = await deployment.github.credential(account);
    const pr = (await deployment.github.request(token, `/repos/${input.repository}/pulls/${input.number}`, { read: true })).data;
    if (pr.html_url !== `https://github.com/${input.repository}/pull/${input.number}` || !/^[a-f0-9]{40}$/i.test(pr.head?.sha || '') || pr.base?.ref !== 'main' || typeof pr.head?.ref !== 'string' || !pr.head.ref.startsWith('c5/')) fail('Independent GitHub PR identity mismatch.');
    const value = await deployment.github.status({ repository: input.repository, base: pr.base?.ref, head: pr.head?.ref, number: input.number, headSha: pr.head.sha, actor: account });
    emit({ number: input.number, url: pr.html_url, headSha: pr.head.sha, lifecycle: value });
  } finally { await deployment.store.close(); }
}
async function liveSdkProbe() {
  const { createAdapter } = await import(join(source, 'src', 'agent', 'index.js'));
  const deployment = await liveIdentity(true);
  const adapter = createAdapter({ mode: 'sdk', shared: true, identity: deployment.identity, baseDirectory: join(data, 'sdk') });
  try {
    const accounts = [];
    for (const account of liveAccounts) {
      const outcome = await new Promise((resolve, reject) => {
        let sdkSessionId; let timer;
        const handle = adapter.start('Reply with exactly LIVE. Do not use tools.', event => {
          if (event.type === 'sdk-session') sdkSessionId = event.id;
          if (event.type !== 'result' && event.type !== 'failure') return;
          clearTimeout(timer); resolve({ account: account.id, login: account.login, mode: 'sdk', state: event.type === 'result' ? 'completed' : 'failed', ...(sdkSessionId ? { sdkSessionId } : {}), result: event.text });
        }, account);
        timer = setTimeout(() => { handle.cancel(); reject(new Error(`Live SDK probe timed out for ${account.login}.`)); }, 60000);
      });
      if (outcome.state !== 'completed' || outcome.result !== 'LIVE' || !outcome.sdkSessionId) fail(`Live SDK did not return the expected response for ${account.login}: ${outcome.result}`);
      accounts.push(outcome);
    }
    emit({ accounts });
  } finally { await adapter.close(); await deployment.store.close(); }
}
async function cleanup() {
  await safeRoot();
  if (await state()) await stop();
  if (await dbState()) await dbCleanup();
  const listener = !!(await listeners()).length;
  await rm(root, { recursive: true, force: true });
  await rm(data, { recursive: true, force: true });
  if (existsSync(root) || existsSync(data)) fail('Owned Ubuntu cleanup incomplete.');
  emit({ id, removed: true, listener, ownedListener: false, database: !(await dbState()) });
}
try {
  switch (action) {
    case 'preflight': await preflight(); break;
    case 'install': await install(); break;
    case 'verify': emit({ id, files: await verify() }); break;
    case 'store-check': await storeCheck(); break;
    case 'database-present': await safeRoot(); emit({ id, present: !!(await dbState()) }); break;
    case 'start': await start(); break;
    case 'stop': await stop(); break;
    case 'status': await status(); break;
    case 'observe': await observe(); break;
    case 'observe-artifacts': await observeArtifacts(); break;
    case 'live-preflight': await livePreflight(); break;
    case 'follow-preflight': await followPreflight(); break;
    case 'live-http': await liveHttp(); break;
    case 'live-github': await liveGithub(); break;
    case 'live-sdk-probe': await liveSdkProbe(); break;
    case 'cleanup': await cleanup(); break;
    case 'db-start': await dbStart(); break;
    case 'db-status': emit(await dbStatus(process.argv[4])); break;
    case 'db-restart': await dbRestart(); break;
    case 'db-stop': await dbStop(); break;
    case 'db-sql': await dbSql(); break;
    case 'db-cleanup': await dbCleanup(process.argv[4]); break;
    default: fail('Unknown deployment action.');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
