import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { performance } from 'node:perf_hooks';
import { setTimeout } from 'node:timers/promises';
import { ModelCleanupFailed } from '../src/model/contract.ts';
import { createRestrictedProvider } from '../src/model/copilot.ts';
import { linuxCliSupervisor } from '../src/model/linux-cli.ts';

test('retiring a partial open fences late sends and waits for actual cleanup', async () => {
  const connection = Promise.withResolvers();
  const started = Promise.withResolvers();
  const exit = Promise.withResolvers();
  const entered = Promise.withResolvers();
  let sends = 0;
  const provider = createRestrictedProvider(() => {
    started.resolve();
    return connection.promise;
  });
  const controller = new AbortController();
  const opening = provider.beginOpen(controller.signal);
  await started.promise;
  controller.abort();
  const retirement = opening.retire();
  connection.resolve({
    session: { async sendAndWait() { sends++; } },
    async retire() { entered.resolve(); await exit.promise; },
  });
  await assert.rejects(opening.ready);
  await entered.promise;
  assert.equal(await Promise.race([retirement.then(() => true), Promise.resolve(false)]), false);
  exit.resolve();
  await retirement;
  assert.equal(sends, 0);
});

test('a timed-out cleanup stays failed after late exit and poisons the binding', async () => {
  const exit = Promise.withResolvers();
  let opens = 0;
  const provider = createRestrictedProvider(async () => {
    opens++;
    return {
      session: { async sendAndWait() { return { data: { content: 'unused' } }; } },
      retire: () => exit.promise,
    };
  });
  const opening = provider.beginOpen(new AbortController().signal);
  const context = await opening.ready;
  const retirement = opening.retire(performance.now() + 25);
  await assert.rejects(context.send('must not send', new AbortController().signal));
  await assert.rejects(retirement, { name: 'ModelCleanupFailed' });
  exit.resolve();
  await assert.rejects(opening.retire(), { name: 'ModelCleanupFailed' });
  await assert.rejects(provider.open(new AbortController().signal));
  assert.equal(opens, 1);
});

test('cleanup errors during failed opening propagate as negative proof', async () => {
  for (const failure of [new ModelCleanupFailed('private detail'), new Error('unexpected partial SDK open')]) {
    const provider = createRestrictedProvider(async () => { throw failure; });
    const opening = provider.beginOpen(new AbortController().signal);
    await assert.rejects(opening.ready, { name: 'ModelCleanupFailed', message: 'cleanup' });
    await assert.rejects(opening.retire(), { name: 'ModelCleanupFailed', message: 'cleanup' });
    await assert.rejects(provider.open(new AbortController().signal));
  }
});

test('retirement does not publish a late SDK reply even if cleanup already succeeded', async () => {
  const reply = Promise.withResolvers();
  const started = Promise.withResolvers();
  const provider = createRestrictedProvider(async () => ({
    session: { async sendAndWait() { started.resolve(); return reply.promise; } },
    async retire() {},
  }));
  const opening = provider.beginOpen(new AbortController().signal);
  const context = await opening.ready;
  const pending = context.send('synthetic', new AbortController().signal);
  await started.promise;
  await opening.retire();
  reply.resolve({ data: { content: 'late' } });
  await assert.rejects(pending, { name: 'AbortError' });
});

if (process.platform === 'linux') {
  test('Ubuntu retirement proves exit of a held child and its orphan; session escape is denied', async () => {
    const root = await mkdtemp(join(process.env.C4_RUNTIME_DIR ?? tmpdir(), 'c4-retirement-test-'));
    const runtime = join(root, 'worker.json');
    const orphan = `
      const {spawn} = require('node:child_process');
      const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},8000)'], {stdio:'ignore'});
      child.unref();
      console.log(child.pid);
    `;
    const fixture = `
      const {spawnSync} = require('node:child_process');
      const {writeFileSync} = require('node:fs');
      const escape = spawnSync('/usr/bin/setsid', ['/usr/bin/true']);
      const orphan = spawnSync(process.execPath, ['-e', ${JSON.stringify(orphan)}], {encoding:'utf8'});
      writeFileSync(process.argv[1], JSON.stringify({worker:process.pid, child:Number(orphan.stdout), escape:escape.status}));
      setTimeout(()=>{}, 8000);
    `;
    let supervisor;
    try {
      supervisor = await linuxCliSupervisor(join(root, 'control'), ['--no-new-privs', '--'], [
        process.execPath, '-e', fixture, runtime,
      ]);
      const child = spawn(supervisor.path, supervisor.args, { stdio: 'ignore' });
      const exited = new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (code, signal) => resolve({ code, signal }));
      });
      let observed;
      const limit = performance.now() + 2000;
      while (!observed && performance.now() < limit) {
        try {
          observed = JSON.parse(await readFile(runtime, 'utf8'));
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          await setTimeout(15);
        }
      }
      assert.ok(observed);
      assert.equal(observed.escape, 1);
      assert.ok(Number.isSafeInteger(observed.child) && observed.child > 1);
      const stat = await readFile(`/proc/${observed.child}/stat`, 'utf8');
      const [, parent] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      assert.notEqual(Number(parent), observed.worker);
      await supervisor.retire();
      assert.deepEqual(await exited, { code: 0, signal: null });
      for (const pid of [observed.worker, observed.child]) {
        assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
      }
    } finally {
      await supervisor?.retire();
      await rm(root, { recursive: true, force: true });
    }
  });

  test('Ubuntu supervisor rejects an unverified parent without launching or recording proof', async () => {
    const root = await mkdtemp(join(process.env.C4_RUNTIME_DIR ?? tmpdir(), 'c4-retirement-test-'));
    const file = join(root, 'unwanted-launch');
    const control = join(root, 'control');
    try {
      const supervisor = await linuxCliSupervisor(control, ['--no-new-privs', '--'], [
        process.execPath, '-e', 'require("node:fs").writeFileSync(process.argv[1],"unexpected")', file,
      ]);
      const [script, role, path, , ...args] = supervisor.args;
      const child = spawn(supervisor.path, [script, role, path, '1', ...args], { stdio: 'ignore' });
      const code = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', resolve);
      });
      assert.equal(code, 1);
      await assert.rejects(supervisor.retire(performance.now() + 60), ModelCleanupFailed);
      await assert.rejects(readFile(file), { code: 'ENOENT' });
      await assert.rejects(readFile(join(control, 'retired')), { code: 'ENOENT' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
