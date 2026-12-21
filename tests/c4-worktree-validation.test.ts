import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { runtime } from './c4-node-validation-workload.ts';
import { matchWorktreeMounts } from './c4-node-validation-worker.ts';
import { reviewedPackage, reviewedTree } from './c4-worktree-validation-source.ts';

test('only the reviewed dependency-free build and nested test scripts pass', () => {
  const packageText = '{"name":"archon-lite-arena-c4","version":"0.0.0","private":true,"scripts":{"build":"node --check src/greet.mjs","test":"node --test test/greet.test.mjs"}}';
  assert.equal(reviewedPackage(packageText), true);
  assert.equal(reviewedPackage(packageText.replace('"test"', '"pretest":"echo no","test"')), false);
  assert.equal(reviewedPackage(packageText.replace('node --test test/greet.test.mjs', 'node --test')), false);
  assert.equal(reviewedPackage(packageText.replace('node --check src/greet.mjs', 'node src/greet.mjs')), false);
});

test('only the exact five regular non-executable seed paths pass', () => {
  const paths = ['.github/workflows/ci.yml', 'README.md', 'package.json', 'src/greet.mjs', 'test/greet.test.mjs'];
  const tree = paths.map(path => `100644 blob ${'a'.repeat(40)}\t${path}\0`).join('');
  assert.equal(reviewedTree(tree), true);
  assert.equal(reviewedTree(tree.replace('100644', '120000')), false);
  assert.equal(reviewedTree(tree.replace('100644', '100755')), false);
  assert.equal(reviewedTree(tree.replace('README.md', '.gitattributes')), false);
  assert.equal(reviewedTree(tree.replace('README.md', 'README.md\n')), false);
  assert.equal(reviewedTree(tree + tree.split('\0')[0] + '\0'), false);
});

function simulatedWorkload(markerPath: string, markerLabel = 'a', network = 'lo', stdout = '# pass 1\n# fail 0\n') {
  const files = new Map([
    ['/proc/self/status', ['Uid:\t10001\t10001\t10001\t10001', 'Gid:\t10001\t10001\t10001\t10001',
      ...['Inh', 'Prm', 'Eff', 'Bnd', 'Amb'].map(set => `Cap${set}:\t0`), 'NoNewPrivs:\t1', 'Seccomp:\t2'].join('\n')],
    ['/proc/self/cgroup', '0::/'],
    ['/sys/fs/cgroup/cpu.max', '100000 100000'], ['/sys/fs/cgroup/memory.max', '268435456'],
    ['/sys/fs/cgroup/memory.swap.max', '0'], ['/sys/fs/cgroup/pids.max', '64'],
    ['/proc/self/mountinfo', ['1 1 0:1 / / ro', '2 1 0:2 / /scratch rw,nosuid,nodev,noexec',
      '3 1 0:3 / /dev/shm rw,nosuid,nodev,noexec', '4 1 0:4 / /worktree ro',
      '5 4 0:5 / /worktree/.git ro'].join('\n')],
    ['/proc/net/dev', 'header\nheader\nlo:'], ['/proc/net/route', 'header'],
    ['/worktree/.git', ''], [markerPath, `// Reviewed c4 worktree marker ${markerLabel}\n`],
  ]);
  const logs: string[] = [];
  const launches: unknown[][] = [];
  let release: (() => void) | undefined;
  const mocked = {
    'node:fs': {
      readFileSync(path: string) { assert.ok(files.has(path), path); return files.get(path); },
      existsSync: (path: string) => files.has(path),
      statfsSync: () => ({ type: 0x01021994, bsize: 4096, blocks: 4096 }),
      statSync: () => ({ ino: 1 }),
      writeFileSync(path: string) {
        if (path === '/c4-root-write-probe' || path.startsWith('/worktree/')) {
          throw Object.assign(new Error('read only'), { code: 'EROFS' });
        }
      },
      unlinkSync() {},
    },
    'node:os': { networkInterfaces: () => ({ [network]: [{ internal: true }] }) },
    'node:child_process': {
      spawnSync(...args: unknown[]) {
        launches.push(structuredClone(args));
        return { status: 0, signal: null, stdout };
      },
    },
  };
  const process = {
    getuid: () => 10001, getgid: () => 10001, versions: { node: '24.24.0' },
    platform: 'linux', arch: 'x64', exitCode: 0,
    once(event: string, handler: () => void) { assert.equal(event, 'SIGUSR2'); release = handler; },
  };
  runInNewContext(`${runtime}\nrun(false, 'a');`, {
    process, console: { log: (message: string) => logs.push(message) },
    require: (name: keyof typeof mocked) => mocked[name], setInterval() {}, clearInterval() {},
  });
  assert.deepEqual(launches, [], 'npm must wait for host isolation approval');
  release?.();
  return { logs, launches, exitCode: process.exitCode };
}

