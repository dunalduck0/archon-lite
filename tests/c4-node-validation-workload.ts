// This source is the entire container input; there is no shell, checkout or script mount.
export const runtime = String.raw`
const fs = require('node:fs');
const os = require('node:os');
const read = path => fs.readFileSync(path, 'utf8').trim();
const requireProof = condition => { if (!condition) throw new Error('runtime proof'); };
const checkMount = (mount, flags) => {
  const row = read('/proc/self/mountinfo').split('\n').map(line => line.split(' '))
    .find(columns => columns[4] === mount);
  requireProof(row && flags.every(flag => row[5].split(',').includes(flag)));
};
const limit = (name, value) => requireProof(read('/sys/fs/cgroup/' + name) === value);
const run = (stall, worktree) => {
  let phase = 'identity';
  try {
    const status = read('/proc/self/status');
    requireProof(process.getuid() === 10001 && process.getgid() === 10001 &&
      /^Uid:\s+10001\s+10001\s+10001\s+10001$/m.test(status) &&
      /^Gid:\s+10001\s+10001\s+10001\s+10001$/m.test(status) &&
      ['Inh', 'Prm', 'Eff', 'Bnd', 'Amb'].every(set => new RegExp('^Cap' + set + ':\\s+0+$', 'm').test(status)) &&
      /^NoNewPrivs:\s+1$/m.test(status) && /^Seccomp:\s+2$/m.test(status));
    requireProof(process.versions.node.startsWith('24.') && process.platform === 'linux' && process.arch === 'x64');
    phase = 'cgroup';
    requireProof(read('/proc/self/cgroup') === '0::/');
    limit('cpu.max', '100000 100000');
    limit('memory.max', '268435456');
    limit('memory.swap.max', '0');
    limit('pids.max', '64');
    phase = 'root';
    checkMount('/', ['ro']);
    try {
      fs.writeFileSync('/c4-root-write-probe', '', { flag: 'wx' });
      requireProof(false);
    } catch (error) {
      requireProof(error.code === 'EROFS');
    }
    phase = 'scratch';
    for (const path of ['/scratch', '/dev/shm']) {
      checkMount(path, ['rw', 'nosuid', 'nodev', 'noexec']);
      const stat = fs.statfsSync(path);
      requireProof(stat.type === 0x01021994 && stat.bsize * stat.blocks === 16777216);
      fs.writeFileSync(path + '/c4-probe', 'ok', { flag: 'wx' });
      fs.unlinkSync(path + '/c4-probe');
    }
    phase = 'network';
    requireProof(JSON.stringify(Object.keys(os.networkInterfaces())) === '["lo"]');
    requireProof(os.networkInterfaces().lo.every(entry => entry.internal));
    requireProof(read('/proc/net/dev').split('\n').slice(2).every(line => line.trim().startsWith('lo:')));
    requireProof(read('/proc/net/route').split('\n').length === 1);
    if (fs.existsSync('/proc/net/ipv6_route')) {
      requireProof(read('/proc/net/ipv6_route').split('\n').every(line => {
        const fields = line.trim().split(/\s+/);
        return fields.at(-1) === 'lo' &&
          (fields[0] === '00000000000000000000000000000001' ||
            (fields[0] === '00000000000000000000000000000000' &&
              (Number.parseInt(fields[8], 16) & 0x200) !== 0));
      }));
    }
    if (worktree) {
      phase = 'worktree';
      checkMount('/worktree', ['ro']);
      checkMount('/worktree/.git', ['ro']);
      requireProof(fs.readFileSync('/worktree/.git', 'utf8') === '');
      const source = read('/worktree/src/greet.mjs');
      requireProof(source.endsWith('// Reviewed c4 worktree marker ' + worktree) &&
        !source.includes('// Reviewed c4 worktree marker ' + (worktree === 'a' ? 'b' : 'a')));
      try {
        fs.writeFileSync('/worktree/c4-write-probe', '', { flag: 'wx' });
        requireProof(false);
      } catch (error) {
        requireProof(error.code === 'EROFS');
      }
    }
    phase = 'namespace';
    const namespaces = ['mnt', 'net', 'pid', 'user', 'cgroup'].map(name =>
      String(fs.statSync('/proc/self/ns/' + name).ino));
    requireProof(namespaces.every(inode => /^[1-9]\d{0,15}$/.test(inode)));
    // Wait before any workload until the host verifies the actual ancestor cgroups.
    process.once('SIGUSR2', () => {
      if (stall) return;
      try {
        if (worktree) {
          const { spawnSync } = require('node:child_process');
          // A reporter flag appended by npm would come after the test filename.
          const result = spawnSync('/usr/local/bin/npm', ['test', '--offline'], {
            cwd: '/worktree', encoding: 'utf8', timeout: 24000, maxBuffer: 16384,
            env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/scratch', LANG: 'C',
              NODE_OPTIONS: '--test-reporter=tap',
              npm_config_cache: '/scratch/npm', npm_config_userconfig: '/scratch/user-npmrc',
              npm_config_globalconfig: '/scratch/global-npmrc' },
          });
          if (result.status !== 0 || result.signal || result.error ||
              !/^# pass 1$/m.test(result.stdout) || !/^# fail 0$/m.test(result.stdout)) {
            const reason = result.error || result.signal ? 'launch or limit' :
              result.status !== 0 ? 'nonzero exit' : 'missing TAP totals';
            console.log('c4 repository npm test refused: ' + reason);
            process.exitCode = 1;
            clearInterval(hold);
            return;
          }
          console.log('c4 repository npm test pass');
          clearInterval(hold);
          return;
        }
        requireProof(20 + 22 === 42);
        console.log('c4 smoke pass');
        fs.writeFileSync('/scratch/artifact', ['c4', String(6 * 7), ''].join('\n'), { flag: 'wx' });
        console.log('c4 build pass');
        requireProof(fs.readFileSync('/scratch/artifact', 'utf8') === 'c4\n42\n');
        console.log('c4 test pass');
        clearInterval(hold);
      } catch {
        console.log('c4 workload refused');
        process.exitCode = 1;
        clearInterval(hold);
      }
    });
    const hold = setInterval(() => {}, 1000);
    console.log('c4 runtime pass ' + namespaces.join(' '));
  } catch {
    console.log('c4 runtime refused: ' + phase);
    process.exitCode = 1;
  }
};
`;
