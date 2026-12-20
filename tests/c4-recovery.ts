import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHostedWorkspace } from '../src/conversation/index.ts';
import { readDatabaseSettings, readRetirementConfirmation } from '../src/conversation/private-input.ts';
import { acquireWriter, type DatabaseSettings } from '../src/conversation/snapshot-store.ts';
import { installQueueSchema } from '../src/conversation/workspace-store.ts';
import { installNotes } from '../src/conversation/note-store.ts';
import { installArtifacts } from '../src/conversation/artifact-store.ts';
import { createRestrictedProvider } from '../src/model/copilot.ts';
import { linuxCliSupervisor } from '../src/model/linux-cli.ts';
import { arenaScratch, assertFree, disposablePostgres, sql } from './c4-postgres.ts';
import { nativeId, seedReleased } from './c4-upgrade-v04.ts';

async function until<T>(check: () => Promise<T | undefined>, timeout = 5_000) {
  const limit = performance.now() + timeout;
  do {
    const value = await check();
    if (value !== undefined) return value;
    await delay(25);
  } while (performance.now() < limit);
  assert.fail('expected recovery checkpoint');
}

const read = (path: string) => readFile(path, 'utf8').catch((error: unknown) => {
  if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
  throw error;
});
const stat = async (pid: number) => {
  const text = await read(`/proc/${pid}/stat`);
  return text?.slice(text.lastIndexOf(')') + 2).trim().split(' ');
};
function groupAbsent(group: number) {
  try { process.kill(-group, 0); return false; }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return true;
    throw error;
  }
}
const held = () => new Promise<never>(() => {});

const orphan = `
  const {spawn} = require('node:child_process');
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {stdio:'ignore'});
  child.unref();
  console.log(child.pid);
`;
const worker = `
  const {spawnSync} = require('node:child_process');
  const {writeFileSync} = require('node:fs');
  const child = spawnSync(process.execPath, ['-e', ${JSON.stringify(orphan)}], {encoding:'utf8'});
  const pid = Number(child.stdout);
  if (child.status !== 0 || !Number.isSafeInteger(pid) || pid <= 1) process.exit(1);
  writeFileSync(process.argv[1], process.pid + ' ' + pid, {mode:0o600});
  setInterval(()=>{},1000);
`;

async function child(root: string, phase: string) {
  const event = (value: string) => appendFileSync(join(root, 'events'), `${value}\n`, { mode: 0o600 });
  const bindings = new Map(['alice', 'bob'].map(actor => [actor, createRestrictedProvider(async () => {
    event(`open ${actor}`);
    if (phase === 'opening') {
      const cli = await linuxCliSupervisor(join(root, 'control'), ['--no-new-privs', '--'], [
        process.execPath, '-e', worker, join(root, 'pids'),
      ]);
      const supervisor = spawn(cli.path, cli.args, { stdio: 'ignore' });
      assert.ok(supervisor.pid);
      await writeFile(join(root, 'supervisor'), String(supervisor.pid), { mode: 0o600 });
      await held();
    }
    return {
      session: { async sendAndWait({ prompt }) {
        event(`send ${actor} ${prompt}`);
        if (phase === 'sent' || phase === 'stopping') return held();
        return { data: { content: `${actor} reply` } };
      } },
      async retire() { if (phase === 'stopping') await held(); },
    };
  })]));
  const workspace = await createHostedWorkspace(await readDatabaseSettings(), bindings, undefined,
    await readRetirementConfirmation(root));
  process.once('SIGTERM', () => { void workspace.close().then(() => process.exit(0), () => process.exit(1)); });
  await writeFile(join(root, 'ready'), '', { mode: 0o600 });
  if (phase === 'restart') {
    // Keep the independent app alive even if no model work can run.
    process.on('message', () => {});
    return;
  }
  const submit = async (actor: string, id: string, prompt: string) => {
    const run = await workspace.submit(actor, id, randomUUID(), prompt);
    assert.equal(typeof run, 'object');
    if (typeof run === 'object') return run.runId;
    assert.fail('fixture admission failed');
  };
  const active = await submit('alice', nativeId, 'prior');
  if (phase === 'warm') {
    process.on('message', () => {});
    return;
  }
  const stopped = await submit('alice', nativeId, 'never send');
  assert.equal(await workspace.stop('alice', nativeId, stopped).then(run => typeof run === 'object' && run.state), 'stopped');
  await submit('alice', nativeId, 'first retained');
  await workspace.claim('bob', nativeId);
  await submit('bob', nativeId, 'second retained');
  if (phase === 'stopping') {
    await until(async () => (await read(join(root, 'events')))?.includes('send alice prior') || undefined);
    assert.equal(await workspace.stop('alice', nativeId, active).then(run => typeof run === 'object' && run.state), 'stopping');
  }
}

