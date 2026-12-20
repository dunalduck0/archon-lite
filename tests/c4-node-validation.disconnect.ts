import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const args = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ClearAllForwardings=yes'];
const host = 'homeserver-dev';
const exec = promisify(execFile);

test('closing only the SSH client leaves Ubuntu to refuse and remove the exact owned container', {
  timeout: 45_000,
}, async () => {
  assert.equal(process.platform, 'win32');
  const checkout = process.env.C4_NODE_VALIDATION_STAGE ?? '';
  assert.match(checkout, /^c4-m11-stage-[a-zA-Z0-9]{8}$/);
  const child = spawn('ssh', [...args, '-T', host,
    `cd "$HOME/arena/c4/${checkout}/candidate" && exec node tests/c4-node-validation-stall.ts`],
  { stdio: ['ignore', 'pipe', 'ignore'] });
  const closed = once(child, 'close');
  let transcript = '';
  let name: string | undefined;
  let id: string | undefined;
  try {
    child.stdout.setEncoding('utf8').on('data', data => { transcript += data; });
    for (let i = 0; i < 100 && !id && child.exitCode === null; i++) {
      assert.ok(transcript.length < 8192);
      name = /^validation (c4-node-validation-[a-zA-Z0-9]{6})\r?$/m.exec(transcript)?.[1];
      id = /^started ([0-9a-f]{64})\r?$/m.exec(transcript)?.[1];
      if (!id) await sleep(100);
    }
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    await closed;
  }
  assert.ok(name && id, transcript || `fixed SSH client did not report owned start (status ${child.exitCode})`);
  let evidence = '';
  const path = `"$HOME/arena/c4/${name}"`;
  for (let i = 0; i < 20; i++) {
    const { stdout } = await exec('ssh', [...args, '-n', '-T', host,
      `cd ${path} && if test -f result; then cat evidence; cat result; fi`], { timeout: 8000, maxBuffer: 4096 });
    if (stdout) { evidence = stdout; break; }
    await sleep(500);
  }
  assert.ok(evidence.endsWith(`removed ${id}\nfail: operator disconnected\n1`), evidence);
  assert.doesNotMatch(evidence, /c4 (?:smoke|build|test) pass/);
  await exec('ssh', [...args, '-n', '-T', host,
    `cd ${path} && rows=$(DOCKER_CONFIG=$PWD /usr/bin/docker --host unix:///run/user/$(id -u)/docker.sock container ls --all --no-trunc --filter id=${id} --format '{{.ID}}') && test -z "$rows" && rm -- evidence result lease && cd .. && rmdir -- ${name}`],
  { timeout: 8000, maxBuffer: 4096 });
});