test('isolated workload reads only the edited greeting and invokes npm offline with TAP enabled before the test filename', () => {
  const result = simulatedWorkload('/worktree/src/greet.mjs');
  assert.deepEqual(result.logs, ['c4 runtime pass 1 1 1 1 1', 'c4 repository npm test pass']);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.launches, [['/usr/local/bin/npm', ['test', '--offline'], {
    cwd: '/worktree', encoding: 'utf8', timeout: 24000, maxBuffer: 16384,
    env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/scratch', LANG: 'C',
      NODE_OPTIONS: '--test-reporter=tap', npm_config_cache: '/scratch/npm',
      npm_config_userconfig: '/scratch/user-npmrc', npm_config_globalconfig: '/scratch/global-npmrc' },
  }]]);
});

test('old or peer markers and non-loopback networking cannot launch the test', () => {
  for (const [result, phase] of [
    [simulatedWorkload('/worktree/sanity.test.js'), 'worktree'],
    [simulatedWorkload('/worktree/src/greet.mjs', 'b'), 'worktree'],
    [simulatedWorkload('/worktree/src/greet.mjs', 'a', 'eth0'), 'network'],
  ] as const) {
    assert.deepEqual(result.logs, [`c4 runtime refused: ${phase}`]);
    assert.deepEqual(result.launches, []);
    assert.equal(result.exitCode, 1);
  }
});

test('a successful npm exit without positive TAP totals still fails', () => {
  const result = simulatedWorkload('/worktree/src/greet.mjs', 'a', 'lo', '# pass 0\n# fail 0\n');
  assert.equal(result.launches.length, 1);
  assert.equal(result.logs.at(-1), 'c4 repository npm test refused: missing TAP totals');
  assert.equal(result.exitCode, 1);
});

test('worktree mount policy refuses a mismatched source, unmasked Git or writable mounts', () => {
  const tree = { source: '/owned/a/source', mask: '/owned/a/mask', label: 'a' as const, async verify() {} };
  const bindings = [[tree.source, '/worktree'], [tree.mask, '/worktree/.git']];
  const host = bindings.map(([Source, Target]) => ({
    Type: 'bind', Source, Target, ReadOnly: true, BindOptions: { Propagation: 'rprivate', NonRecursive: true },
  }));
  const effective = bindings.map(([Source, Destination]) => ({
    Type: 'bind', Source, Destination, RW: false, Propagation: 'rprivate',
  }));
  assert.equal(matchWorktreeMounts(host, effective, tree), true);
  assert.equal(matchWorktreeMounts(host, effective.slice(0, 1), tree), false);
  assert.equal(matchWorktreeMounts(host, [{ ...effective[0], Source: '/owned/b/source' }, effective[1]], tree), false);
  assert.equal(matchWorktreeMounts(host, [{ ...effective[0], RW: true }, effective[1]], tree), false);
  assert.equal(matchWorktreeMounts(host, [...effective, effective[0]], tree), false);
});
