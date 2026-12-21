import assert from 'node:assert/strict';
import { execFileSync, fork, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import pg from 'pg';
import * as journal from '../src/store/actions.js';
import { issueDeviceCode } from '../src/identity/index.js';
import { probeProtocol } from './device.js';
import { digest, samples } from './remote.js';

const name = `c2-${randomUUID()}`;
const mode = process.argv[2];
const docker = (...args) => execFileSync('docker', args, {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000
}).trim();
let stage = 'rootless Docker', id, volume;
const owned = () => docker('ps', '-aq', '--filter', `label=c2.stage=${basename(process.cwd())}`);

function listening(port) {
  return execFileSync('ss', ['-Hlt', `sport = :${port}`], { encoding: 'utf8' }).trim();
}
let dbPort = '4202';
let grantsHeld = false;
function checkPorts() {
  assert.equal(listening(4201), '');
  assert.equal(listening(4202), '');
}
function released() {
  assert.equal(listening(4201), '');
  assert.equal(listening(dbPort), '');
}

async function connect() {
  for (let i = 0; i < 100; i++) {
    const db = new pg.Client({ connectionTimeoutMillis: 1000 });
    db.on('error', () => {});
    try {
      await db.connect();
      return db;
    } catch { await db.end(); }
    await wait(150);
  }
  throw Error('Database not ready');
}

async function probe() {
  stage = 'persistent marker';
  const first = await connect();
  const intent = { run: name, repository: 'sample', branch: name, operation: 'reply', number: 1, change: 'Checked' };
  try {
    await first.query('CREATE TABLE marker AS SELECT 42 AS n');
    assert.equal(typeof journal.recoverEffect, 'function', 'Missing simulated delivery recovery');
    await first.query(journal.deliverySchema);
    await first.query('INSERT INTO intents(id,body) VALUES($1,$2)', [name, intent]);
    // Simulate a dropped acknowledgment, bypassing local confirmation.
    await first.query('INSERT INTO effects(id,body) VALUES($1,$2)', [name, intent]);
  }
  finally { await first.end(); }
  docker('restart', id);
  const a = await connect();
  try {
    assert.equal((await a.query('SELECT n FROM marker')).rows[0].n, 42);
    assert.equal(await journal.recoverEffect(a, name), 'confirmed');
    assert.equal(await journal.recoverEffect(a, name), 'confirmed');
    assert.equal((await a.query('SELECT * FROM effects WHERE id=$1', [name])).rowCount, 1);
    console.log('Separate simulated commit recovered once after database restart: pass');
    stage = 'ownership';
    const lock = async db => (await db.query('SELECT pg_try_advisory_lock(4201) AS held')).rows[0].held;
    assert.equal(await lock(a), true);
    const b = await connect();
    try {
      assert.equal(await lock(b), false);
      await a.end();
      assert.equal(await lock(b), true);
    } finally { await b.end(); }
  } finally { await a.end(); }
  console.log('memory, restart, lock contention and release: pass');
}

function certificate(key, cert) {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=192.168.1.55', '-addext', 'subjectAltName=IP:192.168.1.55',
    '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const publicKey = new X509Certificate(readFileSync(cert)).publicKey;
  return createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
}

async function controller(run) {
  const homes = resolve(name);
  const reports = [];
  const key = `${name}.key`, cert = `${name}.crt`;
  const token = randomBytes(32).toString('hex');
  let child, exited, db, snapshot, pin, probeText;
  const inputs = new Map(), outputs = new Map();
  const sends = new Map();
  const aborts = new Map();
  async function ownership(connection, expected) {
    const { rows } = await connection.query('SELECT pg_try_advisory_lock(4201) AS free');
    assert.equal(rows[0].free, !expected);
    if (!expected) await connection.query('SELECT pg_advisory_unlock(4201)');
  }
  let leaked = false;
  const records = async () => {
    const saved = [];
    for (const table of ['sessions', 'runs', 'sdk_sources', 'artifacts', 'notes', 'memory', 'receipts',
      'intents', 'effects', 'simulated']) {
      const { rows } = await db.query(`SELECT to_jsonb(t) AS entry FROM ${table} t ORDER BY 1`);
      if (probeText) assert.ok(probeText.clean(JSON.stringify(rows)));
      assert.ok(!/fileCanary|editCanary/.test(JSON.stringify(rows)));
      if (table !== 'artifacts') saved.push(rows);
    }
    assert.ok(!leaked);
    return saved;
  };
  async function send(message) {
    const response = once(child, 'message');
    child.send(message);
    const [value] = await Promise.race([response, exited]);
    if (message.author) {
      assert.match(value, /^[\da-f-]{36}$/);
      return value;
    }
    assert.equal(value, message === 'release' ? 'released' : 'ready');
  }
  async function launch(restarted = false, recovery) {
    db = await connect();
    child = fork('test/fixture.js', [], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    for (const stream of [child.stdout, child.stderr]) {
      let tail = '';
      stream.on('data', chunk => {
        tail += chunk;
        leaked ||= /fileCanary|editCanary/.test(tail);
        if (mode === 'device') leaked ||= tail.includes('gho_' + digest(pin).slice(0, 16));
        if (probeText) leaked ||= !probeText.clean(tail);
        tail = tail.slice(-64);
      });
    }
    exited = once(child, 'exit');
    await send({ mode, token, key, cert, restarted, homes, recovery, pin });
    if (mode === 'live') {
      child.on('message', ({ event, requestId, version, hash, clean, assembled }) => {
        const attempt = `${requestId}:${version}`;
        if (event === 'return') {
          outputs.set(attempt, { hash, assembled });
          return;
        }
        if (event === 'send') {
          leaked ||= clean !== true;
          inputs.set(attempt, hash);
        }
        const events = event === 'send' ? sends : aborts;
        if (!events.has(requestId)) events.set(requestId, []);
        events.get(requestId).push(version);
      });
      await ownership(db, true);
    }
  }
  async function stop() {
    if (child?.connected) {
      if (mode === 'live') child.send('shutdown');
      else child.disconnect();
    }
    await exited;
    await db?.end();
  }
  async function command(line) {
    if (line === 'leak') {
      if (leaked) throw Error('generated leak');
      return 'absent';
    }
    stage = 'control';
    if (mode === 'live') {
      if (line === 'lite' || line === 'postgres') {
        stage = line;
        if (line === 'postgres') {
          docker('stop', id);
          const deadline = Date.now() + 15000;
          while (execFileSync('ss', ['-Hlt', 'sport = :4201'], { encoding: 'utf8' }).trim()) {
            assert.ok(Date.now() < deadline);
            await wait(50);
          }
        }
        await stop();
        if (line === 'postgres') docker('start', id);
        const probe = await connect();
        try { await ownership(probe, false); } finally { await probe.end(); }
        await launch(true);
        return 'owned';
      }
      if (/^receipt [a-f0-9-]{36}$/.test(line)) {
        const { rows } = await db.query(`SELECT session_id AS "sessionId" FROM runs
          WHERE request_id=$1 AND author='live'`, [line.slice(8)]);
        return JSON.stringify(rows);
      }
      if (line === 'ledger') {
        await records();
        const { rows } = await db.query('SELECT request_id AS "requestId" FROM runs ORDER BY seq');
        assert.equal(sends.size, rows.length);
        return JSON.stringify(rows.map(({ requestId }) => ({ requestId, sends: sends.get(requestId) })));
      }
      assert.match(line, /^history [a-f0-9-]{36}$/);
      const { rows } = await db.query(`SELECT request_id AS "requestId", session_id AS "sessionId",
        text, reply, status, author, activity, version, seq FROM runs WHERE session_id=$1 ORDER BY seq`, [line.slice(8)]);
      assert.ok(rows.length && rows.every(row => row.author === 'live'));
      assert.ok(!leaked && probeText.clean(JSON.stringify(rows)));
      for (const row of rows) {
        row.sends = sends.get(row.requestId) ?? [];
        row.aborts = aborts.get(row.requestId) ?? [];
        if (row.status === 'finished' || (row.status === 'running' && row.sends.includes(row.version))) {
          stage = 'attempt input comparison';
          const version = row.status === 'finished' ? row.version - 1 : row.version;
          const attempt = `${row.requestId}:${version}`;
          // FIFO allows only one active turn. A resumed earlier row can
          // therefore include later successes, but not vice versa.
          const history = rows.filter(r => r.status === 'finished' && r.activity < row.activity)
            .map(({ text, reply }) => ({ text, reply }));
          assert.ok(inputs.get(attempt) === digest(JSON.stringify({ history, text: row.text })));
          if (row.status === 'finished') {
            stage = 'attempt output comparison';
            const output = outputs.get(attempt);
            assert.ok(output?.hash === digest(row.reply.trim()));
            if (row.text.startsWith('Assembly sample')) assert.ok(output.assembled);
          }
        }
      }
      return JSON.stringify(rows);
    }
    if (line === 'mismatch' || line === 'lose-open') {
      await send(line);
      return 'ready';
    }
    if (line === 'lost') {
      stage = 'unacknowledged open';
      for (let i = 0; i < 240; i++) {
        const { rowCount } = await db.query(`SELECT 1 FROM intents JOIN effects USING(id)
          WHERE intents.body->>'operation'='open' AND outcome IS NULL`);
        if (rowCount) break;
        assert.ok(i < 239);
        await wait(50);
      }
      child.kill('SIGKILL');
      await exited;
      await db.end();
      docker('restart', id);
      await launch(true);
      stage = 'recovered open';
      const { rows } = await db.query(`SELECT outcome FROM intents JOIN effects USING(id)
        WHERE intents.body->>'operation'='open'`);
      assert.deepEqual(rows, [{ outcome: 'confirmed' }]);
      return 'confirmed';
    }
    if (['repair', 'pending', 'approve', 'outside', 'deliveries'].includes(line)) {
      stage = 'simulated PR PostgreSQL evidence';
      const { rows } = await db.query(`SELECT request_id, author, holder, status, target, state FROM runs
        JOIN sessions USING(session_id) JOIN simulated USING(request_id) ORDER BY seq`);
      const latest = rows.at(-1);
      if (line !== 'deliveries') {
        assert.equal(latest.status, 'waiting');
        const event = latest.state.evidence;
        const changes = {
          repair: { ci: 'failed', review: 'changes' },
          pending: { ci: 'passed' },
          approve: { ci: 'passed', review: 'approved' },
          outside: { ci: 'failed', review: 'changes', threads: [{ kind: 'outside', text: 'Scope change' }] }
        };
        Object.assign(event, changes[line]);
        await db.query('UPDATE simulated SET state=$2 WHERE request_id=$1', [latest.request_id, latest.state]);
        return 'verified';
      }
      assert.equal(rows.length, 2);
      const heads = rows.map(({ author, holder, status, target, state }, i) => {
        assert.equal(holder, '102');
        assert.equal(author, String(101 + i));
        assert.equal(status, i ? 'blocked' : 'finished');
        assert.equal(target.delivery.attempts, 1 - i);
        assert.equal(target.delivery.published.length, 2 - i);
        assert.equal(target.digest, state.head);
        assert.equal(state.merged, i ? undefined : state.head);
        assert.deepEqual(target.delivery.pr, state);
        return { number: state.number, head: state.head };
      });
      await records();
      return JSON.stringify(heads);
    }
    if (line.startsWith('target ')) {
      stage = 'target PostgreSQL evidence';
      const repo = line.slice(7);
      const { rows } = await db.query(`SELECT r.*, holder FROM runs r JOIN sessions USING(session_id)
        JOIN receipts c USING(request_id) WHERE c.operation='workspace.edit' AND r.author=c.author
        AND target->>'repositoryId'=$1`, [repo]);
      assert.equal(rows.length, 1);
      const [{ author, holder, status, target, version }] = rows;
      assert.equal(author, '101');
      assert.equal(holder, '102');
      assert.equal(status, repo === 'sample' ? 'finished' : 'failed');
      assert.equal(target.fence, version - 1);
      assert.equal(target.build, 'passed');
      assert.equal(target.test, repo === 'sample' ? 'passed' : 'failed');
      assert.deepEqual(target.paths, ['value.txt']);
      assert.match(target.snapshot, /^[a-f0-9]{64}$/);
      assert.equal(readFileSync(`c2-${target.workspace}/${target.revision}/value.txt`, 'utf8'), 'ready\npassword=[redacted]');
      await records();
      return 'verified';
    }
    if (line === 'interrupt') {
      stage = 'active check before crash';
      for (let i = 0; i < 100 && !docker('ps', '-q', '--filter', `label=c2.stage=${basename(process.cwd())}`); i++)
        await wait(50);
      assert.ok(owned());
      child.kill('SIGKILL');
      await exited;
      assert.ok(owned());
      await db.end();
      docker('restart', id);
      await launch(true);
      assert.equal(owned(), '');
      assert.equal(docker('inspect', '-f', '{{.State.Running}}', id), 'true');
      return 'reconciled';
    }
    if (line === 'snapshot') {
      snapshot = await records();
      return 'saved';
    }
    if (line === 'unchanged') {
      assert.deepEqual(await records(), snapshot);
      const { rows } = await db.query(`SELECT r.author,a.display FROM runs r JOIN sdk_sources s USING(request_id)
        JOIN artifacts a ON a.source=s.seq WHERE r.text LIKE '<i>first%' OR r.text='queued turn' ORDER BY r.seq`);
      assert.ok(rows.some(row => row.author === '101' && row.display === 'report.md'));
      assert.ok(rows.some(row => row.author === '102' && row.display === 'report-2.md'));
      return 'verified';
    }
    if (line === 'remove') {
      rmSync(reports[0].path);
      reports[0].removed = true;
      return 'removed';
    }
    if (line === 'replace') {
      const root = dirname(reports[0].path);
      rmSync(resolve(root, 'docs/example.js'));
      symlinkSync(reports[0].path, resolve(root, 'docs/example.js'));
      rmSync(resolve(root, 'picture.png'));
      symlinkSync(reports[0].path, resolve(root, 'picture.png'));
      return 'replaced';
    }
    if (/^files 10[12]$/.test(line)) {
      const author = line.slice(6);
      const sdk = await send({ author });
      const root = resolve(homes, author, 'session-state', sdk, 'files');
      mkdirSync(resolve(root, 'docs'), { recursive: true });
      const path = resolve(root, 'report.md');
      const body = `# Report ${author}\n\npassword=fileCanary${author}`;
      writeFileSync(path, body);
      reports.push({ path, body });
      if (reports.length === 1) {
        writeFileSync(resolve(root, 'docs/example.js'), 'const answer = 42;');
        writeFileSync(resolve(root, 'opaque.bin'), Buffer.from([0, 255]));
        writeFileSync(resolve(root, 'invalid.png'), Buffer.from([0, 255]));
        writeFileSync(resolve(root, 'token=fileCanary.md'), 'excluded');
        writeFileSync(resolve(root, 'picture.png'), Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
        symlinkSync(dirname(root), resolve(root, 'outside'));
      }
      if (mode === 'edge' && reports.length === 3) {
        const { rows: [other] } = await db.query("SELECT session_id FROM runs WHERE text='Zulu'");
        writeFileSync(resolve(root, 'page.html'), `<h2>Static</h2>
          <script>parent.document.title='changed';fetch('/claim')</script>
          <form action="/control"><input></form><a href="/logout">action</a>
          <img src="https://image.invalid/"><link rel="stylesheet" href="https://style.invalid/">
          <meta http-equiv="refresh" content="0;url=https://refresh.invalid/">
          <a href="/sessions/${other.session_id}/files/report.md">Across</a>
          <a href="https://public.invalid/">Public</a>`);
      }
      return 'added';
    }
    if (['decisions','deny-copilot','restore-copilot','deny-merge'].includes(line)) {
      await send(line);
      return 'ready';
    }
    if (line === 'sourced') {
      const { rows } = await db.query(`SELECT n.author, s.holder, m.text, b.author AS reader
        FROM notes n JOIN runs a USING(request_id) JOIN sessions s ON s.session_id=a.session_id
        JOIN memory m ON m.request_id=a.request_id AND m.author=n.author AND m.text=n.text
        JOIN runs b ON b.session_id<>a.session_id AND b.reply=m.text || ' by 101 from ' || a.session_id
        WHERE a.author=n.author AND a.text='Save decision' AND b.text='Recall decision'`);
      assert.deepEqual(rows, [{ author: '101', holder: '102', text: '<b>Blue</b> token=[redacted]', reader: '102' }]);
      return 'verified';
    }
    if (line === 'receipt') {
      const { rows } = await db.query(`SELECT n.id, n.author FROM notes n JOIN receipts r USING(request_id)
        WHERE n.author='107' AND r.result->'items'->0->>'id'=n.id AND r.author=n.author`);
      assert.equal(rows.length, 1);
      return rows[0].id;
    }
    if (['blocked', 'stopped', 'waiting', 'answered'].includes(line)) {
      const { rows: [run] } = await db.query(`SELECT status, version, questions, author, holder, reply
        FROM runs JOIN sessions USING(session_id) WHERE text='pause'`);
      assert.equal(run.author, '101');
      assert.equal(run.holder, '102');
      assert.equal(run.status, line === 'answered' ? 'finished' : line);
      assert.equal(run.version, { blocked: 2, stopped: 3, waiting: 6, answered: 17 }[line]);
      if (line === 'waiting' || line === 'answered') {
        assert.equal(run.questions.length, 1);
        assert.equal(run.questions[0].question, 'Which detail?');
        assert.equal(run.questions[0].answer, line === 'answered' ? '<u>blue</u>' : undefined);
      }
      if (line === 'answered') assert.equal(run.reply, '101: <u>blue</u>');
      return 'verified';
    }
    if (line === 'authors') {
      const { rows } = await db.query('SELECT text, author FROM runs ORDER BY seq');
      assert.deepEqual(rows.slice(1).map(row => [row.text, row.author]),
        [['Zulu', '102'], ['Alpha', '101'], ['Mike', '101'], ['pause', '101'], ['queued turn', '102']]);
      return 'verified';
    }
    if (line === 'release') {
      await send(line);
      return 'released';
    }
    if (line === 'denied') {
      const { rows } = await db.query(`SELECT author,holder,status,error,state,
        EXISTS(SELECT FROM effects WHERE body->>'run'=request_id AND body->>'operation'='merge') AS merged
        FROM runs JOIN sessions USING(session_id) JOIN simulated USING(request_id)
        WHERE text='Denied delivery'`);
      assert.equal(rows.length, 1);
      const [row] = rows;
      assert.deepEqual([row.author,row.holder,row.status,row.merged], ['101','102','blocked',false]);
      assert.match(row.error, /Repository denied.*Restore/);
      assert.equal(row.state.merged, undefined);
      return 'verified';
    }
    if (line === 'suspended') {
      stage = 'isolation fence before push';
      for (let i = 0; i < 300; i++) {
        const { rows: [row] } = await db.query(`SELECT status,version,
          EXISTS(SELECT FROM effects WHERE body->>'run'=request_id) AS dispatched
          FROM runs ORDER BY seq DESC LIMIT 1`);
        assert.equal(row.dispatched, false);
        if (row.status === 'blocked' && row.version > 1) return 'fenced';
        await wait(50);
      }
      throw Error('No fence');
    }
    if (['restart','bad','restored'].includes(line)) {
      stage = `restart ${line}`;
      await stop();
      docker('restart', id);
      await launch(true, line === 'restart' ? undefined : line);
      stage = `reports after ${line}`;
      for (const report of reports) {
        if (report.removed) assert.throws(() => readFileSync(report.path), { code: 'ENOENT' });
        else assert.ok(readFileSync(report.path, 'utf8') === report.body);
      }
      if (reports.length > 1) assert.notEqual(reports[0].body, reports[1].body);
      return 'restarted';
    }
    if (line === 'finished') {
      stage = 'first completion';
      for (let i = 0; i < 1000; i++) {
        const { rows } = await db.query('SELECT status FROM runs ORDER BY seq LIMIT 1');
        if (rows[0]?.status === 'finished') return 'finished';
        assert.ok(!['failed', 'interrupted'].includes(rows[0]?.status));
        await wait(100);
      }
      throw Error('Timed out');
    }
    stage = 'nonce verification';
    assert.match(line, /^verify [a-f0-9-]{36}$/);
    const result = await db.query("SELECT 1 FROM runs WHERE text=$1 AND author='101'", [`<i>first</i> ${line.slice(7)}`]);
    assert.equal(result.rowCount, 1);
    return 'verified';
  }
  try {
    stage = 'certificate';
    pin = mode === 'test' ? undefined : certificate(key, cert);
    if (mode === 'live') {
      probeText = samples(pin);
      const { literal, labeled, clean, assembled, expected } = probeText;
      assert.ok(!clean(`test ${literal}`) && !clean(`test ${labeled}`));
      assert.ok(!assembled(expected) && !assembled(`start ${literal} finish`));
      process.env.C2_LITERALS = JSON.stringify([literal]);
    }
    stage = 'Sessions startup';
    await launch();
    if (mode === 'device' && leaked) throw Error('generated leak');
    if (run) return await run(command);
    console.log(`ready ${token} ${pin}`);
    for await (const line of createInterface({ input: process.stdin })) {
      try { console.log(await command(line)); }
      catch (error) {
        if (mode === 'live') console.log('observation failed');
        throw error;
      }
    }
  } finally {
    try {
      await stop();
      if (probeText) {
        const logs = spawnSync('docker', ['logs', id], { encoding: 'utf8', timeout: 10000 });
        assert.ok(logs.status === 0 && !leaked && probeText.clean(logs.stdout) && probeText.clean(logs.stderr));
      }
    }
    finally {
      rmSync(key, { force: true });
      rmSync(cert, { force: true });
      rmSync(homes, { recursive: true, force: true });
    }
  }
}

async function recovery(command) {
  const origin = 'http://127.0.0.1:4201';
  const api = origin + '/runs';
  async function login(account) {
    const response = await fetch(origin + '/login', { method: 'POST',
      headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ account }) });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  }
  assert.equal((await fetch(api)).status, 401);
  let cookie = await login('member-1');
  const change = async (action, id, auth = cookie) => (await fetch(origin + '/members', {
    method: 'POST', headers: { origin, cookie: auth, 'content-type': 'application/json' },
    body: JSON.stringify({ action, id })
  })).status;
  stage = 'owner-only admission';
  const outsider = account => fetch(origin + '/login', { method: 'POST',
    headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ account }) });
  assert.equal((await outsider('member-3')).status, 401);
  assert.equal(await change('approve', '103', await login('member-2')), 403);
  for (let id = 103; id <= 109; id++) assert.equal(await change('approve', String(id)), 200);
  assert.equal(await change('approve', '103'), 409);
  const final = await Promise.all(['110','111'].map(id => change('approve', id)));
  assert.deepEqual([...final].sort(), [200,409]);
  const winner = 10 + final.indexOf(200);
  console.log('Two initial IDs, owner approvals, duplicate and concurrent tenth-place cap: pass');
  const submit = async body => {
    const response = await fetch(api, { method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body) });
    assert.equal(response.status, 202);
    return response.json();
  };
  const nonce = randomUUID();
  const first = { requestId: nonce, text: `<i>first</i> ${nonce}` };
  const { sessionId } = await submit(first);
  const tree = origin + `/sessions/${sessionId}/files`;
  const get = (suffix = '', auth = cookie) => fetch(tree + suffix, { headers: { cookie: auth } });
  const files = async () => {
    const response = await get();
    assert.equal(response.status, 200);
    return response.json();
  };
  stage = 'empty shared tree';
  assert.deepEqual(await files(), []);
  const metadata = async () => (await (await fetch(api, { headers: { cookie } })).json())[0];
  const initial = await metadata();
  assert.equal(initial.creator, '101');
  assert.equal(initial.holder, '101');
  const history = async (id = sessionId) => (await fetch(`${api}/${id}`, { headers: { cookie } })).json();
  async function until(index, status, id) {
    for (let i = 0; i < 100; i++) {
      const row = (await history(id))[index];
      if (row?.status === status) return row;
      await wait(50);
    }
    throw Error('Timed out');
  }
  assert.equal(await command(`verify ${nonce}`), 'verified');
  assert.equal(await command('files 101'), 'added');
  stage = 'live mapped report';
  const original = await files();
  assert.deepEqual(original.map(entry => entry.path).sort(), ['docs/example.js', 'invalid.png', 'opaque.bin', 'picture.png', 'report.md']);
  assert.equal(original.find(entry => entry.path === 'invalid.png').supported, false);
  assert.equal(original.find(entry => entry.path === 'opaque.bin').supported, false);
  const missing = async suffix => {
    const res = await get(suffix);
    assert.equal(res.status, 404);
    assert.equal(await res.json(), 'not found');
  };
  for (const path of ['/unknown', '/outside/files/report.md', '/..%2freport.md', '/opaque.bin']) await missing(path);
  const verifyReport = async (suffix, author) => {
    const response = await get(suffix);
    assert.equal(response.status, 200);
    assert.ok((await response.text()).includes(`fileCanary${author}`));
  };
  await verifyReport('/report.md', '101');
  await command('replace');
  await missing('/docs/example.js');
  await missing('/picture.png');
  const revoked = await login(`member-${winner}`);
  assert.equal((await get('/report.md', revoked)).status, 200);
  assert.equal((await fetch(api, { method: 'POST', headers: { origin, cookie: revoked,
    'content-type': 'application/json' }, body: JSON.stringify({ requestId: randomUUID(),
      text: 'no source', repositoryId: 'sample' }) })).status, 403);
  assert.equal(await change('revoke', String(100 + winner)), 200);
  const loggedOut = await login('member-2');
  assert.equal((await fetch(origin + '/logout', { method: 'POST', headers: { origin: 'https://foreign.invalid',
    cookie: loggedOut, 'content-type': 'application/json' }, body: '{}' })).status, 403);
  assert.equal((await get('', loggedOut)).status, 200);
  await fetch(origin + '/logout', { method: 'POST', headers: { origin, cookie: loggedOut,
    'content-type': 'application/json' }, body: '{}' });
  assert.equal((await fetch(origin + '/login', { method: 'POST', headers: { origin,
    'content-type': 'application/json' }, body: '{"account":"outsider"}' })).status, 401);
  for (const auth of ['', revoked, loggedOut, 'c2=outsider']) {
    for (const suffix of ['', '/report.md']) assert.equal((await get(suffix, auth)).status, 401);
    assert.equal((await fetch(`${api}/${sessionId}?markdown`, { headers: { cookie: auth } })).status, 401);
  }
  console.log('Admission, revocation, unmapped, escaped, binary and replaced files: pass');
  assert.equal(await command('release'), 'released');
  assert.equal(await command('finished'), 'finished');
  for (const text of ['pause', 'queued1']) {
    await submit({ sessionId, text, requestId: randomUUID() });
  }
  await until(1, 'running');
  cookie = await login('member-2');
  assert.equal((await fetch(origin + '/claim', { method: 'POST',
    headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ sessionId }) })).status, 200);
  await submit({ sessionId, text: 'queued2', requestId: randomUUID() });
  async function control({ requestId, version }, action, extra = {}) {
    const res = await fetch(origin + '/control', { method: 'POST',
      headers: { origin, cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ requestId, version, action, ...extra }) });
    assert.equal(res.status, 200);
    return res.json();
  }
  stage = 'two durable questions';
  const ask = async number => {
    cookie = await login(`member-${number}`);
    const run = await submit({ text: 'ordinary task', requestId: randomUUID() });
    return until(0, 'waiting', run.sessionId);
  };
  const pending = await ask(6);
  cookie = await login('member-7');
  const action = await submit({ requestId: randomUUID(), text: 'durable' });
  for (let i = 0; i < 100 && !(await history(action.sessionId))[0].notes?.length; i++) await wait(50);
  const effect = await command('receipt');
  await control(await until(0, 'running', action.sessionId), 'stop');
  await control(await until(0, 'stopped', action.sessionId), 'resume');
  await until(0, 'running', action.sessionId);
  // Stop the receipt task before filling every remaining slot with paused work.
  await control(await until(0, 'running', action.sessionId), 'stop');
  const ready = await ask(4);
  cookie = await login('member-1');
  const paused = [];
  for (let n = 1; n < Number(process.env.C2_CAPACITY); n++) {
    const other = await submit({ text: 'pause', requestId: randomUUID() });
    await until(0, 'running', other.sessionId);
    paused.push(other);
  }
  await fetch(origin + '/claim', { method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: ready.sessionId }) });
  await submit({ text: 'follower', sessionId: ready.sessionId, requestId: randomUUID() });
  cookie = await login('member-4');
  const answered = await control(ready, 'answer', { questionId: ready.questions[0].id, answer: 'blue' });
  assert.equal(answered.status, 'waiting');
  assert.deepEqual((await history(ready.sessionId)).map(r => r.status), ['waiting','queued']);
  assert.equal(await command('restart'), 'restarted');
  stage = 'repair interrupted work and continue saved answer';
  assert.equal((await outsider(`member-${winner}`)).status, 401);
  assert.equal((await get('', revoked)).status, 401);
  cookie = await login('member-1');
  const blocked = await until(1, 'blocked');
  assert.equal((await history())[2].status, 'queued');
  assert.equal((await until(1, 'finished', ready.sessionId)).reply, '101 follower: 1 after 104: blue');
  const continued = (await history(ready.sessionId))[0];
  assert.equal(continued.version, answered.version + 2);
  assert.deepEqual(continued.questions, answered.questions);
  assert.deepEqual((await history(pending.sessionId))[0], pending);
  cookie = await login('member-7');
  await control(await until(0, 'stopped', action.sessionId), 'resume');
  assert.equal((await until(0, 'finished', action.sessionId)).reply, `Recovered ${effect}`);
  assert.equal(await command('receipt'), effect);
  cookie = await login('member-1');
  await control(blocked, 'stop');
  await until(3, 'finished');
  const saved = await history();
  assert.deepEqual(saved.map(row => row.status), ['finished', 'stopped', 'finished', 'finished']);
  assert.deepEqual(saved.map(row => row.author), ['101', '101', '101', '102']);
  assert.equal(saved[3].reply, '102 queued2: 2 after 101 queued1: 1 after <b>saved</b>');
  assert.equal(await command('files 102'), 'added');
  stage = 'simultaneous shared polls';
  const polls = await Promise.all([files(), files(), files()]);
  for (const poll of polls) assert.deepEqual(poll, polls[0]);
  await verifyReport('/report.md', '101');
  await verifyReport('/report-2.md', '102');
  await command('restart');
  console.log('Distinct synthetic SDK homes survived restart: pass');
  cookie = await login('member-1');
  stage = 'stable mapped names';
  await verifyReport('/report.md', '101');
  await verifyReport('/report-2.md', '102');
  await command('remove');
  await missing('/report.md');
  assert.equal((await submit(first)).sessionId, sessionId);
  assert.deepEqual(await history(), saved);
  assert.deepEqual((await history(pending.sessionId))[0], pending);
  assert.deepEqual((await history(ready.sessionId))[0], continued);
  for (const other of paused) {
    const [held] = await history(other.sessionId);
    assert.equal(held.version, 2);
    assert.equal(held.status, 'blocked');
    assert.match(held.error, /interrupted.*Stop.*Resume/);
  }
  const restored = (await (await fetch(api, { headers: { cookie } })).json()).find(r => r.sessionId === sessionId);
  assert.equal(restored.creator, initial.creator);
  assert.equal(restored.created, initial.created);
  assert.equal(restored.holder, '102');
  assert.deepEqual(restored.participants, ['101', '102']);
  cookie = await login('member-2');
  await submit({ sessionId, text: 'fresh', requestId: randomUUID() });
  await until(4, 'finished');
  assert.equal((await history())[4].reply, `102 fresh: 3 after ${saved[3].reply}`);
  assert.equal(await command('files 102'), 'added');
  await missing('/report-3.md');
  await files();
  await missing('/report.md');
  await verifyReport('/report-2.md', '102');
  await verifyReport('/report-3.md', '102');
  assert.ok(!JSON.stringify(await history()).includes('fileCanary'));
  await command('snapshot');
  console.log('Stable collisions, removed names, dedicated originals and clean records: pass');
  console.log('nonce, release, completion, two app/database restarts and ordered recovery: pass');
  cookie = await login('member-1');
  const run = await submit({ requestId: randomUUID(), text: 'change', repositoryId: 'sample' });
  const bob = await login('member-2');
  assert.equal((await fetch(origin + '/claim', { method: 'POST',
    headers: { origin, cookie: bob, 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: run.sessionId }) })).status, 200);
  assert.equal(await command('interrupt'), 'reconciled');
  cookie = await login('member-1');
  const uncertain = await until(0, 'blocked', run.sessionId);
  assert.equal(uncertain.target.phase, 'build');
  assert.equal(uncertain.target.test, 'not-run');
  assert.deepEqual(uncertain.target.paths, ['value.txt']);
  await control(await control(uncertain, 'stop'), 'resume');
  await until(0, 'finished', run.sessionId);
  assert.equal(await command('target sample'), 'verified');
  console.log('Crash during build, database restart, scoped reconciliation and deliberate Resume: pass');
  assert.equal(await command('lose-open'), 'ready');
  const delivery = await submit({ requestId: randomUUID(), text: 'deliver', repositoryId: 'sample', delivery: true });
  assert.equal(await command('lost'), 'confirmed');
  cookie = await login('member-1');
  const interrupted = await until(0, 'blocked', delivery.sessionId);
  assert.ok(interrupted.target.pr.number);
  await control(await control(interrupted, 'stop'), 'resume');
  const observed = await until(0, 'waiting', delivery.sessionId);
  assert.deepEqual(observed.target.pr, interrupted.target.pr);
  await control(observed, 'stop');
  console.log('Lost open response adopted after app/database restart; deliberate Resume retained PR: pass');
  await command('mismatch');
  await submit({ requestId: randomUUID(), text: 'isolate', repositoryId: 'sample', delivery: true });
  assert.equal(await command('suspended'), 'fenced');
  for (const restart of [null, 'restart', 'bad']) {
    if (restart) await command(restart);
    stage = `suspension after ${restart ?? 'mismatch'}`;
    for (const [path, input] of [['/login', { account: 'member-1' }], ['/runs', first]]) {
      assert.equal((await fetch(origin + path, { method: 'POST', headers: { origin, cookie,
        'content-type': 'application/json' }, body: JSON.stringify(input) })).status, 401);
    }
  }
  await command('restored');
  cookie = await login('member-1');
  assert.equal((await submit(first)).sessionId, sessionId);
  console.log('Mismatched push fenced, suspension survived restarts and failed verification, verified recovery: pass');
}

