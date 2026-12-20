import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const worktree = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const host = 'homeserver-dev';
const origin = 'http://192.168.1.55:4501';
const base = '$HOME/arena/c5';
const currentDir = join(tmpdir(), `c5-ubuntu-${createHash('sha256').update(worktree).digest('hex').slice(0, 16)}`);
const currentPath = join(currentDir, 'current.json');
const valid = id => /^c5-[a-f0-9]{32}$/.test(id || '');
const fresh = () => `c5-${randomUUID().replaceAll('-', '')}`;
const quote = value => `'${String(value).replaceAll("'", "'\\''")}'`;
const sshOptions = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=10', '-o', 'PasswordAuthentication=no'];
const safe = value => String(value || '').replace(/https?:\/\/[^\s]+/g, '[redacted]').replace(/(?:token|credential|password)[^\n]*/gi, '[redacted]');
function command(executable, args, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = ''; let stderr = '';
    const capture = (value, chunk) => (value + chunk).slice(-12000);
    child.stdout.on('data', chunk => { stdout = capture(stdout, chunk); });
    child.stderr.on('data', chunk => { stderr = capture(stderr, chunk); });
    const timer = setTimeout(() => { child.kill(); reject(new Error('Ubuntu transport timed out.')); }, timeout);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); if (code === 0) resolve(stdout); else reject(new Error(safe(stderr.trim() || stdout.trim() || 'Ubuntu command failed.'))); });
  });
}
const ssh = (text, timeout) => command('ssh', [...sshOptions, '-T', host, text], timeout);
const scp = (local, remote) => command('scp', [...sshOptions, '-B', '-q', '-r', local, `${host}:${remote}`], 60000);
const remote = (id, action, ...args) => `node ${base}/${id}/source/scripts/ubuntu-remote.js ${quote(action)} ${quote(id)}${args.map(value => ` ${quote(value)}`).join('')}`;
function parse(output) {
  const line = output.split(/\r?\n/).findLast(value => value.startsWith('C5_JSON:'));
  if (!line) throw new Error('Ubuntu returned no structured state.');
  return JSON.parse(line.slice(8));
}
async function invoke(id, action, ...args) {
  if (!valid(id)) throw new Error('Invalid deployment ID.');
  return parse(await ssh(remote(id, action, ...args), action === 'install' ? 150000 : 40000));
}
export async function remoteExists(id) {
  if (!valid(id)) throw new Error('Invalid deployment ID.');
  const output = await ssh(`if [ ! -e ${base}/${id} ] && [ ! -e ${base}/${id}-data ]; then printf absent; else printf present; fi`);
  return output.trim() === 'present';
}
async function remember(id) {
  await mkdir(currentDir, { recursive: true });
  await writeFile(currentPath, JSON.stringify({ id }), { mode: 0o600 });
}
async function current() {
  try { return JSON.parse(await readFile(currentPath, 'utf8')).id; } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
async function forget(id) {
  if (await current() === id) await rm(currentPath, { force: true });
}
async function snapshot(id) {
  const local = await mkdir(join(tmpdir(), `c5-transfer-${id}`), { recursive: true, mode: 0o700 });
  const root = join(tmpdir(), `c5-transfer-${id}`, 'source');
  await mkdir(root, { recursive: true });
  const files = [];
  for (const name of ['package.json', 'package-lock.json']) { await cp(join(worktree, name), join(root, name)); files.push(name); }
  for (const name of ['src', 'web', 'scripts', 'test']) {
    for (const entry of await readdir(join(worktree, name), { recursive: true })) {
      const normalized = entry.replaceAll('\\', '/');
      if (!/\.(?:js|html|css)$/.test(normalized) || normalized.split('/').some(part => part.startsWith('.'))) continue;
      const path = `${name}/${normalized}`;
      await mkdir(dirname(join(root, path)), { recursive: true });
      await cp(join(worktree, path), join(root, path));
      files.push(path);
    }
  }
  files.sort();
  const hashes = await Promise.all(files.map(async path => ({ path, hash: createHash('sha256').update(await readFile(join(root, path))).digest('hex') })));
  await writeFile(join(root, 'c5-manifest.json'), JSON.stringify({ id, files: hashes }));
  return { local: dirname(root), root };
}
async function localHealth() {
  try { const response = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(2500) }); return response.ok && (await response.json()).ok === true; } catch { return false; }
}
async function wait(check, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 150)); }
  throw new Error('Timed out waiting for Windows LAN readiness.');
}
async function transfer(id, remoteRoot) {
  const local = await snapshot(id);
  try { await scp(local.root, `${remoteRoot}/`); }
  finally { await rm(local.local, { recursive: true, force: true }); }
}
async function preflight(id) {
  const helper = join(worktree, 'scripts', 'ubuntu-remote.js');
  const text = await readFile(helper, 'utf8');
  const encoded = Buffer.from(text).toString('base64');
  return parse(await ssh(`set -e; mkdir -p ${base}; printf %s ${quote(encoded)} | base64 -d | node - preflight ${id}`));
}
export async function start({ id = fresh(), mode = 'fixture', delay = '900', fixture = '', track = true, reuse = false, incomplete = false } = {}) {
  if (!valid(id)) throw new Error('Invalid deployment ID.');
  let staged = false;
  try {
    if (reuse) {
      if (!await remoteExists(id)) throw new Error('Deployment to restart does not exist.');
    } else {
      // Strict preflight checks occupancy before transfer; on conflict it never creates resources.
      if (await remoteExists(id)) throw new Error('Deployment ID already exists.');
      staged = true;
      const stagedRoot = await preflight(id);
      if (incomplete) {
        const local = join(tmpdir(), `c5-transfer-${id}`);
        await mkdir(join(local, 'source', 'scripts'), { recursive: true });
        try {
          await cp(join(worktree, 'scripts', 'ubuntu-remote.js'), join(local, 'source', 'scripts', 'ubuntu-remote.js'));
          await scp(join(local, 'source'), `${stagedRoot.root}/`);
        } finally { await rm(local, { recursive: true, force: true }); }
      } else {
        await transfer(id, stagedRoot.root);
        const installed = await invoke(id, 'install');
        if (!installed.bundledRuntime) throw new Error('Ubuntu bundled SDK runtime not verified.');
      }
    }
    const result = await invoke(id, 'start', mode, delay, fixture);
    await wait(localHealth);
    if (track) await remember(id);
    return { ...result, windowsHealth: true, bundledRuntime: true, origin };
  } catch (error) {
    if (staged) {
      await cleanup(id).catch(() => {});
      await rm(join(tmpdir(), `c5-transfer-${id}`), { recursive: true, force: true });
    }
    throw error;
  }
}
export async function stop(id = null) {
  id ||= await current();
  if (!valid(id)) throw new Error('No owned deployment ID; use --id.');
  if (!await remoteExists(id)) {
    const occupied = (await ssh(`ss -H -ltnp 'sport = :4501'`)).trim();
    if (occupied) throw new Error('Port 4501 is occupied without owned metadata.');
    throw new Error('Deployment metadata not found.');
  }
  const result = await invoke(id, 'stop');
  if (await localHealth()) throw new Error('LAN listener remains after owned stop.');
  await forget(id);
  return result;
}
export async function restart(id, options = {}) {
  const tracked = await current() === id;
  await stop(id);
  return start({ ...options, id, reuse: true, track: tracked });
}
export async function status(id) { return invoke(id, 'status'); }
export async function observe(id, session) { return invoke(id, 'observe', session); }
export async function cleanup(id) {
  if (!valid(id)) throw new Error('Invalid deployment ID.');
  const root = `${base}/${id}`;
  const data = `${root}-data`;
  const text = `if [ -f ${root}/source/scripts/ubuntu-remote.js ]; then node ${root}/source/scripts/ubuntu-remote.js cleanup ${id}; else if [ -e ${root}/state.json ]; then printf 'Owned state exists without its helper.\\n' >&2; exit 1; fi; if [ -e ${root} ] && [ ! -O ${root} ]; then exit 1; fi; if [ -e ${data} ] && [ ! -O ${data} ]; then exit 1; fi; rm -rf -- ${root} ${data}; if [ -e ${root} ] || [ -e ${data} ]; then exit 1; fi; printf 'C5_JSON:{"id":"${id}","removed":true,"listener":false}\\n'; fi`;
  const result = parse(await ssh(text));
  if (await remoteExists(id)) throw new Error('Owned Ubuntu cleanup incomplete.');
  await forget(id);
  return result;
}
export async function ready() { return localHealth(); }
export { origin, fresh };

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [action, ...args] = process.argv.slice(2);
  const index = args.indexOf('--id');
  const id = index >= 0 ? args[index + 1] : undefined;
  const mode = args.includes('--mode') ? args[args.indexOf('--mode') + 1] : undefined;
  try {
    if (action === 'start') console.log(JSON.stringify(await start({ id, mode })));
    else if (action === 'stop') console.log(JSON.stringify(await stop(id)));
    else if (action === 'status') console.log(JSON.stringify(await status(id || await current())));
    else throw new Error('Use start, stop or status (optional --id and --mode fixture|sdk).');
  } catch (error) { console.error(safe(error.message)); process.exitCode = 1; }
}