const rows = (settings: DatabaseSettings) => sql(settings, async client => (await client.query<{
  state: string; send_intent: boolean; author: string; reply: string | null;
}>(`SELECT a.state, a.send_intent, a.author, t.reply FROM public.c4_attempt a
  JOIN public.c4_turn t USING (session_id, position) ORDER BY a.id`)).rows);

if (process.argv[2] === '--child') {
  await child(process.argv[3], process.argv[4]).catch(() => process.exit(1));
} else {
  for (const phase of ['opening', 'sent', 'stopping', 'warm']) test(`retained workspace after ${phase} app death`, { timeout: 60_000 }, async () => {
    const root = await arenaScratch('recovery');
    let db: Awaited<ReturnType<typeof disposablePostgres>> | undefined;
    let app: Awaited<ReturnType<typeof launch>> | undefined;
    let cli: { supervisor: number; start: string; group: number; worker: number; orphan: number } | undefined;
    let paused = false;
    async function resumeSupervisor() {
      if (!cli || !paused) return;
      assert.equal((await stat(cli.supervisor))?.[19], cli.start, 'only resume the verified fixture supervisor');
      process.kill(cli.supervisor, 'SIGCONT');
      paused = false;
    }
    async function retired() {
      const owned = cli;
      if (!owned) return;
      await until(async () => groupAbsent(owned.group) && !await stat(owned.supervisor) &&
        !await stat(owned.worker) && !await stat(owned.orphan) || undefined, 8_000);
    }
    async function launch(label: string, mode: string, confirmation?: string) {
      const runtime = join(root, label);
      await mkdir(runtime, { mode: 0o700 });
      const proc = fork(fileURLToPath(import.meta.url), ['--child', runtime, mode], {
        execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        env: { ...process.env, C4_DATABASE_FILE: db?.settingsFile, C4_RUNTIME_DIR: runtime,
          C4_RETIREMENT_CONFIRMATION_FILE: confirmation },
      });
      const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
        proc.once('error', reject);
        proc.once('exit', (code, signal) => resolve({ code, signal }));
      });
      const wait = () => Promise.race([exit, delay(8_000, undefined, { ref: false }).then(() => assert.fail('app did not exit'))]);
      return {
        runtime, pid: proc.pid,
        async ready() {
          await until(async () => {
            assert.equal(proc.exitCode, null, 'app exited before startup checkpoint');
            return read(join(runtime, 'ready'));
          });
        },
        events: () => read(join(runtime, 'events')),
        wait,
        async stop(signal: NodeJS.Signals = 'SIGTERM') {
          proc.kill(signal);
          return wait();
        },
      };
    }
    try {
      db = await disposablePostgres();
      const { settings } = db;
      await sql(settings, async client => {
        await seedReleased(client, false);
        await client.query("UPDATE public.c4_session SET claimant = 'alice' WHERE id = $1", [nativeId]);
      });
      const migration = await acquireWriter(settings);
      try {
        await migration.query('BEGIN');
        await installQueueSchema(migration, 'upgrade', randomUUID(), null);
        await installNotes(migration, 'upgrade', randomUUID());
        await installArtifacts(migration, 'upgrade', randomUUID());
        await migration.query('COMMIT');
      } finally { await migration.close(); }
      app = await launch('prior', phase);
      await app.ready();
      const expected = { opening: 'running', sent: 'running', stopping: 'stopping', warm: 'complete' }[phase];
      await until(async () => {
        const saved = await rows(settings);
        return saved[0]?.state === expected && saved[0].send_intent === (phase !== 'opening') &&
          (phase === 'warm' ? saved.length === 1 : saved.map(r => r.state).slice(1).join() === 'stopped,queued,queued') || undefined;
      });
      if (phase !== 'opening') await until(async () => (await app?.events())?.includes('send alice prior') || undefined);
      if (phase === 'opening') {
        const prior = app.runtime;
        const [w, o] = (await until(() => read(join(prior, 'pids')))).split(' ').map(Number);
        const supervisor = Number(await until(() => read(join(prior, 'supervisor'))));
        assert.ok([w, o, supervisor].every(pid => Number.isSafeInteger(pid) && pid > 1));
        const supervisorStat = await stat(supervisor);
        assert.equal(Number(supervisorStat?.[1]), app.pid);
        const start = supervisorStat?.[19];
        assert.ok(start);
        const group = Number((await stat(w))?.[2]);
        assert.ok(group > 1);
        assert.equal(Number((await stat(o))?.[2]), group);
        assert.notEqual(Number((await stat(o))?.[1]), w, 'real retained orphan');
        cli = { supervisor, start, group, worker: w, orphan: o };
        process.kill(supervisor, 'SIGSTOP');
        paused = true;
        await until(async () => (await stat(supervisor))?.[0] === 'T' || undefined);
      }
      assert.deepEqual(await app.stop('SIGKILL'), { code: null, signal: 'SIGKILL' });
      assert.ok(app.pid && !await stat(app.pid));
      if (cli) assert.equal(groupAbsent(cli.group), false, 'lock release cannot retire the held group');
      db.assertQuiet(['prior', 'never send', 'first retained', 'second retained']);
      await db.restart();
      const inherited = await rows(settings);
      app = await launch('unsafe', 'restart');
      await app.ready();
      await assert.rejects(acquireWriter(settings), { message: 'Private transcript storage unavailable' });
      const blocked = () => sql(settings, async client => (await client.query<{ blocked: boolean }>(
        'SELECT blocked FROM public.c4_execution')).rows[0].blocked);
      assert.equal(await blocked(), true, 'unconfirmed startup durably blocks, even without an active fence');
      assert.equal(await app.events(), undefined);
      assert.deepEqual(await rows(settings), inherited);
      assert.deepEqual(await app.stop(), { code: 0, signal: null });
      assert.equal(await blocked(), true, 'read-only shutdown cannot clear recovery');
      if (cli) assert.equal(groupAbsent(cli.group), false);
      await resumeSupervisor();
      await retired();
      const epoch = () => sql(settings, async client => (await client.query<{ retirement_epoch: string }>(
        'SELECT retirement_epoch FROM public.c4_execution')).rows[0].retirement_epoch);
      const challenge = await epoch();
      assert.match(challenge, /^[0-9a-f-]{36}$/);
      const file = join(root, 'retirement-confirmation');
      await writeFile(file, randomUUID(), { mode: 0o600 });
      app = await launch('wrong', 'restart', file);
      assert.deepEqual(await app.wait(), { code: 1, signal: null });
      assert.equal(await app.events(), undefined);
      assert.equal(await blocked(), true);
      await writeFile(file, `${challenge}\n`);
      await chmod(file, 0o644);
      app = await launch('unprotected', 'restart', file);
      assert.deepEqual(await app.wait(), { code: 1, signal: null });
      assert.equal(await app.events(), undefined);
      await chmod(file, 0o600);
      app = await launch('confirmed', 'restart', file);
      await app.ready();
      assert.ok(challenge !== await epoch(), 'confirmation consumes the prior epoch before opening a context');
      const expectedRows = phase === 'warm' ? inherited : [
        { ...inherited[0], state: phase === 'stopping' ? 'stopped' : 'interrupted' }, inherited[1],
        { state: 'complete', send_intent: true, author: 'alice', reply: 'alice reply' },
        { state: 'complete', send_intent: true, author: 'bob', reply: 'bob reply' },
      ];
      const settle = await until(async () => {
        const saved = await rows(settings);
        return saved.every(row => !['queued', 'running', 'stopping'].includes(row.state)) ? saved : undefined;
      });
      assert.deepEqual(settle, expectedRows);
      assert.equal(await app.events(), phase === 'warm' ? undefined :
        'open alice\nsend alice first retained\nopen bob\nsend bob second retained\n');
      assert.deepEqual(await app.stop(), { code: 0, signal: null });
      app = await launch('stale', 'restart', file);
      assert.deepEqual(await app.wait(), { code: 1, signal: null });
      app = await launch('again', 'restart');
      await app.ready();
      assert.deepEqual(await app.stop(), { code: 0, signal: null });
      assert.equal(await app.events(), undefined);
      assert.deepEqual(await rows(settings), expectedRows);
    } finally {
      try {
        await app?.stop('SIGKILL');
        await resumeSupervisor();
        await retired();
      }
      finally {
        try { await db?.close(); } finally { await rm(root, { recursive: true, force: true }); }
      }
      await assertFree('127.0.0.1', 4435);
    }
  });
}
