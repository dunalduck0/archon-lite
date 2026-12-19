import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseObject, readInput, record, requireInput } from './inputs.js';

const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const version = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9a-zA-Z.-]+)?$/;
const dependencyFields = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const lifecycle = ['preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare'];

function only(data: Record<string, unknown>, fields: string[]) {
  requireInput(Object.keys(data).every(key => fields.includes(key)));
}

function checkScripts(data: Record<string, unknown>) {
  const scripts = record(data.scripts ?? {});
  requireInput(!lifecycle.some(key => Object.hasOwn(scripts, key)) && !data.hasInstallScript && !data.gypfile);
}

function checkEdges(data: Record<string, unknown>, direct: boolean) {
  for (const field of dependencyFields) {
    for (const [name, spec] of Object.entries(record(data[field] ?? {}))) {
      requireInput(packageName.test(name) && typeof spec === 'string');
      // Only registry semver edges; no aliases, tags, repository shorthands,
      // URLs, workspaces or local paths. The lock pins every resolution below.
      requireInput(version.test(spec) || (!direct && /^[~^<>=0-9.*x| -]+$/.test(spec)));
    }
  }
}

export function validateSources(manifest: Buffer, lock: Buffer, registry: string) {
  const pkg = parseObject(manifest);
  const pinned = parseObject(lock);
  const common = ['name', 'version', 'license', 'engines', 'bin', ...dependencyFields];
  only(pkg, [...common, 'private', 'type', 'scripts', 'description', 'main']);
  requireInput(typeof pkg.name === 'string' && packageName.test(pkg.name));
  requireInput(typeof pkg.version === 'string' && version.test(pkg.version));
  checkScripts(pkg);
  checkEdges(pkg, true);
  only(pinned, ['name', 'version', 'lockfileVersion', 'requires', 'packages']);
  requireInput(pinned.lockfileVersion === 3);
  const packages = record(pinned.packages);
  const root = record(packages['']);
  only(root, common);
  for (const field of ['name', 'version', ...dependencyFields]) {
    requireInput(isDeepStrictEqual(root[field], pkg[field]));
  }
  const tarballs = new Map<string, string>();
  const installed = new Map<string, { name: string; version: string }>();
  for (const [path, value] of Object.entries(packages)) {
    if (path === '') continue;
    const entry = record(value);
    only(entry, [...common, 'resolved', 'integrity', 'dev', 'peer', 'optional', 'devOptional',
      'peerDependenciesMeta', 'os', 'cpu', 'libc', 'funding', 'deprecated']);
    const location = path.slice('node_modules/'.length);
    const names = location.split('/node_modules/');
    const name = names.at(-1);
    requireInput(path.startsWith('node_modules/') && name && names.every(part => packageName.test(part)));
    requireInput(entry.name === undefined || entry.name === name);
    requireInput(typeof entry.version === 'string' && version.test(entry.version));
    checkEdges(entry, false);
    const route = `/${name}/-/${name.split('/').at(-1)}-${entry.version}.tgz`;
    requireInput(entry.resolved === registry + route);
    const sri = entry.integrity;
    requireInput(typeof sri === 'string' && /^sha512-[A-Za-z0-9+/]{86}==$/.test(sri));
    requireInput(!tarballs.has(route) || tarballs.get(route) === sri);
    tarballs.set(route, sri);
    installed.set(location, { name, version: entry.version });
  }
  requireInput(installed.size > 0);
  return { tarballs, installed };
}

// A lock can omit hasInstallScript. Inspect the actual package manifests
// after verifying all links; never execute a binary to probe usability.
export async function checkInstalled(modules: string, sources: ReturnType<typeof validateSources>) {
  for (const [path, expected] of sources.installed) {
    const dir = join(modules, path);
    const pkg = parseObject(await readInput(join(dir, 'package.json')));
    requireInput(pkg.name === expected.name && pkg.version === expected.version);
    checkScripts(pkg);
    requireInput(!lstatSync(join(dir, 'binding.gyp'), { throwIfNoEntry: false }));
    const bins = typeof pkg.bin === 'string' ? [pkg.bin] : Object.values(record(pkg.bin ?? {}));
    for (const bin of bins) {
      requireInput(typeof bin === 'string' && /^(?:\.\/)?[\w.-]+(?:\/[\w.-]+)*$/.test(bin) &&
        !bin.split('/').includes('..'));
      const file = lstatSync(join(dir, bin));
      requireInput(file.isFile() && (file.mode & 0o111) !== 0);
    }
  }
}
