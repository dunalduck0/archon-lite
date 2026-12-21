import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { temporary } from './helpers.js';

test('protected and public HTML work in a hidden Windows checkout without exposing dotfiles', async t => {
  const root = await temporary(t); const checkout = join(root, '.copilot', 'checkout');
  await mkdir(checkout, { recursive: true });
  await Promise.all([cp('src', join(checkout, 'src'), { recursive: true }), cp('web', join(checkout, 'web'), { recursive: true }), cp('package.json', join(checkout, 'package.json'))]);
  await symlink(resolve('node_modules'), join(checkout, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const script = `import { listen } from './src/web/index.js'; import { Sessions } from './src/sessions/index.js'; import { Store } from './src/store/index.js'; import { ServiceError } from './src/store/common.js'; const sessions=new Sessions(new Store('./data'),{select:()=>({mode:'fixture'})}); const identity={async actor(){throw new ServiceError(401,'Sign in to continue.');}}; const server=await listen({sessions,identity,host:'127.0.0.1',port:0,ephemeral:true}); console.log(server.address().port); process.on('SIGTERM',()=>server.close());`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: checkout, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let output = ''; let errors = '';
  child.stderr.on('data', data => { errors += data; });
  const port = await new Promise((resolve, reject) => {
    child.stdout.on('data', data => { output += data; const value = output.match(/^(\d+)/); if (value) resolve(value[1]); });
    child.once('exit', () => reject(new Error(errors || output)));
  });
  const origin = `http://127.0.0.1:${port}`;
  const protectedRoute = await fetch(origin);
  assert.equal(protectedRoute.status, 401); assert.match(await protectedRoute.text(), /Sign in with GitHub/);
  const publicRoute = await fetch(`${origin}/app.js`);
  assert.equal(publicRoute.status, 200); assert.match(await publicRoute.text(), /session/i);
  child.kill(); await once(child, 'exit');
});
