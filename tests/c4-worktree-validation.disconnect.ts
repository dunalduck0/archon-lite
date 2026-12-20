import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const ssh = ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ClearAllForwardings=yes', 'homeserver-dev'];

test('disconnect after start removes the exact worktree container without remote client cleanup', { timeout: 90_000 }, async () => {
  assert.equal(process.platform, 'win32');
  const stage = process.env.C4_WORKTREE_VALIDATION_STAGE ?? '';
  assert.match(stage, /^c4-m12-stage\.[a-zA-Z0-9]{8}$/);
  const client = spawn('ssh', [...ssh,
    `cd "$HOME/arena/c4/${stage}/candidate" && exec node tests/c4-worktree-validation-stall.ts`],
  { stdio: ['ignore', 'pipe', 'ignore'] });
  const closed = once(client, 'close');
  let transcript = '';
  client.stdout.setEncoding('utf8').on('data', chunk => { transcript += chunk; });
  try {
    for (let i = 0; i < 400 && client.exitCode === null; i++) {
      assert.ok(transcript.length < 8192);
      if (/^started [a-f0-9]{64}\r?$/m.test(transcript)) break;
      await sleep(100);
    }
  } finally {
    if (client.exitCode === null && client.pid) {
      await execute('powershell.exe', ['-NoProfile', '-Command', `Stop-Process -Id ${client.pid}`]);
    }
    await closed;
  }
  const run = /^validation (c4-node-validation-[A-Za-z0-9]{6})\r?$/m.exec(transcript)?.[1];
  const id = /^started ([a-f0-9]{64})\r?$/m.exec(transcript)?.[1];
  assert.ok(run && id, transcript);
  const folder = `"$HOME/arena/c4/${run}"`;
  const remote = (command: string) => execute('ssh', ['-n', ...ssh, command], { timeout: 8000, maxBuffer: 4096 });
  let evidence = '';
  for (let i = 0; i < 20 && !evidence; i++) {
    ({ stdout: evidence } = await remote(`cd ${folder} && if test -f result; then cat evidence result; fi`));
    if (!evidence) await sleep(500);
  }
  assert.ok(evidence.endsWith(`removed ${id}\nowned worktrees removed\nfail: operator disconnected\n1`), evidence);
  assert.doesNotMatch(evidence, /repository npm test pass/);
  await remote(`cd ${folder} && test ! -e a && test ! -e b &&
    rows=$(DOCKER_CONFIG=$PWD /usr/bin/docker --host unix:///run/user/$(id -u)/docker.sock container ls --all --no-trunc --filter id=${id} --format '{{.ID}}') &&
    test -z "$rows" && rm -- lease evidence result && cd .. && rmdir -- ${run}`);
});
