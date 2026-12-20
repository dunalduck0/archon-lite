import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { runCheck } from '../src/sessions/container.js';

test('real isolated Node, enforced limits and disposal', async () => {
  const name = `c2-${randomUUID()}`;
  const check = async (code, expected) => {
    const status = await runCheck(name, 'build', { 'build.js': code }, new AbortController().signal, async () => {});
    assert.equal(status, expected);
    assert.equal(execFileSync('docker', ['ps', '-aq', '--filter', `name=^/${name}$`]).length, 0);
  };
  await check(`
    const fs = require('fs'), assert = require('assert');
    assert.equal(process.getuid(), 1000);
    assert.deepEqual(Object.keys(require('os').networkInterfaces()), ['lo']);
    for (const path of ['/var/run/docker.sock','/run/user','/home/node/.ssh','/workspace',
        ${JSON.stringify(process.cwd() + '/test/isolation.js')}])
      assert(!fs.existsSync(path));
    assert.deepEqual(fs.readdirSync('/work'), ['build.js']);
    const db = require('net').connect(4202, '127.0.0.1');
    db.on('connect', () => assert.fail('host service visible'));
    db.on('error', error => assert.equal(error.code, 'ECONNREFUSED'));
    assert(!process.env.PGPASSWORD && !process.env.C2_FINGERPRINT_KEY);
    assert.throws(() => fs.writeFileSync('/tmp/out','x'), /EROFS/);
    assert.throws(() => fs.writeFileSync('full',Buffer.alloc(20*1024*1024)), /ENOSPC/);
    const children = Array.from({length:40}, () => require('child_process').spawn('sleep',['1']));
    let denied = false;
    for (const child of children) child.on('error', e => { if(e.code==='EAGAIN') denied=true });
    process.on('exit', () => assert(denied));
  `, 'passed');
  await check('process.exit(1)', 'failed');
  await check('process.exit(125)', 'failed');
  await check('process.stdout.write("a".repeat(200000))', 'failed');
  await check('while(true){}', 'failed');
  await check('const a=[]; while(true) a.push(Buffer.alloc(8*1024*1024,1))', 'failed');
});