async function proveCopilotTools({ alice, bob, aliceActor, release, reopen }) {
  await release();
  const { sessions, githubProduct } = await import('../src/sessions/index.js');
  const { createWorkspace, readWorkspaceBytes, removeWorkspace, writeWorkspaceFile } = await import('../src/sessions/workspace-file.js');
  const { liveBody } = await import('../src/sessions/workspace-file.js');
  const root = createWorkspace();
  const outside = createWorkspace();
  try {
    symlinkSync(outside, `${root}/link`);
    assert.equal((await writeWorkspaceFile(root, { path: 'link/out.txt', content: 'x\n' }, value => value)).error, 'Invalid');
    assert.equal(await readWorkspaceBytes(outside, 'out.txt'), null);
  } finally {
    removeWorkspace(root);
    removeWorkspace(outside);
  }
  const sends = [];
  const constructed = [];
  function factory(author, options) {
    constructed.push({ author, loggedIn: options.useLoggedInUser, env: options.env });
    assert.equal(options.useLoggedInUser, false);
    assert.equal(options.env, undefined);
    assert.equal(options.gitHubTokenProvider, undefined);
    return {
      async createSession(config) {
        assert.equal(config.gitHubToken, undefined);
        assert.equal(config.gitHubTokenProvider, undefined);
        return {
          sessionId: `sdk-${author}-${randomUUID()}`,
          rpc: { tools: {
            async initializeAndValidate() {},
            async getCurrentMetadata() { return { tools: (config.tools ?? []).map(tool => ({ name: tool.name })) }; }
          } },
          on() {},
          async abort() {},
          async sendAndWait() {
            sends.push(author);
            const tool = config.tools?.[0];
            if (tool) await tool.handler({ path: author === bob.author ? 'c2-v19-tool.txt' : 'note.txt', content: author === bob.author ? 'nope\n' : liveBody });
            return { data: { content: 'done' } };
          }
        };
      },
      async deleteSession() {},
      async stop() { constructed.push({ stopped: author }); }
    };
  }
  const empty = await sessions(githubProduct({ env: process.env, exclusive: true }));
  await assert.rejects(() => empty.proveTool({ author: alice.author, login: 'dunalduck0', prompt: 'write the workspace file' }), /Copilot denied/);
  assert.equal(constructed.length, 0);
  await empty.close();
  const app = await sessions(githubProduct({ env: process.env, factory, exclusive: false }));
  try {
    const submitted = await Promise.all([
      app.submit(alice.author, { requestId: `c2-tool-${randomUUID()}`, text: 'write the workspace file' }),
      app.submit(bob.author, { requestId: `c2-tool-${randomUUID()}`, text: 'write the workspace file' })
    ]);
    for (let i = 0; i < 50 && sends.length < 2; i++) await wait(100);
    assert.deepEqual(sends.slice().sort(), [alice.author, bob.author].sort());
    assert.equal(constructed.filter(item => item.author === alice.author && item.loggedIn === false).length, 1);
    assert.equal(constructed.filter(item => item.author === bob.author && item.loggedIn === false).length, 1);
    for (const row of submitted) {
      let done = false;
      for (let i = 0; i < 50 && !done; i++) {
        const history = await app.history(row.author, row.sessionId);
        done = history.every(item => ['finished', 'failed', 'blocked'].includes(item.status));
        if (!done) await wait(100);
      }
      assert.equal(done, true);
    }
    const before = constructed.length;
    const db = await connect();
    try { await db.query('INSERT INTO members(id) VALUES($1)', ['77']); }
    finally { await db.end(); }
    const missing = await app.submit('77', { requestId: `c2-tool-${randomUUID()}`, text: 'write the workspace file' });
    for (let i = 0; i < 50; i++) {
      const history = await app.history('77', missing.sessionId);
      if (history.every(item => ['failed', 'blocked'].includes(item.status))) break;
      await wait(100);
    }
    assert.equal(constructed.length, before);
    const cleanup = await connect();
    try {
      await cleanup.query(`DELETE FROM sdk_sources WHERE author='77'`);
      await cleanup.query(`DELETE FROM runs WHERE author='77'`);
      await cleanup.query(`DELETE FROM sessions WHERE creator='77'`);
      await cleanup.query(`DELETE FROM members WHERE id='77'`);
    } finally { await cleanup.end(); }
    const stops = constructed.filter(item => item.stopped).length;
    await assert.rejects(() => app.browser.change(aliceActor, { action: 'revoke', id: alice.author }), /Not owner/);
    assert.equal(constructed.filter(item => item.stopped).length, stops);
  } finally { await app.close(); }
  const restarted = [];
  const again = await sessions(githubProduct({
    env: process.env,
    factory: (author, options) => {
      restarted.push(author);
      return factory(author, options);
    },
    exclusive: false
  }));
  try {
    const row = await again.submit(alice.author, { requestId: `c2-tool-${randomUUID()}`, text: 'write the workspace file' });
    for (let i = 0; i < 50 && !restarted.includes(alice.author); i++) await wait(100);
    assert.equal(restarted.includes(bob.author), false);
    assert.equal(restarted.includes(alice.author), true);
    for (let i = 0; i < 50; i++) {
      const history = await again.history(alice.author, row.sessionId);
      if (history.at(-1)?.status === 'finished') break;
      await wait(100);
    }
  } finally { await again.close(); }
  const proofSends = [];
  const proof = await sessions(githubProduct({
    env: process.env,
    exclusive: true,
    factory: (author, options) => ({
      async createSession(config) {
        proofSends.push(author);
        assert.equal(config.gitHubToken, undefined);
        return {
          sessionId: `proof-${author}`,
          rpc: { tools: {
            async initializeAndValidate() {},
            async getCurrentMetadata() { return { tools: [{ name: 'write_workspace_file' }] }; }
          } },
          on() {},
          async abort() {},
          async sendAndWait() {
            await config.tools[0].handler({ path: 'c2-v19-tool.txt', content: liveBody });
            return { data: { content: 'done' } };
          }
        };
      },
      async deleteSession() {},
      async stop() {}
    })
  }));
  try {
    await assert.rejects(() => proof.proveTool({ author: alice.author, login: 'dunalduck2', prompt: 'write the workspace file' }), /Copilot denied/);
    assert.equal(proofSends.length, 0);
    const occupied = await connect();
    try {
      await occupied.query(`INSERT INTO sessions(session_id, creator, holder) VALUES('occupied','5150','5150')`);
      await occupied.query(`INSERT INTO runs(request_id, session_id, text, author, status)
        VALUES('occupied-run','occupied','queued work',$1,'queued')`, [alice.author]);
    } finally { await occupied.end(); }
    await assert.rejects(() => proof.proveTool({ author: alice.author, login: 'dunalduck0', prompt: 'write the workspace file' }), /Copilot denied/);
    assert.equal(proofSends.length, 0);
    const clear = await connect();
    try { await clear.query(`DELETE FROM runs WHERE request_id='occupied-run'`); await clear.query(`DELETE FROM sessions WHERE session_id='occupied'`); }
    finally { await clear.end(); }
    const raced = await Promise.allSettled([
      proof.proveTool({ author: alice.author, login: 'dunalduck0', prompt: 'write the workspace file' }),
      proof.proveTool({ author: alice.author, login: 'dunalduck0', prompt: 'write the workspace file' })
    ]);
    assert.equal(raced.filter(item => item.status === 'fulfilled' && item.value.matched === true).length, 1);
    assert.equal(raced.filter(item => item.status === 'rejected').length, 1);
    assert.equal(proofSends.length, 1);
    await assert.rejects(() => proof.proveTool({ author: alice.author, login: 'dunalduck0', prompt: 'write the workspace file' }), /Copilot denied/);
    assert.equal(proofSends.length, 1);
  } finally { await proof.close(); }
  const wrong = await sessions(githubProduct({
    env: process.env,
    exclusive: true,
    factory: () => ({
      async createSession(config) {
        return {
          sessionId: 'wrong',
          rpc: { tools: {
            async initializeAndValidate() {},
            async getCurrentMetadata() { return { tools: [{ name: 'write_workspace_file' }] }; }
          } },
          on() {},
          async abort() {},
          async sendAndWait() {
            await config.tools[0].handler({ path: 'c2-v19-tool.txt', content: 'nope\n' });
            return { data: { content: 'done' } };
          }
        };
      },
      async deleteSession() {},
      async stop() {}
    })
  }));
  try {
    const mismatch = await wrong.proveTool({ author: bob.author, login: 'dunalduck2', prompt: 'write the workspace file' });
    assert.equal(mismatch.matched, false);
    assert.equal(mismatch.reason, 'byte mismatch');
    await assert.rejects(() => wrong.proveTool({ author: bob.author, login: 'dunalduck2', prompt: 'write the workspace file' }), /Copilot denied/);
  } finally { await wrong.close(); }
  const lost = await connect();
  try {
    await lost.query(`INSERT INTO copilot_tool_prompts(author, request_id, state) VALUES('78','lost','unresolved')
      ON CONFLICT DO NOTHING`);
  } finally { await lost.end(); }
  console.error('author-bound tool: pass');
  await reopen();
}

async function proveAuthorCheckout({ phase, alice, bob, users, baseUrl, commitState, doubled, counts, connect, release, reopen }) {
  const { EventEmitter } = await import('node:events');
  const { spawn } = await import('node:child_process');
  const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { sessions, githubProduct } = await import('../src/sessions/index.js');
  const { scratchRepositories } = await import('../src/identity/index.js');
  const aliceRepo = scratchRepositories.dunalduck0;
  const bobRepo = scratchRepositories.dunalduck2;
  const branch = 'release/2026';
  const sha = 'd'.repeat(40);
  const digest = value => createHash('sha256').update(String(value)).digest('hex');
  function stageDir() {
    const root = mkdtempSync(join(tmpdir(), 'c2-stage-'));
    const destination = join(root, `c2-v110-${randomUUID()}`);
    mkdirSync(destination);
    return { root, destination };
  }
  function child(code, stdout = '') {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.kill = () => {};
    queueMicrotask(() => {
      if (stdout) proc.stdout.emit('data', Buffer.from(stdout));
      proc.emit('exit', code, null);
    });
    return proc;
  }
  function ask(env, prompt) {
    return new Promise((resolve, reject) => {
      const proc = spawn(process.execPath, [env.C2_ASKPASS_SCRIPT, prompt], { env });
      let stdout = '';
      proc.stdout.on('data', chunk => { stdout += chunk; });
      proc.on('error', reject);
      proc.on('exit', status => resolve({ status, stdout }));
    });
  }
  function spawnGit(state) {
    return (command, args, options) => {
      state.git += 1;
      state.args.push(args);
      if (options?.env?.C2_ASKPASS_DIR) state.dirs.add(options.env.C2_ASKPASS_DIR);
      if (!args.includes('clone')) {
        if (state.meta === 'bad') return child(0, 'HEAD\n');
        if (args.includes('--abbrev-ref')) return child(0, `${state.branch ?? branch}\n`);
        return child(0, `${state.head ?? sha}\n`);
      }
      const proc = new EventEmitter();
      proc.stdout = new EventEmitter();
      proc.stderr = new EventEmitter();
      proc.kill = () => {};
      if (state.mode === 'throw') {
        queueMicrotask(() => proc.emit('error', Error('spawn')));
        return proc;
      }
      if (state.mode === 'anon') {
        queueMicrotask(() => proc.emit('exit', 0, null));
        return proc;
      }
      ask(options.env, "Password for 'https://x-access-token@github.com':").then(async password => {
        state.password = digest(password.stdout.trim());
        state.helper = readFileSync(options.env.C2_ASKPASS_SCRIPT, 'utf8');
        state.env = options.env;
        proc.emit('exit', state.mode === 'fail' ? 1 : 0, null);
      }).catch(() => proc.emit('exit', 1, null));
      return proc;
    };
  }
  function quiet() {
    return { git: 0, args: [], dirs: new Set() };
  }
  let app;
  const extras = [];
  let step = 'release';
  await release();
  commitState.enabled = phase !== 'revoked';
  commitState.branch = branch;
  commitState.sha = sha;
  const beforeRepairs = phase === 'bind' ? (await counts('SELECT count(*)::int AS n FROM github_repairs'))[0].n : 0;
  const constructed = [];
  app = await sessions(githubProduct({
    env: process.env,
    exclusive: true,
    factory: phase === 'bind' ? () => { constructed.push('sdk'); throw Error('sdk'); } : undefined
  }));
  try {
    step = 'revoked';
    if (phase === 'revoked') {
      const calls = doubled.requests.length;
      const state = quiet();
      const denied = await app.checkout(bob.author, {
        login: 'dunalduck2', repository: bobRepo, destination: stageDir().destination, api: baseUrl, spawn: spawnGit(state)
      });
      assert.equal(denied.denial, 'Repository denied');
      assert.equal(denied.git, 0);
      assert.equal(state.git, 0);
      assert.equal(doubled.requests.length, calls);
      assert.equal((await app.browser.access(alice.sessionToken)).author, alice.author);
      await assert.rejects(() => app.browser.access(bob.sessionToken), /Unauthorized/);
      return;
    }
    step = 'restart';
    if (phase === 'restart') {
      const rows = await counts(`SELECT author, attempt, state FROM checkout_attempts WHERE author = ANY($1::text[]) ORDER BY author, attempt`, [[alice.author, bob.author, '9']]);
      assert.deepEqual(rows, [
        { author: bob.author, attempt: 'revised', state: 'accepted' },
        { author: alice.author, attempt: 'bare', state: 'stopped' },
        { author: alice.author, attempt: 'revised', state: 'stopped' },
        { author: '9', attempt: 'revised', state: 'unresolved' }
      ]);
      const state = quiet();
      const again = await app.checkout(alice.author, {
        login: 'dunalduck0', repository: aliceRepo, destination: stageDir().destination, api: baseUrl, spawn: spawnGit(state)
      });
      assert.equal(again.ok, true);
      assert.equal(again.askpass, true);
      assert.equal(again.branch, branch);
      assert.equal(again.sha, sha);
      assert.equal(state.password, digest(users[3].token));
      assert.equal(JSON.stringify(again).includes(users[3].token), false);
      const bobState = quiet();
      const denied = await app.checkout(bob.author, {
        login: 'dunalduck2', repository: bobRepo, destination: stageDir().destination, api: baseUrl, spawn: spawnGit(bobState)
      });
      assert.equal(denied.denial, 'Repository denied');
      assert.equal(bobState.git, 0);
      await assert.rejects(() => app.proveCheckout({ author: alice.author, login: 'dunalduck0', repository: aliceRepo, destination: stageDir().destination, api: baseUrl, spawn: spawnGit(quiet()) }), /Repository denied/);
      await assert.rejects(() => app.proveCheckout({ author: '9', login: 'mallory', repository: aliceRepo, destination: stageDir().destination, api: baseUrl, spawn: spawnGit(quiet()) }), /Repository denied/);
      return;
    }
    step = 'alice-success';
    const watched = stageDir();
    const watchedState = quiet();
    const first = await app.checkout(alice.author, {
      login: 'dunalduck0', repository: aliceRepo, destination: watched.destination, api: baseUrl, spawn: spawnGit(watchedState)
    });
    assert.equal(first.ok, true);
    assert.equal(first.branch, branch);
    assert.equal(first.sha, sha);
    assert.equal(first.askpass, true);
    assert.equal(first.signIn, false);
    assert.equal(constructed.length, 0);
    assert.equal(watchedState.username, undefined);
    assert.equal(watchedState.password, digest(users[0].token));
    assert.equal(watchedState.helper.includes(users[0].token), false);
    assert.equal(watchedState.args[0].includes('--branch'), false);
    assert.equal(watchedState.args[0][3], `core.askPass=${watchedState.env.GIT_ASKPASS}`);
    assert.equal(watchedState.args[0][7], `https://x-access-token@github.com/${aliceRepo}.git`);
    assert.equal(watchedState.args.flat().some(arg => String(arg).includes(users[0].token) || String(arg).includes('x-access-token:')), false);
    assert.equal(commitState.calls.at(-1).path, `/repos/${aliceRepo}/commits/${encodeURIComponent(branch)}`);
    assert.equal(digest(commitState.calls.at(-1).authorization), digest(`Bearer ${users[0].token}`));
    assert.equal(JSON.stringify(first).includes(users[0].token), false);
    assert.equal([...watchedState.dirs].every(dir => existsSync(dir) === false), true);
    rmSync(watched.root, { recursive: true, force: true });
    const bobPlace = stageDir();
    const bobState = quiet();
    const bobCheckout = await app.checkout(bob.author, {
      login: 'dunalduck2', repository: bobRepo, destination: bobPlace.destination, api: baseUrl, spawn: spawnGit(bobState)
    });
    assert.equal(bobCheckout.ok, true);
    assert.equal(bobState.password, digest(users[1].token));
    assert.equal(digest(commitState.calls.at(-1).authorization), digest(`Bearer ${users[1].token}`));
    rmSync(bobPlace.root, { recursive: true, force: true });
    step = 'denials';
    const quietCalls = doubled.requests.length;
    let spawned = 0;
    const boom = () => { spawned += 1; throw Error('must not spawn'); };
    for (const input of [
      [alice.author, { login: 'dunalduck0', repository: bobRepo }],
      [alice.author, { login: 'dunalduck2', repository: aliceRepo }],
      ['404404', { login: 'dunalduck0', repository: aliceRepo }],
      [bob.author, { login: 'dunalduck0', repository: bobRepo }]
    ]) {
      const denied = await app.checkout(input[0], { ...input[1], destination: stageDir().destination, api: baseUrl, spawn: boom });
      assert.equal(denied.denial, 'Repository denied');
      assert.equal(denied.git, 0);
      assert.equal(denied.calls, 0);
    }
    assert.equal(spawned, 0);
    const account = await connect();
    try { await account.query('DELETE FROM github_accounts WHERE id=$1', [bob.author]); }
    finally { await account.end(); }
    const unbound = await app.checkout(bob.author, {
      login: 'dunalduck2', repository: bobRepo, destination: stageDir().destination, api: baseUrl, spawn: boom
    });
    assert.equal(unbound.denial, 'Repository denied');
    assert.equal(unbound.git, 0);
    const restore = await connect();
    try { await restore.query('INSERT INTO github_accounts(login, id) VALUES($1,$2)', ['dunalduck2', bob.author]); }
    finally { await restore.end(); }
    const denial = await connect();
    try { await denial.query('INSERT INTO github_denials(id) VALUES($1)', [bob.author]); }
    finally { await denial.end(); }
    const rejected = await app.checkout(bob.author, {
      login: 'dunalduck2', repository: bobRepo, destination: stageDir().destination, api: baseUrl, spawn: boom
    });
    assert.equal(rejected.denial, 'Repository denied');
    assert.equal(rejected.git, 0);
    const clearDenial = await connect();
    try { await clearDenial.query('DELETE FROM github_denials WHERE id=$1', [bob.author]); }
    finally { await clearDenial.end(); }
    assert.equal(spawned, 0);
    assert.equal(doubled.requests.length, quietCalls);
    step = 'http';
    for (const status of [401, 403, 404]) {
      commitState.status = status;
      const before = doubled.requests.length;
      const state = quiet();
      const stopped = await app.checkout(alice.author, {
        login: 'dunalduck0', repository: aliceRepo, destination: stageDir().destination, api: baseUrl, spawn: spawnGit(state)
      });
      assert.equal(stopped.stopped, 'http');
      assert.equal(stopped.status, status);
      assert.equal(stopped.signIn, status === 401);
      assert.equal(stopped.calls, 1);
      assert.equal(stopped.ok, false);
      assert.equal(doubled.requests.length, before + 1);
      assert.equal(JSON.stringify(stopped).includes(users[0].token), false);
    }
    assert.equal((await app.browser.access(alice.sessionToken)).author, alice.author);
    assert.equal((await app.browser.access(bob.sessionToken)).author, bob.author);
    commitState.status = 302;
    commitState.headers = { Location: 'https://example.invalid/next' };
    const redirected = await app.checkout(alice.author, {
      login: 'dunalduck0', repository: aliceRepo, destination: stageDir().destination, api: baseUrl, spawn: spawnGit(quiet())
    });
    assert.equal(redirected.stopped, 'redirect');
    assert.equal(redirected.signIn, false);
    assert.equal(redirected.calls, 1);
    commitState.drop = true;
    const lost = await app.checkout(alice.author, {
      login: 'dunalduck0', repository: aliceRepo, destination: stageDir().destination, api: baseUrl, spawn: spawnGit(quiet())
    });
    assert.equal(lost.stopped, 'response-lost');
    assert.equal(lost.signIn, false);
    assert.equal(lost.calls, 1);
    commitState.sha = 'e'.repeat(40);
    const mismatch = await app.checkout(alice.author, {
      login: 'dunalduck0', repository: aliceRepo, destination: stageDir().destination, api: baseUrl, spawn: spawnGit(quiet())
    });
    assert.equal(mismatch.stopped, 'mismatch');
    assert.equal(mismatch.calls, 1);
    commitState.sha = sha;
    const anon = await app.checkout(alice.author, {
      login: 'dunalduck0', repository: aliceRepo, destination: stageDir().destination, api: baseUrl, spawn: spawnGit({ ...quiet(), mode: 'anon' })
    });
    assert.equal(anon.stopped, 'askpass');
    assert.equal(anon.calls, 0);
    const failed = quiet();
    failed.mode = 'fail';
    const auth = await app.checkout(alice.author, {
      login: 'dunalduck0', repository: aliceRepo, destination: stageDir().destination, api: baseUrl, spawn: spawnGit(failed)
    });
    assert.equal(auth.stopped, 'auth');
    assert.equal(auth.calls, 0);
    assert.equal([...failed.dirs].every(dir => existsSync(dir) === false), true);
    const unread = await app.checkout(alice.author, {
      login: 'dunalduck0', repository: aliceRepo, destination: stageDir().destination, api: baseUrl, spawn: spawnGit({ ...quiet(), meta: 'bad' })
    });
    assert.equal(unread.stopped, 'metadata');
    assert.equal(unread.calls, 0);
    const thrown = await app.checkout(alice.author, {
      login: 'dunalduck0', repository: aliceRepo, destination: stageDir().destination, api: baseUrl, spawn: spawnGit({ ...quiet(), mode: 'throw' })
    });
    assert.equal(thrown.stopped, 'spawn');
    assert.equal(thrown.calls, 0);
    const left = stageDir();
    const right = stageDir();
    const leftState = quiet();
    const rightState = quiet();
    const [aliceOverlap, bobOverlap] = await Promise.all([
      app.checkout(alice.author, { login: 'dunalduck0', repository: aliceRepo, destination: left.destination, api: baseUrl, spawn: spawnGit(leftState) }),
      app.checkout(bob.author, { login: 'dunalduck2', repository: bobRepo, destination: right.destination, api: baseUrl, spawn: spawnGit(rightState) })
    ]);
    assert.equal(aliceOverlap.ok, true);
    assert.equal(bobOverlap.ok, true);
    assert.equal(leftState.password, digest(users[0].token));
    assert.equal(rightState.password, digest(users[1].token));
    assert.notEqual([...leftState.dirs][0], [...rightState.dirs][0]);
    assert.equal([...leftState.dirs, ...rightState.dirs].every(dir => existsSync(dir) === false), true);
    rmSync(left.root, { recursive: true, force: true });
    rmSync(right.root, { recursive: true, force: true });
    assert.equal((await counts('SELECT count(*)::int AS n FROM github_repairs'))[0].n, beforeRepairs);
    assert.equal(constructed.length, 0);
    step = 'rehearsal';
    const seeded = await connect();
    try {
      await seeded.query(`INSERT INTO checkout_attempts(author, attempt, state) VALUES($1,'bare','stopped') ON CONFLICT DO NOTHING`, [alice.author]);
    } finally { await seeded.end(); }
    await app.close();
    const caller = await sessions(githubProduct({ env: process.env, exclusive: true }));
    extras.push(caller);
    try {
      const occupied = await connect();
      try {
        await occupied.query(`INSERT INTO sessions(session_id, creator, holder) VALUES('occupied-checkout','5150','5150')`);
        await occupied.query(`INSERT INTO runs(request_id, session_id, text, author, status) VALUES('occupied-checkout','occupied-checkout','queued work',$1,'queued')`, [alice.author]);
      } finally { await occupied.end(); }
      const beforeOccupied = doubled.requests.length;
      await assert.rejects(() => caller.proveCheckout({
        author: alice.author, login: 'dunalduck0', repository: aliceRepo, destination: stageDir().destination, api: baseUrl, spawn: boom
      }), /Repository denied/);
      assert.equal(doubled.requests.length, beforeOccupied);
      assert.equal((await counts(`SELECT count(*)::int AS n FROM checkout_attempts WHERE author=$1 AND attempt='revised'`, [alice.author]))[0].n, 0);
      assert.equal((await counts(`SELECT state FROM checkout_attempts WHERE author=$1 AND attempt='bare'`, [alice.author]))[0].state, 'stopped');
      const clear = await connect();
      try {
        await clear.query(`DELETE FROM runs WHERE request_id='occupied-checkout'`);
        await clear.query(`DELETE FROM sessions WHERE session_id='occupied-checkout'`);
        await clear.query(`UPDATE runs SET status='stopped', detached=true
          WHERE NOT detached AND status IN ('queued','running','waiting','blocked')`);
      } finally { await clear.end(); }
      assert.equal((await counts(`SELECT count(*)::int AS n FROM runs WHERE NOT detached AND status IN ('queued','running','waiting','blocked')`))[0].n, 0);
      const lostAuthor = await connect();
      try {
        await lostAuthor.query(`INSERT INTO checkout_attempts(author, attempt, state) VALUES('9','revised','unresolved')`);
      } finally { await lostAuthor.end(); }
      await assert.rejects(() => caller.proveCheckout({
        author: '9', login: 'mallory', repository: aliceRepo, destination: stageDir().destination, api: baseUrl, spawn: boom
      }), /Repository denied/);
      await caller.close();
      const restarted = await sessions(githubProduct({ env: process.env, exclusive: true }));
      extras.push(restarted);
      try {
        await assert.rejects(() => restarted.proveCheckout({
          author: '9', login: 'mallory', repository: aliceRepo, destination: stageDir().destination, api: baseUrl, spawn: boom
        }), /Repository denied/);
        const uncertain = stageDir();
        const failedSpawn = { ...quiet(), mode: 'throw' };
        const stopped = await restarted.proveCheckout({
          author: alice.author, login: 'dunalduck0', repository: aliceRepo, destination: uncertain.destination, api: baseUrl, spawn: spawnGit(failedSpawn)
        });
        assert.equal(stopped.stopped, 'spawn');
        assert.equal(stopped.calls, 0);
        assert.equal(stopped.askpass, false);
        assert.equal(JSON.stringify(stopped).includes(users[0].token), false);
        assert.deepEqual(await counts(`SELECT attempt, state FROM checkout_attempts WHERE author=$1 ORDER BY attempt`, [alice.author]), [
          { attempt: 'bare', state: 'stopped' },
          { attempt: 'revised', state: 'stopped' }
        ]);
        rmSync(uncertain.root, { recursive: true, force: true });
        await assert.rejects(() => restarted.proveCheckout({
          author: alice.author, login: 'dunalduck0', repository: aliceRepo, destination: stageDir().destination, api: baseUrl, spawn: boom
        }), /Repository denied/);
        const evidenceDir = stageDir();
        const raced = await Promise.allSettled([
          restarted.proveCheckout({ author: bob.author, login: 'dunalduck2', repository: bobRepo, destination: evidenceDir.destination, api: baseUrl, spawn: spawnGit(quiet()) }),
          restarted.proveCheckout({ author: bob.author, login: 'dunalduck2', repository: bobRepo, destination: stageDir().destination, api: baseUrl, spawn: spawnGit(quiet()) })
        ]);
        const accepted = raced.filter(item => item.status === 'fulfilled' && item.value.ok === true && item.value.askpass === true);
        assert.equal(accepted.length, 1);
        assert.equal(accepted[0].value.branch, branch);
        assert.equal(accepted[0].value.sha, sha);
        assert.equal(JSON.stringify(accepted[0].value).includes(users[1].token), false);
        assert.equal(raced.filter(item => item.status === 'rejected').length, 1);
        rmSync(evidenceDir.root, { recursive: true, force: true });
        await assert.rejects(() => restarted.proveCheckout({
          author: bob.author, login: 'dunalduck2', repository: bobRepo, destination: stageDir().destination, api: baseUrl, spawn: boom
        }), /Repository denied/);
        assert.equal(spawned, 0);
      } finally { await restarted.close(); }
    } finally { /* caller closed before restart */ }
    console.error('author checkout: pass');
  } catch (error) {
    console.error(`checkout-step ${phase} ${step} ${error.name}`);
    throw error;
  } finally {
    commitState.enabled = false;
    for (const extra of extras) await extra.close().catch(() => {});
    if (app) await app.close().catch(() => {});
    await reopen();
  }
}

