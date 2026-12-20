// Sent over SSH on stdin for a single management action. Never loaded by Web.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { connect } from 'node:net';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';

process.umask(0o077);
const name = basename(process.cwd());
assert.match(name, /^c2-[a-f0-9-]{36}$/);
assert.equal(process.cwd(), join(process.env.HOME, 'arena/c2', name));
assert.equal(process.platform, 'linux');
assert.match(process.versions.node, /^24\./);
const exec = (cmd, ...args) => execFileSync(cmd, args, {
  encoding: 'utf8', stdio: ['ignore','pipe','ignore'], timeout: 60000
}).trim();
const docker = (...args) => exec('docker', ...args);
assert.ok(JSON.parse(docker('info', '--format', '{{json .SecurityOptions}}')).includes('name=rootless'));
const label = `c2.owner=${name}`;
const volume = `${name}-data`;
const read = path => readFileSync(path, 'utf8');
const fresh = () => randomBytes(32).toString('hex');
const ports = () => assert.equal(exec('ss', '-Hlt', 'sport = :4201 or sport = :4202'), '');
const [action, ...args] = JSON.parse(Buffer.from(process.argv[2], 'base64').toString());

async function until(check) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await wait(150);
  }
  throw Error('Not ready');
}

async function provision() {
  const { simulator } = await import('./src/store/service.js');
  const { contentPolicy } = await import('./src/sessions/index.js');
  ports();
  assert.equal(docker('volume', 'ls', '-q').split('\n').includes(volume), false);
  assert.equal(docker('ps', '-aq', '--filter', `name=^/${name}$`), '');
  if (action !== 'prepare-test') assert.ok(!existsSync('test'));
  const env = {
    C2_CAPACITY: '4', // homeserver-dev: npm run remote -- capacity
    C2_IDS: '101,102,103,104,105,106,107,108,109,110,111',
    C2_OAUTH: 'standin', C2_SDK: 'standin', C2_COPILOT_GRANTS: 'standin', C2_REPOSITORY_GRANTS: 'standin',
    C2_QUESTIONS: 'fixture', C2_TOOLS: 'fixture', C2_FILES: 'fixture', C2_REPOSITORIES: 'fixture',
    C2_DELIVERY: 'fixture', C2_FINGERPRINT_KEY: fresh(),
    PGHOST: '127.0.0.1', PGPORT: '4202', PGDATABASE: name, PGUSER: name, PGPASSWORD: fresh(), PGSSLMODE: 'disable'
  };
  writeFileSync('c2-env', JSON.stringify(env), { flag: 'wx' });
  writeFileSync('c2-key', fresh(), { flag: 'wx' });
  writeFileSync('c2-denied', '[]', { flag: 'wx' });
  simulator(contentPolicy(env).fingerprint).provision();
  exec('openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=192.168.1.55', '-addext', 'subjectAltName=IP:192.168.1.55',
    '-keyout', 'c2-tls.key', '-out', 'c2-tls.crt');
  database(volume, env);
}

function database(volume, env) {
  ports();
  assert.ok(!docker('volume','ls','-q').split('\n').includes(volume));
  process.env.POSTGRES_PASSWORD = env.PGPASSWORD;
  docker('volume', 'create', '--label', label, volume);
  const id = docker('create', '--pull=never', '--name', name, '--label', label,
    '--memory=512m', '--memory-swap=512m', '-v', `${volume}:/var/lib/postgresql/data`,
    '-p', '127.0.0.1:4202:5432', '-e', `POSTGRES_USER=${name}`, '-e', `POSTGRES_DB=${name}`,
    '-e', 'POSTGRES_PASSWORD', 'postgres:17-alpine');
  docker('start', id);
  assert.equal(docker('exec', id, 'cat', '/sys/fs/cgroup/memory.max'), '536870912');
}

