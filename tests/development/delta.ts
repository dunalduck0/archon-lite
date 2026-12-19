import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

type Entry = { path: string; mode: '100644' | '100755' };
type File = Entry & { bytes: Buffer };
type Inventory = Entry & { sha256: string };

export interface Delta {
  pin: string;
  baseline: File[];
  patch: Buffer;
  expected: Inventory[];
}

class Refusal extends Error {}

function requireThat(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Refusal(message);
}

// No inherited repository/index overrides, external diff, lazy fetch or optional index refresh.
function git(cwd: string, args: string[], input?: Buffer | string, isolated = false) {
  const { PATH, SystemRoot, HOME, USERPROFILE, XDG_CONFIG_HOME } = process.env;
  const run = spawnSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.autocrlf=false', ...args], {
    cwd, input, timeout: 30_000, maxBuffer: 128 * 1024 * 1024,
    env: {
      PATH, SystemRoot, HOME, USERPROFILE, XDG_CONFIG_HOME,
      GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1',
      GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1',
      ...(isolated && { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CEILING_DIRECTORIES: dirname(cwd) }),
    },
  });
  requireThat(!run.error && run.status === 0, 'Git operation failed');
  return run.stdout;
}

function records(bytes: Buffer) {
  const result = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes).split('\0');
  requireThat(result.pop() === '', 'invalid Git listing');
  return result;
}

