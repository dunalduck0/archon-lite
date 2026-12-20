import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { connect } from 'node:tls';
import { once } from 'node:events';
import { routedTabs, withEdge } from './profile.js';

export const origin = 'https://192.168.1.55:4201';
const hash = data => createHash('sha256').update(data);
const marker = join(tmpdir(), `c2-${hash(process.cwd()).digest('hex')}.stage`);
const ssh = (command, input) => execFileSync('ssh', ['-o', 'BatchMode=yes', '-o',
  'StrictHostKeyChecking=yes', 'homeserver-dev', `cd ~/arena/c2 && ${command}`],
{ input, encoding: 'utf8', stdio: ['pipe','pipe','pipe'] });
function stage() {
  const name = readFileSync(marker, 'utf8');
  assert.match(name, /^c2-[\da-f-]{36}$/);
  return name;
}
export function manage(...args) {
  const data = Buffer.from(JSON.stringify(args)).toString('base64');
  const output = ssh(`cd ${stage()} && node --input-type=module - ${data}`,
    readFileSync(new URL('./operator.js', import.meta.url)));
  if (output.trim()) return JSON.parse(output);
}

// Authenticate the temporary public key before sending any HTTP bytes.
export async function probe({ pin, token }, path = '/') {
  const socket = connect({ host: '192.168.1.55', port: 4201, rejectUnauthorized: false });
  socket.setTimeout(8000, () => socket.destroy(Error('Timeout')));
  try {
    await once(socket, 'secureConnect');
    const key = new X509Certificate(socket.getPeerCertificate().raw).publicKey;
    const actual = hash(key.export({ type: 'spki', format: 'der' })).digest('base64');
    if (actual !== pin) throw Error('Wrong pin');
    const header = token ? `X-C2-Key: ${token}\r\n` : '';
    socket.write(`GET ${path} HTTP/1.1\r\nHost: 192.168.1.55:4201\r\n${header}Connection: close\r\n\r\n`);
    const [data] = await once(socket, 'data');
    return Number(data.toString().split(' ')[1]);
  } finally { socket.destroy(); }
}

export async function access() {
  const credentials = manage('access');
  assert.match(credentials.token, /^[0-9a-f]{64}$/);
  assert.equal(await probe(credentials), 200);
  assert.equal(await probe({ pin: credentials.pin }), 403);
  assert.equal(await probe(credentials, '/runs'), 401);
  console.log('Pinned HTTPS ready; key, admission and exclusive worker checked');
  return credentials;
}

export function teardown() {
  const name = stage();
  manage('teardown');
  ssh(`rm -rf -- ${name} && test ! -e ${name}`);
  rmSync(marker);
  console.log('Owned deployment removed');
}

export async function deploy() {
  const name = `c2-${randomUUID()}`;
  const archive = execFileSync('tar', ['-cf', '-', 'src', 'package.json', 'package-lock.json']);
  writeFileSync(marker, name, { flag: 'wx' });
  try { ssh(`mkdir -m 700 ${name}`); }
  catch (error) { rmSync(marker); throw error; }
  try {
    ssh(`cd ${name} && tar -xf - && export TMPDIR=$PWD npm_config_cache=$PWD/../c2-cache && npm ci --omit=dev --no-audit --no-fund`, archive);
    manage('deploy');
    return await access();
  } catch (error) { teardown(); throw error; }
}

export async function restart() {
  manage('restart');
  return access();
}

export function review(id, value, head) {
  assert.ok(['repair','pending','approve'].includes(value));
  manage('fixture', 'review', id, { head, open: true, draft: false, rules: true, threads: [],
    ci: value === 'repair' ? 'failed' : 'passed',
    review: value === 'repair' ? 'changes' : value === 'approve' ? 'approved' : 'pending' });
}

async function attach(check) {
  const { token, pin } = await access();
  await withEdge(async (context, page) => {
    await routedTabs(context);
    await context.route('**/*', route => {
      const request = route.request();
      if (new URL(request.url()).origin !== origin) return route.abort();
      return route.continue({ headers: { ...request.headers(), 'x-c2-key': token } });
    });
    await page.goto(origin);
    await page.locator('#account').waitFor();
    if (!check) await context.waitForEvent('close', { timeout: 0 });
  }, pin, check);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , action, ...args] = process.argv;
  try {
    if (action === 'deploy') await deploy();
    else if (action === 'attach') await attach(args.includes('--check'));
    else if (action === 'restart') await restart();
    else if (action === 'backup' || action === 'restore') {
      manage(action);
      await restart();
      console.log(`${action} verified; sign in again`);
    }
    else if (action === 'teardown') teardown();
    else if (action === 'fixture') {
      const [op, id, value, head] = args;
      if (op === 'review') review(id, value, head);
      else manage(action, op, id, value);
    } else throw Error();
  } catch {
    console.error(['backup','restore','restart'].includes(action)
      ? `${action} refused. Verify exclusive ownership, sealed keys/files, author bindings, grants and current simulator effects before reopening.`
      : `${action} refused. Check private stage, host readiness, ports and fixture inputs.`);
    process.exitCode = 1;
  }
}
