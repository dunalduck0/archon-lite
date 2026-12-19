// Operator executable only. Neither the broker nor the agent imports this job.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { lstatSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createServer, get as httpGet, type IncomingMessage } from 'node:http';
import { get as httpsGet } from 'node:https';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { treeDigest, verifiedTree } from './input-cache.js';
import { checkInstalled, validateSources } from './input-policy.js';
import { approvalFor, approvedBytes, parseObject, readInput, requireInput } from './inputs.js';

// This executable handles one job. Never expose paths, npm output or package
// data in diagnostics; identify the failed operation instead.
let stage = 'inputs';

// Do not let npm follow a redirect to an unapproved registry. Supply only
// exact, integrity-checked tarballs through a per-job loopback registry.
async function download(url: string, integrity: string, signal: AbortSignal) {
  const get = url.startsWith('https:') ? httpsGet : httpGet;
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    get(url, { signal, agent: false }, resolve).on('error', reject);
  });
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    requireInput(response.statusCode === 200);
    for await (const chunk of response) {
      requireInput(Buffer.isBuffer(chunk));
      size += chunk.length;
      requireInput(size <= 128 * 1024 * 1024);
      chunks.push(chunk);
    }
  } finally {
    response.destroy();
  }
  const bytes = Buffer.concat(chunks);
  requireInput(`sha512-${createHash('sha512').update(bytes).digest('base64')}` === integrity);
  return bytes;
}

async function install(project: string, npm: string, registry: string,
  tarballs: Map<string, string>, signal: AbortSignal) {
  const job = dirname(project);
  const local = createServer(async (req, res) => {
    try {
      const path = req.url ?? '';
      const sri = tarballs.get(path);
      requireInput(req.method === 'GET' && sri);
      res.end(await download(registry + path, sri, signal));
    } catch {
      res.writeHead(403).end();
    }
  });
  local.listen(0, '127.0.0.1');
  await once(local, 'listening');
  try {
    const address = local.address();
    requireInput(address && typeof address !== 'string');
    signal.throwIfAborted();
    const child = spawn(process.execPath, [
      npm, 'ci', '--ignore-scripts', '--no-audit', '--no-fund',
      `--registry=http://127.0.0.1:${address.port}/`, '--replace-registry-host=always',
      '--fetch-retries=0', '--no-update-notifier', '--workspaces=false',
    ], {
      cwd: project, stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        HOME: job, TMPDIR: job, PATH: dirname(process.execPath),
        npm_config_userconfig: join(job, 'user.npmrc'),
        npm_config_globalconfig: join(job, 'global.npmrc'),
        npm_config_cache: join(job, 'cache'),
      },
    });
    let diagnostic = '';
    child.stderr.on('data', bytes => {
      if (diagnostic.length < 4096) diagnostic += bytes;
    });
    const stop = () => child.kill('SIGKILL');
    signal.addEventListener('abort', stop, { once: true });
    try {
      const [code] = await once(child, 'close');
      if (code !== 0 && !signal.aborted) {
        const reason = /^npm error code (E403|EINTEGRITY|EUSAGE|ENOENT|EACCES|EEXIST|ETARGET|ECONNREFUSED|EINVALIDPACKAGENAME)$/m.exec(diagnostic);
        if (reason) stage = `npm ci ${reason[1]}`;
      }
      requireInput(code === 0);
    } finally {
      signal.removeEventListener('abort', stop);
    }
  } finally {
    local.close();
    local.closeAllConnections();
  }
}

async function unlockForRemoval(path: string): Promise<void> {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return;
  await chmod(path, 0o700);
  for (const child of await readdir(path, { withFileTypes: true })) {
    if (child.isDirectory()) await unlockForRemoval(join(path, child.name));
  }
}

async function prepare(root: string, signal: AbortSignal) {
  const approval = await approvalFor(root);
  const { key, target, registry, seal, tree } = approval;
  const npm = await realpath(join(dirname(process.execPath), 'npm'));
  const npmPackage = parseObject(await readInput(join(dirname(npm), '..', 'package.json')));
  requireInput(target.node === process.versions.node && target.platform === `${process.platform}-${process.arch}` &&
    npmPackage.name === 'npm' && target.npm === npmPackage.version);
  const inputs = join(root, 'inputs');
  const { manifest, lock } = await approvedBytes(inputs, approval);
  requireInput((await readdir(inputs)).length === 2);
  const sources = validateSources(manifest, lock, registry);
  const pending = join(root, `${key}.pending`);
  await mkdir(pending, { mode: 0o700 }); // exclusive per approval, including after a hard interruption
  const project = join(pending, 'project');
  let staged: string | undefined;
  try {
    if (lstatSync(tree, { throwIfNoEntry: false }) || lstatSync(seal, { throwIfNoEntry: false })) {
      stage = 'reuse';
      await verifiedTree(approval);
      return;
    }
    await mkdir(project);
    await writeFile(join(project, 'package.json'), manifest);
    await writeFile(join(project, 'package-lock.json'), lock);
    stage = 'npm ci';
    await install(project, npm, registry, sources.tarballs, signal);
    // A cross-parent directory rename needs write access to update `..`.
    // Stage beside the destination before removing write permissions.
    stage = 'seal';
    staged = await mkdtemp(join(root, '.staging-'));
    await rename(join(project, 'node_modules'), staged);
    const digest = await treeDigest(staged, true);
    stage = 'installed packages';
    await checkInstalled(staged, sources);
    stage = 'digest';
    requireInput(await treeDigest(staged) === digest);
    stage = 'publication';
    requireInput((await approvalFor(root)).key === key);
    signal.throwIfAborted();
    // The receipt lives outside the artifact. A crash before the final
    // same-filesystem rename cannot expose a partially prepared tree.
    await writeFile(seal, `${key} ${digest}\n`, { flag: 'wx', mode: 0o400 });
    try {
      signal.throwIfAborted();
      await rename(staged, tree);
      staged = undefined;
    } catch (error) {
      await rm(seal);
      throw error;
    }
  } finally {
    if (staged) {
      await unlockForRemoval(staged);
      await rm(staged, { recursive: true, force: true });
    }
    await rm(pending, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  const timer = setTimeout(stop, 300_000);
  try {
    const root = process.argv[2];
    requireInput(root && process.argv.length === 3);
    await prepare(root, controller.signal);
    console.log('Sealed inputs verified.');
  } catch {
    console.error(`Operator preparation refused (${controller.signal.aborted ? 'interrupted' : stage}).`);
    process.exitCode = 1;
  } finally {
    clearTimeout(timer);
    stop();
  }
}