async function proveRepositoryRead() {
  const { createServer } = await import('node:http');
  const { existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { sessions, githubProduct } = await import('../src/sessions/index.js');
  const { githubPolicy, scratchRepositories } = await import('../src/identity/index.js');
  const { openStore } = await import('../src/store/index.js');
  const { deviceDouble, readProtocol, storedZip } = await import('./device.js');
  const { publicLine, runAliceRead } = await import('./probe-read.js');
  const alice = '51274745';
  const bob = '371530974';
  const aliceRepo = scratchRepositories.dunalduck0;
  const bobRepo = scratchRepositories.dunalduck2;
  const branch = 'release/2026';
  const sha = 'c'.repeat(40);
  const aliceToken = `gho_${randomUUID()}`;
  const bobToken = `gho_${randomUUID()}`;
  const digest = value => createHash('sha256').update(String(value)).digest('hex');
  assert.equal(docker('exec', id, 'cat', '/sys/fs/cgroup/memory.max'), '536870912');
  assert.notEqual(dbPort, '4202');
  const held = { zip: storedZip(['short/README.md']) };
  const downloads = [];
  const download = createServer((req, res) => {
    downloads.push({ authorization: req.headers.authorization ?? '', cookie: req.headers.cookie ?? '' });
    res.writeHead(200, { 'Content-Type': 'application/zip' });
    res.end(held.zip);
  });
  const downloadUrl = await new Promise((resolve, reject) => {
    download.once('error', reject);
    download.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${download.address().port}/archive`));
  });
  const state = { branch, sha, calls: [], zipLocation: downloadUrl };
  const doubled = deviceDouble(readProtocol(state));
  const baseUrl = await doubled.listen();
  let app;
  try {
    stage = 'repository read';
    await (await connect()).end();
    const policy = githubPolicy();
    const seeded = await openStore(() => {}, policy);
    await seeded.close();
    const db = await connect();
    try {
      await db.query(`INSERT INTO members(id) VALUES($1),($2)`, [alice, bob]);
      await db.query(`INSERT INTO github_accounts(login, id) VALUES('dunalduck0',$1),('dunalduck2',$2)`, [alice, bob]);
      await db.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours'),
              ($4,'dunalduck2',$5,$6, clock_timestamp() + interval '8 hours')`,
      [alice, aliceToken, randomUUID(), bob, bobToken, randomUUID()]);
      await db.query(`INSERT INTO checkout_attempts(author, attempt, state) VALUES($1,'bare','stopped'),($1,'revised','stopped')`, [alice]);
    } finally { await db.end(); }
    async function counts(sql, args = []) {
      const client = await connect();
      try { return (await client.query(sql, args)).rows; }
      finally { await client.end(); }
    }
    async function stops() {
      return counts(`SELECT attempt, state FROM checkout_attempts WHERE author=$1 ORDER BY attempt`, [alice]);
    }
    const preserved = [
      { attempt: 'bare', state: 'stopped' },
      { attempt: 'revised', state: 'stopped' }
    ];
    assert.equal((await counts('SELECT count(*)::int AS n FROM browsers'))[0].n, 0);
    assert.deepEqual(await stops(), preserved);
    app = await sessions(githubProduct({ env: process.env, exclusive: true }));
    const before = () => doubled.requests.length;
    async function denied(input) {
      const mark = before();
      const result = await app.proveRead({ ...input, api: baseUrl });
      assert.equal(result.denial, 'Repository denied');
      assert.equal(result.calls, 0);
      assert.equal(JSON.stringify(result).includes(aliceToken), false);
      assert.equal(JSON.stringify(result).includes(bobToken), false);
      assert.equal(doubled.requests.length, mark);
      assert.equal((await counts('SELECT count(*)::int AS n FROM read_attempts'))[0].n, 0);
    }
    await denied({ author: alice, login: 'dunalduck0', repository: bobRepo });
    await denied({ author: alice, login: 'dunalduck2', repository: aliceRepo });
    await denied({ author: bob, login: 'dunalduck2', repository: bobRepo });
    await denied({ author: '404404', login: 'dunalduck0', repository: aliceRepo });
    await denied({ author: '9', login: 'mallory', repository: aliceRepo });
    const account = await connect();
    try { await account.query('DELETE FROM github_accounts WHERE id=$1', [alice]); }
    finally { await account.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const restoreAccount = await connect();
    try { await restoreAccount.query(`INSERT INTO github_accounts(login, id) VALUES('dunalduck0',$1)`, [alice]); }
    finally { await restoreAccount.end(); }
    const missing = await connect();
    try { await missing.query('DELETE FROM github_grants WHERE author=$1', [alice]); }
    finally { await missing.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const restoreGrant = await connect();
    try {
      await restoreGrant.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours')`, [alice, aliceToken, randomUUID()]);
    } finally { await restoreGrant.end(); }
    const denial = await connect();
    try { await denial.query(`INSERT INTO github_denials(id) VALUES($1)`, [alice]); }
    finally { await denial.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const clearDenial = await connect();
    try { await clearDenial.query('DELETE FROM github_denials WHERE id=$1', [alice]); }
    finally { await clearDenial.end(); }
    const revoked = await connect();
    try { await revoked.query('UPDATE github_grants SET revoked=true WHERE author=$1', [alice]); }
    finally { await revoked.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const restoreRevoke = await connect();
    try { await restoreRevoke.query('UPDATE github_grants SET revoked=false WHERE author=$1', [alice]); }
    finally { await restoreRevoke.end(); }
    const busy = await connect();
    try {
      await busy.query(`INSERT INTO sessions(session_id, creator, holder) VALUES('occupied-read','5150','5150')`);
      await busy.query(`INSERT INTO runs(request_id, session_id, text, author, status) VALUES('occupied-read','occupied-read','queued work',$1,'queued')`, [alice]);
    } finally { await busy.end(); }
    const busyMark = before();
    await assert.rejects(() => app.proveRead({ author: alice, login: 'dunalduck0', repository: aliceRepo, api: baseUrl }), /Repository denied/);
    assert.equal(doubled.requests.length, busyMark);
    assert.equal((await counts('SELECT count(*)::int AS n FROM read_attempts'))[0].n, 0);
    const clearBusy = await connect();
    try {
      await clearBusy.query(`DELETE FROM runs WHERE request_id='occupied-read'`);
      await clearBusy.query(`DELETE FROM sessions WHERE session_id='occupied-read'`);
    } finally { await clearBusy.end(); }
    await app.close();
    app = null;
    const constructed = [];
    const factory = await sessions(githubProduct({
      env: process.env, exclusive: true, factory: () => { constructed.push('sdk'); throw Error('sdk'); }
    }));
    try {
      const mark = before();
      await assert.rejects(() => factory.proveRead({ author: alice, login: 'dunalduck0', repository: aliceRepo, api: baseUrl }), /Repository denied/);
      assert.equal(constructed.length, 0);
      assert.equal(doubled.requests.length, mark);
    } finally { await factory.close(); }
    assert.equal((await counts('SELECT count(*)::int AS n FROM github_repairs'))[0].n, 0);
    assert.deepEqual(await stops(), preserved);
    const lostStore = await sessions(githubProduct({ env: process.env, exclusive: true }));
    await lostStore.close();
    await assert.rejects(() => lostStore.proveRead({ author: alice, login: 'dunalduck0', repository: aliceRepo, api: baseUrl }), /Unavailable|Repository denied/);
    assert.equal(doubled.requests.some(request => String(request.url).includes('/login/')), false);
    const unresolved = await connect();
    try { await unresolved.query(`INSERT INTO read_attempts(author, state) VALUES($1,'unresolved')`, [alice]); }
    finally { await unresolved.end(); }
    app = await sessions(githubProduct({ env: process.env, exclusive: true }));
    await assert.rejects(() => app.proveRead({ author: alice, login: 'dunalduck0', repository: aliceRepo, api: baseUrl }), /Repository denied/);
    assert.equal((await counts(`SELECT state FROM read_attempts WHERE author=$1`, [alice]))[0].state, 'unresolved');
    assert.deepEqual(await stops(), preserved);
    const clearUnresolved = await connect();
    try { await clearUnresolved.query('DELETE FROM read_attempts WHERE author=$1', [alice]); }
    finally { await clearUnresolved.end(); }
    await app.close();
    app = null;
    const archive = join(process.cwd(), 'c2-read.zip');
    writeFileSync(archive, 'forced-failure');
    state.dropStage = 'zip';
    const lost = await runAliceRead({ rehearse: true, api: baseUrl });
    assert.equal(lost.exitCode, 1);
    assert.equal(lost.result?.stopped, 'response-lost');
    assert.equal(lost.result?.signIn, false);
    assert.equal(lost.line, null);
    assert.equal(existsSync(archive), false);
    assert.equal(JSON.stringify(lost.result).includes(aliceToken), false);
    const againLost = await runAliceRead({ rehearse: true, api: baseUrl });
    assert.equal(againLost.exitCode, 1);
    assert.equal(againLost.stop, 'stopped');
    const clearLost = await connect();
    try { await clearLost.query('DELETE FROM read_attempts WHERE author=$1', [alice]); }
    finally { await clearLost.end(); }
    held.zip = storedZip(['README.md.bak', 'readme.md']);
    state.dropStage = null;
    const missingName = await runAliceRead({ rehearse: true, api: baseUrl });
    assert.equal(missingName.result?.stopped, 'readme');
    assert.equal(missingName.result?.readme, false);
    assert.equal(publicLine(missingName.result), null);
    assert.equal(existsSync(archive), false);
    const againName = await runAliceRead({ rehearse: true, api: baseUrl });
    assert.equal(againName.exitCode, 1);
    const clearName = await connect();
    try { await clearName.query('DELETE FROM read_attempts WHERE author=$1', [alice]); }
    finally { await clearName.end(); }
    state.failStatus = 401;
    state.statusStage = 'repo';
    const rejected = await runAliceRead({ rehearse: true, api: baseUrl });
    assert.equal(rejected.result?.signIn, true);
    assert.equal(rejected.result?.status, 401);
    assert.equal(rejected.stop, 'sign-in 401');
    assert.equal(doubled.requests.some(request => String(request.url).includes('/login/')), false);
    assert.equal(JSON.stringify(rejected).includes(aliceToken), false);
    const againRejected = await runAliceRead({ rehearse: true, api: baseUrl });
    assert.equal(againRejected.exitCode, 1);
    const clearRejected = await connect();
    try { await clearRejected.query('DELETE FROM read_attempts WHERE author=$1', [alice]); }
    finally { await clearRejected.end(); }
    state.failStatus = null;
    state.statusStage = null;
    held.zip = storedZip(['short/README.md']);
    assert.equal(publicLine({ ok: true, readme: true, branch, sha: aliceToken }), null);
    assert.equal(publicLine({ ok: true, readme: true, branch: 'http://evil', sha }), null);
    assert.equal(publicLine({ ok: true, readme: true, branch, sha }), `read ${branch} ${sha} README.md`);
    app = await sessions(githubProduct({ env: process.env, exclusive: true }));
    const mark = before();
    const callsBefore = state.calls.length;
    const downloadsBefore = downloads.length;
    const raced = await Promise.allSettled([
      app.proveRead({ author: alice, login: 'dunalduck0', repository: aliceRepo, api: baseUrl }),
      app.proveRead({ author: alice, login: 'dunalduck0', repository: aliceRepo, api: baseUrl })
    ]);
    const accepted = raced.filter(item => item.status === 'fulfilled' && item.value.ok === true);
    assert.equal(accepted.length, 1);
    assert.equal(accepted[0].value.branch, branch);
    assert.equal(accepted[0].value.sha, sha);
    assert.equal(accepted[0].value.readme, true);
    assert.equal(accepted[0].value.calls, 3);
    assert.equal(JSON.stringify(accepted[0].value).includes(aliceToken), false);
    assert.equal(raced.filter(item => item.status === 'rejected').length, 1);
    const freshCalls = state.calls.slice(callsBefore);
    assert.equal(freshCalls.length, 3);
    assert.equal(freshCalls.every(call => digest(call.authorization) === digest(`Bearer ${aliceToken}`)), true);
    assert.equal(downloads.length, downloadsBefore + 1);
    assert.equal(downloads.at(-1).authorization, '');
    assert.equal(downloads.at(-1).cookie, '');
    assert.equal(doubled.requests.length, mark + 3);
    assert.equal((await counts(`SELECT state FROM read_attempts WHERE author=$1`, [alice]))[0].state, 'accepted');
    assert.deepEqual(await stops(), preserved);
    assert.equal((await counts('SELECT count(*)::int AS n FROM github_repairs'))[0].n, 0);
    await app.close();
    app = null;
    const restarted = await runAliceRead({ rehearse: true, api: baseUrl });
    assert.equal(restarted.exitCode, 1);
    assert.equal(restarted.stop, 'stopped');
    assert.equal((await counts(`SELECT state FROM read_attempts WHERE author=$1`, [alice]))[0].state, 'accepted');
    assert.deepEqual(await stops(), preserved);
    assert.equal(doubled.requests.some(request => String(request.url).includes('/login/')), false);
    console.error('repository read: pass');
  } finally {
    if (app) await app.close().catch(() => {});
    await doubled.close();
    await new Promise(resolve => download.close(resolve));
    rmSync(join(process.cwd(), 'c2-read.zip'), { force: true });
  }
}

async function correlateDevice() {
  const { openStore } = await import('../src/store/index.js');
  const { githubPolicy, githubSignIn, grantFailure, mergeVerifiedAuthor, probeVerifiedAuthor, pullVerifiedAuthor, repairFailing, repairPassing, repairVerifiedAuthor, scratchRepositories } = await import('../src/identity/index.js');
  const { runCheck } = await import('../src/sessions/container.js');
  const { runRepair } = await import('../src/sessions/delivery.js');
  const { commitsProtocol, deviceDouble, mergeProtocol, pullProtocol, repairProtocol } = await import('./device.js');
  const { runProbePull } = await import('./probe-pr.js');
  const { runProbeMerge } = await import('./probe-merge.js');
  const probeState = { tip: 'tip', sha: 'probe-sha' };
  const pullState = {
    posts: [], pulls: new Map(), force: null,
    sha: {
      'dunalduck0/archon-lite-arena': 'fd15aeb796cd86d3d15f318c400e66f5e8c3f569',
      'dunalduck2/archon-lite-arena-bob': '18e519341cb1112a6d04952fffea2eff8637cf3d'
    }
  };
  const digest = value => createHash('sha256').update(value).digest('hex');
  const users = [
    { login: 'dunalduck0', id: '51274745', code: 'dc-alice', userCode: 'ALIC-0001', token: `gho_${randomUUID()}` },
    { login: 'dunalduck2', id: '371530974', code: 'dc-bob', userCode: 'BOB0-0002', token: `gho_${randomUUID()}` },
    { login: 'mallory', id: '9', code: 'dc-out', userCode: 'MALL-0009', token: `gho_${randomUUID()}` },
    { login: 'dunalduck0', id: '51274745', code: 'dc-alice-2', userCode: 'ALIC-0003', token: `gho_${randomUUID()}` }
  ];
  let issued = 0;
  const protocol = probeProtocol(probeState);
  const pulls = pullProtocol(pullState);
  const mergeState = { enabled: false };
  const merges = mergeProtocol(mergeState);
  const repairState = { enabled: false, exclusive: false, repository: scratchRepositories.dunalduck0 };
  const repairs = repairProtocol(repairState);
  const commitState = { enabled: false, branch: 'release/2026', sha: 'd'.repeat(40), calls: [] };
  const commits = commitsProtocol(commitState);
  const doubled = deviceDouble(request => {
    if (commitState.enabled) {
      const step = commits(request);
      if (step) return step;
    }
    if (pullState.force) {
      const step = pullState.force;
      pullState.force = null;
      return step;
    }
    return (repairState.enabled ? repairs(request) : null) ?? (mergeState.enabled ? merges(request) : null) ?? pulls(request) ?? protocol(request) ?? (({ method, url, body, headers }) => {
    if (method === 'POST' && url === '/login/device/code') {
      const user = users[issued++];
      return { body: JSON.stringify({ device_code: user.code, user_code: user.userCode, expires_in: 900, interval: 1 }) };
    }
    if (method === 'POST' && url === '/login/oauth/access_token') {
      const user = users.find(item => item.code === new URLSearchParams(body).get('device_code'));
      if (!user?.ready) return { body: JSON.stringify({ error: 'authorization_pending' }) };
      return { body: JSON.stringify({ access_token: user.token, expires_in: 3600 }) };
    }
    if (url === '/user') {
      const token = String(headers.authorization ?? headers.Authorization ?? '').replace(/^Bearer /, '');
      const user = users.find(item => item.token === token);
      if (!user) return { status: 401, body: '{}' };
      return { body: JSON.stringify({ login: user.login, id: Number(user.id) }) };
    }
    return { status: 404, body: '{}' };
  })(request);
  });
  stage = 'correlation store';
  const baseUrl = await doubled.listen();
  let store;
  try {
  let time = Date.parse('2026-01-01T00:00:00Z');
  const policy = githubPolicy({ now: () => time });
  async function ownedStore() {
    for (let attempt = 0; attempt < 20; attempt++) {
      try { return await openStore(() => {}, policy); }
      catch (error) {
        if (attempt === 19 || !/terminated|ECONNREFUSED|timeout|not ready/i.test(error.message)) throw error;
        await wait(250);
      }
    }
  }
  await (await connect()).end();
  store = await ownedStore();
  let flow = githubSignIn(store, { baseUrl, now: () => time });
  async function signIn(index) {
    users[index].ready = false;
    const started = await flow.begin();
    users[index].ready = true;
    time += 1000;
    return flow.poll(started.flowId);
  }
  async function counts(sql, args = []) {
    const db = await connect();
    try { return (await db.query(sql, args)).rows; }
    finally { await db.end(); }
  }
    stage = 'alice grant';
    const alice = await signIn(0);
    assert.equal(alice.status, 'granted');
    const aliceActor = { author: alice.author, digest: digest(alice.sessionToken) };
    stage = 'bob grant';
    const bob = await signIn(1);
    assert.equal(bob.status, 'granted');
    const bobActor = { author: bob.author, digest: digest(bob.sessionToken) };
    stage = 'outsider';
    const outsider = await signIn(2);
    assert.equal(outsider.status, 'denied');
    assert.equal(outsider.sessionToken, undefined);
    assert.equal((await counts('SELECT count(*)::int AS n FROM github_grants WHERE author=$1', ['9']))[0].n, 0);
    assert.equal((await counts('SELECT count(*)::int AS n FROM github_grants'))[0].n, 2);
    stage = 'non-owner';
    await assert.rejects(() => store.membership(bobActor, 'approve', '3000'), /Not owner/);
    stage = 'author repository';
    const aliceGrant = (await counts('SELECT login, revoked, expires_at AS "expiresAt" FROM github_grants WHERE author=$1', [alice.author]))[0];
    assert.equal(grantFailure(aliceGrant, 'repository', scratchRepositories.dunalduck2), 'Repository denied');
    assert.equal(grantFailure(aliceGrant, 'repository', scratchRepositories.dunalduck0), null);
    stage = 'stored probe';
    time += 9 * 60 * 60 * 1000;
    assert.ok(time > Date.parse(aliceGrant.expiresAt));
    function ownCalls(authorToken, repository, count) {
      const calls = probeState.calls.splice(0, count);
      assert.equal(calls.length, count);
      assert.equal(calls.every(call => call.authorization === `Bearer ${authorToken}` && call.path.startsWith(`/repos/${repository}`)), true);
    }
    const aliceWrite = await store.probeAuthor(alice.author, scratchRepositories.dunalduck0, { api: baseUrl }, probeVerifiedAuthor);
    assert.equal(aliceWrite.ok, true);
    assert.equal(aliceWrite.calls, 6);
    assert.equal(aliceWrite.signIn, false);
    ownCalls(users[0].token, scratchRepositories.dunalduck0, 6);
    assert.equal(JSON.stringify(aliceWrite).includes(users[0].token), false);
    const repeat = await store.probeAuthor(alice.author, scratchRepositories.dunalduck0, { api: baseUrl }, probeVerifiedAuthor);
    assert.equal(repeat.stopped, 'branch-exists');
    assert.equal(repeat.calls, 3);
    ownCalls(users[0].token, scratchRepositories.dunalduck0, 3);
    const bobWrite = await store.probeAuthor(bob.author, scratchRepositories.dunalduck2, { api: baseUrl }, probeVerifiedAuthor);
    assert.equal(bobWrite.ok, true);
    assert.equal(bobWrite.calls, 6);
    ownCalls(users[1].token, scratchRepositories.dunalduck2, 6);
    const quiet = doubled.requests.length;
    const cross = await store.probeAuthor(alice.author, scratchRepositories.dunalduck2, { api: baseUrl }, probeVerifiedAuthor);
    assert.equal(cross.denial, 'Repository denied');
    assert.equal(cross.calls, 0);
    const missing = await store.probeAuthor('404404', scratchRepositories.dunalduck0, { api: baseUrl }, probeVerifiedAuthor);
    assert.equal(missing.denial, 'Repository denied');
    assert.equal(missing.calls, 0);
    const stranger = await store.probeAuthor('9', scratchRepositories.dunalduck0, { api: baseUrl }, probeVerifiedAuthor);
    assert.equal(stranger.calls, 0);
    assert.equal(doubled.requests.length, quiet);
    probeState.refs.delete(scratchRepositories.dunalduck0);
    probeState.drop = { method: 'POST', rest: '/git/refs' };
    const dropped = await store.probeAuthor(alice.author, scratchRepositories.dunalduck0, { api: baseUrl }, probeVerifiedAuthor);
    assert.equal(dropped.stopped, 'response-lost');
    assert.equal(dropped.signIn, false);
    assert.equal(dropped.calls, 4);
    assert.equal((await store.access(digest(alice.sessionToken))).author, alice.author);
    stage = 'probe pull';
    probeState.refs.add(scratchRepositories.dunalduck0);
    probeState.refs.add(scratchRepositories.dunalduck2);
    probeState.tips = pullState.sha;
    const quietPull = doubled.requests.length;
    pullState.force = { status: 401, body: '{}' };
    const unauthorized = await store.probePull(alice.author, scratchRepositories.dunalduck0, { api: baseUrl }, pullVerifiedAuthor);
    assert.equal(unauthorized.signIn, true);
    assert.equal(unauthorized.stopped, 'http');
    assert.equal(unauthorized.calls, 1);
    assert.equal((await store.access(digest(alice.sessionToken))).author, alice.author);
    pullState.force = { status: 302, body: '' };
    const redirected = await store.probePull(alice.author, scratchRepositories.dunalduck0, { api: baseUrl }, pullVerifiedAuthor);
    assert.equal(redirected.signIn, false);
    assert.equal(redirected.stopped, 'http');
    const beforeDenial = doubled.requests.length;
    await counts(`INSERT INTO github_denials(id) VALUES($1) ON CONFLICT DO NOTHING`, [alice.author]);
    const absent = await store.probePull(alice.author, scratchRepositories.dunalduck0, { api: baseUrl }, pullVerifiedAuthor);
    assert.equal(absent.denial, 'Repository denied');
    assert.equal(absent.calls, 0);
    await counts('DELETE FROM github_denials WHERE id=$1', [alice.author]);
    await counts(`UPDATE github_accounts SET id='9999' WHERE login='dunalduck0'`, []);
    const unbound = await store.probePull(alice.author, scratchRepositories.dunalduck0, { api: baseUrl }, pullVerifiedAuthor);
    assert.equal(unbound.calls, 0);
    await counts('UPDATE github_accounts SET id=$1 WHERE login=$2', [alice.author, 'dunalduck0']);
    const crossPull = await store.probePull(alice.author, scratchRepositories.dunalduck2, { api: baseUrl }, pullVerifiedAuthor);
    assert.equal(crossPull.denial, 'Repository denied');
    assert.equal(crossPull.calls, 0);
    assert.equal(doubled.requests.length, beforeDenial);
    const preview = await runProbePull(store, { api: baseUrl, listOnly: true, resolve: pullVerifiedAuthor });
    assert.equal(preview.ok, true, preview.reason);
    assert.equal(preview.denialCalls, 0);
    assert.equal(preview.results.every(item => item.observed === 'absent' && item.number === null), true, JSON.stringify(preview.results));
    assert.equal(JSON.stringify(preview).includes(users[0].token), false);
    pullState.delay = true;
    pullState.drop = { method: 'POST' };
    const lostPull = await store.probePull(bob.author, scratchRepositories.dunalduck2, { api: baseUrl }, pullVerifiedAuthor);
    assert.equal(lostPull.stopped, 'response-lost');
    assert.equal(lostPull.signIn, false);
    assert.equal(pullState.posts.length, 1);
    assert.equal(JSON.parse(pullState.posts[0]).title, 'c2 v1.6 probe');
    assert.equal(JSON.parse(pullState.posts[0]).body, 'archon-lite c2 v1.6 probe');
    assert.equal(JSON.parse(pullState.posts[0]).head, 'c2/v15-probe');
    assert.equal(JSON.parse(pullState.posts[0]).base, 'main');
    await store.close();
    store = await ownedStore();
    flow = githubSignIn(store, { baseUrl, now: () => time });
    pullState.pulls = new Map();
    const outstanding = await store.probePull(bob.author, scratchRepositories.dunalduck2, { api: baseUrl }, pullVerifiedAuthor);
    assert.equal(outstanding.stopped, 'outstanding');
    assert.equal(outstanding.observed, 'outstanding');
    assert.equal(pullState.posts.length, 1);
    pullState.pulls.set(scratchRepositories.dunalduck2, [{
      number: 8, state: 'closed', title: 'c2 v1.6 probe', body: 'archon-lite c2 v1.6 probe',
      head: { ref: 'c2/v15-probe', sha: pullState.sha[scratchRepositories.dunalduck2], repo: { full_name: scratchRepositories.dunalduck2 } },
      base: { ref: 'main' }
    }]);
    const recorded = await store.probePull(bob.author, scratchRepositories.dunalduck2, { api: baseUrl }, pullVerifiedAuthor);
    assert.equal(recorded.ok, true);
    assert.equal(recorded.observed, 'reconciled');
    assert.equal(recorded.number, 8);
    assert.equal(pullState.posts.length, 1);
    pullState.delay = false;
    const [first, second] = await Promise.all([
      store.probePull(alice.author, scratchRepositories.dunalduck0, { api: baseUrl }, pullVerifiedAuthor),
      store.probePull(alice.author, scratchRepositories.dunalduck0, { api: baseUrl }, pullVerifiedAuthor)
    ]);
    assert.equal(pullState.posts.length, 2);
    assert.equal([first, second].filter(item => item.observed === 'created').length, 1);
    assert.equal([first, second].every(item => item.number > 0), true);
    const caller = await runProbePull(store, { api: baseUrl, listOnly: false, resolve: pullVerifiedAuthor });
    assert.equal(caller.ok, true);
    assert.equal(caller.denialCalls, 0);
    assert.equal(caller.results.every(item => item.number > 0), true);
    assert.equal(pullState.posts.length, 2);
    assert.equal(JSON.stringify(caller).includes(users[1].token), false);
    assert.equal((await store.access(digest(alice.sessionToken))).author, alice.author);
    assert.ok(doubled.requests.length > quietPull);
    stage = 'probe merge';
    const savedAttempts = await counts('SELECT author, repository, head, state, number FROM github_probe_attempts ORDER BY author, repository');
    const bobSha = pullState.sha[scratchRepositories.dunalduck2];
    const aliceSha = pullState.sha[scratchRepositories.dunalduck0];
    const nextSha = 'd'.repeat(40);
    await counts(`INSERT INTO github_probe_attempts(author, repository, head, state, number)
      VALUES($1,$2,$3,'accepted',2)
      ON CONFLICT (author, repository, head) DO UPDATE SET state='accepted', number=2`,
    [bob.author, scratchRepositories.dunalduck2, bobSha]);
    await counts(`INSERT INTO github_probe_attempts(author, repository, head, state, number)
      VALUES($1,$2,$3,'accepted',8)
      ON CONFLICT (author, repository, head) DO UPDATE SET state='accepted', number=8`,
    [alice.author, scratchRepositories.dunalduck0, aliceSha]);
    Object.assign(mergeState, {
      enabled: true, repository: scratchRepositories.dunalduck2, number: 2, head: bobSha, original: bobSha,
      merged: false, mergeable: true, mergeable_state: 'clean', closed: false, merges: [], updates: []
    });
    const mergeQuiet = doubled.requests.length;
    const crossMerge = await store.probeMerge(alice.author, scratchRepositories.dunalduck2, { api: baseUrl, mode: 'merge' }, mergeVerifiedAuthor);
    assert.equal(crossMerge.denial, 'Repository denied');
    assert.equal(crossMerge.calls, 0);
    assert.equal(doubled.requests.length, mergeQuiet);
    const bobStatus = await runProbeMerge(store, { api: baseUrl, who: 'bob', mode: 'status', resolve: mergeVerifiedAuthor });
    assert.equal(bobStatus.observed, 'eligible');
    assert.equal(bobStatus.sha, bobSha);
    assert.equal(JSON.stringify(bobStatus).includes(users[1].token), false);
    const [firstMerge, secondMerge] = await Promise.all([
      store.probeMerge(bob.author, scratchRepositories.dunalduck2, { api: baseUrl, mode: 'merge' }, mergeVerifiedAuthor),
      store.probeMerge(bob.author, scratchRepositories.dunalduck2, { api: baseUrl, mode: 'merge' }, mergeVerifiedAuthor)
    ]);
    assert.equal(mergeState.merges.length, 1);
    assert.equal(JSON.parse(mergeState.merges[0]).sha, bobSha);
    assert.equal([firstMerge, secondMerge].filter(item => item.observed === 'merged').length, 1);
    assert.equal([firstMerge, secondMerge].some(item => item.observed === 'existing' || item.observed === 'outstanding'), true);
    await counts('DELETE FROM github_probe_merges WHERE repository=$1', [scratchRepositories.dunalduck2]);
    mergeState.merged = false;
    mergeState.merges = [];
    mergeState.drop = { method: 'PUT', rest: '/pulls/2/merge', apply: true };
    const lostMerge = await store.probeMerge(bob.author, scratchRepositories.dunalduck2, { api: baseUrl, mode: 'merge' }, mergeVerifiedAuthor);
    assert.equal(lostMerge.stopped, 'response-lost');
    assert.equal(lostMerge.signIn, false);
    assert.equal(mergeState.merges.length, 1);
    await store.close();
    store = await ownedStore();
    flow = githubSignIn(store, { baseUrl, now: () => time });
    mergeState.drop = null;
    const reconciledMerge = await store.probeMerge(bob.author, scratchRepositories.dunalduck2, { api: baseUrl, mode: 'merge' }, mergeVerifiedAuthor);
    assert.equal(reconciledMerge.observed, 'existing');
    assert.equal(mergeState.merges.length, 1);
    await counts('DELETE FROM github_probe_merges WHERE repository=$1', [scratchRepositories.dunalduck2]);
    mergeState.merged = false;
    mergeState.merges = [];
    mergeState.drop = { method: 'PUT', rest: '/pulls/2/merge', apply: false };
    const earlyMerge = await store.probeMerge(bob.author, scratchRepositories.dunalduck2, { api: baseUrl, mode: 'merge' }, mergeVerifiedAuthor);
    assert.equal(earlyMerge.stopped, 'response-lost');
    assert.equal(mergeState.merged, false);
    await store.close();
    store = await ownedStore();
    flow = githubSignIn(store, { baseUrl, now: () => time });
    mergeState.drop = null;
    const retriedMerge = await store.probeMerge(bob.author, scratchRepositories.dunalduck2, { api: baseUrl, mode: 'merge' }, mergeVerifiedAuthor);
    assert.equal(retriedMerge.observed, 'merged');
    assert.equal(mergeState.merges.length, 1);
    const attemptAfter = await counts('SELECT number, state FROM github_probe_attempts WHERE author=$1 AND repository=$2 AND head=$3',
      [bob.author, scratchRepositories.dunalduck2, bobSha]);
    assert.equal(attemptAfter[0].number, 2);
    assert.equal(attemptAfter[0].state, 'accepted');
    Object.assign(mergeState, {
      repository: scratchRepositories.dunalduck0, number: 8, head: aliceSha, original: aliceSha, nextHead: nextSha,
      merged: false, mergeable: true, mergeable_state: 'behind', closed: false, merges: [], updates: [], drop: null,
      commits: [{ author: { login: 'dunalduck0' }, committer: { login: 'dunalduck0' } }]
    });
    const aliceUpdate = await runProbeMerge(store, { api: baseUrl, who: 'alice', mode: 'update', resolve: mergeVerifiedAuthor });
    assert.equal(aliceUpdate.observed, 'updated');
    assert.equal(aliceUpdate.sha, nextSha);
    assert.equal(JSON.parse(mergeState.updates[0]).expected_head_sha, aliceSha);
    assert.equal(mergeState.updates.length, 1);
    mergeState.checks = { [nextSha]: [{ id: 15, name: 'test', status: 'in_progress', head_sha: nextSha }] };
    const waiting = await runProbeMerge(store, { api: baseUrl, who: 'alice', mode: 'status', resolve: mergeVerifiedAuthor });
    assert.equal(waiting.reason, 'pending');
    assert.equal(waiting.signIn, false);
    mergeState.checks = { [nextSha]: [{ id: 16, name: 'test', status: 'completed', conclusion: 'failure', head_sha: nextSha }] };
    const blockedMerge = await store.probeMerge(alice.author, scratchRepositories.dunalduck0, { api: baseUrl, mode: 'merge' }, mergeVerifiedAuthor);
    assert.equal(blockedMerge.observed, 'blocked');
    assert.equal(blockedMerge.blocker, true);
    assert.equal(mergeState.merges.length, 0);
    mergeState.checks = { [nextSha]: [{ id: 17, name: 'test', status: 'completed', conclusion: 'success', head_sha: nextSha }] };
    mergeState.reviews = [{ id: 21, state: 'APPROVED', commit_id: nextSha, body: 'c2 v1.7 probe review', user: { login: 'github-actions[bot]', id: 41898282 }, submitted_at: '2026-12-21T00:01:00Z' }];
    mergeState.runs = [{ id: 91, name: 'review', path: '.github/workflows/review.yml', event: 'workflow_dispatch', status: 'completed', conclusion: 'success', run_started_at: '2026-12-21T00:00:00Z', updated_at: '2026-12-21T00:02:00Z' }];
    const aliceMerge = await store.probeMerge(alice.author, scratchRepositories.dunalduck0, { api: baseUrl, mode: 'merge' }, mergeVerifiedAuthor);
    assert.equal(aliceMerge.observed, 'merged');
    assert.equal(JSON.parse(mergeState.merges[0]).sha, nextSha);
    assert.equal(doubled.requests.some(item => item.method === 'POST' && item.url.includes('/reviews')), false);
    for (const row of savedAttempts) {
      await counts(`INSERT INTO github_probe_attempts(author, repository, head, state, number)
        VALUES($1,$2,$3,$4,$5)
        ON CONFLICT (author, repository, head) DO UPDATE SET state=EXCLUDED.state, number=EXCLUDED.number`,
      [row.author, row.repository, row.head, row.state, row.number]);
    }
    mergeState.enabled = false;
    stage = 'failed-check repair';
    const repairHead = 'b'.repeat(40);
    const repairNext = 'c'.repeat(40);
    repairState.enabled = true;
    repairState.authorId = alice.author;
    repairState.tip = 'a'.repeat(40);
    repairState.head = repairHead;
    repairState.branch = repairHead;
    repairState.number = 30;
    repairState.file = Buffer.from(repairFailing).toString('base64');
    repairState.blob = 'e'.repeat(40);
    repairState.checks = { [repairHead]: [{ id: 1, name: 'test', status: 'completed', conclusion: 'failure', head_sha: repairHead }] };
    repairState.reviews = [];
    repairState.fixedSha = repairNext;
    repairState.writes = [];
    await counts(`INSERT INTO github_repair_opens(author, repository, state, number, head)
      VALUES($1,$2,'accepted',30,$3)`, [alice.author, scratchRepositories.dunalduck0, repairHead]);
    const repairQuiet = doubled.requests.length;
    const crossRepair = await runRepair(store, alice.author, scratchRepositories.dunalduck2, {
      api: baseUrl, mode: 'status', number: 2, resolve: repairVerifiedAuthor
    });
    assert.equal(crossRepair.reason, 'denied');
    assert.equal(crossRepair.calls, 0);
    assert.equal(doubled.requests.length, repairQuiet);
    const wrapper = "import { spawnSync } from 'node:child_process';\nconst child = spawnSync(process.execPath, ['--test', 'c2/v18-repair.test.js'], { stdio: 'ignore' });\nprocess.exit(child.status === 0 ? 0 : 1);\n";
    const failedCheck = await runCheck(`c2-${randomUUID()}`, 'test', { 'c2/v18-repair.test.js': repairFailing, 'test.js': wrapper }, new AbortController().signal, async () => {});
    const passedCheck = await runCheck(`c2-${randomUUID()}`, 'test', { 'c2/v18-repair.test.js': repairPassing, 'test.js': wrapper }, new AbortController().signal, async () => {});
    assert.equal(failedCheck, 'failed');
    assert.equal(passedCheck, 'passed');
    repairState.drop = { method: 'PUT', rest: '/contents/c2/v18-repair.test.js', apply: true };
    const lostRepair = await runRepair(store, alice.author, scratchRepositories.dunalduck0, {
      api: baseUrl, mode: 'fix', number: 30, resolve: repairVerifiedAuthor, retest: () => 'passed'
    });
    assert.equal(lostRepair.reason, 'response-lost');
    assert.equal(lostRepair.signIn, false);
    assert.equal(repairState.writes.length, 1);
    await store.close();
    store = await ownedStore();
    flow = githubSignIn(store, { baseUrl, now: () => time });
    repairState.drop = null;
    const reconciledRepair = await runRepair(store, alice.author, scratchRepositories.dunalduck0, {
      api: baseUrl, mode: 'status', number: 30, resolve: repairVerifiedAuthor
    });
    assert.equal(reconciledRepair.reason, 'reconciled');
    assert.equal(repairState.writes.length, 1);
    await counts('DELETE FROM github_repairs WHERE number=30');
    repairState.head = repairHead;
    repairState.branch = repairHead;
    repairState.file = Buffer.from(repairFailing).toString('base64');
    repairState.checks = { [repairHead]: [{ id: 1, name: 'test', status: 'completed', conclusion: 'failure', head_sha: repairHead }] };
    repairState.drop = { method: 'PUT', rest: '/contents/c2/v18-repair.test.js' };
    const earlyRepair = await runRepair(store, alice.author, scratchRepositories.dunalduck0, {
      api: baseUrl, mode: 'fix', number: 30, resolve: repairVerifiedAuthor, retest: () => 'passed'
    });
    assert.equal(earlyRepair.reason, 'response-lost');
    assert.equal(repairState.file, Buffer.from(repairFailing).toString('base64'));
    await store.close();
    store = await ownedStore();
    flow = githubSignIn(store, { baseUrl, now: () => time });
    repairState.drop = null;
    const beforeRetry = repairState.writes.length;
    const retriedRepair = await runRepair(store, alice.author, scratchRepositories.dunalduck0, {
      api: baseUrl, mode: 'fix', number: 30, live: true, resolve: repairVerifiedAuthor, retest: () => 'passed'
    });
    assert.equal(retriedRepair.reason, 'fixed');
    assert.equal(repairState.writes.length, beforeRetry + 1);
    await store.close();
    store = await ownedStore();
    flow = githubSignIn(store, { baseUrl, now: () => time });
    repairState.head = repairNext;
    repairState.file = Buffer.from(repairFailing).toString('base64');
    repairState.checks[repairNext] = [{ id: 2, name: 'test', status: 'completed', conclusion: 'failure', head_sha: repairNext }];
    const beforeSecond = repairState.writes.length;
    const secondLive = await runRepair(store, alice.author, scratchRepositories.dunalduck0, {
      api: baseUrl, mode: 'fix', number: 30, live: true, resolve: repairVerifiedAuthor, retest: () => 'passed'
    });
    assert.equal(secondLive.reason, 'live-spent');
    assert.equal(repairState.writes.length, beforeSecond);
    const unavailableRepair = await runRepair({ repairGate() { throw Error('password secret'); } }, alice.author, scratchRepositories.dunalduck0, {
      mode: 'status', number: 30, resolve: repairVerifiedAuthor
    });
    assert.equal(unavailableRepair.reason, 'unavailable');
    assert.equal(JSON.stringify(unavailableRepair).includes('secret'), false);
    repairState.enabled = false;
    assert.equal((await store.access(digest(alice.sessionToken))).author, alice.author);
    stage = 'author-bound tool';
    await proveCopilotTools({
      alice, bob, aliceActor,
      release: async () => { await store.close(); store = null; },
      reopen: async () => { store = await ownedStore(); }
    });
    stage = 'author checkout';
    await proveAuthorCheckout({
      phase: 'bind', alice, bob, users, baseUrl, commitState, doubled, counts, connect,
      release: async () => { await store.close(); store = null; },
      reopen: async () => { store = await ownedStore(); }
    });
    flow = githubSignIn(store, { baseUrl, now: () => time });
    stage = 'failed revoke';
    await assert.rejects(() => store.membership(aliceActor, 'revoke', alice.author), /Not owner/);
    assert.equal((await counts('SELECT count(*)::int AS n FROM github_grants WHERE author=$1', [alice.author]))[0].n, 1);
    stage = 'revoke';
    assert.deepEqual(await store.membership(aliceActor, 'revoke', bob.author), { id: bob.author, action: 'revoke' });
    assert.equal((await counts('SELECT count(*)::int AS n FROM github_denials WHERE id=$1', [bob.author]))[0].n, 1);
    assert.equal((await counts('SELECT count(*)::int AS n FROM github_grants WHERE author=$1', [bob.author]))[0].n, 0);
    const afterRevoke = doubled.requests.length;
    const revokedProbe = await store.probeAuthor(bob.author, scratchRepositories.dunalduck2, { api: baseUrl }, probeVerifiedAuthor);
    assert.equal(revokedProbe.denial, 'Repository denied');
    assert.equal(revokedProbe.calls, 0);
    const revokedPull = await store.probePull(bob.author, scratchRepositories.dunalduck2, { api: baseUrl }, pullVerifiedAuthor);
    assert.equal(revokedPull.denial, 'Repository denied');
    assert.equal(revokedPull.calls, 0);
    assert.equal(doubled.requests.length, afterRevoke);
    stage = 'revoked checkout';
    await proveAuthorCheckout({
      phase: 'revoked', alice, bob, users, baseUrl, commitState, doubled, counts, connect,
      release: async () => { await store.close(); store = null; },
      reopen: async () => { store = await ownedStore(); }
    });
    flow = githubSignIn(store, { baseUrl, now: () => time });
    assert.equal((await store.access(digest(alice.sessionToken))).author, alice.author);
    assert.equal((await counts('SELECT count(*)::int AS n FROM members WHERE id=$1', [bob.author]))[0].n, 0);
    await assert.rejects(() => store.access(digest(bob.sessionToken)), /Unauthorized/);
    assert.equal(await store.admitGithub({
      login: 'dunalduck2', id: bob.author, accessToken: 'withheld', expiresAt: new Date(time + 1000).toISOString(),
      sessionDigest: 'b'.repeat(64)
    }), null);
    stage = 'last place';
    for (let n = 3; n <= 10; n++) {
      assert.equal((await store.membership(aliceActor, 'approve', String(3000 + n))).action, 'approve');
    }
    const race = await Promise.allSettled([
      store.membership(aliceActor, 'approve', '9101'),
      store.membership(aliceActor, 'approve', '9102')
    ]);
    assert.equal(race.filter(item => item.status === 'fulfilled').length, 1);
    assert.equal((await counts('SELECT count(*)::int AS n FROM members'))[0].n, 10);
    stage = 'replacement';
    const firstHash = (await counts('SELECT md5(token) AS h FROM github_grants WHERE author=$1', [alice.author]))[0].h;
    const replaced = await signIn(3);
    assert.equal(replaced.status, 'granted');
    const next = await counts('SELECT count(*)::int AS n, md5(token) AS h FROM github_grants WHERE author=$1 GROUP BY token', [alice.author]);
    assert.equal(next.length, 1);
    assert.notEqual(next[0].h, firstHash);
    stage = 'sign-out';
    await store.signOut(digest(replaced.sessionToken));
    const signedOut = (await counts(
      'SELECT (SELECT count(*)::int FROM github_grants WHERE author=$1) AS grants, (SELECT count(*)::int FROM browsers WHERE digest=$2) AS browsers',
      [alice.author, digest(replaced.sessionToken)]))[0];
    assert.equal(signedOut.grants, 1);
    assert.equal(signedOut.browsers, 0);
    stage = 'worker replacement';
    await store.close();
    store = await ownedStore();
    assert.equal((await counts('SELECT count(*)::int AS n FROM github_grants WHERE author=$1', [alice.author]))[0].n, 1);
    assert.equal((await counts('SELECT count(*)::int AS n FROM browsers WHERE digest=$1', [digest(alice.sessionToken)]))[0].n, 1);
    stage = 'database restart';
    await store.close();
    store = null;
    docker('restart', id);
    await connect().then(db => db.end());
    store = await ownedStore();
    assert.equal((await counts('SELECT count(*)::int AS n FROM github_grants WHERE author=$1', [alice.author]))[0].n, 1);
    assert.equal((await counts('SELECT count(*)::int AS n FROM browsers WHERE digest=$1', [digest(alice.sessionToken)]))[0].n, 1);
    stage = 'restart checkout';
    await proveAuthorCheckout({
      phase: 'restart', alice, bob, users, baseUrl, commitState, doubled, counts, connect,
      release: async () => { await store.close(); store = null; },
      reopen: async () => { store = await ownedStore(); }
    });
    console.error('Admission, replacement, sign-out, restart and revoke: pass');
  } finally {
    if (store) await store.close();
    await doubled.close();
  }
}

async function proveStoredRepository() {
  const { existsSync } = await import('node:fs');
  const { sessions, githubProduct } = await import('../src/sessions/index.js');
  const { githubPolicy } = await import('../src/identity/index.js');
  const { openStore } = await import('../src/store/index.js');
  const { recordedImport, recordedRepositoryResult, storedMatch, storedPrompt } = await import('../src/identity/stored.js');
  const { publicLine, runAliceStored } = await import('./probe-stored.js');
  const alice = '51274745';
  const bob = '371530974';
  const record = recordedImport();
  const disposableSha = 'ab'.repeat(20);
  const aliceToken = `gho_${randomUUID()}`;
  const bobToken = `gho_${randomUUID()}`;
  assert.equal(docker('exec', id, 'cat', '/sys/fs/cgroup/memory.max'), '536870912');
  assert.notEqual(dbPort, '4202');
  assert.equal(storedPrompt, 'Use only read_stored_repository and return its stored result.');
  const githubCalls = [];
  const priorFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    githubCalls.push(String(url));
    throw Error('github');
  };
  let app;
  const built = { n: 0 };
  function toolClient(behavior) {
    return () => {
      built.n += 1;
      return {
        async createSession(config) {
          assert.equal(config.tools.some(tool => tool.name === 'write_workspace_file'), false);
          const tool = config.tools.find(item => item.name === 'read_stored_repository');
          return {
            sessionId: 'stored-sdk',
            rpc: { tools: {
              async initializeAndValidate() {},
              async getCurrentMetadata() { return { tools: [{ name: 'read_stored_repository' }] }; }
            } },
            on(listener) { this.emit = listener; },
            async abort() {},
            async sendAndWait(request) {
              return behavior(tool, request, this.emit);
            }
          };
        },
        async deleteSession() {},
        async stop() {}
      };
    };
  }
  try {
    stage = 'stored seed';
    await (await connect()).end();
    const seeded = await openStore(() => {}, githubPolicy());
    await seeded.close();
    const db = await connect();
    try {
      await db.query(`INSERT INTO members(id) VALUES($1),($2)`, [alice, bob]);
      await db.query(`INSERT INTO github_accounts(login, id) VALUES('dunalduck0',$1),('dunalduck2',$2)`, [alice, bob]);
      await db.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours'),
              ($4,'dunalduck2',$5,$6, clock_timestamp() + interval '8 hours')`,
      [alice, aliceToken, randomUUID(), bob, bobToken, randomUUID()]);
      await db.query(`INSERT INTO read_attempts(author, state) VALUES($1,'stopped')`, [alice]);
      await db.query(`INSERT INTO checkout_attempts(author, attempt, state) VALUES($1,'bare','stopped'),($1,'revised','stopped')`, [alice]);
      await db.query(`INSERT INTO copilot_tool_prompts(author, request_id, state) VALUES($1,'v19','accepted')`, [alice]);
      await db.query(`INSERT INTO repository_evidence(author, login, repository, branch, sha, readme)
        VALUES($1,'dunalduck0',$2,'topic/demo',$3,'docs/README.md')`, [alice, record.repository, disposableSha]);
    } finally { await db.end(); }
    async function counts(sql, args = []) {
      const client = await connect();
      try { return (await client.query(sql, args)).rows; }
      finally { await client.end(); }
    }
    async function evidence() {
      return counts(`SELECT branch, sha, readme FROM repository_evidence WHERE author=$1`, [alice]);
    }
    app = await sessions(githubProduct({ env: process.env, exclusive: true }));
    const prepared = await app.prepareStored({ author: alice, login: 'dunalduck0' });
    assert.equal(prepared.inserted, false);
    assert.equal(prepared.branch, 'topic/demo');
    assert.equal(prepared.sha, disposableSha);
    assert.notEqual(prepared.sha, record.sha);
    const raced = await Promise.all([
      app.prepareStored({ author: alice, login: 'dunalduck0' }),
      app.prepareStored({ author: alice, login: 'dunalduck0' })
    ]);
    assert.equal(raced.every(item => item.inserted === false && item.sha === disposableSha), true);
    assert.equal((await evidence()).length, 1);
    const read = await app.readStored({ author: alice, login: 'dunalduck0' });
    assert.equal(read.ok, true);
    assert.equal(read.sha, disposableSha);
    assert.equal(storedMatch(read), false);
    assert.equal(storedMatch({ ok: true, branch: record.branch, sha: record.sha, readme: record.readme }), true);
    await app.close();
    app = await sessions(githubProduct({ env: process.env, exclusive: true }));
    const restarted = await app.prepareStored({ author: alice, login: 'dunalduck0' });
    assert.equal(restarted.inserted, false);
    assert.equal(restarted.sha, disposableSha);
    const clear = await connect();
    try { await clear.query('DELETE FROM repository_evidence WHERE author=$1', [alice]); }
    finally { await clear.end(); }
    const missing = await app.readStored({ author: alice, login: 'dunalduck0' });
    assert.equal(missing.stopped, 'missing');
    assert.equal(missing.sha, null);
    assert.equal((await evidence()).length, 0);
    const foreign = await connect();
    try {
      await foreign.query(`INSERT INTO repository_evidence(author, login, repository, branch, sha, readme)
        VALUES($1,'dunalduck2',$2,'main',$3,'README.md')`, [alice, 'dunalduck2/archon-lite-arena-bob', record.sha]);
    } finally { await foreign.end(); }
    const foreignRead = await app.readStored({ author: alice, login: 'dunalduck0' });
    assert.equal(foreignRead.stopped, 'foreign');
    assert.equal(storedMatch(foreignRead), false);
    const unsafe = await connect();
    try {
      await unsafe.query(`UPDATE repository_evidence SET login='dunalduck0', repository=$2, branch='http://evil', sha=$3, readme='README.md'
        WHERE author=$1`, [alice, record.repository, record.sha]);
    } finally { await unsafe.end(); }
    const withheld = await app.readStored({ author: alice, login: 'dunalduck0' });
    assert.equal(withheld.stopped, 'withheld');
    assert.equal(JSON.stringify(withheld).includes('http://evil'), false);
    assert.equal(storedMatch(withheld), false);
    const malformed = await connect();
    try {
      await malformed.query(`UPDATE repository_evidence SET branch='main', sha='abc', readme='readme.md' WHERE author=$1`, [alice]);
    } finally { await malformed.end(); }
    const bad = await app.readStored({ author: alice, login: 'dunalduck0' });
    assert.equal(bad.stopped, 'withheld');
    assert.equal(storedMatch(bad), false);
    const remove = await connect();
    try { await remove.query('DELETE FROM repository_evidence WHERE author=$1', [alice]); }
    finally { await remove.end(); }
    const imported = await app.prepareStored({ author: alice, login: 'dunalduck0' });
    assert.equal(imported.inserted, true);
    assert.equal(imported.branch, record.branch);
    assert.equal(imported.sha, record.sha);
    assert.equal(imported.readme, record.readme);
    const stored = await app.readStored({ author: alice, login: 'dunalduck0' });
    assert.equal(storedMatch(stored), true);
    assert.deepEqual(await counts(`SELECT state FROM read_attempts WHERE author=$1`, [alice]), [{ state: 'stopped' }]);
    assert.deepEqual(await counts(`SELECT attempt, state FROM checkout_attempts WHERE author=$1 ORDER BY attempt`, [alice]), [
      { attempt: 'bare', state: 'stopped' }, { attempt: 'revised', state: 'stopped' }
    ]);
    assert.equal((await counts('SELECT count(*)::int AS n FROM browsers'))[0].n, 0);
    assert.equal(githubCalls.length, 0);
    assert.equal(built.n, 0);
    await app.close();
    app = null;
    async function clearClaim() {
      const client = await connect();
      try {
        await client.query('DELETE FROM stored_tool_prompts WHERE author=$1', [alice]);
        await client.query(`UPDATE runs SET status='stopped', detached=true
          WHERE author=$1 AND NOT detached AND status IN ('queued','running','waiting','blocked')`, [alice]);
      } finally { await client.end(); }
    }
    const factory = (_author, options) => {
      assert.equal(options.useLoggedInUser, false);
      assert.equal(options.gitHubToken === aliceToken, true);
      assert.equal(options.gitHubToken === bobToken, false);
      return toolClient(async tool => {
        const value = await tool.handler({});
        return { data: { content: JSON.stringify(value) } };
      })();
    };
    app = await sessions(githubProduct({ env: process.env, exclusive: true, factory }));
    async function denied(input) {
      const mark = built.n;
      await assert.rejects(() => app.proveStored(input), /Copilot denied|Repository denied/);
      assert.equal(built.n, mark);
      assert.equal(githubCalls.length, 0);
    }
    await denied({ author: bob, login: 'dunalduck2' });
    await denied({ author: alice, login: 'dunalduck2' });
    await denied({ author: alice, login: 'dunalduck0', repository: record.repository });
    await denied({ author: '9', login: 'dunalduck0' });
    const account = await connect();
    try { await account.query('DELETE FROM github_accounts WHERE id=$1', [alice]); }
    finally { await account.end(); }
    await denied({ author: alice, login: 'dunalduck0' });
    const restoreAccount = await connect();
    try { await restoreAccount.query(`INSERT INTO github_accounts(login, id) VALUES('dunalduck0',$1)`, [alice]); }
    finally { await restoreAccount.end(); }
    const denial = await connect();
    try { await denial.query('INSERT INTO github_denials(id) VALUES($1)', [alice]); }
    finally { await denial.end(); }
    await denied({ author: alice, login: 'dunalduck0' });
    const clearDenial = await connect();
    try { await clearDenial.query('DELETE FROM github_denials WHERE id=$1', [alice]); }
    finally { await clearDenial.end(); }
    const revoked = await connect();
    try { await revoked.query('UPDATE github_grants SET revoked=true WHERE author=$1', [alice]); }
    finally { await revoked.end(); }
    await denied({ author: alice, login: 'dunalduck0' });
    const restoreGrant = await connect();
    try { await restoreGrant.query('UPDATE github_grants SET revoked=false WHERE author=$1', [alice]); }
    finally { await restoreGrant.end(); }
    const missingGrant = await connect();
    try { await missingGrant.query('DELETE FROM github_grants WHERE author=$1', [alice]); }
    finally { await missingGrant.end(); }
    await denied({ author: alice, login: 'dunalduck0' });
    const returnGrant = await connect();
    try {
      await returnGrant.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours')`, [alice, aliceToken, randomUUID()]);
    } finally { await returnGrant.end(); }
    const busy = await connect();
    try {
      await busy.query(`INSERT INTO sessions(session_id, creator, holder) VALUES('occupied-stored','5150','5150')`);
      await busy.query(`INSERT INTO runs(request_id, session_id, text, author, status) VALUES('occupied-stored','occupied-stored','queued work',$1,'queued')`, [alice]);
    } finally { await busy.end(); }
    await denied({ author: alice, login: 'dunalduck0' });
    const clearBusy = await connect();
    try {
      await clearBusy.query(`DELETE FROM runs WHERE request_id='occupied-stored'`);
      await clearBusy.query(`DELETE FROM sessions WHERE session_id='occupied-stored'`);
    } finally { await clearBusy.end(); }
    const unresolved = await connect();
    try { await unresolved.query(`INSERT INTO stored_tool_prompts(author, request_id, state) VALUES($1,'open','unresolved')`, [alice]); }
    finally { await unresolved.end(); }
    await app.close();
    app = await sessions(githubProduct({ env: process.env, exclusive: true, factory }));
    await denied({ author: alice, login: 'dunalduck0' });
    assert.equal((await counts(`SELECT state FROM stored_tool_prompts WHERE author=$1`, [alice]))[0].state, 'unresolved');
    await clearClaim();
    async function sendCase(behavior, check) {
      await app.close();
      built.n = 0;
      app = await sessions(githubProduct({
        env: { ...process.env, C2_LITERALS: '["secret-canary"]' },
        exclusive: true,
        factory: (_author, options) => {
          assert.equal(options.useLoggedInUser, false);
          assert.equal(options.gitHubToken === aliceToken, true);
          return toolClient(behavior)();
        }
      }));
      const result = await app.proveStored({ author: alice, login: 'dunalduck0' });
      assert.equal(githubCalls.length, 0);
      assert.equal(JSON.stringify(result).includes(aliceToken), false);
      assert.equal(JSON.stringify(result).includes(bobToken), false);
      assert.equal(JSON.stringify(result).includes('secret-canary'), false);
      await check(result);
      const again = built.n;
      await assert.rejects(() => app.proveStored({ author: alice, login: 'dunalduck0' }), /Copilot denied/);
      assert.equal(built.n, again);
      await app.close();
      app = await sessions(githubProduct({ env: process.env, exclusive: true, factory }));
      await assert.rejects(() => app.proveStored({ author: alice, login: 'dunalduck0' }), /Copilot denied/);
      await clearClaim();
    }
    stage = 'stored send';
    await sendCase(async () => ({ data: { content: JSON.stringify({ branch: record.branch, sha: record.sha, readme: record.readme }) } }), result => {
      assert.equal(result.matched, false);
      assert.equal(result.invocations, 0);
    });
    await sendCase(async tool => {
      const value = await tool.handler({});
      return { data: { content: JSON.stringify({ ...value, sha: disposableSha }) } };
    }, result => {
      assert.equal(result.matched, false);
      assert.equal(result.sha, record.sha);
    });
    await sendCase(async (tool, _request, emit) => {
      emit?.({ type: 'tool.execution_start', toolName: 'shell' });
      await tool.handler({});
      return { data: { content: 'shell' } };
    }, result => {
      assert.equal(result.matched, false);
    });
    await sendCase(async tool => {
      await tool.handler({});
      return {};
    }, result => {
      assert.equal(result.matched, false);
      assert.equal(result.signIn, false);
    });
    await sendCase(async () => {
      const error = Error('private token=secret-canary');
      error.status = 401;
      throw error;
    }, result => {
      assert.equal(result.signIn, true);
      assert.equal(result.matched, false);
      assert.equal(result.permission, 'sign-in');
    });
    const hide = await connect();
    try { await hide.query('DELETE FROM repository_evidence WHERE author=$1', [alice]); }
    finally { await hide.end(); }
    await sendCase(async tool => {
      const value = await tool.handler({});
      return { data: { content: JSON.stringify(value) } };
    }, result => {
      assert.equal(result.matched, false);
      assert.equal(result.invocations, 1);
    });
    const restoreEvidence = await connect();
    try {
      await restoreEvidence.query('DELETE FROM repository_evidence WHERE author=$1', [alice]);
      await restoreEvidence.query(`INSERT INTO repository_evidence(author, login, repository, branch, sha, readme)
        VALUES($1,$2,$3,$4,$5,$6)`, [alice, record.login, record.repository, record.branch, record.sha, record.readme]);
    } finally { await restoreEvidence.end(); }
    await app.close();
    built.n = 0;
    app = await sessions(githubProduct({ env: process.env, exclusive: true, factory }));
    stage = 'stored dispatch';
    const pair = await Promise.allSettled([
      app.proveStored({ author: alice, login: 'dunalduck0' }),
      app.proveStored({ author: alice, login: 'dunalduck0' })
    ]);
    const accepted = pair.filter(item => item.status === 'fulfilled' && item.value.matched === true);
    assert.equal(accepted.length, 1);
    assert.equal(accepted[0].value.exact, true);
    assert.equal(accepted[0].value.clients, 1);
    assert.equal(accepted[0].value.invocations, 1);
    assert.equal(accepted[0].value.permission, 'none');
    assert.equal(accepted[0].value.branch, record.branch);
    assert.equal(accepted[0].value.sha, record.sha);
    assert.equal(accepted[0].value.readme, record.readme);
    assert.equal(accepted[0].value.calls, 0);
    assert.equal(pair.filter(item => item.status === 'rejected').length, 1);
    assert.equal(built.n, 1);
    assert.equal((await counts(`SELECT state FROM stored_tool_prompts WHERE author=$1`, [alice]))[0].state, 'accepted');
    assert.equal((await counts(`SELECT state FROM copilot_tool_prompts WHERE author=$1`, [alice]))[0].state, 'accepted');
    await app.close();
    app = await sessions(githubProduct({ env: process.env, exclusive: true, factory }));
    await assert.rejects(() => app.proveStored({ author: alice, login: 'dunalduck0' }), /Copilot denied/);
    assert.equal(built.n, 1);
    await clearClaim();
    await app.close();
    app = null;
    built.n = 0;
    const rehearsalFactory = (_author, options) => {
      assert.equal(options.useLoggedInUser, false);
      assert.equal(options.gitHubToken === aliceToken, true);
      return toolClient(async tool => {
        const value = await tool.handler({});
        return { data: { content: JSON.stringify(value) } };
      })();
    };
    stage = 'stored rehearsal';
    const safe = await runAliceStored({ rehearse: true, factory: rehearsalFactory });
    assert.equal(safe.exitCode, 0);
    assert.equal(safe.line, `${alice} 0 0 1 none match ${record.branch} ${record.sha} ${record.readme}`);
    assert.equal(publicLine(safe.result), safe.line);
    assert.equal(safe.line.includes(aliceToken), false);
    const repeat = await runAliceStored({ rehearse: true, factory: rehearsalFactory });
    assert.equal(repeat.exitCode, 1);
    assert.equal(built.n, 1);
    await clearClaim();
    const absent = await connect();
    try { await absent.query('DELETE FROM repository_evidence WHERE author=$1', [alice]); }
    finally { await absent.end(); }
    const missingRow = await runAliceStored({ rehearse: true, factory: rehearsalFactory, skipPrepare: true });
    assert.equal(missingRow.exitCode, 1);
    assert.equal(missingRow.result?.matched, false);
    assert.equal(githubCalls.length, 0);
    await clearClaim();
    const dropGrant = await connect();
    try { await dropGrant.query('DELETE FROM github_grants WHERE author=$1', [alice]); }
    finally { await dropGrant.end(); }
    const beforeGrant = built.n;
    const noGrant = await runAliceStored({ rehearse: true, factory: rehearsalFactory });
    assert.equal(noGrant.exitCode, 1);
    assert.equal(built.n, beforeGrant);
    const putGrant = await connect();
    try {
      await putGrant.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours')`, [alice, aliceToken, randomUUID()]);
    } finally { await putGrant.end(); }
    const rejected = await runAliceStored({
      rehearse: true,
      factory: () => {
        built.n += 1;
        const error = Error('private');
        error.status = 401;
        throw error;
      }
    });
    assert.equal(rejected.exitCode, 1);
    assert.equal(rejected.stop, 'sign-in');
    assert.equal(rejected.result?.calls, 0);
    const againRejected = await runAliceStored({ rehearse: true, factory: rehearsalFactory });
    assert.equal(againRejected.exitCode, 1);
    await clearClaim();
    const mismatched = await runAliceStored({
      rehearse: true,
      factory: (_author, options) => toolClient(async tool => {
        const value = await tool.handler({});
        return { data: { content: JSON.stringify({ ...value, readme: 'docs/README.md' }) } };
      })()
    });
    assert.equal(mismatched.exitCode, 1);
    assert.equal(mismatched.result?.matched, false);
    await clearClaim();
    const lost = await runAliceStored({
      rehearse: true,
      factory: () => toolClient(async tool => {
        await tool.handler({});
        return {};
      })()
    });
    assert.equal(lost.exitCode, 1);
    assert.equal(lost.result?.signIn, false);
    await clearClaim();
    const cleaned = await runAliceStored({ rehearse: true, factory: rehearsalFactory, failCleanup: true });
    assert.equal(cleaned.exitCode, 1);
    assert.equal(cleaned.stop, 'cleanup');
    assert.equal(existsSync('c2-v19-tool.txt'), false);
    assert.equal(githubCalls.length, 0);
    assert.equal((await counts('SELECT count(*)::int AS n FROM browsers'))[0].n, 0);
    assert.deepEqual(await counts(`SELECT state FROM read_attempts WHERE author=$1`, [alice]), [{ state: 'stopped' }]);
    console.error('stored repository: pass');
  } finally {
    globalThis.fetch = priorFetch;
    if (app) await app.close().catch(() => {});
  }
}

async function proveBranchPush() {
  const { readFileSync } = await import('node:fs');
  const { sessions, githubProduct } = await import('../src/sessions/index.js');
  const { githubPolicy, scratchRepositories } = await import('../src/identity/index.js');
  const { openStore } = await import('../src/store/index.js');
  const { bareTip, receivePack, routeGit } = await import('./push.js');
  const { publicLine, runAlicePush } = await import('./probe-push.js');
  const alice = '51274745';
  const bob = '371530974';
  const aliceRepo = scratchRepositories.dunalduck0;
  const bobRepo = scratchRepositories.dunalduck2;
  const aliceToken = `gho_${randomUUID()}`;
  const bobToken = `gho_${randomUUID()}`;
  assert.equal(docker('exec', id, 'cat', '/sys/fs/cgroup/memory.max'), '536870912');
  assert.notEqual(dbPort, '4202');
  assert.equal(readFileSync(new URL('../src/web/index.js', import.meta.url), 'utf8').includes('provePush'), false);
  assert.equal(readFileSync(new URL('../src/model/index.js', import.meta.url), 'utf8').includes('provePush'), false);
  let app;
  const receivers = [];
  try {
    stage = 'branch push';
    await (await connect()).end();
    const seeded = await openStore(() => {}, githubPolicy());
    await seeded.close();
    const db = await connect();
    try {
      await db.query(`INSERT INTO members(id) VALUES($1),($2)`, [alice, bob]);
      await db.query(`INSERT INTO github_accounts(login, id) VALUES('dunalduck0',$1),('dunalduck2',$2)`, [alice, bob]);
      await db.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours'),
              ($4,'dunalduck2',$5,$6, clock_timestamp() + interval '8 hours')`,
      [alice, aliceToken, randomUUID(), bob, bobToken, randomUUID()]);
      await db.query(`INSERT INTO checkout_attempts(author, attempt, state) VALUES($1,'bare','stopped'),($1,'revised','stopped')`, [alice]);
    } finally { await db.end(); }
    async function counts(sql, args = []) {
      const client = await connect();
      try { return (await client.query(sql, args)).rows; }
      finally { await client.end(); }
    }
    async function stops() {
      return counts(`SELECT attempt, state FROM checkout_attempts WHERE author=$1 ORDER BY attempt`, [alice]);
    }
    async function clearPush() {
      const client = await connect();
      try { await client.query('DELETE FROM push_attempts WHERE author=$1', [alice]); }
      finally { await client.end(); }
    }
    const preserved = [
      { attempt: 'bare', state: 'stopped' },
      { attempt: 'revised', state: 'stopped' }
    ];
    const gitCalls = [];
    const countingSpawn = () => { gitCalls.push('git'); throw Error('must not spawn'); };
    app = await sessions(githubProduct({ env: process.env, exclusive: true }));
    async function denied(input) {
      const mark = gitCalls.length;
      const result = await app.provePush({ ...input, spawn: countingSpawn });
      assert.equal(result.denial, 'Repository denied');
      assert.equal(result.git, 0);
      assert.equal(result.pushes, 0);
      assert.equal(result.calls, 0);
      assert.equal(JSON.stringify(result).includes(aliceToken), false);
      assert.equal(JSON.stringify(result).includes(bobToken), false);
      assert.equal(gitCalls.length, mark);
      assert.equal((await counts('SELECT count(*)::int AS n FROM push_attempts'))[0].n, 0);
    }
    await denied({ author: alice, login: 'dunalduck0', repository: bobRepo });
    await denied({ author: alice, login: 'dunalduck2', repository: aliceRepo });
    await denied({ author: bob, login: 'dunalduck2', repository: bobRepo });
    await denied({ author: bob, login: 'dunalduck0', repository: aliceRepo });
    await denied({ author: '404404', login: 'dunalduck0', repository: aliceRepo });
    await denied({ author: '9', login: 'mallory', repository: aliceRepo });
    await assert.rejects(() => app.provePush({
      author: alice, login: 'dunalduck0', repository: aliceRepo, token: aliceToken, spawn: countingSpawn
    }), /Repository denied/, 'token override');
    await assert.rejects(() => app.provePush({
      author: alice, login: 'dunalduck0', repository: aliceRepo, destination: '/tmp', url: 'http://127.0.0.1/override'
    }), /Repository denied/, 'destination override');
    assert.equal(gitCalls.length, 0);
    const account = await connect();
    try { await account.query('DELETE FROM github_accounts WHERE id=$1', [alice]); }
    finally { await account.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const restoreAccount = await connect();
    try { await restoreAccount.query(`INSERT INTO github_accounts(login, id) VALUES('dunalduck0',$1)`, [alice]); }
    finally { await restoreAccount.end(); }
    const missing = await connect();
    try { await missing.query('DELETE FROM github_grants WHERE author=$1', [alice]); }
    finally { await missing.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const restoreGrant = await connect();
    try {
      await restoreGrant.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours')`, [alice, aliceToken, randomUUID()]);
    } finally { await restoreGrant.end(); }
    const denial = await connect();
    try { await denial.query(`INSERT INTO github_denials(id) VALUES($1)`, [alice]); }
    finally { await denial.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const clearDenial = await connect();
    try { await clearDenial.query('DELETE FROM github_denials WHERE id=$1', [alice]); }
    finally { await clearDenial.end(); }
    const revoked = await connect();
    try { await revoked.query('UPDATE github_grants SET revoked=true WHERE author=$1', [alice]); }
    finally { await revoked.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const restoreRevoke = await connect();
    try { await restoreRevoke.query('UPDATE github_grants SET revoked=false WHERE author=$1', [alice]); }
    finally { await restoreRevoke.end(); }
    const member = await connect();
    try { await member.query('DELETE FROM members WHERE id=$1', [alice]); }
    finally { await member.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const restoreMember = await connect();
    try {
      await restoreMember.query('INSERT INTO members(id) VALUES($1)', [alice]);
      await restoreMember.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours')`, [alice, aliceToken, randomUUID()]);
    } finally { await restoreMember.end(); }
    const busy = await connect();
    try {
      await busy.query(`INSERT INTO sessions(session_id, creator, holder) VALUES('occupied-push','5150','5150')`);
      await busy.query(`INSERT INTO runs(request_id, session_id, text, author, status) VALUES('occupied-push','occupied-push','queued work',$1,'queued')`, [alice]);
    } finally { await busy.end(); }
    assert.equal((await counts(`SELECT count(*)::int AS n FROM runs WHERE NOT detached AND status='queued'`))[0].n, 1);
    await assert.rejects(() => app.provePush({
      author: alice, login: 'dunalduck0', repository: aliceRepo, spawn: countingSpawn
    }), /Repository denied/, 'busy storage');
    assert.equal(gitCalls.length, 0);
    assert.equal((await counts('SELECT count(*)::int AS n FROM push_attempts'))[0].n, 0);
    const clearBusy = await connect();
    try {
      await clearBusy.query(`DELETE FROM runs WHERE request_id='occupied-push'`);
      await clearBusy.query(`DELETE FROM sessions WHERE session_id='occupied-push'`);
    } finally { await clearBusy.end(); }
    await app.close();
    app = null;
    const constructed = [];
    const factory = await sessions(githubProduct({
      env: process.env, exclusive: true, factory: () => { constructed.push('sdk'); throw Error('sdk'); }
    }));
    try {
      await assert.rejects(() => factory.provePush({
        author: alice, login: 'dunalduck0', repository: aliceRepo, spawn: countingSpawn
      }), /Repository denied/, 'sdk factory');
      assert.equal(constructed.length, 0);
      assert.equal(gitCalls.length, 0);
    } finally { await factory.close(); }
    const lostStore = await sessions(githubProduct({ env: process.env, exclusive: true }));
    await lostStore.close();
    await assert.rejects(() => lostStore.provePush({
      author: alice, login: 'dunalduck0', repository: aliceRepo, spawn: countingSpawn
    }), /Unavailable|Repository denied/, 'closed store');
    assert.equal(gitCalls.length, 0);
    const direct = await openStore(() => {}, githubPolicy());
    assert.equal((await direct.claimPush(alice)).claimed, true);
    await direct.close();
    assert.equal((await counts('SELECT count(*)::int AS n FROM push_attempts'))[0].n, 1);
    app = await sessions(githubProduct({ env: process.env, exclusive: true }));
    await assert.rejects(() => app.provePush({
      author: alice, login: 'dunalduck0', repository: aliceRepo, spawn: countingSpawn
    }), /Repository denied/, 'unresolved claim');
    assert.equal((await counts(`SELECT state FROM push_attempts WHERE author=$1`, [alice]))[0].state, 'unresolved');
    assert.equal(gitCalls.length, 0);
    await clearPush();
    await app.close();
    app = null;
    assert.equal(publicLine({ ok: true, askpass: true, pushes: 1, calls: 0, signIn: false, branch: 'c2/v113-probe', sha: aliceToken }), null);
    assert.equal(publicLine({ ok: true, askpass: false, pushes: 1, calls: 0, branch: 'c2/v113-probe', sha: 'a'.repeat(40) }), null);
    async function rehearsed(options) {
      const receiver = await receivePack({ token: aliceToken, ...options });
      receivers.push(receiver);
      const state = { commands: [], pushes: 0 };
      const outcome = await runAlicePush({
        rehearse: true,
        spawn: routeGit(receiver, state),
        removeDirectory: options.removeDirectory
      });
      return { outcome, state, receiver };
    }
    const quiet = await rehearsed({ challenge: false });
    assert.equal(quiet.outcome.exitCode, 1);
    assert.equal(quiet.outcome.result?.stopped, 'askpass');
    assert.equal(quiet.outcome.line, null);
    assert.equal(quiet.state.pushes, 1);
    assert.equal(JSON.stringify(quiet.outcome).includes(aliceToken), false);
    const quietAgain = await runAlicePush({ rehearse: true, spawn: countingSpawn });
    assert.equal(quietAgain.exitCode, 1);
    assert.equal(gitCalls.length, 0);
    await clearPush();
    const rejected = await rehearsed({ challenge: true, reject: '401' });
    assert.equal(rejected.outcome.result?.signIn, true);
    assert.equal(rejected.outcome.result?.status, 401);
    assert.equal(rejected.outcome.stop, 'sign-in 401');
    assert.equal(rejected.state.pushes, 1);
    assert.equal(JSON.stringify(rejected.outcome).includes(aliceToken), false);
    const rejectedAgain = await runAlicePush({ rehearse: true, spawn: countingSpawn });
    assert.equal(rejectedAgain.exitCode, 1);
    assert.equal(gitCalls.length, 0);
    await clearPush();
    const lost = await rehearsed({ challenge: true, drop: true });
    assert.equal(lost.outcome.result?.stopped, 'response-lost');
    assert.equal(lost.outcome.result?.signIn, false);
    assert.equal(lost.state.pushes, 1);
    const lostAgain = await runAlicePush({ rehearse: true, spawn: countingSpawn });
    assert.equal(lostAgain.exitCode, 1);
    await clearPush();
    const unbound = await connect();
    try { await unbound.query('DELETE FROM github_accounts WHERE id=$1', [alice]); }
    finally { await unbound.end(); }
    const binding = await runAlicePush({ rehearse: true, spawn: countingSpawn });
    assert.equal(binding.exitCode, 1);
    assert.equal(binding.result?.denial, 'Repository denied');
    assert.equal(binding.result?.git, 0);
    assert.equal(gitCalls.length, 0);
    const restoreBinding = await connect();
    try { await restoreBinding.query(`INSERT INTO github_accounts(login, id) VALUES('dunalduck0',$1)`, [alice]); }
    finally { await restoreBinding.end(); }
    const cleaned = await rehearsed({ challenge: true, removeDirectory() { throw Error('cleanup'); } });
    assert.equal(cleaned.outcome.exitCode, 1);
    assert.equal(cleaned.outcome.result?.ok, false);
    assert.equal(cleaned.outcome.stop, 'cleanup');
    assert.equal(cleaned.state.pushes, 1);
    const cleanedAgain = await runAlicePush({ rehearse: true, spawn: countingSpawn });
    assert.equal(cleanedAgain.exitCode, 1);
    await clearPush();
    app = await sessions(githubProduct({ env: process.env, exclusive: true }));
    const racedReceiver = await receivePack({ token: aliceToken, challenge: true });
    receivers.push(racedReceiver);
    const racedState = { commands: [], pushes: 0 };
    const raced = await Promise.allSettled([
      app.provePush({ author: alice, login: 'dunalduck0', repository: aliceRepo, spawn: routeGit(racedReceiver, racedState) }),
      app.provePush({ author: alice, login: 'dunalduck0', repository: aliceRepo, spawn: routeGit(racedReceiver, racedState) })
    ]);
    const accepted = raced.filter(item => item.status === 'fulfilled' && item.value?.ok === true);
    assert.equal(accepted.length, 1);
    assert.equal(accepted[0].value.askpass, true);
    assert.equal(accepted[0].value.pushes, 1);
    assert.equal(accepted[0].value.calls, 0);
    assert.equal(JSON.stringify(accepted[0].value).includes(aliceToken), false);
    assert.equal(raced.filter(item => item.status === 'rejected').length, 1);
    assert.equal(racedState.pushes, 1);
    assert.equal(bareTip(racedReceiver.bare).sha, accepted[0].value.sha);
    await app.close();
    app = null;
    const racedAgain = await runAlicePush({ rehearse: true, spawn: countingSpawn });
    assert.equal(racedAgain.exitCode, 1);
    assert.equal(gitCalls.length, 0);
    await clearPush();
    const closed = await rehearsed({ challenge: true });
    assert.equal(closed.outcome.exitCode, 0, closed.outcome.stop);
    assert.equal(publicLine(closed.outcome.result), closed.outcome.line);
    assert.match(closed.outcome.line, /^51274745 c2\/v113-probe [0-9a-f]{40} askpass 1$/);
    assert.equal(closed.state.pushes, 1);
    assert.equal(closed.receiver.state.challenges > 0, true);
    assert.equal(closed.receiver.state.matched > 0, true);
    const tip = bareTip(closed.receiver.bare);
    assert.equal(tip.sha, closed.outcome.result.sha);
    assert.equal(tip.files, 'c2-v113-probe.txt');
    assert.equal(tip.blob, 'archon-lite c2 v1.13 probe\n');
    assert.equal(tip.commit.includes(aliceToken), false);
    const again = await runAlicePush({ rehearse: true, spawn: countingSpawn });
    assert.equal(again.exitCode, 1);
    assert.equal(gitCalls.length, 0);
    assert.equal((await counts(`SELECT state FROM push_attempts WHERE author=$1`, [alice]))[0].state, 'accepted');
    assert.deepEqual(await stops(), preserved);
    assert.equal((await counts('SELECT count(*)::int AS n FROM read_attempts'))[0].n, 0);
    assert.equal((await counts('SELECT count(*)::int AS n FROM github_repairs'))[0].n, 0);
    assert.equal((await counts('SELECT count(*)::int AS n FROM repository_evidence'))[0].n, 0);
    assert.equal((await counts('SELECT count(*)::int AS n FROM browsers'))[0].n, 0);
    console.error('branch push: pass');
  } finally {
    if (app) await app.close().catch(() => {});
    for (const receiver of receivers) await receiver.close().catch(() => {});
  }
}

async function proveParentedPush() {
  const { readFileSync } = await import('node:fs');
  const { sessions, githubProduct } = await import('../src/sessions/index.js');
  const { githubPolicy, scratchRepositories } = await import('../src/identity/index.js');
  const { openStore } = await import('../src/store/index.js');
  const { parentedPack, refSha, routeGit } = await import('./push.js');
  const { publicLine, runAliceParented } = await import('./probe-parented.js');
  const alice = '51274745';
  const bob = '371530974';
  const aliceRepo = scratchRepositories.dunalduck0;
  const bobRepo = scratchRepositories.dunalduck2;
  const aliceToken = `gho_${randomUUID()}`;
  const bobToken = `gho_${randomUUID()}`;
  assert.equal(docker('exec', id, 'cat', '/sys/fs/cgroup/memory.max'), '536870912');
  assert.notEqual(dbPort, '4202');
  assert.equal(readFileSync(new URL('../src/web/index.js', import.meta.url), 'utf8').includes('proveParented'), false);
  assert.equal(readFileSync(new URL('../src/model/index.js', import.meta.url), 'utf8').includes('proveParented'), false);
  let app;
  const receivers = [];
  try {
    stage = 'parented push';
    await (await connect()).end();
    const seeded = await openStore(() => {}, githubPolicy());
    await seeded.close();
    const db = await connect();
    try {
      await db.query(`INSERT INTO members(id) VALUES($1),($2)`, [alice, bob]);
      await db.query(`INSERT INTO github_accounts(login, id) VALUES('dunalduck0',$1),('dunalduck2',$2)`, [alice, bob]);
      await db.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours'),
              ($4,'dunalduck2',$5,$6, clock_timestamp() + interval '8 hours')`,
      [alice, aliceToken, randomUUID(), bob, bobToken, randomUUID()]);
      await db.query(`INSERT INTO checkout_attempts(author, attempt, state) VALUES($1,'bare','stopped'),($1,'revised','stopped')`, [alice]);
      await db.query(`INSERT INTO push_attempts(author, state) VALUES($1,'accepted')`, [alice]);
    } finally { await db.end(); }
    async function counts(sql, args = []) {
      const client = await connect();
      try { return (await client.query(sql, args)).rows; }
      finally { await client.end(); }
    }
    async function clearParented() {
      const client = await connect();
      try { await client.query('DELETE FROM parented_attempts WHERE author=$1', [alice]); }
      finally { await client.end(); }
    }
    const preserved = [
      { attempt: 'bare', state: 'stopped' },
      { attempt: 'revised', state: 'stopped' }
    ];
    const gitCalls = [];
    const countingSpawn = () => { gitCalls.push('git'); throw Error('must not spawn'); };
    app = await sessions(githubProduct({ env: process.env, exclusive: true }));
    async function denied(input) {
      const mark = gitCalls.length;
      const result = await app.proveParented({ ...input, spawn: countingSpawn });
      assert.equal(result.denial, 'Repository denied');
      assert.equal(result.git, 0);
      assert.equal(result.fetches, 0);
      assert.equal(result.pushes, 0);
      assert.equal(result.calls, 0);
      assert.equal(JSON.stringify(result).includes(aliceToken), false);
      assert.equal(JSON.stringify(result).includes(bobToken), false);
      assert.equal(gitCalls.length, mark);
      assert.equal((await counts('SELECT count(*)::int AS n FROM parented_attempts'))[0].n, 0);
    }
    await denied({ author: alice, login: 'dunalduck0', repository: bobRepo });
    await denied({ author: alice, login: 'dunalduck2', repository: aliceRepo });
    await denied({ author: bob, login: 'dunalduck2', repository: bobRepo });
    await denied({ author: bob, login: 'dunalduck0', repository: aliceRepo });
    await denied({ author: '404404', login: 'dunalduck0', repository: aliceRepo });
    await denied({ author: '9', login: 'mallory', repository: aliceRepo });
    await assert.rejects(() => app.proveParented({
      author: alice, login: 'dunalduck0', repository: aliceRepo, token: aliceToken, spawn: countingSpawn
    }), /Repository denied/, 'token override');
    await assert.rejects(() => app.proveParented({
      author: alice, login: 'dunalduck0', repository: aliceRepo, destination: '/tmp', url: 'http://127.0.0.1/override'
    }), /Repository denied/, 'destination override');
    assert.equal(gitCalls.length, 0);
    assert.equal((await counts(`SELECT state FROM push_attempts WHERE author=$1`, [alice]))[0].state, 'accepted');
    const account = await connect();
    try { await account.query('DELETE FROM github_accounts WHERE id=$1', [alice]); }
    finally { await account.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const restoreAccount = await connect();
    try { await restoreAccount.query(`INSERT INTO github_accounts(login, id) VALUES('dunalduck0',$1)`, [alice]); }
    finally { await restoreAccount.end(); }
    const missing = await connect();
    try { await missing.query('DELETE FROM github_grants WHERE author=$1', [alice]); }
    finally { await missing.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const restoreGrant = await connect();
    try {
      await restoreGrant.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours')`, [alice, aliceToken, randomUUID()]);
    } finally { await restoreGrant.end(); }
    const denial = await connect();
    try { await denial.query(`INSERT INTO github_denials(id) VALUES($1)`, [alice]); }
    finally { await denial.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const clearDenial = await connect();
    try { await clearDenial.query('DELETE FROM github_denials WHERE id=$1', [alice]); }
    finally { await clearDenial.end(); }
    const revoked = await connect();
    try { await revoked.query('UPDATE github_grants SET revoked=true WHERE author=$1', [alice]); }
    finally { await revoked.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const restoreRevoke = await connect();
    try { await restoreRevoke.query('UPDATE github_grants SET revoked=false WHERE author=$1', [alice]); }
    finally { await restoreRevoke.end(); }
    const member = await connect();
    try { await member.query('DELETE FROM members WHERE id=$1', [alice]); }
    finally { await member.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const restoreMember = await connect();
    try {
      await restoreMember.query('INSERT INTO members(id) VALUES($1)', [alice]);
      await restoreMember.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours')`, [alice, aliceToken, randomUUID()]);
    } finally { await restoreMember.end(); }
    const busy = await connect();
    try {
      await busy.query(`INSERT INTO sessions(session_id, creator, holder) VALUES('occupied-parented','5150','5150')`);
      await busy.query(`INSERT INTO runs(request_id, session_id, text, author, status) VALUES('occupied-parented','occupied-parented','queued work',$1,'queued')`, [alice]);
    } finally { await busy.end(); }
    await assert.rejects(() => app.proveParented({
      author: alice, login: 'dunalduck0', repository: aliceRepo, spawn: countingSpawn
    }), /Repository denied/, 'busy storage');
    assert.equal(gitCalls.length, 0);
    assert.equal((await counts('SELECT count(*)::int AS n FROM parented_attempts'))[0].n, 0);
    const clearBusy = await connect();
    try {
      await clearBusy.query(`DELETE FROM runs WHERE request_id='occupied-parented'`);
      await clearBusy.query(`DELETE FROM sessions WHERE session_id='occupied-parented'`);
    } finally { await clearBusy.end(); }
    await app.close();
    app = null;
    const constructed = [];
    const factory = await sessions(githubProduct({
      env: process.env, exclusive: true, factory: () => { constructed.push('sdk'); throw Error('sdk'); }
    }));
    try {
      await assert.rejects(() => factory.proveParented({
        author: alice, login: 'dunalduck0', repository: aliceRepo, spawn: countingSpawn
      }), /Repository denied/, 'sdk factory');
      assert.equal(constructed.length, 0);
      assert.equal(gitCalls.length, 0);
    } finally { await factory.close(); }
    const lostStore = await sessions(githubProduct({ env: process.env, exclusive: true }));
    await lostStore.close();
    await assert.rejects(() => lostStore.proveParented({
      author: alice, login: 'dunalduck0', repository: aliceRepo, spawn: countingSpawn
    }), /Unavailable|Repository denied/, 'closed store');
    const direct = await openStore(() => {}, githubPolicy());
    assert.equal((await direct.claimParented(alice)).claimed, true);
    await direct.close();
    app = await sessions(githubProduct({ env: process.env, exclusive: true }));
    await assert.rejects(() => app.proveParented({
      author: alice, login: 'dunalduck0', repository: aliceRepo, spawn: countingSpawn
    }), /Repository denied/, 'unresolved claim');
    assert.equal((await counts(`SELECT state FROM parented_attempts WHERE author=$1`, [alice]))[0].state, 'unresolved');
    assert.equal(gitCalls.length, 0);
    await clearParented();
    await app.close();
    app = null;
    assert.equal(publicLine({ ok: true, askpass: true, pushes: 1, fetches: 1, calls: 0, signIn: false, branch: 'c2/v115-probe', parent: 'a'.repeat(40), sha: aliceToken }), null);
    assert.equal(publicLine({ ok: true, askpass: false, pushes: 1, fetches: 1, calls: 0, branch: 'c2/v115-probe', parent: 'a'.repeat(40), sha: 'b'.repeat(40) }), null);
    async function rehearsed(options) {
      const receiver = await parentedPack({ token: aliceToken, ...options });
      receivers.push(receiver);
      const state = { commands: [], pushes: 0 };
      const outcome = await runAliceParented({
        rehearse: true,
        spawn: routeGit(receiver, state),
        removeDirectory: options.removeDirectory
      });
      return { outcome, state, receiver };
    }
    const challenged = await rehearsed({ fetchChallenge: true });
    assert.equal(challenged.outcome.result?.stopped, 'credential');
    assert.equal(challenged.outcome.result?.signIn, false);
    assert.equal(challenged.state.pushes, 0);
    assert.equal(challenged.state.commands.filter(item => item.args.includes('fetch')).length, 1);
    assert.equal(JSON.stringify(challenged.outcome).includes(aliceToken), false);
    const challengedAgain = await runAliceParented({ rehearse: true, spawn: countingSpawn });
    assert.equal(challengedAgain.exitCode, 1);
    assert.equal(gitCalls.length, 0);
    await clearParented();
    const quiet = await rehearsed({ challenge: false });
    assert.equal(quiet.outcome.result?.stopped, 'askpass');
    assert.equal(quiet.state.pushes, 1);
    const quietAgain = await runAliceParented({ rehearse: true, spawn: countingSpawn });
    assert.equal(quietAgain.exitCode, 1);
    assert.equal(gitCalls.length, 0);
    await clearParented();
    const rejected = await rehearsed({ challenge: true, reject: '401' });
    assert.equal(rejected.outcome.result?.signIn, true);
    assert.equal(rejected.outcome.result?.status, 401);
    assert.equal(rejected.outcome.stop, 'sign-in 401');
    assert.equal(rejected.state.pushes, 1);
    const rejectedAgain = await runAliceParented({ rehearse: true, spawn: countingSpawn });
    assert.equal(rejectedAgain.exitCode, 1);
    assert.equal(gitCalls.length, 0);
    await clearParented();
    const lost = await rehearsed({ challenge: true, drop: 'push' });
    assert.equal(lost.outcome.result?.stopped, 'response-lost');
    assert.equal(lost.state.pushes, 1);
    const lostAgain = await runAliceParented({ rehearse: true, spawn: countingSpawn });
    assert.equal(lostAgain.exitCode, 1);
    assert.equal(gitCalls.length, 0);
    await clearParented();
    const cleaned = await rehearsed({ challenge: true, removeDirectory() { throw Error('cleanup'); } });
    assert.equal(cleaned.outcome.exitCode, 1);
    assert.equal(cleaned.outcome.stop, 'cleanup');
    const cleanedAgain = await runAliceParented({ rehearse: true, spawn: countingSpawn });
    assert.equal(cleanedAgain.exitCode, 1);
    assert.equal(gitCalls.length, 0);
    await clearParented();
    app = await sessions(githubProduct({ env: process.env, exclusive: true }));
    const racedReceiver = await parentedPack({ token: aliceToken, challenge: true });
    receivers.push(racedReceiver);
    const racedState = { commands: [], pushes: 0 };
    const raced = await Promise.allSettled([
      app.proveParented({ author: alice, login: 'dunalduck0', repository: aliceRepo, spawn: routeGit(racedReceiver, racedState) }),
      app.proveParented({ author: alice, login: 'dunalduck0', repository: aliceRepo, spawn: routeGit(racedReceiver, racedState) })
    ]);
    const accepted = raced.filter(item => item.status === 'fulfilled' && item.value?.ok === true);
    assert.equal(accepted.length, 1);
    assert.equal(accepted[0].value.askpass, true);
    assert.equal(accepted[0].value.fetches, 1);
    assert.equal(accepted[0].value.pushes, 1);
    assert.equal(JSON.stringify(accepted[0].value).includes(aliceToken), false);
    assert.equal(raced.filter(item => item.status === 'rejected').length, 1);
    assert.equal(racedState.pushes, 1);
    assert.equal(racedState.commands.filter(item => item.args.includes('fetch')).length, 1);
    assert.equal(refSha(racedReceiver.bare, 'refs/heads/c2/v115-probe'), accepted[0].value.sha);
    await app.close();
    app = null;
    const racedAgain = await runAliceParented({ rehearse: true, spawn: countingSpawn });
    assert.equal(racedAgain.exitCode, 1);
    assert.equal(gitCalls.length, 0);
    await clearParented();
    const closed = await rehearsed({ challenge: true });
    assert.equal(closed.outcome.exitCode, 0, closed.outcome.stop);
    assert.equal(publicLine(closed.outcome.result), closed.outcome.line);
    assert.match(closed.outcome.line, /^51274745 c2\/v115-probe [0-9a-f]{40} [0-9a-f]{40} askpass 1$/);
    assert.equal(closed.outcome.result.parent, closed.receiver.tip);
    assert.equal(closed.state.pushes, 1);
    assert.equal(closed.state.commands.filter(item => item.args.includes('fetch')).length, 1);
    assert.equal(closed.receiver.state.fetchAuth, 0);
    assert.equal(refSha(closed.receiver.bare, 'refs/heads/c2/v115-probe'), closed.outcome.result.sha);
    assert.equal(refSha(closed.receiver.bare, 'refs/heads/main'), closed.receiver.base);
    assert.equal(refSha(closed.receiver.bare, 'refs/heads/c2/v113-probe'), closed.receiver.base);
    const again = await runAliceParented({ rehearse: true, spawn: countingSpawn });
    assert.equal(again.exitCode, 1);
    assert.equal(gitCalls.length, 0);
    assert.equal((await counts(`SELECT state FROM parented_attempts WHERE author=$1`, [alice]))[0].state, 'accepted');
    assert.equal((await counts(`SELECT state FROM push_attempts WHERE author=$1`, [alice]))[0].state, 'accepted');
    assert.deepEqual(await counts(`SELECT attempt, state FROM checkout_attempts WHERE author=$1 ORDER BY attempt`, [alice]), preserved);
    assert.equal((await counts('SELECT count(*)::int AS n FROM read_attempts'))[0].n, 0);
    assert.equal((await counts('SELECT count(*)::int AS n FROM github_repairs'))[0].n, 0);
    assert.equal((await counts('SELECT count(*)::int AS n FROM repository_evidence'))[0].n, 0);
    assert.equal((await counts('SELECT count(*)::int AS n FROM browsers'))[0].n, 0);
    console.error('parented push: pass');
  } finally {
    if (app) await app.close().catch(() => {});
    for (const receiver of receivers) await receiver.close().catch(() => {});
  }
}

async function proveOpenPull() {
  const { readFileSync } = await import('node:fs');
  const { sessions, githubProduct } = await import('../src/sessions/index.js');
  const { githubPolicy, scratchRepositories } = await import('../src/identity/index.js');
  const { openStore } = await import('../src/store/index.js');
  const { deviceDouble, openPullProtocol } = await import('./device.js');
  const { publicLine, runAlicePull } = await import('./probe-pull.js');
  const alice = '51274745';
  const bob = '371530974';
  const aliceRepo = scratchRepositories.dunalduck0;
  const bobRepo = scratchRepositories.dunalduck2;
  const head = 'a51560c77551d02f0d93816a937599da1b2da8c9';
  const oldHead = 'fd15aeb796cd86d3d15f318c400e66f5e8c3f569';
  const aliceToken = `gho_${randomUUID()}`;
  const bobToken = `gho_${randomUUID()}`;
  assert.equal(docker('exec', id, 'cat', '/sys/fs/cgroup/memory.max'), '536870912');
  assert.notEqual(dbPort, '4202');
  assert.equal(readFileSync(new URL('../src/web/index.js', import.meta.url), 'utf8').includes('proveOpenPull'), false);
  assert.equal(readFileSync(new URL('../src/model/index.js', import.meta.url), 'utf8').includes('proveOpenPull'), false);
  let app;
  const servers = [];
  const originalFetch = globalThis.fetch;
  try {
    stage = 'probe pull';
    await (await connect()).end();
    const seeded = await openStore(() => {}, githubPolicy());
    await seeded.close();
    const db = await connect();
    try {
      await db.query(`INSERT INTO members(id) VALUES($1),($2)`, [alice, bob]);
      await db.query(`INSERT INTO github_accounts(login, id) VALUES('dunalduck0',$1),('dunalduck2',$2)`, [alice, bob]);
      await db.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours'),
              ($4,'dunalduck2',$5,$6, clock_timestamp() + interval '8 hours')`,
      [alice, aliceToken, randomUUID(), bob, bobToken, randomUUID()]);
      await db.query(`INSERT INTO checkout_attempts(author, attempt, state) VALUES($1,'bare','stopped'),($1,'revised','stopped')`, [alice]);
      await db.query(`INSERT INTO github_probe_attempts(author, repository, head, state, number)
        VALUES($1,$2,$3,'accepted',8)`, [alice, aliceRepo, oldHead]);
    } finally { await db.end(); }
    async function counts(sql, args = []) {
      const client = await connect();
      try { return (await client.query(sql, args)).rows; }
      finally { await client.end(); }
    }
    async function clearOpen() {
      const client = await connect();
      try { await client.query('DELETE FROM github_probe_attempts WHERE author=$1 AND head=$2', [alice, head]); }
      finally { await client.end(); }
    }
    const preserved = [
      { attempt: 'bare', state: 'stopped' },
      { attempt: 'revised', state: 'stopped' }
    ];
    let httpCalls = 0;
    globalThis.fetch = () => {
      httpCalls += 1;
      return Promise.reject(Error('must not call'));
    };
    app = await sessions(githubProduct({ env: process.env, exclusive: true }));
    async function denied(input) {
      const mark = httpCalls;
      const result = await app.proveOpenPull(input);
      assert.equal(result.denial, 'Repository denied');
      assert.equal(result.calls, 0);
      assert.equal(result.git, 0);
      assert.equal(JSON.stringify(result).includes(aliceToken), false);
      assert.equal(JSON.stringify(result).includes(bobToken), false);
      assert.equal(httpCalls, mark);
    }
    await denied({ author: alice, login: 'dunalduck0', repository: bobRepo });
    await denied({ author: alice, login: 'dunalduck2', repository: aliceRepo });
    await denied({ author: bob, login: 'dunalduck2', repository: bobRepo });
    await denied({ author: bob, login: 'dunalduck0', repository: aliceRepo });
    await denied({ author: '404404', login: 'dunalduck0', repository: aliceRepo });
    await denied({ author: '9', login: 'mallory', repository: aliceRepo });
    await assert.rejects(() => app.proveOpenPull({
      author: alice, login: 'dunalduck0', repository: aliceRepo, token: aliceToken
    }), /Repository denied/);
    await assert.rejects(() => app.proveOpenPull({
      author: alice, login: 'dunalduck0', repository: aliceRepo, api: 'http://127.0.0.1', fetch() {}, base: 'main', head: 'caller'
    }), /Repository denied/);
    assert.equal(httpCalls, 0);
    const account = await connect();
    try { await account.query('DELETE FROM github_accounts WHERE id=$1', [alice]); }
    finally { await account.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const restoreAccount = await connect();
    try { await restoreAccount.query(`INSERT INTO github_accounts(login, id) VALUES('dunalduck0',$1)`, [alice]); }
    finally { await restoreAccount.end(); }
    const missing = await connect();
    try { await missing.query('DELETE FROM github_grants WHERE author=$1', [alice]); }
    finally { await missing.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const restoreGrant = await connect();
    try {
      await restoreGrant.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours')`, [alice, aliceToken, randomUUID()]);
    } finally { await restoreGrant.end(); }
    const denial = await connect();
    try { await denial.query(`INSERT INTO github_denials(id) VALUES($1)`, [alice]); }
    finally { await denial.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const clearDenial = await connect();
    try { await clearDenial.query('DELETE FROM github_denials WHERE id=$1', [alice]); }
    finally { await clearDenial.end(); }
    const revoked = await connect();
    try { await revoked.query('UPDATE github_grants SET revoked=true WHERE author=$1', [alice]); }
    finally { await revoked.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const restoreRevoke = await connect();
    try { await restoreRevoke.query('UPDATE github_grants SET revoked=false WHERE author=$1', [alice]); }
    finally { await restoreRevoke.end(); }
    const member = await connect();
    try { await member.query('DELETE FROM members WHERE id=$1', [alice]); }
    finally { await member.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const restoreMember = await connect();
    try {
      await restoreMember.query('INSERT INTO members(id) VALUES($1)', [alice]);
      await restoreMember.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours')`, [alice, aliceToken, randomUUID()]);
    } finally { await restoreMember.end(); }
    const busy = await connect();
    try {
      await busy.query(`INSERT INTO sessions(session_id, creator, holder) VALUES('occupied-pull','5150','5150')`);
      await busy.query(`INSERT INTO runs(request_id, session_id, text, author, status) VALUES('occupied-pull','occupied-pull','queued work',$1,'queued')`, [alice]);
    } finally { await busy.end(); }
    await assert.rejects(() => app.proveOpenPull({
      author: alice, login: 'dunalduck0', repository: aliceRepo
    }), /Repository denied/);
    assert.equal(httpCalls, 0);
    const clearBusy = await connect();
    try {
      await clearBusy.query(`DELETE FROM runs WHERE request_id='occupied-pull'`);
      await clearBusy.query(`DELETE FROM sessions WHERE session_id='occupied-pull'`);
    } finally { await clearBusy.end(); }
    await app.close();
    app = null;
    globalThis.fetch = originalFetch;
    const constructed = [];
    const factory = await sessions(githubProduct({
      env: process.env, exclusive: true, factory: () => { constructed.push('sdk'); throw Error('sdk'); }
    }));
    try {
      await assert.rejects(() => factory.proveOpenPull({
        author: alice, login: 'dunalduck0', repository: aliceRepo
      }), /Repository denied/);
      assert.equal(constructed.length, 0);
    } finally { await factory.close(); }
    const lostStore = await sessions(githubProduct({ env: process.env, exclusive: true }));
    await lostStore.close();
    await assert.rejects(() => lostStore.proveOpenPull({
      author: alice, login: 'dunalduck0', repository: aliceRepo
    }), /Unavailable|Repository denied/);
    function listed(defaultBranch = 'release') {
      return {
        defaultBranch,
        pulls: new Map([[aliceRepo, [{
          number: 4, state: 'open', title: 'other',
          head: { ref: 'topic', sha: 'b'.repeat(40), repo: { full_name: aliceRepo } },
          base: { ref: 'topic', repo: { full_name: aliceRepo, default_branch: defaultBranch } }
        }]]])
      };
    }
    async function withGitHub(state, fn) {
      const doubled = deviceDouble(openPullProtocol(state));
      servers.push(doubled);
      const base = await doubled.listen();
      globalThis.fetch = (url, init) => {
        const parsed = new URL(url);
        if (parsed.origin !== 'https://api.github.com') return Promise.reject(Error('origin'));
        return originalFetch(`${base}${parsed.pathname}${parsed.search}`, init);
      };
      try { return await fn(doubled); }
      finally { globalThis.fetch = originalFetch; }
    }
    assert.equal(publicLine({
      ok: true, git: 0, observed: 'created', number: 1, repository: aliceRepo,
      branch: 'c2/v113-probe', head: aliceToken
    }), null);
    const opened = await withGitHub(listed(), async doubled => {
      const result = await runAlicePull({ rehearse: true });
      return { result, doubled };
    });
    assert.equal(opened.result.exitCode, 0, opened.result.stop);
    assert.equal(publicLine(opened.result.result), opened.result.line);
    assert.match(opened.result.line, /^51274745 dunalduck0\/archon-lite-arena c2\/v113-probe a51560c77551d02f0d93816a937599da1b2da8c9 created \d+$/);
    assert.equal(opened.doubled.requests.filter(item => item.method === 'POST').length, 1);
    assert.equal(JSON.parse(opened.doubled.requests.at(-1).body).base, 'release');
    assert.equal(opened.doubled.requests.some(item => item.url === `/repos/${aliceRepo}`), false);
    assert.equal(JSON.stringify(opened.result).includes(aliceToken), false);
    const repeat = await withGitHub(listed(), async doubled => {
      const result = await runAlicePull({ rehearse: true });
      return { result, posts: doubled.requests.filter(item => item.method === 'POST').length };
    });
    assert.equal(repeat.result.exitCode, 0, repeat.result.stop);
    assert.match(repeat.result.line, /existing \d+$/);
    assert.equal(repeat.posts, 0);
    await clearOpen();
    app = await sessions(githubProduct({ env: process.env, exclusive: true }));
    const raced = await withGitHub(listed(), async doubled => {
      const both = await Promise.allSettled([
        app.proveOpenPull({ author: alice, login: 'dunalduck0', repository: aliceRepo }),
        app.proveOpenPull({ author: alice, login: 'dunalduck0', repository: aliceRepo })
      ]);
      return { both, posts: doubled.requests.filter(item => item.method === 'POST').length };
    });
    assert.equal(raced.posts, 1);
    assert.equal(raced.both.filter(item => item.status === 'fulfilled' && item.value?.observed === 'created').length, 1);
    assert.equal(JSON.stringify(raced.both).includes(aliceToken), false);
    await app.close();
    app = null;
    await clearOpen();
    const lost = await withGitHub({ ...listed(), drop: { method: 'POST' } }, doubled => runAlicePull({ rehearse: true }).then(result => ({ result, doubled })));
    assert.equal(lost.result.exitCode, 1);
    assert.equal(lost.result.result?.stopped, 'response-lost');
    assert.equal(lost.doubled.requests.filter(item => item.method === 'POST').length, 1);
    const follow = await withGitHub(listed(), async doubled => {
      const result = await runAlicePull({ rehearse: true });
      return { result, posts: doubled.requests.filter(item => item.method === 'POST').length, gets: doubled.requests.length };
    });
    assert.equal(follow.posts, 0);
    assert.equal(follow.gets, 0);
    assert.equal(follow.result.result?.observed, 'outstanding');
    const quiet = await withGitHub(listed(), doubled => runAlicePull({ rehearse: true, listOnly: true }).then(result => ({ result, doubled })));
    assert.equal(quiet.result.result?.observed, 'outstanding');
    assert.equal(quiet.doubled.requests.some(item => item.method === 'POST'), false);
    const visible = await withGitHub({
      pulls: new Map([[aliceRepo, [{
        number: 11, state: 'closed', title: 'old',
        head: { ref: 'c2/v113-probe', sha: head, repo: { full_name: aliceRepo } },
        base: { ref: 'release', repo: { full_name: aliceRepo, default_branch: 'release' } }
      }]]])
    }, doubled => runAlicePull({ rehearse: true, listOnly: true }).then(result => ({ result, doubled })));
    assert.equal(visible.result.exitCode, 0, visible.result.stop);
    assert.match(visible.result.line, /reconciled 11$/);
    assert.equal(visible.doubled.requests.some(item => item.method === 'POST'), false);
    await clearOpen();
    const unauthorized = await withGitHub({ ...listed(), forceStatus: 401 }, doubled => runAlicePull({ rehearse: true }).then(result => ({ result, doubled })));
    assert.equal(unauthorized.result.result?.signIn, true);
    assert.equal(unauthorized.result.result?.status, 401);
    assert.match(unauthorized.result.stop, /sign-in 401$/);
    assert.equal(unauthorized.doubled.requests.some(item => item.method === 'POST'), false);
    assert.equal(JSON.stringify(unauthorized.result).includes(aliceToken), false);
    const unauthorizedAgain = await withGitHub(listed(), async doubled => {
      const result = await runAlicePull({ rehearse: true });
      return { result, gets: doubled.requests.length };
    });
    assert.equal(unauthorizedAgain.gets, 0);
    assert.equal(unauthorizedAgain.result.result?.observed, 'outstanding');
    assert.equal(unauthorizedAgain.result.result?.signIn, false);
    await clearOpen();
    const rejected = await withGitHub({ ...listed(), reject: 422 }, doubled => runAlicePull({ rehearse: true }).then(result => ({ result, doubled })));
    assert.equal(rejected.result.result?.status, 422);
    assert.equal(rejected.result.result?.signIn, false);
    assert.equal(rejected.doubled.requests.filter(item => item.method === 'POST').length, 1);
    const rejectedAgain = await withGitHub(listed(), async doubled => ({
      result: await runAlicePull({ rehearse: true }),
      posts: doubled.requests.filter(item => item.method === 'POST').length
    }));
    assert.equal(rejectedAgain.posts, 0);
    await clearOpen();
    const mismatched = await withGitHub({ ...listed(), sha: { [aliceRepo]: 'e'.repeat(40) } }, doubled => runAlicePull({ rehearse: true }).then(result => ({ result, doubled })));
    assert.equal(mismatched.result.result?.stopped, 'mismatch');
    assert.equal(mismatched.result.result?.blocker, true);
    assert.equal(mismatched.doubled.requests.filter(item => item.method === 'POST').length, 1);
    const mismatchedAgain = await withGitHub(listed(), async doubled => {
      await runAlicePull({ rehearse: true });
      return doubled.requests.filter(item => item.method === 'POST').length;
    });
    assert.equal(mismatchedAgain, 0);
    await clearOpen();
    const cleaned = await withGitHub(listed(), () => runAlicePull({ rehearse: true, failCleanup: true }));
    assert.equal(cleaned.exitCode, 1);
    assert.equal(cleaned.stop, 'cleanup');
    assert.equal(JSON.stringify(cleaned).includes(aliceToken), false);
    const cleanedAgain = await withGitHub(listed(), async doubled => {
      await runAlicePull({ rehearse: true });
      return doubled.requests.filter(item => item.method === 'POST').length;
    });
    assert.equal(cleanedAgain, 0);
    assert.deepEqual(await counts(`SELECT attempt, state FROM checkout_attempts WHERE author=$1 ORDER BY attempt`, [alice]), preserved);
    assert.equal((await counts(`SELECT number, state FROM github_probe_attempts WHERE author=$1 AND head=$2`, [alice, oldHead]))[0].number, 8);
    assert.equal((await counts('SELECT count(*)::int AS n FROM push_attempts'))[0].n, 0);
    assert.equal((await counts('SELECT count(*)::int AS n FROM read_attempts'))[0].n, 0);
    assert.equal((await counts('SELECT count(*)::int AS n FROM github_repairs'))[0].n, 0);
    assert.equal((await counts('SELECT count(*)::int AS n FROM repository_evidence'))[0].n, 0);
    console.error('probe pull: pass');
  } finally {
    globalThis.fetch = originalFetch;
    if (app) await app.close().catch(() => {});
    for (const server of servers) await server.close().catch(() => {});
  }
}

async function proveParentedPull() {
  const { readFileSync } = await import('node:fs');
  const { sessions, githubProduct } = await import('../src/sessions/index.js');
  const { githubPolicy, scratchRepositories } = await import('../src/identity/index.js');
  const { openStore } = await import('../src/store/index.js');
  const { acceptProbeAttempt } = await import('../src/store/access.js');
  const { deviceDouble, openPullProtocol } = await import('./device.js');
  const { publicLine, runAliceParentedPull } = await import('./probe-parented-pull.js');
  const alice = '51274745';
  const bob = '371530974';
  const aliceRepo = scratchRepositories.dunalduck0;
  const bobRepo = scratchRepositories.dunalduck2;
  const head = 'cc04307d00ff51b0973c8a08786ac66c7e94b86e';
  const branch = 'c2/v115-probe';
  const priorHead = 'a51560c77551d02f0d93816a937599da1b2da8c9';
  const oldHead = 'fd15aeb796cd86d3d15f318c400e66f5e8c3f569';
  const binding = { repository: aliceRepo, branch, head };
  const aliceToken = `gho_${randomUUID()}`;
  const bobToken = `gho_${randomUUID()}`;
  assert.equal(docker('exec', id, 'cat', '/sys/fs/cgroup/memory.max'), '536870912');
  assert.notEqual(dbPort, '4202');
  assert.equal(readFileSync(new URL('../src/web/index.js', import.meta.url), 'utf8').includes('proveParentedPull'), false);
  assert.equal(readFileSync(new URL('../src/model/index.js', import.meta.url), 'utf8').includes('proveParentedPull'), false);
  let app;
  const servers = [];
  const originalFetch = globalThis.fetch;
  try {
    stage = 'parented pull';
    await (await connect()).end();
    const seeded = await openStore(() => {}, githubPolicy());
    await seeded.close();
    const db = await connect();
    try {
      await db.query(`INSERT INTO members(id) VALUES($1),($2)`, [alice, bob]);
      await db.query(`INSERT INTO github_accounts(login, id) VALUES('dunalduck0',$1),('dunalduck2',$2)`, [alice, bob]);
      await db.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours'),
              ($4,'dunalduck2',$5,$6, clock_timestamp() + interval '8 hours')`,
      [alice, aliceToken, randomUUID(), bob, bobToken, randomUUID()]);
      await db.query(`INSERT INTO checkout_attempts(author, attempt, state) VALUES($1,'bare','stopped'),($1,'revised','stopped')`, [alice]);
      await db.query(`INSERT INTO github_probe_attempts(author, repository, head, state, number)
        VALUES($1,$2,$3,'accepted',8)`, [alice, aliceRepo, oldHead]);
      await db.query(`INSERT INTO github_probe_attempts(author, repository, head, state)
        VALUES($1,$2,$3,'unresolved')`, [alice, aliceRepo, priorHead]);
      await db.query(`INSERT INTO push_attempts(author, state) VALUES($1,'accepted')`, [alice]);
      await db.query(`INSERT INTO parented_attempts(author, state) VALUES($1,'accepted')`, [alice]);
      await acceptProbeAttempt(db, alice, aliceRepo, head, 3);
      await acceptProbeAttempt(db, alice, aliceRepo, head, 9);
      assert.equal((await db.query(`SELECT number FROM github_probe_attempts WHERE author=$1 AND head=$2`, [alice, head])).rows[0].number, 3);
      await db.query('DELETE FROM github_probe_attempts WHERE author=$1 AND head=$2', [alice, head]);
    } finally { await db.end(); }
    async function counts(sql, args = []) {
      const client = await connect();
      try { return (await client.query(sql, args)).rows; }
      finally { await client.end(); }
    }
    async function clearOpen() {
      const client = await connect();
      try { await client.query('DELETE FROM github_probe_attempts WHERE author=$1 AND head=$2', [alice, head]); }
      finally { await client.end(); }
    }
    let httpCalls = 0;
    globalThis.fetch = () => {
      httpCalls += 1;
      return Promise.reject(Error('must not call'));
    };
    app = await sessions(githubProduct({ env: process.env, exclusive: true }));
    async function denied(input) {
      const mark = httpCalls;
      const result = await app.proveParentedPull(input);
      assert.equal(result.denial, 'Repository denied');
      assert.equal(result.calls, 0);
      assert.equal(result.git, 0);
      assert.equal(JSON.stringify(result).includes(aliceToken), false);
      assert.equal(JSON.stringify(result).includes(bobToken), false);
      assert.equal(httpCalls, mark);
    }
    await denied({ author: alice, login: 'dunalduck0', repository: bobRepo });
    await denied({ author: alice, login: 'dunalduck2', repository: aliceRepo });
    await denied({ author: bob, login: 'dunalduck2', repository: bobRepo });
    await denied({ author: bob, login: 'dunalduck0', repository: aliceRepo });
    await assert.rejects(() => app.proveParentedPull({
      author: alice, login: 'dunalduck0', repository: aliceRepo, api: 'http://127.0.0.1', fetch() {}, base: 'main', head: 'caller'
    }), /Repository denied/);
    assert.equal(httpCalls, 0);
    const missing = await connect();
    try { await missing.query('DELETE FROM github_grants WHERE author=$1', [alice]); }
    finally { await missing.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const restoreGrant = await connect();
    try {
      await restoreGrant.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours')`, [alice, aliceToken, randomUUID()]);
    } finally { await restoreGrant.end(); }
    const revoked = await connect();
    try { await revoked.query('UPDATE github_grants SET revoked=true WHERE author=$1', [alice]); }
    finally { await revoked.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const restoreRevoke = await connect();
    try { await restoreRevoke.query('UPDATE github_grants SET revoked=false WHERE author=$1', [alice]); }
    finally { await restoreRevoke.end(); }
    await app.close();
    app = null;
    globalThis.fetch = originalFetch;
    const constructed = [];
    const factory = await sessions(githubProduct({
      env: process.env, exclusive: true, factory: () => { constructed.push('sdk'); throw Error('sdk'); }
    }));
    try {
      await assert.rejects(() => factory.proveParentedPull({
        author: alice, login: 'dunalduck0', repository: aliceRepo
      }), /Repository denied/);
      assert.equal(constructed.length, 0);
    } finally { await factory.close(); }
    function listed(defaultBranch = 'release') {
      return {
        defaultBranch,
        pulls: new Map([[aliceRepo, [{
          number: 4, state: 'open', title: 'other',
          head: { ref: 'topic', sha: 'b'.repeat(40), repo: { full_name: aliceRepo } },
          base: { ref: 'topic', repo: { full_name: aliceRepo, default_branch: defaultBranch } }
        }]]])
      };
    }
    async function withGitHub(state, fn) {
      const doubled = deviceDouble(openPullProtocol({ ...state, binding }));
      servers.push(doubled);
      const base = await doubled.listen();
      globalThis.fetch = (url, init) => {
        const parsed = new URL(url);
        if (parsed.origin !== 'https://api.github.com') return Promise.reject(Error('origin'));
        return originalFetch(`${base}${parsed.pathname}${parsed.search}`, init);
      };
      try { return await fn(doubled); }
      finally { globalThis.fetch = originalFetch; }
    }
    const opened = await withGitHub(listed(), async doubled => ({
      result: await runAliceParentedPull({ rehearse: true }), doubled
    }));
    assert.equal(opened.result.exitCode, 0, opened.result.stop);
    assert.equal(publicLine(opened.result.result), opened.result.line);
    assert.match(opened.result.line, /^51274745 dunalduck0\/archon-lite-arena c2\/v115-probe cc04307d00ff51b0973c8a08786ac66c7e94b86e created \d+$/);
    assert.equal(opened.doubled.requests.filter(item => item.method === 'POST').length, 1);
    assert.deepEqual(JSON.parse(opened.doubled.requests.at(-1).body), {
      title: 'c2 v1.16 probe', body: 'archon-lite c2 v1.16 probe', head: branch, base: 'release'
    });
    assert.equal(opened.doubled.requests.some(item => item.url.includes('/login/')), false);
    assert.equal(JSON.stringify(opened.result).includes(aliceToken), false);
    const repeat = await withGitHub(listed(), async doubled => ({
      result: await runAliceParentedPull({ rehearse: true }),
      posts: doubled.requests.filter(item => item.method === 'POST').length
    }));
    assert.equal(repeat.result.exitCode, 0, repeat.result.stop);
    assert.match(repeat.result.line, /existing \d+$/);
    assert.equal(repeat.posts, 0);
    await clearOpen();
    app = await sessions(githubProduct({ env: process.env, exclusive: true }));
    const raced = await withGitHub(listed(), async doubled => ({
      both: await Promise.allSettled([
        app.proveParentedPull({ author: alice, login: 'dunalduck0', repository: aliceRepo }),
        app.proveParentedPull({ author: alice, login: 'dunalduck0', repository: aliceRepo })
      ]),
      posts: doubled.requests.filter(item => item.method === 'POST').length
    }));
    assert.equal(raced.posts, 1);
    assert.equal(raced.both.filter(item => item.status === 'fulfilled' && item.value?.observed === 'created').length, 1);
    assert.equal(JSON.stringify(raced.both).includes(aliceToken), false);
    await app.close();
    app = null;
    await clearOpen();
    const lost = await withGitHub({ ...listed(), drop: { method: 'POST' } }, doubled => runAliceParentedPull({ rehearse: true }).then(result => ({ result, doubled })));
    assert.equal(lost.result.exitCode, 1);
    assert.equal(lost.result.result?.stopped, 'response-lost');
    assert.equal(lost.doubled.requests.filter(item => item.method === 'POST').length, 1);
    const quiet = await withGitHub({ pulls: new Map([[aliceRepo, []]]) }, doubled => runAliceParentedPull({ rehearse: true, listOnly: true }).then(result => ({ result, doubled })));
    assert.equal(quiet.result.result?.observed, 'outstanding');
    assert.equal(quiet.doubled.requests.some(item => item.method === 'POST'), false);
    const visible = await withGitHub({
      pulls: new Map([[aliceRepo, [{
        number: 11, state: 'closed', title: 'old',
        head: { ref: branch, sha: head, repo: { full_name: aliceRepo } },
        base: { ref: 'release', repo: { full_name: aliceRepo, default_branch: 'release' } }
      }]]])
    }, doubled => runAliceParentedPull({ rehearse: true, listOnly: true }).then(result => ({ result, doubled })));
    assert.equal(visible.result.exitCode, 0, visible.result.stop);
    assert.match(visible.result.line, /reconciled 11$/);
    assert.equal(visible.doubled.requests.some(item => item.method === 'POST'), false);
    await clearOpen();
    const unauthorized = await withGitHub({ ...listed(), forceStatus: 401 }, doubled => runAliceParentedPull({ rehearse: true }).then(result => ({ result, doubled })));
    assert.equal(unauthorized.result.result?.signIn, true);
    assert.equal(unauthorized.result.result?.status, 401);
    assert.equal(unauthorized.doubled.requests.some(item => item.method === 'POST'), false);
    const unauthorizedAgain = await withGitHub(listed(), async doubled => ({
      result: await runAliceParentedPull({ rehearse: true }),
      gets: doubled.requests.length
    }));
    assert.equal(unauthorizedAgain.gets, 0);
    assert.equal(unauthorizedAgain.result.result?.signIn, false);
    await clearOpen();
    const forbidden = await withGitHub({ ...listed(), forceStatus: 403 }, doubled => runAliceParentedPull({ rehearse: true }).then(result => ({ result, doubled })));
    assert.equal(forbidden.result.result?.status, 403);
    assert.equal(forbidden.result.result?.signIn, false);
    assert.equal(forbidden.doubled.requests.some(item => item.method === 'POST'), false);
    await clearOpen();
    const rejected = await withGitHub({ ...listed(), reject: 422 }, doubled => runAliceParentedPull({ rehearse: true }).then(result => ({ result, doubled })));
    assert.equal(rejected.result.result?.status, 422);
    assert.equal(rejected.result.result?.signIn, false);
    assert.equal(rejected.doubled.requests.filter(item => item.method === 'POST').length, 1);
    const rejectedAgain = await withGitHub(listed(), async doubled => {
      await runAliceParentedPull({ rehearse: true });
      return { posts: doubled.requests.filter(item => item.method === 'POST').length };
    });
    assert.equal(rejectedAgain.posts, 0);
    await clearOpen();
    const mismatched = await withGitHub({ ...listed(), sha: { [aliceRepo]: 'e'.repeat(40) } }, doubled => runAliceParentedPull({ rehearse: true }).then(result => ({ result, doubled })));
    assert.equal(mismatched.result.result?.stopped, 'mismatch');
    assert.equal(mismatched.result.result?.blocker, true);
    assert.equal(mismatched.doubled.requests.filter(item => item.method === 'POST').length, 1);
    await clearOpen();
    const blocked = await withGitHub({ ref: '0'.repeat(40) }, doubled => runAliceParentedPull({ rehearse: true }).then(result => ({ result, doubled })));
    assert.equal(blocked.result.result?.blocker, true);
    assert.equal(blocked.doubled.requests.some(item => item.method === 'POST'), false);
    await clearOpen();
    const cleaned = await withGitHub(listed(), () => runAliceParentedPull({ rehearse: true, failCleanup: true }));
    assert.equal(cleaned.exitCode, 1);
    assert.equal(cleaned.stop, 'cleanup');
    assert.equal(JSON.stringify(cleaned).includes(aliceToken), false);
    const cleanedAgain = await withGitHub(listed(), async doubled => {
      await runAliceParentedPull({ rehearse: true });
      return doubled.requests.filter(item => item.method === 'POST').length;
    });
    assert.equal(cleanedAgain, 0);
    const overridden = await runAliceParentedPull({ rehearse: true, api: 'http://127.0.0.1:9', base: 'main' });
    assert.equal(overridden.exitCode, 1);
    assert.equal(overridden.stop, 'unavailable');
    assert.deepEqual(await counts(`SELECT attempt, state FROM checkout_attempts WHERE author=$1 ORDER BY attempt`, [alice]), [
      { attempt: 'bare', state: 'stopped' },
      { attempt: 'revised', state: 'stopped' }
    ]);
    assert.equal((await counts(`SELECT state FROM github_probe_attempts WHERE author=$1 AND head=$2`, [alice, priorHead]))[0].state, 'unresolved');
    assert.equal((await counts(`SELECT number FROM github_probe_attempts WHERE author=$1 AND head=$2`, [alice, oldHead]))[0].number, 8);
    assert.equal((await counts(`SELECT state FROM push_attempts WHERE author=$1`, [alice]))[0].state, 'accepted');
    assert.equal((await counts(`SELECT state FROM parented_attempts WHERE author=$1`, [alice]))[0].state, 'accepted');
    console.error('parented pull: pass');
  } finally {
    globalThis.fetch = originalFetch;
    if (app) await app.close().catch(() => {});
    for (const server of servers) await server.close().catch(() => {});
  }
}

async function proveFailedCheck() {
  const { readFileSync } = await import('node:fs');
  const { sessions, githubProduct } = await import('../src/sessions/index.js');
  const { githubPolicy, scratchRepositories } = await import('../src/identity/index.js');
  const { openStore } = await import('../src/store/index.js');
  const { deviceDouble, mergeProtocol } = await import('./device.js');
  const alice = '51274745';
  const bob = '371530974';
  const aliceRepo = scratchRepositories.dunalduck0;
  const bobRepo = scratchRepositories.dunalduck2;
  const head = 'cc04307d00ff51b0973c8a08786ac66c7e94b86e';
  const branch = 'c2/v115-probe';
  const priorHead = 'a51560c77551d02f0d93816a937599da1b2da8c9';
  const oldHead = 'fd15aeb796cd86d3d15f318c400e66f5e8c3f569';
  const checkPath = `/repos/${aliceRepo}/commits/${head}/check-runs`;
  const aliceToken = `gho_${randomUUID()}`;
  const bobToken = `gho_${randomUUID()}`;
  const tokenHash = value => createHash('sha256').update(value).digest('hex');
  const aliceHash = tokenHash(aliceToken);
  assert.equal(docker('exec', id, 'cat', '/sys/fs/cgroup/memory.max'), '536870912');
  assert.notEqual(dbPort, '4202');
  assert.equal(readFileSync(new URL('../src/web/index.js', import.meta.url), 'utf8').includes('proveFailedCheck'), false);
  assert.equal(readFileSync(new URL('../src/model/index.js', import.meta.url), 'utf8').includes('proveFailedCheck'), false);
  let app;
  const servers = [];
  const originalFetch = globalThis.fetch;
  const failure = [{
    name: 'test', status: 'completed', conclusion: 'failure', head_sha: head,
    output: { summary: aliceToken }, details_url: `http://127.0.0.1/${aliceToken}`
  }];
  try {
    stage = 'failed check';
    await (await connect()).end();
    const seeded = await openStore(() => {}, githubPolicy());
    await seeded.close();
    const db = await connect();
    try {
      await db.query(`INSERT INTO members(id) VALUES($1),($2)`, [alice, bob]);
      await db.query(`INSERT INTO github_accounts(login, id) VALUES('dunalduck0',$1),('dunalduck2',$2)`, [alice, bob]);
      await db.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours'),
              ($4,'dunalduck2',$5,$6, clock_timestamp() + interval '8 hours')`,
      [alice, aliceToken, randomUUID(), bob, bobToken, randomUUID()]);
      await db.query(`INSERT INTO checkout_attempts(author, attempt, state) VALUES($1,'bare','stopped'),($1,'revised','stopped')`, [alice]);
      await db.query(`INSERT INTO github_probe_attempts(author, repository, head, state, number)
        VALUES($1,$2,$3,'accepted',8)`, [alice, aliceRepo, oldHead]);
      await db.query(`INSERT INTO github_probe_attempts(author, repository, head, state)
        VALUES($1,$2,$3,'unresolved')`, [alice, aliceRepo, priorHead]);
      await db.query(`INSERT INTO github_probe_attempts(author, repository, head, state, number)
        VALUES($1,$2,$3,'accepted',25)`, [alice, aliceRepo, head]);
      await db.query(`INSERT INTO push_attempts(author, state) VALUES($1,'accepted')`, [alice]);
      await db.query(`INSERT INTO parented_attempts(author, state) VALUES($1,'accepted')`, [alice]);
    } finally { await db.end(); }
    async function counts(sql, args = []) {
      const client = await connect();
      try { return (await client.query(sql, args)).rows; }
      finally { await client.end(); }
    }
    let httpCalls = 0;
    globalThis.fetch = () => {
      httpCalls += 1;
      return Promise.reject(Error('must not call'));
    };
    app = await sessions(githubProduct({ env: process.env, exclusive: true }));
    async function denied(input) {
      const mark = httpCalls;
      const result = await app.proveFailedCheck(input);
      assert.equal(result.denial, 'Repository denied');
      assert.equal(result.calls, 0);
      assert.equal(result.git, 0);
      assert.equal(result.established, false);
      assert.equal(result.evidence, null);
      assert.equal(JSON.stringify(result).includes(aliceToken), false);
      assert.equal(JSON.stringify(result).includes(bobToken), false);
      assert.equal(httpCalls, mark);
    }
    await denied({ author: alice, login: 'dunalduck0', repository: bobRepo });
    await denied({ author: alice, login: 'dunalduck2', repository: aliceRepo });
    await denied({ author: bob, login: 'dunalduck2', repository: bobRepo });
    await denied({ author: bob, login: 'dunalduck0', repository: aliceRepo });
    await assert.rejects(() => app.proveFailedCheck({
      author: alice, login: 'dunalduck0', repository: aliceRepo, api: 'http://127.0.0.1', fetch() {}, token: aliceToken, head: 'caller'
    }), /Repository denied/);
    assert.equal(httpCalls, 0);
    const missing = await connect();
    try { await missing.query('DELETE FROM github_grants WHERE author=$1', [alice]); }
    finally { await missing.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const restoreGrant = await connect();
    try {
      await restoreGrant.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours')`, [alice, aliceToken, randomUUID()]);
    } finally { await restoreGrant.end(); }
    const revoked = await connect();
    try { await revoked.query('UPDATE github_grants SET revoked=true WHERE author=$1', [alice]); }
    finally { await revoked.end(); }
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    const restoreRevoke = await connect();
    try { await restoreRevoke.query('UPDATE github_grants SET revoked=false WHERE author=$1', [alice]); }
    finally { await restoreRevoke.end(); }
    await app.close();
    app = null;
    globalThis.fetch = originalFetch;
    const constructed = [];
    const factory = await sessions(githubProduct({
      env: process.env, exclusive: true, factory: () => { constructed.push('sdk'); throw Error('sdk'); }
    }));
    try {
      await assert.rejects(() => factory.proveFailedCheck({
        author: alice, login: 'dunalduck0', repository: aliceRepo
      }), /Repository denied/);
      assert.equal(constructed.length, 0);
    } finally { await factory.close(); }
    async function withGitHub(state, fn) {
      const script = mergeProtocol({
        repository: aliceRepo,
        checks: state.checks ?? { [head]: failure },
        forceStatus: state.forceStatus,
        drop: state.drop
      });
      const doubled = deviceDouble(request => state.alter?.(request) ?? script(request));
      servers.push(doubled);
      const base = await doubled.listen();
      globalThis.fetch = (url, init) => {
        const parsed = new URL(url);
        if (parsed.origin !== 'https://api.github.com') return Promise.reject(Error('origin'));
        return originalFetch(`${base}${parsed.pathname}${parsed.search}`, init);
      };
      try { return await fn(doubled); }
      finally { globalThis.fetch = originalFetch; }
    }
    app = await sessions(githubProduct({ env: process.env, exclusive: true }));
    const stopped = await withGitHub({}, async doubled => ({
      result: await app.proveFailedCheck({ author: alice, login: 'dunalduck0', repository: aliceRepo }),
      doubled
    }));
    assert.equal(stopped.doubled.requests.length, 1);
    assert.equal(stopped.doubled.requests[0].method, 'GET');
    assert.equal(stopped.doubled.requests[0].url, checkPath);
    assert.equal(stopped.doubled.requests.some(item => item.method !== 'GET'), false);
    assert.equal(stopped.result.ok, false);
    assert.equal(stopped.result.established, true);
    assert.equal(stopped.result.waiting, false);
    assert.equal(stopped.result.stopped, 'failed-check');
    assert.equal(stopped.result.disposition, 'stopped');
    assert.deepEqual(stopped.result.evidence, {
      author: alice, repository: aliceRepo, number: 25, branch, head,
      check: 'test', completion: 'completed', conclusion: 'failure', disposition: 'stopped'
    });
    assert.equal(stopped.result.actionable, false);
    assert.equal(stopped.result.review, false);
    assert.equal(stopped.result.updateBranch, false);
    assert.equal(stopped.result.merge, false);
    assert.equal(stopped.result.git, 0);
    assert.equal(stopped.result.signIn, false);
    assert.equal(JSON.stringify(stopped.result).includes(aliceToken), false);
    assert.equal(JSON.stringify(stopped.result).includes(bobToken), false);
    const waiting = await withGitHub({
      checks: { [head]: [{ name: 'test', status: 'in_progress', conclusion: null, head_sha: head }] }
    }, doubled => app.proveFailedCheck({ author: alice, login: 'dunalduck0', repository: aliceRepo }).then(result => ({ result, doubled })));
    assert.equal(waiting.doubled.requests.length, 1);
    assert.equal(waiting.result.waiting, true);
    assert.equal(waiting.result.established, false);
    assert.equal(waiting.result.disposition, 'waiting');
    assert.equal(waiting.result.evidence, null);
    assert.equal(waiting.result.ok, false);
    const unauthorized = await withGitHub({ forceStatus: 401 }, doubled => app.proveFailedCheck({
      author: alice, login: 'dunalduck0', repository: aliceRepo
    }).then(result => ({ result, doubled })));
    assert.equal(unauthorized.doubled.requests.length, 1);
    assert.equal(unauthorized.result.signIn, true);
    assert.equal(unauthorized.result.status, 401);
    assert.equal(unauthorized.result.established, false);
    assert.equal(unauthorized.result.evidence, null);
    assert.equal(unauthorized.doubled.requests.some(item => item.url.includes('/login/')), false);
    const forbidden = await withGitHub({ forceStatus: 403 }, doubled => app.proveFailedCheck({
      author: alice, login: 'dunalduck0', repository: aliceRepo
    }).then(result => ({ result, doubled })));
    assert.equal(forbidden.result.status, 403);
    assert.equal(forbidden.result.signIn, false);
    assert.equal(forbidden.result.established, false);
    const lost = await withGitHub({ drop: { method: 'GET' } }, doubled => app.proveFailedCheck({
      author: alice, login: 'dunalduck0', repository: aliceRepo
    }).then(result => ({ result, doubled })));
    assert.equal(lost.doubled.requests.length, 1);
    assert.equal(lost.result.stopped, 'response-lost');
    assert.equal(lost.result.established, false);
    assert.equal(lost.result.evidence, null);
    assert.deepEqual(await counts(`SELECT attempt, state FROM checkout_attempts WHERE author=$1 ORDER BY attempt`, [alice]), [
      { attempt: 'bare', state: 'stopped' },
      { attempt: 'revised', state: 'stopped' }
    ]);
    assert.equal((await counts(`SELECT state FROM github_probe_attempts WHERE author=$1 AND head=$2`, [alice, priorHead]))[0].state, 'unresolved');
    assert.equal((await counts(`SELECT number FROM github_probe_attempts WHERE author=$1 AND head=$2`, [alice, oldHead]))[0].number, 8);
    assert.equal((await counts(`SELECT number, state FROM github_probe_attempts WHERE author=$1 AND head=$2`, [alice, head]))[0].number, 25);
    assert.equal((await counts(`SELECT state FROM github_probe_attempts WHERE author=$1 AND head=$2`, [alice, head]))[0].state, 'accepted');
    assert.equal((await counts(`SELECT state FROM push_attempts WHERE author=$1`, [alice]))[0].state, 'accepted');
    assert.equal((await counts(`SELECT state FROM parented_attempts WHERE author=$1`, [alice]))[0].state, 'accepted');
    assert.equal((await counts('SELECT count(*)::int AS n FROM github_repairs'))[0].n, 0);
    assert.equal((await counts('SELECT count(*)::int AS n FROM github_grants'))[0].n, 2);
    assert.equal(tokenHash((await counts('SELECT token FROM github_grants WHERE author=$1', [alice]))[0].token), aliceHash);
    console.error('failed check: pass');
  } finally {
    globalThis.fetch = originalFetch;
    if (app) await app.close().catch(() => {});
    for (const server of servers) await server.close().catch(() => {});
  }
}

async function provePermission() {
  const { sessions, githubProduct } = await import('../src/sessions/index.js');
  const { githubPolicy, scratchRepositories } = await import('../src/identity/index.js');
  const { openStore } = await import('../src/store/index.js');
  const { permissionBody, permissionFile, permissionPrompt } = await import('../src/sessions/workspace-file.js');
  const { publicLine, runAlicePermission } = await import('./probe-permission.js');
  const alice = '51274745';
  const bob = '371530974';
  const aliceRepo = scratchRepositories.dunalduck0;
  const aliceToken = `gho_${randomUUID()}`;
  const bobToken = `gho_${randomUUID()}`;
  const tokenHash = value => createHash('sha256').update(value).digest('hex');
  const aliceHash = tokenHash(aliceToken);
  assert.equal(docker('exec', id, 'cat', '/sys/fs/cgroup/memory.max'), '536870912');
  assert.ok(Number(docker('exec', id, 'cat', '/sys/fs/cgroup/memory.max')) <= 1024 * 1024 * 1024);
  assert.notEqual(dbPort, '4202');
  assert.ok(Number(dbPort) >= 4203 && Number(dbPort) <= 4299);
  assert.ok(name.startsWith('c2-'));
  let app;
  const githubCalls = [];
  const gitCalls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    githubCalls.push(String(url));
    throw Error('github');
  };
  const built = { n: 0 };
  function permissionClient(behavior) {
    return () => {
      built.n += 1;
      return {
        async createSession(config) {
          assert.equal(config.tools[0].skipPermission, undefined);
          assert.equal(config.tools.some(tool => tool.name === 'read_stored_repository'), false);
          return {
            sessionId: 'permission-sdk',
            rpc: { tools: {
              async initializeAndValidate() {},
              async getCurrentMetadata() { return { tools: [{ name: 'write_workspace_file' }] }; }
            } },
            on() {},
            async abort() {},
            async sendAndWait(request) {
              assert.equal(request.prompt.includes(aliceToken), false);
              return behavior(config, request);
            }
          };
        },
        async deleteSession() {},
        async stop() {}
      };
    };
  }
  function drive(config, write = true) {
    const tool = config.tools.find(item => item.name === 'write_workspace_file');
    const pre = config.hooks.onPreToolUse({ toolName: 'write_workspace_file', toolCallId: 'fresh', toolArgs: {} });
    const decision = config.onPermissionRequest({ kind: 'custom-tool', toolName: 'write_workspace_file', toolCallId: 'fresh' });
    return { tool, pre, decision };
  }
  try {
    stage = 'permission seed';
    await (await connect()).end();
    const seeded = await openStore(() => {}, githubPolicy());
    await seeded.close();
    const db = await connect();
    try {
      await db.query(`INSERT INTO members(id) VALUES($1),($2)`, [alice, bob]);
      await db.query(`INSERT INTO github_accounts(login, id) VALUES('dunalduck0',$1),('dunalduck2',$2)`, [alice, bob]);
      await db.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours'),
              ($4,'dunalduck2',$5,$6, clock_timestamp() + interval '8 hours')`,
      [alice, aliceToken, randomUUID(), bob, bobToken, randomUUID()]);
      await db.query(`INSERT INTO copilot_tool_prompts(author, request_id, state) VALUES($1,'v19','accepted')`, [alice]);
      await db.query(`INSERT INTO stored_tool_prompts(author, request_id, state) VALUES($1,'v112','accepted')`, [alice]);
      await db.query(`INSERT INTO read_attempts(author, state) VALUES($1,'stopped')`, [alice]);
      await db.query(`INSERT INTO checkout_attempts(author, attempt, state) VALUES($1,'bare','stopped'),($1,'revised','stopped')`, [alice]);
      await db.query(`INSERT INTO push_attempts(author, state) VALUES($1,'accepted')`, [alice]);
      await db.query(`INSERT INTO parented_attempts(author, state) VALUES($1,'accepted')`, [alice]);
      await db.query(`INSERT INTO github_probe_attempts(author, repository, head, state, number)
        VALUES($1,$2,'cc04307d00ff51b0973c8a08786ac66c7e94b86e','accepted',25)`, [alice, aliceRepo]);
    } finally { await db.end(); }
    async function counts(sql, args = []) {
      const client = await connect();
      try { return (await client.query(sql, args)).rows; }
      finally { await client.end(); }
    }
    async function prior() {
      return {
        tool: await counts(`SELECT request_id, state FROM copilot_tool_prompts WHERE author=$1`, [alice]),
        stored: await counts(`SELECT request_id, state FROM stored_tool_prompts WHERE author=$1`, [alice]),
        read: await counts(`SELECT state FROM read_attempts WHERE author=$1`, [alice]),
        checkout: await counts(`SELECT attempt, state FROM checkout_attempts WHERE author=$1 ORDER BY attempt`, [alice]),
        push: await counts(`SELECT state FROM push_attempts WHERE author=$1`, [alice]),
        parented: await counts(`SELECT state FROM parented_attempts WHERE author=$1`, [alice]),
        probe: await counts(`SELECT number, state FROM github_probe_attempts WHERE author=$1`, [alice]),
        grant: tokenHash((await counts('SELECT token FROM github_grants WHERE author=$1', [alice]))[0].token)
      };
    }
    const baseline = await prior();
    const factory = (_author, options) => {
      assert.equal(options.useLoggedInUser, false);
      assert.equal(options.gitHubToken === aliceToken, true);
      assert.equal(options.gitHubToken === bobToken, false);
      return permissionClient(async config => {
        const { tool, pre, decision } = drive(config);
        assert.equal(pre.permissionDecision, 'ask');
        assert.equal(decision.kind, 'approve-once');
        await tool.handler({ path: permissionFile, content: permissionBody });
        return { data: { content: 'done' } };
      })();
    };
    app = await sessions(githubProduct({ env: process.env, exclusive: true, factory }));
    async function denied(input) {
      const mark = built.n;
      const git = gitCalls.length;
      await assert.rejects(() => app.provePermission(input), /Copilot denied/);
      assert.equal(built.n, mark);
      assert.equal(githubCalls.length, 0);
      assert.equal(gitCalls.length, git);
    }
    await denied({ author: bob, login: 'dunalduck2' });
    await denied({ author: alice, login: 'dunalduck2' });
    await denied({ author: alice, login: 'dunalduck0', repository: aliceRepo });
    await denied({ author: alice, login: 'dunalduck0', token: aliceToken, prompt: permissionPrompt, spawn() { gitCalls.push('git'); } });
    await denied({ author: alice, login: 'dunalduck0', api: 'https://api.github.com', fetch() { githubCalls.push('override'); }, grant: aliceToken });
    const missing = await connect();
    try { await missing.query('DELETE FROM github_grants WHERE author=$1', [alice]); }
    finally { await missing.end(); }
    await denied({ author: alice, login: 'dunalduck0' });
    const restoreGrant = await connect();
    try {
      await restoreGrant.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours')`, [alice, aliceToken, randomUUID()]);
    } finally { await restoreGrant.end(); }
    const revoked = await connect();
    try { await revoked.query('UPDATE github_grants SET revoked=true WHERE author=$1', [alice]); }
    finally { await revoked.end(); }
    await denied({ author: alice, login: 'dunalduck0' });
    const restoreRevoke = await connect();
    try { await restoreRevoke.query('UPDATE github_grants SET revoked=false WHERE author=$1', [alice]); }
    finally { await restoreRevoke.end(); }
    const unbound = await connect();
    try { await unbound.query(`UPDATE github_accounts SET login='other' WHERE id=$1`, [alice]); }
    finally { await unbound.end(); }
    await denied({ author: alice, login: 'dunalduck0' });
    const rebind = await connect();
    try { await rebind.query(`UPDATE github_accounts SET login='dunalduck0' WHERE id=$1`, [alice]); }
    finally { await rebind.end(); }
    assert.deepEqual(await prior(), baseline);
    async function clearClaim() {
      const client = await connect();
      try {
        await client.query('DELETE FROM permission_attempts WHERE author=$1', [alice]);
        await client.query(`UPDATE runs SET status='stopped', detached=true
          WHERE author=$1 AND NOT detached AND status IN ('queued','running','waiting','blocked')`, [alice]);
      } finally { await client.end(); }
    }
    async function sendCase(behavior, check) {
      await app.close();
      built.n = 0;
      app = await sessions(githubProduct({
        env: { ...process.env, C2_LITERALS: '["secret-canary"]' },
        exclusive: true,
        factory: (_author, options) => {
          assert.equal(options.useLoggedInUser, false);
          assert.equal(options.gitHubToken === aliceToken, true);
          return permissionClient(behavior)();
        }
      }));
      const result = await app.provePermission({ author: alice, login: 'dunalduck0' });
      assert.equal(githubCalls.length, 0);
      assert.equal(gitCalls.length, 0);
      assert.equal(JSON.stringify(result).includes(aliceToken), false);
      assert.equal(JSON.stringify(result).includes(bobToken), false);
      assert.equal(JSON.stringify(result).includes('secret-canary'), false);
      assert.equal(result.calls, 0);
      assert.equal(result.git, 0);
      await check(result);
      const again = built.n;
      await assert.rejects(() => app.provePermission({ author: alice, login: 'dunalduck0' }), /Copilot denied/);
      assert.equal(built.n, again);
      await app.close();
      app = await sessions(githubProduct({ env: process.env, exclusive: true, factory }));
      await assert.rejects(() => app.provePermission({ author: alice, login: 'dunalduck0' }), /Copilot denied/);
      assert.equal(built.n, again);
      await clearClaim();
    }
    stage = 'permission send';
    await sendCase(async config => {
      await config.tools[0].handler({ path: permissionFile, content: permissionBody });
      return { data: { content: 'done' } };
    }, result => {
      assert.equal(result.matched, false);
      assert.equal(result.reason, 'absent-callback');
      assert.equal(result.approved, 0);
      assert.equal(result.sends, 1);
    });
    await sendCase(async () => ({}), result => {
      assert.equal(result.matched, false);
      assert.equal(result.reason, 'lost');
      assert.equal(result.sends, 1);
    });
    await sendCase(async () => {
      const error = Error('private token=secret-canary');
      error.status = 401;
      throw error;
    }, result => {
      assert.equal(result.signIn, true);
      assert.equal(result.permission, 'sign-in');
      assert.equal(result.matched, false);
      assert.equal(result.reason, 'sign-in');
    });
    await sendCase(async config => {
      const { tool, pre, decision } = drive(config);
      assert.equal(pre.permissionDecision, 'ask');
      assert.equal(decision.kind, 'approve-once');
      writeFileSync(`${config.workingDirectory}/${permissionFile}`, 'wrong\n');
      await tool.handler({ path: permissionFile, content: 'wrong\n' });
      return { data: { content: permissionPrompt } };
    }, result => {
      assert.equal(result.matched, false);
      assert.equal(result.reason, 'mismatch');
      assert.equal(result.approved, 1);
      assert.equal(JSON.stringify(result).includes(permissionPrompt), false);
    });
    await app.close();
    built.n = 0;
    app = await sessions(githubProduct({ env: process.env, exclusive: true, factory }));
    stage = 'permission dispatch';
    const pair = await Promise.allSettled([
      app.provePermission({ author: alice, login: 'dunalduck0' }),
      app.provePermission({ author: alice, login: 'dunalduck0' })
    ]);
    const accepted = pair.filter(item => item.status === 'fulfilled' && item.value.matched === true);
    assert.equal(accepted.length, 1);
    assert.equal(accepted[0].value.sends, 1);
    assert.equal(accepted[0].value.clients, 1);
    assert.equal(accepted[0].value.approved, 1);
    assert.equal(accepted[0].value.invocations, 1);
    assert.equal(accepted[0].value.permission, 'approve-once');
    assert.equal(accepted[0].value.asked, true);
    assert.equal(accepted[0].value.calls, 0);
    assert.equal(accepted[0].value.git, 0);
    assert.equal(pair.filter(item => item.status === 'rejected').length, 1);
    assert.equal(built.n, 1);
    assert.equal((await counts(`SELECT state FROM permission_attempts WHERE author=$1`, [alice]))[0].state, 'accepted');
    assert.deepEqual(await prior(), baseline);
    await app.close();
    app = await sessions(githubProduct({ env: process.env, exclusive: true, factory }));
    await assert.rejects(() => app.provePermission({ author: alice, login: 'dunalduck0' }), /Copilot denied/);
    assert.equal(built.n, 1);
    await app.close();
    app = null;
    const queued = await connect();
    try {
      await queued.query(`INSERT INTO sessions(session_id, creator, holder) VALUES('permission-queue',$1,$1),('ordinary-queue',$1,$1)`, [alice]);
      await queued.query(`INSERT INTO runs(request_id, session_id, text, author, status)
        VALUES('permission-queue','permission-queue',$2,$1,'stopped'),
              ('ordinary-queue','ordinary-queue','ordinary',$1,'queued')`, [alice, permissionPrompt]);
      await queued.query(`UPDATE permission_attempts SET request_id='permission-queue' WHERE author=$1`, [alice]);
    } finally { await queued.end(); }
    const queue = await openStore(() => {}, githubPolicy());
    try {
      const claimed = await queue.claim(1);
      assert.equal(claimed.requestId, 'ordinary-queue');
      await assert.rejects(() => queue.control(alice, { requestId: 'permission-queue', version: 0, action: 'resume' }), /Conflict/);
    } finally { await queue.close(); }
    const releaseQueue = await connect();
    try {
      await releaseQueue.query(`DELETE FROM runs WHERE request_id='permission-queue'`);
      await releaseQueue.query(`DELETE FROM sessions WHERE session_id='permission-queue'`);
    } finally { await releaseQueue.end(); }
    await clearClaim();
    app = null;
    built.n = 0;
    stage = 'permission rehearsal';
    const safe = await runAlicePermission({ rehearse: true, factory });
    assert.equal(safe.exitCode, 0);
    assert.equal(safe.line, `${alice} ask 1 0 1 approve-once match`);
    assert.equal(publicLine(safe.result), safe.line);
    assert.equal(safe.line.includes(aliceToken), false);
    assert.equal(JSON.stringify(safe).includes('secret-canary'), false);
    const repeat = await runAlicePermission({ rehearse: true, factory });
    assert.equal(repeat.exitCode, 1);
    assert.equal(repeat.line, null);
    assert.equal(built.n, 1);
    const dirty = await runAlicePermission({ rehearse: true, factory, token: aliceToken });
    assert.equal(dirty.exitCode, 1);
    assert.equal(dirty.stop, 'unavailable');
    assert.equal(built.n, 1);
    await clearClaim();
    const stopped = await runAlicePermission({
      rehearse: true,
      failCleanup: true,
      factory: () => { throw Error('must not send'); }
    });
    assert.equal(stopped.exitCode, 1);
    assert.equal(stopped.stop, 'cleanup');
    assert.equal(JSON.stringify(stopped).includes(aliceToken), false);
    console.error('permission: pass');
  } finally {
    globalThis.fetch = originalFetch;
    if (app) await app.close().catch(() => {});
  }
}

async function proveShared() {
  const { sessions, githubProduct } = await import('../src/sessions/index.js');
  const { githubPolicy } = await import('../src/identity/index.js');
  const { openStore } = await import('../src/store/index.js');
  const { sharedBody, sharedPrompt, toolName } = await import('../src/sessions/shared-entry.js');
  const { publicLine, runAliceShared } = await import('./probe-shared.js');
  const alice = '51274745';
  const bob = '371530974';
  const aliceToken = `gho_${randomUUID()}`;
  const bobToken = `gho_${randomUUID()}`;
  const tokenHash = value => createHash('sha256').update(value).digest('hex');
  assert.equal(journal.sharedBody, sharedBody);
  assert.equal(docker('exec', id, 'cat', '/sys/fs/cgroup/memory.max'), '536870912');
  assert.ok(Number(docker('exec', id, 'cat', '/sys/fs/cgroup/memory.max')) <= 1024 * 1024 * 1024);
  assert.notEqual(dbPort, '4202');
  assert.ok(Number(dbPort) >= 4203 && Number(dbPort) <= 4299);
  assert.ok(name.startsWith('c2-'));
  let app;
  const githubCalls = [];
  const gitCalls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    githubCalls.push(String(url));
    throw Error('github');
  };
  const built = { n: 0 };
  let lastConfig;
  function sharedClient(behavior) {
    return () => {
      built.n += 1;
      return {
        async createSession(config) {
          lastConfig = config;
          assert.equal(config.tools[0].name, toolName);
          assert.equal(config.tools[0].skipPermission, undefined);
          assert.equal(Object.hasOwn(config, 'skipPermission'), false);
          assert.deepEqual(config.tools[0].parameters.properties, {});
          assert.equal(config.tools.some(tool => tool.name !== toolName), false);
          return {
            sessionId: 'shared-sdk',
            rpc: { tools: {
              async initializeAndValidate() {},
              async getCurrentMetadata() { return { tools: [{ name: toolName }] }; }
            } },
            on() {},
            async abort() {},
            async sendAndWait(request) {
              assert.equal(request.prompt.includes(aliceToken), false);
              assert.equal(request.prompt.includes(bobToken), false);
              return behavior(config, request);
            }
          };
        },
        async deleteSession() {},
        async stop() {}
      };
    };
  }
  const admit = author => {
    if (author !== alice && author !== bob) throw Error('Unauthorized');
    return author;
  };
  try {
    stage = 'shared seed';
    await (await connect()).end();
    const seeded = await openStore(() => {}, githubPolicy());
    await seeded.close();
    const db = await connect();
    try {
      await db.query(`INSERT INTO members(id) VALUES($1),($2)`, [alice, bob]);
      await db.query(`INSERT INTO github_accounts(login, id) VALUES('dunalduck0',$1),('dunalduck2',$2)`, [alice, bob]);
      await db.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours'),
              ($4,'dunalduck2',$5,$6, clock_timestamp() + interval '8 hours')`,
      [alice, aliceToken, randomUUID(), bob, bobToken, randomUUID()]);
      await db.query(`INSERT INTO copilot_tool_prompts(author, request_id, state) VALUES($1,'v19','accepted')`, [alice]);
      await db.query(`INSERT INTO stored_tool_prompts(author, request_id, state) VALUES($1,'v112','accepted')`, [alice]);
      await db.query(`INSERT INTO permission_attempts(author, request_id, state) VALUES($1,'v118','accepted')`, [alice]);
      await db.query(`INSERT INTO read_attempts(author, state) VALUES($1,'stopped')`, [alice]);
      await db.query(`INSERT INTO checkout_attempts(author, attempt, state) VALUES($1,'bare','stopped'),($1,'revised','stopped')`, [alice]);
      await db.query(`INSERT INTO push_attempts(author, state) VALUES($1,'accepted')`, [alice]);
      await db.query(`INSERT INTO parented_attempts(author, state) VALUES($1,'accepted')`, [alice]);
      await db.query(`INSERT INTO sessions(session_id, creator, holder) VALUES('bob-session',$1,$1)`, [bob]);
      await db.query(`INSERT INTO runs(request_id, session_id, text, author, status, detached)
        VALUES('bob-run','bob-session','bob note',$1,'finished',true)`, [bob]);
      await db.query(`INSERT INTO memory(id, text, author, request_id) VALUES('bob-memory',$2,$1,'bob-run')`, [bob, 'bob other entry\n']);
    } finally { await db.end(); }
    async function counts(sql, args = []) {
      const client = await connect();
      try { return (await client.query(sql, args)).rows; }
      finally { await client.end(); }
    }
    async function memoryRows(author) {
      return counts(`SELECT id, text, author, request_id AS "runId" FROM memory WHERE author=$1 ORDER BY id`, [author]);
    }
    async function prior() {
      return {
        tool: await counts(`SELECT request_id, state FROM copilot_tool_prompts WHERE author=$1`, [alice]),
        stored: await counts(`SELECT request_id, state FROM stored_tool_prompts WHERE author=$1`, [alice]),
        permission: await counts(`SELECT request_id, state FROM permission_attempts WHERE author=$1`, [alice]),
        read: await counts(`SELECT state FROM read_attempts WHERE author=$1`, [alice]),
        checkout: await counts(`SELECT attempt, state FROM checkout_attempts WHERE author=$1 ORDER BY attempt`, [alice]),
        push: await counts(`SELECT state FROM push_attempts WHERE author=$1`, [alice]),
        parented: await counts(`SELECT state FROM parented_attempts WHERE author=$1`, [alice]),
        grant: tokenHash((await counts('SELECT token FROM github_grants WHERE author=$1', [alice]))[0].token),
        bob: await memoryRows(bob)
      };
    }
    const baseline = await prior();
    const factory = (_author, options) => {
      assert.equal(options.useLoggedInUser, false);
      assert.equal(options.gitHubToken === aliceToken, true);
      assert.equal(options.gitHubToken === bobToken, false);
      return sharedClient(async config => {
        const before = (await counts(`SELECT status, version, request_id AS "runId" FROM runs
          WHERE author=$1 AND status='running'`, [alice]))[0];
        const holder = (await counts(`SELECT holder FROM sessions s JOIN runs r USING(session_id)
          WHERE r.request_id=$1`, [before.runId]))[0].holder;
        assert.equal(config.hooks.onPreToolUse({ toolName, toolCallId: 'fresh' }).permissionDecision, 'ask');
        assert.equal(config.onPermissionRequest({
          kind: 'custom-tool', toolName, toolCallId: 'fresh'
        }).kind, 'approve-once');
        const returned = await config.tools[0].handler({});
        const after = (await counts(`SELECT status, version FROM runs WHERE request_id=$1`, [before.runId]))[0];
        const listed = await counts(`SELECT m.id, m.text, m.author, m.request_id AS "runId"
          FROM memory m WHERE m.author=$1 AND m.request_id=$2 AND strpos(lower(m.text), lower($3))>0`,
        [alice, before.runId, '']);
        const others = await counts(`SELECT author FROM memory WHERE author<>$1 AND request_id=$2`, [alice, before.runId]);
        assert.equal(after.status, 'running');
        assert.equal(after.version, before.version);
        assert.equal(holder, alice);
        assert.equal(returned.text, sharedBody);
        assert.equal(returned.author, alice);
        assert.equal(returned.runId, before.runId);
        assert.equal(listed.length, 1);
        assert.equal(others.length, 0);
        assert.equal(listed[0].id, returned.id);
        assert.equal(listed[0].text, returned.text);
        assert.equal(listed[0].runId, returned.runId);
        assert.equal(JSON.stringify(returned).includes(aliceToken), false);
        assert.equal((await memoryRows(alice)).filter(row => row.runId === before.runId).length, 1);
        return { data: { content: 'done' } };
      })();
    };
    app = await sessions(githubProduct({ env: process.env, exclusive: true, factory }));
    async function denied(input) {
      const mark = built.n;
      const git = gitCalls.length;
      const rows = (await memoryRows(alice)).length;
      await assert.rejects(() => app.proveShared(input), /Copilot denied/);
      assert.equal(built.n, mark);
      assert.equal(githubCalls.length, 0);
      assert.equal(gitCalls.length, git);
      assert.equal((await memoryRows(alice)).length, rows);
    }
    await denied({ author: bob, login: 'dunalduck2' });
    await denied({ author: alice, login: 'dunalduck2' });
    await denied({ author: '999', login: 'dunalduck0' });
    await denied({ author: alice, login: 'dunalduck0', repository: 'dunalduck0/archon-lite-arena' });
    await denied({ author: alice, login: 'dunalduck0', token: aliceToken, prompt: sharedPrompt, spawn() { gitCalls.push('git'); } });
    await denied({ author: alice, login: 'dunalduck0', api: 'https://api.github.com', fetch() { githubCalls.push('override'); }, grant: aliceToken });
    const missing = await connect();
    try { await missing.query('DELETE FROM github_grants WHERE author=$1', [alice]); }
    finally { await missing.end(); }
    await denied({ author: alice, login: 'dunalduck0' });
    const restoreGrant = await connect();
    try {
      await restoreGrant.query(`INSERT INTO github_grants(author, login, token, version, expires_at)
        VALUES($1,'dunalduck0',$2,$3, clock_timestamp() + interval '8 hours')`, [alice, aliceToken, randomUUID()]);
    } finally { await restoreGrant.end(); }
    const revoked = await connect();
    try { await revoked.query('UPDATE github_grants SET revoked=true WHERE author=$1', [alice]); }
    finally { await revoked.end(); }
    await denied({ author: alice, login: 'dunalduck0' });
    const restoreRevoke = await connect();
    try { await restoreRevoke.query('UPDATE github_grants SET revoked=false WHERE author=$1', [alice]); }
    finally { await restoreRevoke.end(); }
    const deniedAdmission = await connect();
    try { await deniedAdmission.query('INSERT INTO github_denials(id) VALUES($1)', [alice]); }
    finally { await deniedAdmission.end(); }
    await denied({ author: alice, login: 'dunalduck0' });
    const restoreAdmission = await connect();
    try { await restoreAdmission.query('DELETE FROM github_denials WHERE id=$1', [alice]); }
    finally { await restoreAdmission.end(); }
    const unbound = await connect();
    try { await unbound.query(`UPDATE github_accounts SET login='other' WHERE id=$1`, [alice]); }
    finally { await unbound.end(); }
    await denied({ author: alice, login: 'dunalduck0' });
    const rebind = await connect();
    try { await rebind.query(`UPDATE github_accounts SET login='dunalduck0' WHERE id=$1`, [alice]); }
    finally { await rebind.end(); }
    assert.deepEqual(await prior(), baseline);
    async function clearClaim() {
      const client = await connect();
      try {
        await client.query('DELETE FROM shared_attempts WHERE author=$1', [alice]);
        await client.query(`UPDATE runs SET status='stopped', detached=true
          WHERE author=$1 AND NOT detached AND status IN ('queued','running','waiting','blocked')`, [alice]);
      } finally { await client.end(); }
    }
    async function sendCase(behavior, check) {
      await app.close();
      built.n = 0;
      const before = (await memoryRows(alice)).length;
      app = await sessions(githubProduct({
        env: { ...process.env, C2_LITERALS: '["secret-canary"]' },
        exclusive: true,
        factory: (_author, options) => {
          assert.equal(options.useLoggedInUser, false);
          assert.equal(options.gitHubToken === aliceToken, true);
          return sharedClient(behavior)();
        }
      }));
      const result = await app.proveShared({ author: alice, login: 'dunalduck0' });
      assert.equal(githubCalls.length, 0);
      assert.equal(gitCalls.length, 0);
      assert.equal(JSON.stringify(result).includes(aliceToken), false);
      assert.equal(JSON.stringify(result).includes(bobToken), false);
      assert.equal(JSON.stringify(result).includes('secret-canary'), false);
      assert.equal(JSON.stringify(result).includes(sharedPrompt), false);
      assert.equal(result.calls, 0);
      assert.equal(result.git, 0);
      assert.equal(result.sends, 1);
      await check(result, before);
      const again = built.n;
      await assert.rejects(() => app.proveShared({ author: alice, login: 'dunalduck0' }), /Copilot denied/);
      assert.equal(built.n, again);
      await app.close();
      app = await sessions(githubProduct({ env: process.env, exclusive: true, factory }));
      await assert.rejects(() => app.proveShared({ author: alice, login: 'dunalduck0' }), /Copilot denied/);
      assert.equal(built.n, again);
      await clearClaim();
    }
    stage = 'shared send';
    await sendCase(async config => {
      await config.tools[0].handler({});
      return { data: { content: 'done' } };
    }, async (result, before) => {
      assert.equal(result.matched, false);
      assert.equal(result.reason, 'absent-callback');
      assert.equal(result.approved, 0);
      assert.equal((await memoryRows(alice)).length, before);
    });
    await sendCase(async config => {
      assert.equal(config.hooks.onPreToolUse({ toolName: 'shell', toolCallId: 'shell' }).permissionDecision, 'deny');
      assert.equal(config.hooks.onPreToolUse({ toolName }).permissionDecision, 'deny');
      assert.equal(config.onPermissionRequest(null).kind, 'denied-interactively-by-user');
      assert.equal(config.onPermissionRequest({ kind: 'shell', toolName, toolCallId: 'fresh' }).kind, 'denied-interactively-by-user');
      assert.equal(config.onPermissionRequest({ kind: 'custom-tool', toolName: 'write_workspace_file', toolCallId: 'fresh' }).kind, 'denied-interactively-by-user');
      assert.equal(config.hooks.onPreToolUse({ toolName, toolCallId: 'fresh' }).permissionDecision, 'ask');
      assert.equal(config.onPermissionRequest({ kind: 'custom-tool', toolName, toolCallId: 'stale' }).kind, 'denied-interactively-by-user');
      return { data: { content: 'done' } };
    }, async (result, before) => {
      assert.equal(result.matched, false);
      assert.equal(result.reason, 'omitted');
      assert.equal(result.asked, true);
      assert.equal(result.invocations, 0);
      assert.equal((await memoryRows(alice)).length, before);
    });
    await sendCase(async config => {
      config.hooks.onPreToolUse({ toolName, toolCallId: 'fresh' });
      config.onPermissionRequest({ kind: 'custom-tool', toolName, toolCallId: 'fresh' });
      const echoed = await config.tools[0].handler({ text: sharedBody });
      assert.deepEqual(echoed, { error: 'denied' });
      return { data: { content: 'done' } };
    }, async (result, before) => {
      assert.equal(result.matched, false);
      assert.equal(result.reason, 'mismatch');
      assert.equal(result.approved, 1);
      assert.equal(result.query, false);
      assert.equal((await memoryRows(alice)).length, before);
    });
    await sendCase(async config => {
      config.hooks.onPreToolUse({ toolName, toolCallId: 'fresh' });
      config.onPermissionRequest({ kind: 'custom-tool', toolName, toolCallId: 'fresh' });
      const client = await connect();
      try {
        await client.query(`UPDATE runs SET status='stopped' WHERE author=$1 AND status='running'`, [alice]);
      } finally { await client.end(); }
      const failed = await config.tools[0].handler({});
      assert.deepEqual(failed, { error: 'denied' });
      assert.equal(failed.text, undefined);
      return { data: { content: 'done' } };
    }, async (result, before) => {
      assert.equal(result.matched, false);
      assert.equal(result.reason, 'mismatch');
      assert.equal((await memoryRows(alice)).length, before);
    });
    await sendCase(async () => ({}), async (result, before) => {
      assert.equal(result.matched, false);
      assert.equal(result.reason, 'lost');
      assert.equal((await memoryRows(alice)).length, before);
    });
    await sendCase(async () => {
      const error = Error('private token=secret-canary');
      error.status = 401;
      throw error;
    }, async (result, before) => {
      assert.equal(result.signIn, true);
      assert.equal(result.permission, 'sign-in');
      assert.equal(result.matched, false);
      assert.equal(result.reason, 'sign-in');
      assert.equal(result.sends, 1);
      assert.equal((await memoryRows(alice)).length, before);
    });
    await app.close();
    built.n = 0;
    app = await sessions(githubProduct({ env: process.env, exclusive: true, factory }));
    stage = 'shared dispatch';
    const runsBefore = Number((await counts('SELECT count(*)::int AS n FROM runs'))[0].n);
    const pair = await Promise.allSettled([
      app.proveShared({ author: alice, login: 'dunalduck0' }),
      app.proveShared({ author: alice, login: 'dunalduck0' })
    ]);
    const accepted = pair.filter(item => item.status === 'fulfilled' && item.value.matched === true);
    assert.equal(accepted.length, 1);
    assert.equal(accepted[0].value.sends, 1);
    assert.equal(accepted[0].value.clients, 1);
    assert.equal(accepted[0].value.approved, 1);
    assert.equal(accepted[0].value.invocations, 1);
    assert.equal(accepted[0].value.permission, 'approve-once');
    assert.equal(accepted[0].value.asked, true);
    assert.equal(accepted[0].value.query, true);
    assert.equal(accepted[0].value.calls, 0);
    assert.equal(accepted[0].value.git, 0);
    assert.equal(pair.filter(item => item.status === 'rejected').length, 1);
    assert.equal(built.n, 1);
    assert.equal(Number((await counts('SELECT count(*)::int AS n FROM runs'))[0].n), runsBefore + 1);
    const stored = await memoryRows(alice);
    assert.equal(stored.length, 1);
    assert.equal(stored[0].text, sharedBody);
    assert.equal(stored[0].author, alice);
    assert.equal((await memoryRows(bob)).length, 1);
    await lastConfig.tools[0].handler({});
    await lastConfig.tools[0].handler({ text: sharedBody });
    assert.equal((await memoryRows(alice)).length, 1);
    assert.equal(lastConfig.onPermissionRequest({ kind: 'custom-tool', toolName, toolCallId: 'late' }).kind, 'denied-interactively-by-user');
    assert.equal((await counts(`SELECT state FROM shared_attempts WHERE author=$1`, [alice]))[0].state, 'accepted');
    assert.deepEqual(await prior(), baseline);
    await app.close();
    app = await sessions(githubProduct({ env: process.env, exclusive: true, factory }));
    await assert.rejects(() => app.proveShared({ author: alice, login: 'dunalduck0' }), /Copilot denied/);
    assert.equal(built.n, 1);
    await app.close();
    app = null;
    const queued = await connect();
    try {
      await queued.query(`INSERT INTO sessions(session_id, creator, holder) VALUES('shared-queue',$1,$1),('ordinary-queue',$1,$1)`, [alice]);
      await queued.query(`INSERT INTO runs(request_id, session_id, text, author, status)
        VALUES('shared-queue','shared-queue',$2,$1,'stopped'),
              ('ordinary-queue','ordinary-queue','ordinary',$1,'queued')`, [alice, sharedPrompt]);
      await queued.query(`UPDATE shared_attempts SET request_id='shared-queue' WHERE author=$1`, [alice]);
    } finally { await queued.end(); }
    const queue = await openStore(() => {}, githubPolicy());
    try {
      let started = false;
      await queue.dispatch({ requestId: 'shared-queue', version: 0, sessionId: 'shared-queue' }, () => { started = true; });
      assert.equal(started, false);
      const claimed = await queue.claim(1);
      assert.equal(claimed.requestId, 'ordinary-queue');
      await assert.rejects(() => queue.control(alice, { requestId: 'shared-queue', version: 0, action: 'resume' }), /Conflict/);
      const stopped = await queue.control(alice, { requestId: 'ordinary-queue', version: claimed.version, action: 'stop' });
      assert.equal(stopped.status, 'stopped');
    } finally { await queue.close(); }
    const releaseQueue = await connect();
    try {
      await releaseQueue.query(`DELETE FROM runs WHERE request_id IN ('shared-queue','ordinary-queue')`);
      await releaseQueue.query(`DELETE FROM sessions WHERE session_id IN ('shared-queue','ordinary-queue')`);
    } finally { await releaseQueue.end(); }
    await clearClaim();
    stage = 'shared retry';
    const retryStore = await openStore(() => {}, githubPolicy());
    try {
      const requestId = `shared-retry-${randomUUID()}`;
      const runsAtRetry = Number((await counts('SELECT count(*)::int AS n FROM runs'))[0].n);
      const acceptedRun = await retryStore.accept({
        requestId, text: 'retry', author: alice, fingerprint: 'f'.repeat(64)
      }, () => { throw Error('Repository denied'); }, alice);
      const claimed = await retryStore.claimToolRun(alice, acceptedRun.requestId);
      assert.ok(claimed);
      const [first, second] = await Promise.all([
        retryStore.commitSharedEntry(claimed, admit, `call-${randomUUID()}`),
        retryStore.commitSharedEntry(claimed, admit, `call-${randomUUID()}`)
      ]);
      assert.equal(first.id, second.id);
      assert.equal(first.text, second.text);
      assert.equal(first.text, sharedBody);
      assert.equal(first.author, alice);
      assert.equal(first.runId, requestId);
      const again = await retryStore.commitSharedEntry(claimed, admit, `call-${randomUUID()}`);
      assert.deepEqual(again, first);
      assert.equal((await memoryRows(alice)).filter(row => row.runId === requestId).length, 1);
      assert.equal(Number((await counts('SELECT count(*)::int AS n FROM runs'))[0].n), runsAtRetry + 1);
      const listed = await retryStore.queryAuthorEntries(alice, admit);
      assert.equal(listed.some(row => row.id === first.id && row.text === sharedBody && row.author === alice && row.runId === requestId), true);
      assert.equal(listed.every(row => row.author === alice), true);
      assert.equal((await retryStore.queryAuthorEntries(bob, admit)).some(row => row.author === alice), false);
      const client = await connect();
      try {
        await client.query('UPDATE memory SET text=$2 WHERE id=$1', [first.id, 'changed\n']);
      } finally { await client.end(); }
      const changed = await retryStore.queryAuthorEntries(alice, admit);
      assert.equal(changed.find(row => row.id === first.id).text, 'changed\n');
      assert.notEqual(changed.find(row => row.id === first.id).text, sharedBody);
      const restore = await connect();
      try { await restore.query('UPDATE memory SET text=$2 WHERE id=$1', [first.id, sharedBody]); }
      finally { await restore.end(); }
      await assert.rejects(() => retryStore.commitSharedEntry(claimed, admit, ''));
      await assert.rejects(() => retryStore.commitSharedEntry({ ...claimed, version: claimed.version + 3 }, admit, randomUUID()));
      assert.equal((await memoryRows(alice)).filter(row => row.runId === requestId).length, 1);
      assert.equal((await memoryRows(alice)).find(row => row.id === first.id).text, sharedBody);
      await retryStore.releaseDispatch(alice, requestId);
    } finally { await retryStore.close(); }
    app = null;
    built.n = 0;
    stage = 'shared rehearsal';
    const safe = await runAliceShared({ rehearse: true, factory });
    assert.equal(safe.exitCode, 0);
    assert.equal(safe.line, `${alice} ask 1 0 1 approve-once match`);
    assert.equal(publicLine(safe.result), safe.line);
    assert.equal(safe.line.includes(aliceToken), false);
    assert.equal(JSON.stringify(safe).includes('secret-canary'), false);
    assert.equal(safe.result.query, true);
    const repeat = await runAliceShared({ rehearse: true, factory });
    assert.equal(repeat.exitCode, 1);
    assert.equal(repeat.line, null);
    assert.equal(built.n, 1);
    const dirty = await runAliceShared({ rehearse: true, factory, token: aliceToken });
    assert.equal(dirty.exitCode, 1);
    assert.equal(dirty.stop, 'unavailable');
    assert.equal(built.n, 1);
    await clearClaim();
    const stopped = await runAliceShared({
      rehearse: true,
      failCleanup: true,
      factory: () => { throw Error('must not send'); }
    });
    assert.equal(stopped.exitCode, 1);
    assert.equal(stopped.stop, 'cleanup');
    assert.equal(JSON.stringify(stopped).includes(aliceToken), false);
    stage = 'shared recall';
    const recallBody = 'archon-lite c2 v1.20 recall\n';
    const pageBody = 'committed page\n';
    const beyondId = 'z-recall-21';
    const recallSeed = await connect();
    try {
      await recallSeed.query(`INSERT INTO sessions(session_id, creator, holder) VALUES('recall-alice',$1,$1)`, [alice]);
      await recallSeed.query(`INSERT INTO runs(request_id, session_id, text, author, status, detached)
        VALUES('omitted-attempt','recall-alice','omitted',$1,'stopped',true)`, [alice]);
      await recallSeed.query('DELETE FROM shared_attempts WHERE author IN ($1,$2)', [alice, bob]);
      await recallSeed.query(`INSERT INTO shared_attempts(author, request_id, state)
        VALUES($1,'omitted-attempt','stopped'),($2,'bob-omitted','stopped')`, [alice, bob]);
      for (let i = 0; i < 22; i++) {
        const n = String(i).padStart(2, '0');
        const requestId = `recall-run-${n}`;
        const id = `z-recall-${n}`;
        const text = id === beyondId ? recallBody : pageBody;
        await recallSeed.query(`INSERT INTO runs(request_id, session_id, text, author, status, detached)
          VALUES($1,'recall-alice',$2,$3,'finished',true)`, [requestId, text, alice]);
        await recallSeed.query(`INSERT INTO memory(id, text, author, request_id) VALUES($1,$2,$3,$4)`, [id, text, alice, requestId]);
      }
      await recallSeed.query(`INSERT INTO runs(request_id, session_id, text, author, status, detached)
        VALUES('canary-run','recall-alice',$2,$1,'finished',true)`, [alice, 'secret-canary\n']);
      await recallSeed.query(`INSERT INTO memory(id, text, author, request_id)
        VALUES('canary-id',$2,$1,'canary-run')`, [alice, 'secret-canary\n']);
      for (let i = 0; i < 22; i++) {
        const n = String(i).padStart(2, '0');
        const requestId = `search-run-${n}`;
        const id = `zz-search-${n}`;
        const text = `bound-search token ${n}\n`;
        await recallSeed.query(`INSERT INTO runs(request_id, session_id, text, author, status, detached)
          VALUES($1,'recall-alice',$2,$3,'finished',true)`, [requestId, text, alice]);
        await recallSeed.query(`INSERT INTO memory(id, text, author, request_id) VALUES($1,$2,$3,$4)`, [id, text, alice, requestId]);
      }
      for (const [id, text, requestId] of [
        ['zz-case', 'CaseMarker', 'search-case'],
        ['zz-lower', 'casemarker', 'search-lower'],
        ['zz-pad', '  spaced term  ', 'search-pad'],
        ['zz-core', 'spaced term', 'search-core'],
        ['zz-percent', 'percent % only', 'search-percent'],
        ['zz-under', 'under _ only', 'search-under']
      ]) {
        await recallSeed.query(`INSERT INTO runs(request_id, session_id, text, author, status, detached)
          VALUES($1,'recall-alice',$2,$3,'finished',true)`, [requestId, text, alice]);
        await recallSeed.query(`INSERT INTO memory(id, text, author, request_id) VALUES($1,$2,$3,$4)`, [id, text, alice, requestId]);
      }
      await recallSeed.query(`INSERT INTO runs(request_id, session_id, text, author, status, detached)
        VALUES('bob-search-run','bob-session',$2,$1,'finished',true)`, [bob, 'bob-only-marker bound-search token\n']);
      await recallSeed.query(`INSERT INTO memory(id, text, author, request_id)
        VALUES('zz-bob-only',$2,$1,'bob-search-run')`, [bob, 'bob-only-marker bound-search token\n']);
      await recallSeed.query('DELETE FROM github_grants WHERE author IN ($1,$2)', [alice, bob]);
    } finally { await recallSeed.end(); }
    async function persisted() {
      return {
        memory: await counts(`SELECT id, text, author, request_id, version, xmin::text AS xmin FROM memory ORDER BY id`),
        receipts: await counts(`SELECT request_id, call_id, operation, fingerprint, xmin::text AS xmin FROM receipts ORDER BY request_id, call_id`),
        runs: await counts(`SELECT request_id, author, status, version, detached FROM runs ORDER BY request_id`),
        sessions: await counts(`SELECT session_id, creator, holder FROM sessions ORDER BY session_id`),
        attempts: await counts(`SELECT author, request_id, state FROM shared_attempts ORDER BY author`),
        sources: await counts('SELECT count(*)::int AS n FROM sdk_sources')
      };
    }
    const recallStore = await openStore(() => {}, githubPolicy());
    let recallApp;
    try {
      const before = await persisted();
      const page = await recallStore.queryAuthorEntries(alice, admit);
      assert.equal(page.length, 21);
      assert.equal(page.every(row => row.author === alice), true);
      assert.equal(page.some(row => row.id === 'z-recall-00' && row.text === pageBody && row.runId === 'recall-run-00'), true);
      assert.equal(page.some(row => row.id === beyondId || row.runId === 'omitted-attempt'), false);
      assert.equal((await recallStore.queryAuthorEntries(bob, admit)).some(row => row.author === alice || row.runId === 'bob-omitted'), false);
      const hit = await recallStore.readAuthorEntry(beyondId, alice, admit);
      assert.equal(hit.text, recallBody);
      assert.equal(hit.author, alice);
      assert.equal(hit.runId, 'recall-run-21');
      assert.equal(await recallStore.readAuthorEntry(beyondId, bob, admit), null);
      assert.equal(await recallStore.readAuthorEntry('bob-memory', alice, admit), null);
      assert.equal(await recallStore.readAuthorEntry('missing-id', alice, admit), null);
      assert.equal(await recallStore.readAuthorEntry('../nope', alice, admit), null);
      const bobHit = await recallStore.readAuthorEntry('bob-memory', bob, admit);
      assert.equal(bobHit.text, 'bob other entry\n');
      assert.equal(bobHit.author, bob);
      assert.equal(bobHit.runId, 'bob-run');
      await recallStore.readAuthorEntry(beyondId, alice, admit);
      await recallStore.readAuthorEntry('missing-id', bob, admit);
      await recallStore.queryAuthorEntries(alice, admit);
      await recallStore.queryAuthorEntries(bob, admit);
      const aliceHits = await recallStore.matchAuthorEntries(alice, admit, 'bound-search token');
      assert.equal(aliceHits.length > 21, true);
      assert.equal(aliceHits.every(row => row.author === alice), true);
      assert.equal(aliceHits.some(row => row.author === bob || row.runId === 'omitted-attempt'), false);
      const late = aliceHits.find(row => row.id === 'zz-search-21');
      assert.equal(late.text, 'bound-search token 21\n');
      assert.equal(late.author, alice);
      assert.equal(late.runId, 'search-run-21');
      assert.equal(Object.hasOwn(late, 'rank'), false);
      const folded = await recallStore.matchAuthorEntries(alice, admit, 'CaseMarker');
      assert.equal(folded.length, 1);
      assert.equal(folded[0].id, 'zz-case');
      assert.equal(folded[0].text, 'CaseMarker');
      assert.equal((await recallStore.matchAuthorEntries(alice, admit, 'casemarker'))[0].id, 'zz-lower');
      const padded = await recallStore.matchAuthorEntries(alice, admit, '  spaced term  ');
      assert.equal(padded.length, 1);
      assert.equal(padded[0].id, 'zz-pad');
      assert.equal(padded[0].text, '  spaced term  ');
      const core = await recallStore.matchAuthorEntries(alice, admit, 'spaced term');
      assert.equal(core.some(row => row.id === 'zz-pad'), true);
      assert.equal(core.some(row => row.id === 'zz-core'), true);
      const spaces = await recallStore.matchAuthorEntries(alice, admit, ' ');
      assert.equal(Array.isArray(spaces), true);
      assert.equal(spaces.every(row => row.author === alice && row.text.includes(' ')), true);
      assert.equal(spaces.some(row => row.id === beyondId), true);
      assert.notDeepEqual(spaces, page);
      const percent = await recallStore.matchAuthorEntries(alice, admit, '%');
      assert.equal(percent.length, 1);
      assert.equal(percent[0].id, 'zz-percent');
      assert.equal(percent[0].text, 'percent % only');
      const under = await recallStore.matchAuthorEntries(alice, admit, '_');
      assert.equal(under.length, 1);
      assert.equal(under[0].id, 'zz-under');
      assert.equal(under[0].text, 'under _ only');
      assert.deepEqual(await recallStore.matchAuthorEntries(alice, admit, ''), page);
      assert.deepEqual(await recallStore.matchAuthorEntries(bob, admit, ''), await recallStore.queryAuthorEntries(bob, admit));
      const bobHits = await recallStore.matchAuthorEntries(bob, admit, 'bound-search token');
      assert.equal(bobHits.length, 1);
      assert.equal(bobHits[0].id, 'zz-bob-only');
      assert.equal(bobHits[0].author, bob);
      assert.equal(bobHits[0].text, 'bob-only-marker bound-search token\n');
      assert.equal(bobHits[0].runId, 'bob-search-run');
      assert.equal(await recallStore.matchAuthorEntries(alice, admit, 'bob-only-marker'), null);
      assert.equal(await recallStore.matchAuthorEntries(bob, admit, 'CaseMarker'), null);
      assert.equal(await recallStore.matchAuthorEntries(alice, admit, 'omitted'), null);
      assert.equal(await recallStore.matchAuthorEntries(bob, admit, 'bob-omitted'), null);
      assert.equal(await recallStore.matchAuthorEntries(alice, admit, 'missing-marker'), null);
      await recallStore.matchAuthorEntries(alice, admit, 'bound-search token');
      await recallStore.matchAuthorEntries(alice, admit, 'missing-marker');
      await recallStore.matchAuthorEntries(alice, admit, '');
      await recallStore.matchAuthorEntries(bob, admit, ' ');
      assert.deepEqual(await persisted(), before);
    } finally {
      await recallStore.close();
    }
    let recallClients = 0;
    const callsBefore = githubCalls.length;
    const gitBefore = gitCalls.length;
    recallApp = await sessions(githubProduct({
      env: { ...process.env, C2_LITERALS: '["secret-canary"]' },
      exclusive: true,
      factory: () => { recallClients += 1; throw Error('must not send'); }
    }));
    try {
      const beforeSessions = await persisted();
      const seen = await recallApp.recallMemory(alice, {
        id: beyondId, author: bob, filter: bob, owner: bob, holder: bob, grant: aliceToken
      });
      assert.equal(seen.entry.text, recallBody);
      assert.equal(seen.entry.author, alice);
      assert.equal(seen.entry.runId, 'recall-run-21');
      assert.equal(seen.entries.every(row => row.author === alice), true);
      assert.equal(seen.entries.some(row => row.id === beyondId || row.runId === 'omitted-attempt' || row.id === 'canary-id'), false);
      assert.equal(seen.entries.some(row => row.id === 'z-recall-00' && row.text === pageBody), true);
      const bobSeen = await recallApp.recallMemory(bob, {
        id: 'bob-memory', author: alice, filter: alice, owner: alice, holder: alice, grant: bobToken
      });
      assert.equal(bobSeen.entry.text, 'bob other entry\n');
      assert.equal(bobSeen.entry.author, bob);
      assert.equal(bobSeen.entry.runId, 'bob-run');
      assert.equal(bobSeen.entries.every(row => row.author === bob), true);
      assert.equal(bobSeen.entries.some(row => row.author === alice), false);
      assert.equal((await recallApp.recallMemory(alice, { id: 'bob-memory', author: bob })).entry, null);
      assert.equal((await recallApp.recallMemory(bob, { id: beyondId, author: alice })).entry, null);
      const unknown = await recallApp.recallMemory(alice, { id: 'missing-id' });
      assert.equal(unknown.entry, null);
      assert.equal(unknown.entries.some(row => row.id === 'missing-id' || row.runId === 'omitted-attempt'), false);
      const hidden = await recallApp.recallMemory(alice, { id: 'canary-id' });
      assert.equal(hidden.entry, null);
      assert.equal(JSON.stringify(hidden).includes('secret-canary'), false);
      assert.equal(JSON.stringify(seen).includes('secret-canary'), false);
      assert.equal(JSON.stringify(seen).includes(aliceToken), false);
      assert.equal(JSON.stringify(bobSeen).includes(bobToken), false);
      for (const actor of ['999', 'nope', null, { author: '1' }]) {
        const missed = await recallApp.recallMemory(actor, { id: beyondId, author: alice, grant: aliceToken });
        assert.equal(missed.entry, null);
        assert.equal(missed.entries.length, 0);
      }
      await recallApp.recallMemory(alice, { id: beyondId });
      await recallApp.recallMemory(bob, { id: 'missing-id', author: alice });
      const searched = await recallApp.searchMemory(alice, {
        term: 'bound-search token', author: bob, filter: bob, owner: bob, holder: bob, grant: aliceToken
      });
      assert.equal(searched.length > 21, true);
      assert.equal(searched.every(row => row.author === alice && row.text.includes('bound-search token')), true);
      assert.equal(searched.some(row => row.author === bob || row.id === 'canary-id' || row.runId === 'omitted-attempt'), false);
      const lateMatch = searched.find(row => row.id === 'zz-search-21');
      assert.equal(lateMatch.text, 'bound-search token 21\n');
      assert.equal(lateMatch.author, alice);
      assert.equal(lateMatch.runId, 'search-run-21');
      assert.equal(Object.hasOwn(lateMatch, 'rank'), false);
      const bobSearched = await recallApp.searchMemory(bob, {
        term: 'bound-search token', author: alice, filter: alice, owner: alice, holder: alice, grant: bobToken
      });
      assert.equal(bobSearched.length, 1);
      assert.equal(bobSearched[0].text, 'bob-only-marker bound-search token\n');
      assert.equal(bobSearched[0].author, bob);
      assert.equal(bobSearched[0].runId, 'bob-search-run');
      assert.equal(await recallApp.searchMemory(alice, { term: 'bob-only-marker', author: bob }), null);
      assert.equal(await recallApp.searchMemory(bob, { term: 'CaseMarker', author: alice }), null);
      const emptySearch = await recallApp.searchMemory(alice, { term: '', author: bob, filter: bob, grant: aliceToken });
      assert.deepEqual(emptySearch, seen.entries);
      assert.equal(emptySearch.some(row => row.id === beyondId || row.id === 'canary-id' || row.runId === 'omitted-attempt'), false);
      const spaced = await recallApp.searchMemory(alice, { term: ' ', author: '' });
      assert.notDeepEqual(spaced, emptySearch);
      assert.equal(spaced.some(row => row.id === beyondId && row.author === alice), true);
      assert.equal(await recallApp.searchMemory(alice, { term: 'omitted', author: bob }), null);
      assert.equal(await recallApp.searchMemory(alice, { term: 'missing-marker' }), null);
      const hiddenSearch = await recallApp.searchMemory(alice, { term: 'secret-canary', author: alice, grant: aliceToken });
      assert.equal(hiddenSearch, null);
      assert.equal(JSON.stringify(hiddenSearch).includes('secret-canary'), false);
      assert.equal(JSON.stringify(searched).includes('secret-canary'), false);
      assert.equal(JSON.stringify(searched).includes(aliceToken), false);
      assert.equal(JSON.stringify(bobSearched).includes(bobToken), false);
      for (const actor of ['999', 'nope', null, { author: '1' }]) {
        const missedTerm = await recallApp.searchMemory(actor, { term: 'bound-search token', author: alice, grant: aliceToken });
        const missedEmpty = await recallApp.searchMemory(actor, { term: '', author: alice, grant: aliceToken });
        assert.equal(missedTerm, null);
        assert.equal(missedEmpty, null);
      }
      await recallApp.searchMemory(alice, { term: 'bound-search token' });
      await recallApp.searchMemory(alice, { term: 'missing-marker', author: bob });
      await recallApp.searchMemory(bob, { term: '', author: alice });
      assert.equal(recallClients, 0);
      assert.equal(githubCalls.length, callsBefore);
      assert.equal(gitCalls.length, gitBefore);
      assert.deepEqual(await persisted(), beforeSessions);
      const unbind = await connect();
      try { await unbind.query('DELETE FROM github_accounts WHERE id=$1', [alice]); }
      finally { await unbind.end(); }
      const unbound = await recallApp.recallMemory(alice, { id: beyondId, author: alice, grant: aliceToken });
      assert.equal(unbound.entry, null);
      assert.equal(unbound.entries.length, 0);
      assert.equal(await recallApp.searchMemory(alice, { term: 'bound-search token', author: alice, grant: aliceToken }), null);
      assert.equal(await recallApp.searchMemory(alice, { term: '', author: bob, grant: aliceToken }), null);
      const bobStill = await recallApp.recallMemory(bob, { id: 'bob-memory' });
      assert.equal(bobStill.entry.text, 'bob other entry\n');
      assert.equal(bobStill.entry.author, bob);
      const bobSearchStill = await recallApp.searchMemory(bob, { term: 'bob-only-marker', author: alice, grant: aliceToken });
      assert.equal(bobSearchStill[0].text, 'bob-only-marker bound-search token\n');
      assert.equal(bobSearchStill[0].author, bob);
      assert.equal(bobSearchStill[0].runId, 'bob-search-run');
      assert.equal(recallClients, 0);
      assert.equal(githubCalls.length, callsBefore);
      assert.equal(gitCalls.length, gitBefore);
      const after = await persisted();
      assert.deepEqual(after.memory, beforeSessions.memory);
      assert.deepEqual(after.receipts, beforeSessions.receipts);
      assert.deepEqual(after.runs, beforeSessions.runs);
      assert.deepEqual(after.sessions, beforeSessions.sessions);
      assert.deepEqual(after.attempts, beforeSessions.attempts);
      assert.deepEqual(after.sources, beforeSessions.sources);
    } finally {
      if (recallApp) await recallApp.close();
    }
    console.error('shared: pass');
  } finally {
    globalThis.fetch = originalFetch;
    if (app) await app.close().catch(() => {});
  }
}

try {
  assert.equal(process.platform, 'linux');
  assert.ok(['test', 'edge', 'live', 'store', 'device', 'read-test', 'stored-test', 'push-test', 'pull-test', 'parented-test', 'parented-pull-test', 'failed-check-test', 'permission-test', 'shared-test'].includes(mode));
  if (mode === 'live') {
    assert.match(process.version, /^v24\./);
    const release = readFileSync('/etc/os-release', 'utf8');
    assert.match(release, /^ID=ubuntu$/m);
    assert.match(release, /^VERSION_ID="26\./m);
    console.error(`Ubuntu 26, Node ${process.version}, isolated single-user text`);
  }
  assert.match(docker('info', '--format', '{{json .SecurityOptions}}'), /name=rootless/);
  stage = 'free ports';
  assert.equal(listening(4201), '');
  if (mode === 'device' && listening(4202)) {
    grantsHeld = true;
    dbPort = '';
    for (let port = 4203; port <= 4299; port++) {
      if (!listening(port)) { dbPort = String(port); break; }
    }
    if (!dbPort) throw Error('No free arena port');
  } else if (mode === 'read-test' || mode === 'stored-test' || mode === 'push-test' || mode === 'pull-test' || mode === 'parented-test' || mode === 'parented-pull-test' || mode === 'failed-check-test' || mode === 'permission-test' || mode === 'shared-test') {
    if (listening(4202)) grantsHeld = true;
    dbPort = '';
    for (let port = 4203; port <= 4299; port++) {
      if (!listening(port)) { dbPort = String(port); break; }
    }
    if (!dbPort || dbPort === '4202' || listening(dbPort)) throw Error('No free arena port');
  } else checkPorts();
  Object.assign(process.env, {
    C2_CAPACITY: '4',
    C2_IDS: '101,102,103,104,105,106,107,108,109,110,111', C2_OAUTH: 'standin', C2_SDK: 'standin',
    C2_COPILOT_GRANTS: 'standin', C2_REPOSITORY_GRANTS: 'standin',
    C2_FINGERPRINT_KEY: randomBytes(32).toString('hex'),
    PGHOST: '127.0.0.1', PGPORT: dbPort, PGDATABASE: name, PGUSER: name,
    PGPASSWORD: randomUUID(), PGSSLMODE: 'disable'
  });
  process.env.POSTGRES_PASSWORD = process.env.PGPASSWORD;
  stage = 'container';
  volume = docker('volume', 'create', `${name}-data`);
  id = docker('create', '--pull=never', '--name', name, '--memory=512m', '--memory-swap=512m',
    '-v', `${volume}:/var/lib/postgresql/data`,
    '-p', `127.0.0.1:${dbPort}:5432`, '-e', `POSTGRES_USER=${name}`, '-e', `POSTGRES_DB=${name}`,
    '-e', 'POSTGRES_PASSWORD', 'postgres:17-alpine');
  docker('start', id);
  stage = 'memory enforcement';
  assert.equal(docker('exec', id, 'cat', '/sys/fs/cgroup/memory.max'), '536870912');
  if (mode === 'store') {
    process.env.C2_DISPOSABLE = name;
    await (await connect()).end();
    execFileSync(process.execPath, ['--test', 'test/store.test.js'], { stdio: 'inherit' });
  } else if (mode === 'test') {
    await probe();
    await controller(recovery);
    stage = 'integration';
    process.env.C2_DISPOSABLE = name;
    await (await connect()).end();
    execFileSync(process.execPath, ['--test', '--test-concurrency=1', 'test/platform.test.js',
      'test/store.test.js', 'test/web.test.js', 'test/isolation.js', 'test/repository.js'], { stdio: 'inherit' });
  } else if (mode === 'read-test') {
    delete process.env.C2_OAUTH;
    delete process.env.C2_SDK;
    delete process.env.C2_IDS;
    delete process.env.C2_COPILOT_GRANTS;
    delete process.env.C2_REPOSITORY_GRANTS;
    await proveRepositoryRead();
  } else if (mode === 'push-test') {
    delete process.env.C2_OAUTH;
    delete process.env.C2_SDK;
    delete process.env.C2_IDS;
    delete process.env.C2_COPILOT_GRANTS;
    delete process.env.C2_REPOSITORY_GRANTS;
    await (await connect()).end();
    if (process.env.C2_PUSH_FAIL === '1') {
      stage = 'forced failure';
      throw Error('forced push-test failure');
    }
    const failed = spawnSync(process.execPath, ['test/database.js', 'push-test'], {
      env: { ...process.env, C2_PUSH_FAIL: '1' }, encoding: 'utf8', timeout: 180000
    });
    assert.notEqual(failed.status, 0);
    assert.match(`${failed.stderr}`, /forced push-test failure/);
    assert.match(`${failed.stderr}`, /Owned containers and volume removed/);
    await proveBranchPush();
  } else if (mode === 'parented-test') {
    delete process.env.C2_OAUTH;
    delete process.env.C2_SDK;
    delete process.env.C2_IDS;
    delete process.env.C2_COPILOT_GRANTS;
    delete process.env.C2_REPOSITORY_GRANTS;
    await (await connect()).end();
    if (process.env.C2_PARENTED_FAIL === '1') {
      stage = 'forced failure';
      throw Error('forced parented-test failure');
    }
    const failed = spawnSync(process.execPath, ['test/database.js', 'parented-test'], {
      env: { ...process.env, C2_PARENTED_FAIL: '1' }, encoding: 'utf8', timeout: 180000
    });
    assert.notEqual(failed.status, 0);
    assert.match(`${failed.stderr}`, /forced parented-test failure/);
    assert.match(`${failed.stderr}`, /Owned containers and volume removed/);
    await proveParentedPush();
  } else if (mode === 'pull-test') {
    delete process.env.C2_OAUTH;
    delete process.env.C2_SDK;
    delete process.env.C2_IDS;
    delete process.env.C2_COPILOT_GRANTS;
    delete process.env.C2_REPOSITORY_GRANTS;
    await (await connect()).end();
    if (process.env.C2_PULL_FAIL === '1') {
      stage = 'forced failure';
      throw Error('forced pull-test failure');
    }
    const failed = spawnSync(process.execPath, ['test/database.js', 'pull-test'], {
      env: { ...process.env, C2_PULL_FAIL: '1' }, encoding: 'utf8', timeout: 180000
    });
    assert.notEqual(failed.status, 0);
    assert.match(`${failed.stderr}`, /forced pull-test failure/);
    assert.match(`${failed.stderr}`, /Owned containers and volume removed/);
    await proveOpenPull();
  } else if (mode === 'parented-pull-test') {
    delete process.env.C2_OAUTH;
    delete process.env.C2_SDK;
    delete process.env.C2_IDS;
    delete process.env.C2_COPILOT_GRANTS;
    delete process.env.C2_REPOSITORY_GRANTS;
    await (await connect()).end();
    if (process.env.C2_PARENTED_PULL_FAIL === '1') {
      stage = 'forced failure';
      throw Error('forced parented-pull-test failure');
    }
    const failed = spawnSync(process.execPath, ['test/database.js', 'parented-pull-test'], {
      env: { ...process.env, C2_PARENTED_PULL_FAIL: '1' }, encoding: 'utf8', timeout: 180000
    });
    assert.notEqual(failed.status, 0);
    assert.match(`${failed.stderr}`, /forced parented-pull-test failure/);
    assert.match(`${failed.stderr}`, /Owned containers and volume removed/);
    await proveParentedPull();
  } else if (mode === 'failed-check-test') {
    delete process.env.C2_OAUTH;
    delete process.env.C2_SDK;
    delete process.env.C2_IDS;
    delete process.env.C2_COPILOT_GRANTS;
    delete process.env.C2_REPOSITORY_GRANTS;
    await (await connect()).end();
    if (process.env.C2_FAILED_CHECK_FAIL === '1') {
      stage = 'forced failure';
      throw Error('forced failed-check-test failure');
    }
    const failed = spawnSync(process.execPath, ['test/database.js', 'failed-check-test'], {
      env: { ...process.env, C2_FAILED_CHECK_FAIL: '1' }, encoding: 'utf8', timeout: 180000
    });
    assert.notEqual(failed.status, 0);
    assert.match(`${failed.stderr}`, /forced failed-check-test failure/);
    assert.match(`${failed.stderr}`, /Owned containers and volume removed/);
    await proveFailedCheck();
  } else if (mode === 'permission-test') {
    delete process.env.C2_OAUTH;
    delete process.env.C2_SDK;
    delete process.env.C2_IDS;
    delete process.env.C2_COPILOT_GRANTS;
    delete process.env.C2_REPOSITORY_GRANTS;
    await (await connect()).end();
    if (process.env.C2_PERMISSION_FAIL === '1') {
      stage = 'forced failure';
      throw Error('forced permission-test failure');
    }
    const failed = spawnSync(process.execPath, ['test/database.js', 'permission-test'], {
      env: { ...process.env, C2_PERMISSION_FAIL: '1' }, encoding: 'utf8', timeout: 180000
    });
    assert.notEqual(failed.status, 0);
    assert.match(`${failed.stderr}`, /forced permission-test failure/);
    assert.match(`${failed.stderr}`, /Owned containers and volume removed/);
    await provePermission();
  } else if (mode === 'shared-test') {
    delete process.env.C2_OAUTH;
    delete process.env.C2_SDK;
    delete process.env.C2_IDS;
    delete process.env.C2_COPILOT_GRANTS;
    delete process.env.C2_REPOSITORY_GRANTS;
    await (await connect()).end();
    if (process.env.C2_SHARED_FAIL === '1') {
      stage = 'forced failure';
      throw Error('forced shared-test failure');
    }
    const failed = spawnSync(process.execPath, ['test/database.js', 'shared-test'], {
      env: { ...process.env, C2_SHARED_FAIL: '1' }, encoding: 'utf8', timeout: 180000
    });
    assert.notEqual(failed.status, 0);
    assert.match(`${failed.stderr}`, /forced shared-test failure/);
    assert.match(`${failed.stderr}`, /Owned containers and volume removed/);
    await proveShared();
  } else if (mode === 'stored-test') {
    delete process.env.C2_OAUTH;
    delete process.env.C2_SDK;
    delete process.env.C2_IDS;
    delete process.env.C2_COPILOT_GRANTS;
    delete process.env.C2_REPOSITORY_GRANTS;
    await (await connect()).end();
    if (process.env.C2_STORED_FAIL === '1') {
      stage = 'forced failure';
      throw Error('forced stored-test failure');
    }
    const failed = spawnSync(process.execPath, ['test/database.js', 'stored-test'], {
      env: { ...process.env, C2_STORED_FAIL: '1' }, encoding: 'utf8', timeout: 180000
    });
    assert.notEqual(failed.status, 0);
    assert.match(`${failed.stderr}`, /forced stored-test failure/);
    assert.match(`${failed.stderr}`, /Owned containers and volume removed/);
    await proveStoredRepository();
  } else if (mode === 'device') {
    delete process.env.C2_OAUTH;
    delete process.env.C2_SDK;
    delete process.env.C2_IDS;
    delete process.env.C2_COPILOT_GRANTS;
    delete process.env.C2_REPOSITORY_GRANTS;
    stage = 'refused endpoint';
    const seen = [];
    await assert.rejects(() => issueDeviceCode(async url => {
      seen.push(new URL(url).host);
      if (String(url).includes('github.com')) throw Error('external');
      throw Error('refused');
    }, 'http://127.0.0.1:9'), /Provider unavailable/);
    assert.deepEqual(seen, ['127.0.0.1:9']);
    console.error('refused endpoint: pass');
    await correlateDevice();
    await controller();
  } else await controller();
} catch (error) {
  console.error(`${stage}: failed`);
  console.error(error.message);
  process.exitCode = 1;
} finally {
  try {
    try {
      if (id) for (const container of owned().split('\n').filter(Boolean)) docker('rm', '-f', container);
    } finally {
      if (id) docker('rm', '-fv', id);
      if (volume) docker('volume', 'rm', volume);
    }
    if (id) {
      assert.equal(owned(), '');
      assert.equal(docker('ps', '-aq', '--filter', `id=${id}`), '');
      assert.ok(!docker('volume', 'ls', '-q').split('\n').includes(volume));
      released();
      if (grantsHeld) assert.match(docker('ps', '-a', '--format', '{{.Names}}'), /(^|\n)c2-grants-db(\n|$)/);
      console.error('Owned containers and volume removed, ports released: pass');
    }
  } catch {
    console.error('Disposable database cleanup failed');
    process.exitCode = 1;
  }
}