const fixed = ['c2-env','c2-key','c2-tls.key','c2-tls.crt'];
const roots = dir => readdirSync(dir).filter(p => p === 'c2-homes' || /^c2-[a-f0-9-]{36}$/.test(p)).sort();
function digest(dir) {
  const hash = createHash('sha256');
  function visit(path) {
    const file = join(dir, path), stat = lstatSync(file);
    assert.equal(stat.uid, process.getuid());
    assert.equal(stat.mode & 0o077, 0);
    hash.update(JSON.stringify([path, stat.mode]));
    if (stat.isDirectory()) {
      for (const entry of readdirSync(file).sort()) visit(join(path, entry));
    } else {
      assert.ok(stat.isFile() && stat.nlink === 1);
      hash.update(createHash('sha256').update(readFileSync(file)).digest());
    }
  }
  visit('.');
  return hash.digest('hex');
}
const service = ['effects','effects_position_seq','simulated','simulated_number'];
function dump() {
  return execFileSync('docker', ['exec',name,'pg_dump','-U',name,'-d',name,'-Fc',
    ...service.flatMap(t => ['-T', t])],
  { stdio: ['ignore','pipe','ignore'], maxBuffer: 64 * 1024 ** 2, timeout: 60000 });
}
async function ready() {
  await until(() => {
    try { return docker('exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', name, '-d', name).includes('accepting'); }
    catch { return false; }
  });
}
function verifiedImage() {
  const seal = read('c2-seal');
  assert.ok(/^[a-f0-9]{64}$/.test(seal));
  const dir = `checkpoint-${seal}`;
  assert.ok(seal === digest(dir));
  return dir;
}
async function checkpoint(db, dir) {
  const restore = action === 'restore';
  assert.equal(lstatSync('.').mode & 0o077, 0);
  assert.equal(lstatSync('.').uid, process.getuid());
  assert.equal(docker('inspect','-f','{{index .Config.Labels "c2.owner"}}', name), name);
  await stop();
  await db.connect();
  let fences, members;
  try {
    assert.ok((await db.query('SELECT pg_try_advisory_lock(4201) AS held')).rows[0].held);
    assert.equal(docker('ps','-aq','--filter',`label=c2.stage=${name}`), '');
    assert.equal((await db.query('SELECT suspended FROM workspace_access')).rows[0].suspended, false);
    members = (await db.query('SELECT id FROM members ORDER BY id')).rows;
    if (!restore) {
      mkdirSync(dir);
      for (const p of [...fixed, ...roots('.')]) {
        cpSync(p, join(dir,p), { recursive: true, preserveTimestamps: true, filter(path) {
          const s = lstatSync(path);
          assert.ok(s.uid === process.getuid() && !(s.mode & 0o077) && (s.isDirectory() || (s.isFile() && s.nlink === 1)));
          return true;
        } });
      }
      writeFileSync(join(dir,'local.dump'), dump(), { flag: 'wx' });
      // This independent anchor stays in the private deployment, never in the backup.
      const seal = digest(dir);
      renameSync(dir, `checkpoint-${seal}`);
      writeFileSync('c2-seal.next', seal, { flag: 'wx', flush: true });
      renameSync('c2-seal.next', 'c2-seal');
      return;
    }
    fences = (await db.query('SELECT request_id,author,status,version,target FROM runs')).rows;
    writeFileSync('c2-restoring', '', { flag: 'wx' });
    docker('stop',name);
  } finally { await db.end(); }
  const previous = `previous-${fresh().slice(0,12)}`;
  docker('rename',name,`${name}-${previous}`);
  mkdirSync(previous);
  for (const p of [...fixed,...roots('.')]) if (existsSync(p)) renameSync(p, join(previous,p));
  for (const p of [...fixed,...roots(dir)]) cpSync(join(dir,p),p,{recursive:true,preserveTimestamps:true});
  const env = JSON.parse(read('c2-env'));
  assert.ok(/^[a-f0-9]{64}$/.test(env.C2_FINGERPRINT_KEY));
  database(`${name}-${fresh().slice(0,12)}`,env);
  await ready();
  execFileSync('docker',['exec','-i',name,'pg_restore','--single-transaction','-U',name,'-d',name],
    { input: readFileSync(join(dir,'local.dump')), stdio:['pipe','ignore','ignore'],timeout:60000 });
  const { default: pg } = await import('pg');
  const restored = new pg.Client();
  await restored.connect();
  try {
    assert.deepEqual((await restored.query('SELECT id FROM members ORDER BY id')).rows, members);
    for (const { request_id, author, status, version, target } of fences) {
      const result = await restored.query(`UPDATE runs SET version=greatest(version,$2)+1,
        status=CASE WHEN $3::text='stopped' THEN 'stopped' ELSE status END
        WHERE request_id=$1 AND author=$4 AND target->>'workspace' IS NOT DISTINCT FROM $5
        AND coalesce((target#>>'{delivery,attempts}')::int,0)>=$6`,
      [request_id,version,status,author,target?.workspace,target?.delivery?.attempts ?? 0]);
      assert.equal(result.rowCount,1);
    }
  } finally { await restored.end(); }
  rmSync('c2-restoring');
}

async function stop() {
  if (!existsSync('c2-pid')) return;
  const pid = Number(read('c2-pid'));
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  const cwd = `/proc/${pid}/cwd`;
  if (existsSync(cwd)) {
    assert.equal(readlinkSync(cwd), process.cwd());
    assert.equal(read(`/proc/${pid}/comm`).trim(), 'c2-sessions');
    process.kill(pid, 'SIGTERM');
    await until(() => !existsSync(cwd));
  }
  rmSync('c2-pid');
  rmSync('c2-control.sock', { force: true });
}