function validate(paths: string[]) {
  const seen = new Map<string, string>();
  for (const path of paths) {
    let prefix = '';
    for (const part of path.split('/')) {
      requireThat(part && part.normalize() === part && Buffer.from(part).toString() === part
        && !/[<>:"\\|?*~]|[. ]$/.test(part) && !/\p{Cc}/u.test(part)
        && !/^(?:\.git|con|prn|aux|nul|(?:lpt|com)[0-9¹²³])(?:\.|$)/i.test(part),
      'ambiguous path');
      prefix = prefix ? `${prefix}/${part}` : part;
      const key = prefix.toUpperCase();
      const previous = seen.get(key);
      requireThat(!previous || (previous === prefix && prefix !== path), 'ambiguous path');
      seen.set(key, prefix);
    }
  }
}

function entry(path: string, mode: string): Entry {
  requireThat(mode === '100644' || mode === '100755', 'unsupported file mode');
  return { path, mode };
}

// Read Git blobs, not an archive/checkout: export-ignore, substitutions and filters must not run.
function exportPin(root: string, pin: string): File[] {
  const tree = records(git(root, ['ls-tree', '-rz', pin])).map(line => {
    const match = /^(\d+) blob ([a-f0-9]{40})\t(.+)$/s.exec(line);
    requireThat(match, 'unsupported baseline entry');
    return { ...entry(match[3]!, match[1]!), oid: match[2]! };
  });
  validate(tree.map(file => file.path));
  const blobs = git(root, ['cat-file', '--batch'], tree.map(file => `${file.oid}\n`).join(''));
  let offset = 0;
  return tree.map(({ path, mode, oid }) => {
    const end = blobs.indexOf(10, offset);
    const [id, kind, size] = blobs.toString('ascii', offset, end).split(' ');
    requireThat(end >= offset && id === oid && kind === 'blob', 'invalid baseline blob');
    const next = end + 1 + Number(size);
    requireThat(blobs[next] === 10, 'truncated baseline');
    offset = next + 1;
    return { path, mode, bytes: blobs.subarray(end + 1, next) };
  });
}

function readFile(root: string, file: Entry): File | undefined {
  let parent = root;
  const dest = join(root, file.path);
  for (const part of file.path.split('/')) {
    const name = join(parent, part);
    const stat = lstatSync(name, { throwIfNoEntry: false });
    if (!stat) return undefined;
    requireThat(readdirSync(parent).includes(part) && !stat.isSymbolicLink(), 'ambiguous path');
    if (name === dest) {
      requireThat(stat.isFile(), 'expected regular file');
      const mode = process.platform === 'win32' ? file.mode : stat.mode & 0o100 ? '100755' : '100644';
      return { path: file.path, mode, bytes: readFileSync(name) };
    }
    requireThat(stat.isDirectory(), 'expected directory');
    parent = name;
  }
  return undefined;
}

function trackedFiles(index: Buffer) {
  return records(index).map(line => {
    const match = /^H (\d+) [a-f0-9]{40} 0\t(.+)$/s.exec(line);
    requireThat(match, 'unsupported index entry');
    return entry(match[2]!, match[1]!);
  });
}

function source(root: string, pin: string, additions: string[]) {
  const head = git(root, ['rev-parse', '--is-inside-work-tree', '--show-prefix', 'HEAD']);
  requireThat(/^[0-9a-f]{40}$/.test(pin) && head.toString().replaceAll('\r', '') === `true\n\n${pin}\n`,
    'expected worktree root at pinned HEAD');
  const index = git(root, ['ls-files', '-vz', '--stage']);
  const tracked = trackedFiles(index);
  validate([...tracked.map(file => file.path), ...additions]);
  if (additions.length) {
    const others = records(git(root, ['ls-files', '-z', '--others', '--exclude-standard', '--', ...additions]));
    requireThat(isDeepStrictEqual(others.sort(), additions.toSorted()), 'missing or ignored intended addition');
  }
  const files: File[] = [];
  for (const file of tracked) {
    const current = readFile(root, file);
    if (current) files.push(current);
  }
  for (const path of additions) {
    const current = readFile(root, entry(path, '100644'));
    requireThat(current, 'missing intended addition');
    files.push(current);
  }
  return { files, index };
}

function inventory(files: File[]): Inventory[] {
  return files.map(({ path, mode, bytes }) => ({
    path, mode, sha256: createHash('sha256').update(bytes).digest('hex'),
  })).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

// The only writable object store and index belong to this invocation. Neither is in the export.
function roundTrip(dir: string, baseline: File[], files: File[], tree: string, expected: Inventory[]) {
  const db = (args: string[], input?: Buffer | string) =>
    git(dir, ['--git-dir=db', ...args], input, true).toString().trim();
  git(dir, ['init', '--bare', '--template=', '--object-format=sha1', 'db'], undefined, true);
  function store(folder: string, entries: File[]) {
    mkdirSync(join(dir, folder));
    for (const { path, mode, bytes } of entries) {
      const dest = join(dir, folder, path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, bytes, { flag: 'wx', mode: mode === '100755' ? 0o700 : 0o600 });
    }
    const names = entries.map(file => `${folder}/${file.path}\n`).join('');
    const ids = db(['hash-object', '-w', '--no-filters', '--stdin-paths'], names).split(/\r?\n/);
    db(['read-tree', '--empty']);
    db(['update-index', '-z', '--index-info'],
      entries.map(({ mode, path }, i) => `${mode} ${ids[i]}\t${path}\0`).join(''));
    return db(['write-tree']);
  }
  requireThat(store('base', baseline) === tree, 'baseline tree mismatch');
  const target = store('target', files);
  const patch = git(dir, ['--git-dir=db', 'diff-tree', '-p', '--binary', '--no-renames', tree, target], undefined, true);
  // Windows has no executable bit. Replay in the private index too, to prove Git modes.
  db(['read-tree', tree]);
  db(['apply', '--cached', '--allow-empty', '--whitespace=nowarn'], patch);
  requireThat(db(['write-tree']) === target, 'patch tree mismatch');
  const replay = trackedFiles(git(dir, ['--git-dir=db', 'ls-files', '-vz', '--stage'], undefined, true));
  const modes = new Map(replay.map(file => [file.path, file.mode]));
  const base = join(dir, 'base');
  git(base, ['apply', '--no-index', '--allow-empty', '--whitespace=nowarn'], patch, true);
  const actual: File[] = [];
  function walk(prefix: string) {
    for (const item of readdirSync(join(base, prefix), { withFileTypes: true })) {
      const path = prefix + item.name;
      if (item.isDirectory()) {
        requireThat(expected.some(file => file.path.startsWith(`${path}/`)), 'unexpected applied directory');
        walk(`${path}/`);
      } else {
        const mode = modes.get(path);
        requireThat(mode && item.isFile(), 'unexpected applied path');
        const current = readFile(base, { path, mode });
        requireThat(current, 'missing applied file');
        actual.push(current);
      }
    }
  }
  walk('');
  requireThat(isDeepStrictEqual(inventory(actual), expected), 'applied inventory mismatch');
  return patch;
}

export function captureDelta(root: string, pin: string, additions: string[]): Delta {
  try {
    const initial = source(root, pin, additions);
    const expected = inventory(initial.files);
    const baseline = exportPin(root, pin);
    const tree = git(root, ['rev-parse', `${pin}^{tree}`]).toString().trim();
    const temp = relative(root, tmpdir());
    requireThat(isAbsolute(temp) || temp === '..' || temp.startsWith(`..${sep}`), 'temporary path inside checkout');
    const dir = mkdtempSync(join(tmpdir(), 'delta-'));
    try {
      const patch = roundTrip(dir, baseline, initial.files, tree, expected);
      requireThat(isDeepStrictEqual(source(root, pin, additions), initial), 'source changed during capture');
      return { pin, baseline, patch, expected };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (error) {
    if (error instanceof Refusal) throw error;
    throw new Refusal('cannot verify snapshot');
  }
}

// Node 24.0 and 24.1 lack import.meta.main. Resolve junctions just as the module loader does.
if (import.meta.main ?? (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === import.meta.filename)) {
  try {
    const delta = captureDelta(process.cwd(), process.argv[2] ?? '', process.argv.slice(3));
    console.log(`Delta verified: ${delta.pin}, ${delta.expected.length} files, ${delta.patch.length} patch bytes`);
  } catch (error) {
    console.error(error instanceof Refusal ? error.message : 'snapshot failed');
    process.exitCode = 1;
  }
}
