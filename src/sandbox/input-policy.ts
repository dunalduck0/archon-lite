import { lstatSync } from 'node:fs';
import { readdir, readlink } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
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

function edges(data: Record<string, unknown>, root = false) {
  const result = new Map<string, Map<string, string>>();
  for (const field of dependencyFields) {
    if (!root && field === 'devDependencies') continue; // not installed for dependencies
    const dependencies = new Map<string, string>();
    for (const [name, spec] of Object.entries(record(data[field] ?? {}))) {
      // Require exact resolutions even for peers and optional edges. Do not
      // implement a second semver solver or fall back to an ambient package.
      requireInput(name.length <= 214 && packageName.test(name) && typeof spec === 'string' && version.test(spec));
      dependencies.set(name, spec);
    }
    result.set(field, dependencies);
  }
  return result;
}

function commands(name: string, bin: unknown) {
  const entries = typeof bin === 'string' ? { [name.slice(name.lastIndexOf('/') + 1)]: bin } : record(bin ?? {});
  const result = new Map<string, string>();
  for (const [command, target] of Object.entries(entries)) {
    requireInput(command.length <= 214 && /^[\w-][\w.-]*$/.test(command));
    requireInput(typeof target === 'string' && target.length <= 100);
    const path = target.replace(/^\.\//, '');
    requireInput(path.split('/').every(part => /^[\w.-]+$/.test(part) && part !== '.' && part !== '..'));
    result.set(command, path);
  }
  return result;
}

interface Package {
  name: string;
  version: string;
  edges: ReturnType<typeof edges>;
  bins: Map<string, string>;
}

// Locations are relative to the root node_modules. Search the package's
// children first, then each ancestor's children, including the hoisted root.
function checkResolutions(installed: Map<string, Package>, path: string, required: Package['edges']) {
  const parents = path ? path.split('/node_modules/') : [];
  const prefixes = [''];
  let prefix = '';
  for (const part of parents) {
    requireInput(installed.has(prefix + part));
    prefix += `${part}/node_modules/`;
    prefixes.unshift(prefix);
  }
  for (const dependencies of required.values()) {
    for (const [name, pin] of dependencies) {
      const prefix = prefixes.find(candidate => installed.has(candidate + name));
      requireInput(prefix !== undefined && installed.get(prefix + name)?.version === pin);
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
  const direct = edges(pkg, true);
  only(pinned, ['name', 'version', 'lockfileVersion', 'requires', 'packages']);
  requireInput(pinned.lockfileVersion === 3);
  const packages = record(pinned.packages);
  const root = record(packages['']);
  only(root, common);
  for (const field of ['name', 'version', ...dependencyFields]) {
    requireInput(isDeepStrictEqual(root[field], pkg[field]));
  }
  const tarballs = new Map<string, { integrity: string; copies: number }>();
  const installed = new Map<string, Package>();
  let binCount = 0;
  for (const [path, value] of Object.entries(packages)) {
    if (path === '') continue;
    const entry = record(value);
    only(entry, [...common, 'resolved', 'integrity', 'dev', 'peer', 'optional', 'devOptional',
      'peerDependenciesMeta', 'os', 'cpu', 'libc', 'funding', 'deprecated']);
    requireInput(entry.devDependencies === undefined);
    const location = path.slice('node_modules/'.length);
    const names = location.split('/node_modules/');
    const name = names.at(-1);
    requireInput(path.startsWith('node_modules/') && name && names.length <= 8 && installed.size < 512 &&
      names.every(part => part.length <= 214 && part !== 'node_modules' && packageName.test(part)));
    requireInput(entry.name === undefined || entry.name === name);
    requireInput(typeof entry.version === 'string' && version.test(entry.version));
    const bins = commands(name, entry.bin);
    binCount += bins.size;
    requireInput(binCount <= 1024);
    const route = `/${name}/-/${name.split('/').at(-1)}-${entry.version}.tgz`;
    requireInput(entry.resolved === registry + route);
    const sri = entry.integrity;
    requireInput(typeof sri === 'string' && /^sha512-[A-Za-z0-9+/]{86}==$/.test(sri));
    const prior = tarballs.get(route);
    requireInput(!prior || prior.integrity === sri);
    tarballs.set(route, { integrity: sri, copies: (prior?.copies ?? 0) + 1 });
    installed.set(location, { name, version: entry.version, edges: edges(entry), bins });
  }
  requireInput(installed.size > 0);
  checkResolutions(installed, '', direct);
  for (const [path, entry] of installed) checkResolutions(installed, path, entry.edges);
  return { tarballs, installed };
}

// Inspect every node_modules, including those embedded in archive subtrees.
// Only npm's root receipt, package directories, scopes and known bin links
// may occur at a module boundary.
async function inventory(modules: string, installed: Map<string, Package>) {
  const packages = new Set<string>();
  const scopes = new Set<string>();
  const roots = new Set([modules]);
  const links = new Map<string, string>();
  for (const [path, entry] of installed) {
    const dir = join(modules, path);
    packages.add(dir);
    roots.add(join(dir, 'node_modules'));
    const scoped = entry.name.startsWith('@');
    if (scoped) scopes.add(dirname(dir));
    const bin = join(scoped ? dirname(dirname(dir)) : dirname(dir), '.bin');
    for (const [command, target] of entry.bins) {
      const link = join(bin, command);
      requireInput(!links.has(link));
      links.set(link, relative(bin, join(dir, target)));
    }
  }
  for (const item of await readdir(modules, { recursive: true, withFileTypes: true })) {
    const parent = item.parentPath;
    const path = join(parent, item.name);
    if (item.name === 'node_modules') requireInput(roots.has(path) && item.isDirectory());
    if (roots.has(parent) || scopes.has(parent)) {
      if (parent === modules && item.name === '.package-lock.json' && item.isFile()) continue;
      requireInput(item.isDirectory() && (packages.has(path) || scopes.has(path) ||
        (roots.has(parent) && item.name === '.bin')));
    } else if (roots.has(dirname(parent)) && basename(parent) === '.bin') {
      requireInput(item.isSymbolicLink() && links.get(path) === await readlink(path));
      links.delete(path);
    }
  }
  requireInput(links.size === 0);
}

// A lock can omit hasInstallScript. Inspect the actual package manifests
// after verifying all links; never execute a binary to probe usability.
export async function checkInstalled(modules: string, sources: ReturnType<typeof validateSources>) {
  await inventory(modules, sources.installed);
  for (const [path, expected] of sources.installed) {
    const dir = join(modules, path);
    const pkg = parseObject(await readInput(join(dir, 'package.json')));
    requireInput(pkg.name === expected.name && pkg.version === expected.version);
    checkScripts(pkg);
    requireInput(!lstatSync(join(dir, 'binding.gyp'), { throwIfNoEntry: false }));
    requireInput(isDeepStrictEqual(edges(pkg), expected.edges));
    requireInput(isDeepStrictEqual(commands(expected.name, pkg.bin), expected.bins));
    for (const bin of expected.bins.values()) {
      const file = lstatSync(join(dir, bin));
      requireInput(file.isFile() && (file.mode & 0o111) !== 0);
    }
  }
}