if (action === 'teardown') {
  const started = existsSync('c2-pid');
  await stop();
  for (const key of [label, `c2.stage=${name}`]) {
    const ids = docker('ps', '-aq', '--filter', `label=${key}`);
    if (ids) docker('rm', '-fv', ...ids.split('\n'));
  }
  for (const owned of docker('volume', 'ls', '-q', '--filter', `label=${label}`).split('\n').filter(Boolean))
    docker('volume', 'rm', owned);
  if (started) ports();
} else {
  if (action === 'deploy' || action === 'prepare-test') await provision();
  assert.ok(!existsSync('c2-restoring'));
  const image = action === 'restore' ? verifiedImage() : 'checkpoint.next';
  const env = JSON.parse(read(action === 'restore' ? join(image,'c2-env') : 'c2-env'));
  Object.assign(process.env, env);
  const { default: pg } = await import('pg');
  const db = new pg.Client({ connectionTimeoutMillis: 2000 });
  if (['backup','restore'].includes(action)) {
    db.on('error', () => {});
    await checkpoint(db, image);
  } else if (['deploy','restart','prepare-test'].includes(action)) {
    await stop();
    assert.equal(exec('ss', '-Hlt', 'sport = :4201'), '');
    await ready();
    await db.connect();
    await db.end();
    if (action === 'prepare-test') process.exit(0);
    const { PATH, HOME, XDG_RUNTIME_DIR, DOCKER_HOST } = process.env;
    const child = spawn(process.execPath, ['src/web/start.js', '--operator'], {
      env: { PATH, HOME, XDG_RUNTIME_DIR, DOCKER_HOST, TMPDIR: process.cwd(), ...env },
      detached: true, stdio: 'ignore'
    });
    writeFileSync('c2-pid', String(child.pid), { flag: 'wx' });
    child.unref();
    await until(() => existsSync('c2-control.sock'));
  } else if (action === 'fixture') {
    const socket = connect('c2-control.sock');
    socket.end(JSON.stringify(args));
    const [result] = await once(socket, 'data');
    assert.equal(result.toString(), 'ok');
  } else if (action === 'contend') {
    const { operator, sessions } = await import('./src/sessions/index.js');
    await assert.rejects(sessions(operator(env)), /Sessions already owned/);
  } else if (action === 'proof') {
    await db.connect();
    try {
      const { rows } = await db.query(`SELECT r.request_id, r.author, r.status, r.version,
        r.questions->-1->>'answer' AS answer, r.error,
        r.target, s.state, (SELECT count(*)::int FROM notes n WHERE n.request_id=r.request_id AND n.author=r.author) notes,
        (SELECT count(*)::int FROM memory m WHERE m.request_id=r.request_id AND m.author=r.author) memory,
        (SELECT json_agg(body->>'operation') FROM effects WHERE body->>'run'=r.request_id
          AND body->>'author'=r.author AND body->>'head'=s.state->>'head') effects
        FROM runs r LEFT JOIN simulated s USING(request_id) WHERE r.session_id=$1 ORDER BY r.seq`, [args[0]]);
      assert.ok(rows.length);
      const { data } = JSON.parse(read('c2-service'));
      for (const row of rows) {
        if (row.target) {
          const remote = data.states.find(s => s.request_id === row.request_id);
          assert.deepEqual(remote.state, row.state);
          const actions = data.effects.filter(({ body }) => body.run === row.request_id &&
            body.author === row.author && body.head === row.state.head).map(({ body }) => body.operation);
          assert.deepEqual(actions.sort(), [...row.effects].sort());
          const { workspace, revision } = row.target;
          assert.match(workspace, /^[a-f0-9-]{36}$/);
          assert.match(revision, /^[a-f0-9-]{36}$/);
          assert.equal(read(`c2-${workspace}/${revision}/value.txt`), `ready ${row.target.delivery.attempts}`);
        }
      }
      assert.equal(docker('ps', '-aq', '--filter', `label=c2.stage=${name}`), '');
      console.log(JSON.stringify(rows));
    } finally { await db.end(); }
  } else {
    assert.equal(action, 'access');
    await db.connect();
    try {
      assert.equal((await db.query('SELECT pg_try_advisory_lock(4201) AS acquired')).rows[0].acquired, false);
    } finally { await db.end(); }
    const key = new X509Certificate(read('c2-tls.crt')).publicKey;
    const pin = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('base64');
    console.log(JSON.stringify({ pin, token: read('c2-key') }));
  }
}
