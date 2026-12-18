import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export function sha256(bytes: string) {
  return createHash('sha256').update(bytes).digest('hex');
}

function removeTree(path: string) {
  if (lstatSync(path).isDirectory()) {
    chmodSync(path, 0o700);
    for (const name of readdirSync(path)) removeTree(join(path, name));
  }
  rmSync(path, { recursive: true });
}

export async function fixture(variant?: 'lifecycle' | 'missing-bin') {
  const base = mkdtempSync(join(tmpdir(), 'sealed-inputs-'));
  const root = join(base, 'operator');
  const inputs = join(root, 'inputs');
  const workspace = join(base, 'workspace');
  const home = join(base, 'developer');
  const marker = join(base, 'script-ran');
  for (const dir of [root, inputs, workspace, home, join(base, 'package')]) mkdirSync(dir, { mode: 0o700 });
  const dependency = {
    name: 'example', version: '1.0.0', bin: { example: 'cli.js' },
    ...(variant === 'lifecycle' ? { scripts: { postinstall: `touch ${marker}` } } : {}),
  };
  writeFileSync(join(base, 'package/package.json'), JSON.stringify(dependency));
  if (variant !== 'missing-bin') {
    writeFileSync(join(base, 'package/cli.js'), '#!/usr/bin/env node\n', { mode: 0o755 });
  }
  const tar = execFileSync('tar', ['-czf', '-', 'package'], { cwd: base });
  const requests: string[] = [];
  const path = '/example/-/example-1.0.0.tgz';
  const serve: RequestListener = (req, res) => {
    requests.push(`${req.method} ${req.url} ${req.headers.authorization ? 'credential' : 'anonymous'}`);
    if (req.url !== path) res.writeHead(404).end();
    else res.end(tar);
  };
  const server = createServer(serve);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected loopback fixture');
  const registry = `http://127.0.0.1:${address.port}`;
  writeFileSync(join(home, '.npmrc'), `//127.0.0.1:${address.port}/:_authToken=ambient-canary\n`);
  const manifest = { name: 'demo', version: '1.0.0', dependencies: { example: '1.0.0' } };
  const entry = {
    version: dependency.version, bin: dependency.bin, resolved: registry + path,
    integrity: `sha512-${createHash('sha512').update(tar).digest('base64')}`,
  };
  const lock = { lockfileVersion: 3, packages: { '': manifest, 'node_modules/example': entry } };
  const target = {
    repoId: 17, image: `node@sha256:${'a'.repeat(64)}`, node: process.versions.node,
    npm: execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim(),
    platform: `${process.platform}-${process.arch}`, policy: 'npm-ci-v1',
  };
  const approval = {
    ...target, registry, revision: 'b'.repeat(40),
    manifestHash: sha256(JSON.stringify(manifest)), lockHash: sha256(JSON.stringify(lock)),
  };
  const approvalPath = join(root, 'approval.json');
  function approve(pkg: unknown = manifest, pinned: unknown = lock, changes = {}) {
    const json = JSON.stringify(pkg);
    const lockJson = JSON.stringify(pinned);
    for (const dir of [inputs, workspace]) {
      writeFileSync(join(dir, 'package.json'), json);
      writeFileSync(join(dir, 'package-lock.json'), lockJson);
    }
    writeFileSync(approvalPath, JSON.stringify({
      ...approval, manifestHash: sha256(json), lockHash: sha256(lockJson), ...changes,
    }), { mode: 0o600 });
  }
  approve();

  function start(...extra: string[]) {
    const child = spawn(process.execPath, [
      '--import', 'tsx', resolve('src/sandbox/prepare-inputs.ts'), root, ...extra,
    ], {
      env: { PATH: process.env.PATH, HOME: home, NODE_AUTH_TOKEN: 'ambient-canary',
        npm_config_userconfig: join(home, '.npmrc'), npm_config_offline: 'true' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { output += bytes; });
    const result = once(child, 'close').then(([code]) => ({ code, output }));
    return { child, result };
  }
  return {
    root, inputs, workspace, marker, target, approvalPath, approval, manifest, entry, lock,
    approve, requests, server, serve, start, prepare: (...extra: string[]) => start(...extra).result,
    async cleanup() {
      server.closeAllConnections();
      await new Promise<void>(done => server.close(() => done()));
      removeTree(base);
    },
  };
}
