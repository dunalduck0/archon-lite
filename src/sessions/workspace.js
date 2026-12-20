import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { validPath } from './content.js';

export function catalog() {
  const build = `const fs = process.getBuiltinModule('fs');
    if (!fs.readFileSync('value.txt','utf8').startsWith('ready')) process.exit(1);
    fs.writeFileSync('value.txt', 'disposable');`;
  const test = `if (!process.getBuiltinModule('fs').readFileSync('value.txt','utf8').startsWith('ready'))
    process.exit(1);`;
  const sample = { 'value.txt': 'pending', 'build.js': build, 'test.js': test };
  return new Map([
    ['sample', sample],
    ['broken-build', { ...sample, 'build.js': 'process.exit(2)' }],
    ['broken-test', { ...sample, 'test.js': 'process.exit(3)' }]
  ]);
}

const digest = files => createHash('sha256').update(JSON.stringify(Object.entries(files).sort())).digest('hex');
const uuid = /^[a-f0-9-]{36}$/;
const invalid = () => { throw Error('Workspace unavailable'); };

function stage(workspace, files, check) {
  const revision = randomUUID();
  const dir = `c2-${workspace}/${revision}`;
  mkdirSync(dir, { mode: 0o700 });
  for (const [path, text] of Object.entries(files)) {
    if (!validPath(path) || check(path) !== path || check(text) !== text || Buffer.byteLength(text) > 4096) invalid();
    writeFileSync(`${dir}/${path}`, text, { flag: 'wx', mode: 0o400 });
  }
  return { revision, digest: digest(files), build: 'not-run', test: 'not-run', phase: 'editing' };
}

export function initialize(catalog, repositoryId, check) {
  const files = catalog?.get(repositoryId);
  if (!files) throw Error('Invalid');
  const workspace = randomUUID();
  mkdirSync(`c2-${workspace}`, { mode: 0o700 });
  const initial = stage(workspace, files, check);
  return { repositoryId, workspace, snapshot: initial.digest, paths: [], ...initial };
}

export function readRevision(target, check) {
  try {
    const { workspace, revision } = target;
    if (!uuid.test(workspace) || !uuid.test(revision)) invalid();
    const root = `c2-${workspace}`, dir = `${root}/${revision}`;
    if (!lstatSync(root).isDirectory() || !lstatSync(dir).isDirectory()) invalid();
    const files = Object.create(null);
    for (const path of readdirSync(dir)) {
      if (!validPath(path) || check(path) !== path) invalid();
      const file = `${dir}/${path}`, stat = lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096) invalid();
      const body = readFileSync(file);
      const text = body.toString('utf8');
      if (!body.equals(Buffer.from(text)) || check(text) !== text) invalid();
      files[path] = text;
    }
    if (digest(files) !== target.digest) invalid();
    return files;
  } catch { invalid(); }
}

export function edit(target, { path, text }, check) {
  const files = readRevision(target, check);
  if (!Object.hasOwn(files, path)) return null;
  files[path] = text;
  const paths = [...new Set([...target.paths, path])];
  return { ...target, ...stage(target.workspace, files, check), paths };
}
