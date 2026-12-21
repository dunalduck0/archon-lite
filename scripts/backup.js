import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';

const failure = message => new Error(message);
const hash = value => createHash('sha256').update(value).digest('hex');
const names = ['identity-grant.key', 'worktrees', 'sdk'];
const manifestName = 'manifest.json';
const format = 1;
const absent = async path => { try { await lstat(path); return false; } catch (error) { if (error.code === 'ENOENT') return true; throw error; } };
const contained = (root, path) => { const value = relative(root, path); return value === '' || value !== '..' && !value.startsWith(`..${sep}`) && !isAbsolute(value); };
async function entries(path, prefix = '') {
  const output = []; const stat = await lstat(path);
  if (stat.isSymbolicLink()) return [{ path: prefix, type: 'link', hash: hash(await readlink(path)) }];
  if (stat.isFile()) return [{ path: prefix, type: 'file', hash: hash(await readFile(path)) }];
  if (!stat.isDirectory()) throw failure('Backup contains an unsupported file type.');
  output.push({ path: prefix, type: 'directory' });
  for (const name of (await readdir(path)).sort()) output.push(...await entries(join(path, name), prefix ? `${prefix}/${name}` : name));
  return output;
}
async function manifest(root) {
  const files = [...await entries(join(root, 'database.dump'), 'database.dump'), ...await entries(join(root, 'data'), 'data')];
  return { format, files };
}
async function verify(root) {
  const saved = JSON.parse(await readFile(join(root, manifestName), 'utf8'));
  if (saved.format !== format || !Array.isArray(saved.files)) throw failure('Invalid backup manifest.');
  const key = await lstat(join(root, 'data', 'identity-grant.key'));
  if (!key.isFile() || key.isSymbolicLink()) throw failure('Protected identity grant key is not a regular file.');
  const actual = await manifest(root);
  if (JSON.stringify(actual.files) !== JSON.stringify(saved.files)) throw failure('Backup integrity check failed.');
}
async function copy(from, to) { await cp(from, to, { recursive: true, dereference: false, verbatimSymlinks: true, preserveTimestamps: true }); }
async function temporary(parent) { await mkdir(parent, { recursive: true, mode: 0o700 }); return mkdtemp(join(parent, '.c5-backup-')); }
async function input(path) { if (!path || !relative(process.cwd(), resolve(path))) throw failure('Backup paths must be explicit.'); return resolve(path); }
async function dataTarget(path) {
  if (!await absent(path)) throw failure('Restore data target already exists.');
  const parent = dirname(path); await mkdir(parent, { recursive: true, mode: 0o700 });
  return path;
}

export async function backupState({ data, destination, database }) {
  data = await input(data); destination = await input(destination);
  if (contained(process.cwd(), destination) || contained(data, destination) || contained(destination, data)) throw failure('Backup destination must be outside source control and separate from data.');
  if (!await absent(destination)) throw failure('Backup destination already exists.');
  if (typeof database?.dump !== 'function') throw failure('Database dump is required.');
  const temp = await temporary(dirname(destination));
  try {
    const copied = join(temp, 'data'); await mkdir(copied, { mode: 0o700 });
    const key = join(data, 'identity-grant.key');
    if (await absent(key)) throw failure('Protected identity grant key is unavailable.');
    const stat = await lstat(key); if (!stat.isFile() || stat.isSymbolicLink()) throw failure('Protected identity grant key is not a regular file.');
    for (const name of names) {
      const source = join(data, name);
      if (await absent(source)) continue;
      await copy(source, join(copied, name));
    }
    await database.dump(join(temp, 'database.dump'));
    const value = await manifest(temp);
    await writeFile(join(temp, manifestName), JSON.stringify({ ...value, createdAt: new Date().toISOString() }), { mode: 0o600 });
    await rename(temp, destination);
    return { destination, files: value.files.length };
  } finally { await rm(temp, { recursive: true, force: true }); }
}

export async function restoreState({ data, destination, database }) {
  data = await input(data); destination = await input(destination);
  if (contained(process.cwd(), destination) || contained(data, destination) || contained(destination, data)) throw failure('Restore target must be separate from backup and outside source control.');
  if (typeof database?.restore !== 'function') throw failure('Database restore is required.');
  await verify(destination);
  const parent = dirname(await dataTarget(data)); const temp = await temporary(parent);
  try {
    await copy(join(destination, 'data'), join(temp, 'data'));
    if (database.fence) await database.fence();
    await database.restore(join(destination, 'database.dump'));
    if (database.fence) await database.fence();
    await rename(join(temp, 'data'), data);
    return { data };
  } finally { await rm(temp, { recursive: true, force: true }); }
}

function command(args, file, writing) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { stdio: [writing ? 'ignore' : 'pipe', writing ? 'pipe' : 'ignore', 'pipe'], windowsHide: true });
    let error = '';
    child.stderr.on('data', chunk => { error = (error + chunk).slice(-4000); });
    const transfer = writing ? pipeline(child.stdout, createWriteStream(file, { flags: 'wx', mode: 0o600 })) : pipeline(createReadStream(file), child.stdin);
    child.once('error', reject);
    child.once('close', code => {
      if (code !== 0) { transfer.catch(() => {}); reject(failure(`Docker database ${writing ? 'backup' : 'restore'} failed: ${error.trim().replace(/postgresql?:\/\/\S+/gi, '[redacted]')}`)); }
      else transfer.then(resolve, reject);
    });
    transfer.catch(() => {});
  });
}

function sql(container, database, statement) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', ['exec', '-i', container, 'psql', '-U', 'c5-postgres', '-d', database, '-v', 'ON_ERROR_STOP=1'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let output = ''; child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
    child.once('error', reject); child.once('close', code => code === 0 ? resolve(output.trim()) : reject(failure(`Docker database fence failed: ${output.trim()}`)));
    child.stdin.end(statement);
  });
}

export function dockerDatabase(container, database = 'c5-postgres') {
  if (!/^c5-postgres-c5-[a-f0-9]{32}$/.test(container) || !/^c5-postgres(?:-[a-z0-9-]{1,35})?$/.test(database)) throw failure('Owned PostgreSQL container and database are required.');
  return {
    dump: file => command(['exec', container, 'pg_dump', '-U', 'c5-postgres', '-d', database, '-Fc'], file, true),
    restore: file => command(['exec', '-i', container, 'pg_restore', '-U', 'c5-postgres', '-d', database, '--clean', '--if-exists', '--no-owner', '--no-acl', '--exit-on-error'], file, false),
    fence: () => sql(container, database, 'CREATE TABLE IF NOT EXISTS c5_restore_fence (id integer PRIMARY KEY CHECK (id=1)); INSERT INTO c5_restore_fence (id) VALUES (1) ON CONFLICT DO NOTHING;')
  };
}

const args = () => {
  const options = {};
  for (let i = 3; i < process.argv.length; i += 2) {
    const key = process.argv[i]; const value = process.argv[i + 1];
    if (!['--container', '--data', '--destination'].includes(key) || !value || options[key]) throw failure('Invalid backup arguments.');
    options[key] = value;
  }
  if (!options['--container'] || !options['--data'] || !options['--destination']) throw failure('Backup requires --container, --data and --destination.');
  return { database: dockerDatabase(options['--container']), data: options['--data'], destination: options['--destination'] };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const action = process.argv[2];
  if (!['backup', 'restore'].includes(action)) throw failure('Use backup or restore.');
  const value = action === 'backup' ? await backupState(args()) : await restoreState(args());
  console.log(`PASS: ${action} ${JSON.stringify(value)}`);
}
