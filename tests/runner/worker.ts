import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { CopilotClient, RuntimeConnection, type CopilotClientOptions } from '@microsoft/copilot-sdk';
import { resolveAccessRuntime } from '../../src/model/copilot-access-linux.ts';
import { attemptFrame, attemptReader, createPreparedOfflineRunner, createVolatileRunner } from '../../src/model/runner/index.ts';
import { resolveVolatileRuntime, type HostEvidence } from '../../src/model/runner/linux.ts';

const record = (input: unknown): Record<string, unknown> => {
  assert.ok(input && typeof input === 'object' && !Array.isArray(input));
  return Object.fromEntries(Object.entries(input));
};
const string = (input: unknown) => { assert.ok(typeof input === 'string'); return input; };
const big = (input: unknown) => { assert.ok(typeof input === 'bigint'); return input; };
const data = record(JSON.parse(process.argv[2], (_, value: unknown) =>
  typeof value === 'string' && /^\d+n$/.test(value) ? BigInt(value.slice(0, -1)) : value));
const mode = process.argv[3];
const node = (path: string) => {
  const { uid, dev, ino, rdev } = record(record(data.random)[path]);
  assert.ok(typeof uid === 'number');
  return { uid, dev: string(dev), ino: big(ino), rdev: string(rdev) };
};
const host: HostEvidence = {
  random: { '/dev/random': node('/dev/random'), '/dev/urandom': node('/dev/urandom') },
  overflow: string(data.overflow), uidMap: string(data.uidMap), userNamespace: string(data.userNamespace),
  mountNamespace: string(data.mountNamespace), cgroupNamespace: string(data.cgroupNamespace),
  swapFile: { dev: big(record(data.swapFile).dev), ino: big(record(data.swapFile).ino) },
};
const scratch = '/c4-home/arena/c4/scratch';
const cliExecutable = '/c4-home/arena/c4/c4-tools/copilot';
const config = { scratch, cliExecutable, host };
if (mode === 'success') {
  await assert.rejects(resolveAccessRuntime({ runtimeDirectory: scratch, cliExecutable }),
    { message: 'ineligible access runtime' });
  const runtime = await resolveVolatileRuntime(config);
  assert.equal(runtime.sdkVersion, '2.0.13-preview.3');
  await promisify(execFile)('/usr/bin/setpriv', [
    '--no-new-privs', '--landlock-access', 'fs:read-file,write-file,remove-file,make-char,make-reg,make-sym,refer,truncate',
    '--landlock-rule', 'path-beneath:read-file:/usr',
    '--landlock-rule', 'path-beneath:read-file:/etc/ssl/openssl.cnf',
    '--landlock-rule', 'path-beneath:read-file,write-file:/dev/null',
    ...runtime.randomRules.flatMap(rule => ['--landlock-rule', rule]),
    '--', process.execPath, '--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { accessSync, closeSync, constants, openSync, readSync } from 'node:fs';
      assert.throws(() => accessSync('/dev', constants.W_OK), { code: 'EACCES' });
      for (const path of ['/dev/random', '/dev/urandom']) {
        const flags = constants.O_NOFOLLOW | constants.O_NONBLOCK;
        const fd = openSync(path, constants.O_RDONLY | flags);
        try { assert.equal(readSync(fd, Buffer.alloc(1)), 1); } finally { closeSync(fd); }
        assert.throws(() => closeSync(openSync(path, constants.O_WRONLY | flags)), { code: 'EACCES' });
      }
    `,
  ], { timeout: 5_000 });
  for (const bad of [
    { ...config, scratch: '/c4-home/arena/c4/c4-tools' },
    { ...config, scratch: '/dev/shm' },
    { ...config, host: { ...host, swapFile: { ...host.swapFile, ino: host.swapFile.ino + 1n } } },
    { ...config, host: { ...host, uidMap: '' } },
  ]) await assert.rejects(resolveVolatileRuntime(bad), { message: 'unqualified volatile runtime' });
}
assert.deepEqual(await readdir(scratch), []);
const joined = mode === 'joined' || mode === 'joined-ack';
const prompt = joined ? 'Synthetic joined request 🐈' : 'synthetic runner investigation prompt';
const reply = 'synthetic runner investigation reply';
const journalRoot = join(scratch, 'volatile-attempt/runtime/state');
let attempts = 0;
let admitted = false;
let sawJournal = false;
const authority = new AbortController();
const fixture = createServer(async (req, res) => {
  try {
    const data: Buffer[] = [];
    for await (const chunk of req) if (Buffer.isBuffer(chunk)) data.push(chunk);
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions') ||
        !Buffer.concat(data).includes(prompt)) {
      res.writeHead(404).end();
      return;
    }
    attempts++;
    for (let i = 0; i < 20 && !sawJournal; i++) {
      const journals = (await readdir(journalRoot, { recursive: true })).filter(file => file.endsWith('/events.jsonl'));
      for (const file of journals) sawJournal ||= (await readFile(join(journalRoot, file), 'utf8')).includes(prompt);
      if (!sawJournal) await setTimeout(25);
    }
    if (mode === 'crash') {
      assert.ok(sawJournal);
      const overlap = await createVolatileRunner({ ...config, providerPort: addressPort() })({
        prompt, signal: new AbortController().signal, isCurrent: async () => true,
        confirmSendIntent: async () => { throw Error('concurrent intent reached'); },
      });
      assert.deepEqual(overlap, { status: 'fenced', retirement: 'not-started' });
      await writeFile(join(scratch, 'crash-ready'), 'journal and fence confirmed\n', { flag: 'wx', mode: 0o600 });
      return;
    }
    if (mode === '503') {
      res.writeHead(503, { 'content-type': 'application/json', 'x-should-retry': 'false' })
        .end(JSON.stringify({ error: { message: 'fixture unavailable', type: 'fixture' } }));
      return;
    }
    if (mode === 'late') authority.abort();
    else await setTimeout(mode === 'delay' ? 8_000 : 250);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      id: 'chatcmpl-fixture', created: 1, model: 'gpt-4o', object: 'chat.completion',
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
    }));
  } catch {
    res.writeHead(500).end();
  }
}).listen(0, '127.0.0.1');
await new Promise<void>(resolve => fixture.once('listening', resolve));
function addressPort() {
  const bound = fixture.address();
  assert.ok(bound && typeof bound === 'object');
  return bound.port;
}
const report = join(scratch, 'wire-summary');
async function exercise() {
  const runnerConfig = { ...config, providerPort: addressPort(), deadlineMs: joined ? 20_000 : mode === 'crash' ? 30_000 : 6_000 };
  const makeClient = (options: CopilotClientOptions) => {
    const original = options.runtime;
    assert.ok(original?.kind === 'spawned-stdio' && original.args && original.path);
    class TransportFault extends CopilotClient {
      override async stop() {
        if (mode === 'late') await setTimeout(200);
        const errors = await super.stop();
        return mode === 'retirement' ? [...errors, Error('synthetic SDK disposal uncertainty')] : errors;
      }
    }
    const Client = mode === 'retirement' || mode === 'late' ? TransportFault : CopilotClient;
    return new Client({ ...options, runtime: RuntimeConnection.forSpawnedStdio({
      ...original, args: [fileURLToPath(new URL('./wire.ts', import.meta.url)), mode, report, ...original.args],
    }) });
  };
  if (mode === 'prepare' || joined) {
    const identity = process.argv[4];
    let prepared = false;
    let received = false;
    const prepare = createPreparedOfflineRunner(runnerConfig, makeClient);
    const result = await prepare({
      signal: authority.signal,
      async readPrompt(signal) {
        prepared = true;
        const channel = attemptReader(process.stdin, identity, signal);
        process.stdout.write(attemptFrame(identity, 'prepared'));
        const prompt = await channel.prompt().catch(() => undefined);
        received = prompt !== undefined;
        return prompt;
      },
    });
    const wire = record(JSON.parse(await readFile(report, 'utf8')));
    assert.equal(prepared, true);
    assert.ok(joined || !received);
    const status = !received ? 'refused' : mode === 'joined-ack' ? 'ambiguous' : 'completed';
    if (result.status !== status || wire.sends !== Number(received) || attempts !== Number(received) ||
        (received && (wire.exact !== true || wire.acknowledgments !== 1 || wire.assistant !== true || wire.idle !== true))) {
      console.error(`joined-runner phase=${result.status} received=${received} rpc=${Number(wire.sends)} provider=${attempts} exact=${wire.exact === true} ack=${Number(wire.acknowledgments)} assistant=${wire.assistant === true} idle=${wire.idle === true}`);
    }
    assert.deepEqual(result, { status, retirement: 'confirmed' });
    assert.equal(wire.sends, received ? 1 : 0);
    assert.equal(attempts, received ? 1 : 0);
    if (received) assert.ok(wire.exact === true && wire.acknowledgments === 1 && wire.assistant === true && wire.idle === true);
    assert.deepEqual(await readdir(scratch), ['wire-summary']);
    process.stdout.write(attemptFrame(identity, status));
    return;
  }
  const result = await createVolatileRunner(runnerConfig, makeClient)({
    prompt, signal: authority.signal,
    isCurrent: async () => mode !== 'authority' || !admitted,
    confirmSendIntent: async () => { admitted = true; return mode !== 'intent'; },
  });
  const status = mode === 'success' ? 'completed' :
    mode === 'retirement' ? 'retirement-unconfirmed' : ['503', 'delay', 'ack', 'late'].includes(mode) ? 'ambiguous' : 'refused';
  const wire = record(JSON.parse(await readFile(report, 'utf8')));
  const diagnostic = ` ${mode}: status=${result.status}, retirement=${result.retirement}, app=${wire.sends}, provider=${attempts}, ack=${wire.acknowledgments}, user=${wire.user}, assistant=${wire.assistant}, idle=${wire.idle}, journal=${sawJournal}`;
  console.log(diagnostic.trim());
  if (result.status !== status && Array.isArray(wire.checks)) {
    console.log(wire.checks.filter(value => typeof value === 'string' && /^[a-z0-9:-]+$/.test(value)).join(' '));
    const pidLimit = /^max (\d+)$/m.exec(await readFile('/sys/fs/cgroup/pids.events', 'utf8'))?.[1];
    if (pidLimit) console.log(`pid-limit-${pidLimit}`);
  }
  assert.deepEqual(result, { status, retirement: mode === 'retirement' ? 'unconfirmed' : 'confirmed' });
  const count = status === 'refused' ? 0 : 1;
  assert.equal(wire.sends, count);
  assert.equal(wire.exact, true);
  assert.equal(attempts, count);
  if (count) {
    assert.equal(wire.acknowledgments, 1);
    assert.equal(wire.user, true);
    assert.equal(sawJournal, true);
  }
  if (mode === 'success' || mode === 'ack' || mode === 'late') {
    assert.equal(wire.assistant, true);
    assert.equal(wire.idle, true);
  }
  if (mode === 'retirement') {
    const next = await createVolatileRunner({ ...config, providerPort: addressPort() })({
      prompt, signal: new AbortController().signal, isCurrent: async () => true,
      confirmSendIntent: async () => { throw Error('unconfirmed fence admitted a second intent'); },
    });
    assert.deepEqual(next, { status: 'fenced', retirement: 'not-started' });
    assert.equal(attempts, 1);
    assert.deepEqual((await readdir(scratch)).sort(), ['volatile-attempt', 'wire-summary']);
  } else {
    assert.deepEqual(await readdir(scratch), ['wire-summary']);
  }
}
try {
  await exercise();
} finally {
  fixture.closeAllConnections();
  await new Promise<void>(resolve => fixture.close(() => resolve()));
}
