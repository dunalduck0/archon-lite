import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:https';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { hostedAddress, hostedPort } from '../src/server/http.ts';

const authority = `${hostedAddress}:${hostedPort}`;
const origin = `https://${authority}`;
const fixtureSecret = 'offline-fixture-secret-not-for-deployment';

function generateCert(root: string) {
  const result = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-noenc',
    '-days', '1', '-subj', `/CN=${hostedAddress}`, '-addext', `subjectAltName=IP:${hostedAddress}`,
    '-keyout', join(root, 'key.pem'), '-out', join(root, 'cert.pem')], { stdio: 'ignore', timeout: 10_000 });
  assert.equal(result.status, 0, 'disposable TLS generation');
}

test('real Linux fixed HTTPS listener, atomic persistence, and killed-child recovery', { timeout: 45_000 }, async () => {
  assert.equal(process.platform, 'linux');
  const arena = await realpath(join(homedir(), 'arena/c4'));
  const root = await mkdtemp(join(arena, 'c4-offline-'));
  const state = join(root, 'state');
  const history = join(state, 'transcript.json');
  const children = new Set<ReturnType<typeof fork>>();
  async function launch(expectBind = true) {
    const events: unknown[] = [];
    const child = fork(new URL('./c4-hosted-fixture.ts', import.meta.url), [state, root], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    children.add(child);
    child.on('message', message => events.push(message));
    const exit = new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', code => { children.delete(child); resolve(code); });
    });
    const wait = async (event: object) => {
      for (let i = 0; i < 100; i++) {
        if (events.some(item => JSON.stringify(event) === JSON.stringify(item))) return;
        if (child.exitCode !== null || child.signalCode !== null) break;
        await delay(25);
      }
      assert.fail('expected fixture transition not observed');
    };
    if (expectBind) await wait({ event: 'bound', origin });
    else assert.equal(await exit, 1);
    return { child, exit, events, wait, async stop(signal: NodeJS.Signals = 'SIGTERM') {
      child.kill(signal);
      await exit;
    } };
  }
  try {
    await mkdir(state, { mode: 0o700 });
    generateCert(root);
    const ca = await readFile(join(root, 'cert.pem'));
    function http(path: string, headers: string[], method = 'GET', body?: string) {
      return new Promise<{ code: number; text: string; cookie?: string; framing?: string; cache?: string }>((resolve, reject) => {
        const req = request(`${origin}${path}`, { ca, headers, method, signal: AbortSignal.timeout(5_000), agent: false }, res => {
          const chunks: Buffer[] = [];
          res.on('data', chunk => chunks.push(chunk));
          res.on('error', reject);
          res.on('end', () => resolve({ code: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8'),
            cookie: res.headersDistinct['set-cookie']?.[0], framing: res.headersDistinct['x-frame-options']?.[0],
            cache: res.headersDistinct['cache-control']?.[0] }));
        });
        req.on('error', reject);
        req.end(body);
      });
    }
    const host = ['Host', authority];
    const same = ['Origin', origin];
    const json = ['Content-Type', 'application/json'];
    const login = (secret = fixtureSecret) => http('/api/login', [...host, ...same, ...json], 'POST', JSON.stringify({ secret }));
    let cookie = '';
    const auth = () => [...host, 'Cookie', cookie];
    const turn = (prompt: string) => http('/api/turn', [...auth(), ...same, ...json], 'POST', JSON.stringify({ prompt }));
    const read = () => http('/api/conversation', auth());
    const disk = async () => JSON.parse(await readFile(history, 'utf8'));
    let fixture = await launch();
    await launch(false); // Competing writer while the same state is owned.
    await new Promise<void>((resolve, reject) => {
      const socket = connect(hostedPort, hostedAddress, () => socket.write(`GET / HTTP/1.1\r\nHost: ${authority}\r\n\r\n`));
      socket.setTimeout(1_000, () => socket.destroy(new Error('plaintext connection did not close')));
      socket.on('data', () => reject(new Error('plaintext response')));
      socket.on('error', error => { if ('code' in error && error.code === 'ECONNRESET') resolve(); else reject(error); });
      socket.on('close', () => resolve());
    });
    assert.match((await http('/', host)).text, /Sign in/);
    assert.equal((await http('/chat.js', host)).code, 401);
    assert.equal((await read()).code, 401);
    assert.equal((await turn('unauthenticated')).code, 401);
    assert.equal((await login('wrong')).code, 403);
    assert.equal((await http('/api/login?secret=synthetic', [...host, ...same, ...json], 'POST', '{}')).code, 401);
    const logged = await login();
    assert.equal(logged.code, 200);
    assert.match(logged.cookie ?? '', /^__Host-c4=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict$/);
    cookie = logged.cookie?.split(';')[0] ?? '';
    const empty = await read();
    assert.equal(empty.framing, 'DENY');
    assert.equal(empty.cache, 'no-store');
    assert.deepEqual(JSON.parse(empty.text).messages, []);
    for (const headers of [
      [...auth(), 'Host', authority, ...same], [...auth().slice(2), 'Host', 'other', ...same],
      [...auth(), ...same, ...same], [...auth(), 'Origin', 'https://example.invalid'],
      auth(), [...auth(), ...same, 'Forwarded', `host=${authority};proto=https`],
      [...auth(), ...same, 'X-Forwarded-Host', authority],
    ]) {
      assert.equal((await http('/api/turn', [...headers, ...json], 'POST', '{"prompt":"rejected"}')).code, 403);
    }
    assert.equal((await http('/api/turn', [...auth(), ...same], 'POST', '{}')).code, 415);
    assert.equal((await http('/api/turn', [...auth(), ...same, ...json], 'POST', '{"prompt":" "}')).code, 400);
    assert.deepEqual(fixture.events, [{ event: 'bound', origin }]);

    await chmod(state, 0o500);
    const notAdmitted = JSON.parse((await turn('unsaved admission')).text);
    assert.equal(notAdmitted.error.code, 'storage_failure');
    assert.equal(notAdmitted.messages.length, 0);
    assert.equal(fixture.events.length, 1);
    await chmod(state, 0o700);

    const dropped = turn('hold after durable admission').then(() => false, () => true);
    await fixture.wait({ event: 'send', prompt: 'hold after durable admission' });
    assert.equal((await disk()).pending, true);
    assert.equal((await stat(history)).mode & 0o777, 0o600);
    assert.equal((await stat(state)).mode & 0o777, 0o700);
    assert.equal(JSON.parse((await read()).text).pending, true);
    assert.equal((await turn('busy')).code, 409);
    await fixture.stop('SIGKILL');
    assert.equal(await dropped, true);
    await chmod(state, 0o500);
    await launch(false);
    assert.equal((await disk()).pending, true);
    await chmod(state, 0o700);

    const oldCookie = cookie;
    fixture = await launch();
    assert.equal((await read()).code, 401);
    assert.equal((await turn('stale session')).code, 401);
    const recovered = await disk();
    assert.equal(recovered.pending, false);
    assert.equal(recovered.error.code, 'interrupted');
    cookie = (await login()).cookie?.split(';')[0] ?? '';
    assert.notEqual(cookie, oldCookie);
    const visible = JSON.parse((await read()).text);
    assert.equal(visible.historyOnly, true);
    assert.deepEqual(visible.messages, [{ role: 'user', text: 'hold after durable admission' }]);
    assert.deepEqual(fixture.events, [{ event: 'bound', origin }]);
    const unnegotiated = connect(hostedPort, hostedAddress);
    const disconnected = new Promise<void>((resolve, reject) => {
      unnegotiated.once('close', () => resolve());
      unnegotiated.once('error', reject);
    });
    await new Promise<void>(resolve => unnegotiated.once('connect', resolve));
    try {
      await Promise.race([fixture.stop(), delay(2_000, undefined, { ref: false }).then(() => {
        throw new Error('Shutdown did not close an unfinished TLS handshake');
      })]);
      await disconnected;
    } finally {
      unnegotiated.destroy();
    }
    fixture = await launch();
    cookie = (await login()).cookie?.split(';')[0] ?? '';
    const fresh = JSON.parse((await turn('explicit new request')).text);
    assert.equal(fresh.messages.at(-1).text, '<img src=x onerror=alert(1)>');
    assert.deepEqual(fixture.events.filter(event => JSON.stringify(event).includes('"send"')),
      [{ event: 'send', prompt: 'explicit new request' }]);

    const slow = turn('hold timeout');
    await fixture.wait({ event: 'send', prompt: 'hold timeout' });
    fixture.child.send('expire');
    assert.equal(JSON.parse((await slow).text).error.code, 'timeout');
    fixture.child.send('reply');
    await delay(50);
    assert.equal((await disk()).error.code, 'timeout');
    assert.doesNotMatch((await read()).text, /unsaved reply/);
    await fixture.stop();
    fixture = await launch();
    assert.equal((await disk()).error.code, 'timeout');
    cookie = (await login()).cookie?.split(';')[0] ?? '';
    const settlement = turn('hold failed settlement');
    await fixture.wait({ event: 'send', prompt: 'hold failed settlement' });
    const pending = await disk();
    await chmod(state, 0o500);
    fixture.child.send('reply');
    const readers = await Promise.all([settlement, read(), read()]);
    assert.ok(readers.every(result => !result.text.includes('unsaved reply')));
    assert.equal(JSON.parse(readers[0].text).storageBlocked, true);
    await fixture.wait({ event: 'retire' });
    assert.equal(JSON.parse((await turn('must remain blocked')).text).storageBlocked, true);
    assert.deepEqual(await disk(), pending);
    await chmod(state, 0o700);
    await fixture.stop();
    fixture = await launch();
    assert.equal((await disk()).error.code, 'interrupted');
    assert.deepEqual(await readdir(state), ['transcript.json']);
    cookie = (await login()).cookie?.split(';')[0] ?? '';
    const counts = new Set<number>();
    const sample = async () => {
      const current = await disk();
      assert.ok(Array.isArray(current.messages) && typeof current.pending === 'boolean');
      counts.add(current.messages.length);
    };
    const initialCount = (await disk()).messages.length;
    let reading = true;
    const observer = (async () => { while (reading) await sample(); })();
    try {
      for (let index = 0; index < 8; index++) assert.equal((await turn(`atomic synthetic ${index}`)).code, 200);
    } finally {
      reading = false;
      await observer;
    }
    await sample();
    assert.equal(Math.max(...counts), initialCount + 16);
    assert.ok(counts.size > 2, 'observed multiple whole snapshots across replacement');
    await fixture.stop();

    const good = await readFile(history);
    await chmod(history, 0o644);
    await launch(false);
    assert.deepEqual(await readFile(history), good);
    await chmod(history, 0o600);
    await writeFile(history, 'invalid snapshot');
    await launch(false);
    assert.equal(await readFile(history, 'utf8'), 'invalid snapshot');
  } finally {
    await Promise.all([...children].map(child => new Promise<void>(resolve => {
      child.once('exit', () => resolve());
      child.kill('SIGKILL');
    })));
    await rm(root, { recursive: true, force: true });
  }
});
