export type Mount = {
  id: string;
  parent: string;
  device: string;
  root: string;
  path: string;
  options: string[];
  propagation: string[];
  type: string;
  superOptions: string[];
};

export type BackingNode = { uid: number; dev: string; ino: bigint; rdev: string };
export type ObservedNode = BackingNode & { canonical: string; character: boolean };
type RandomDeviceEvidence = {
  backing: BackingNode;
  node: ObservedNode;
  mount: Mount;
  dev: Mount;
  parentProtected: boolean;
  handlesWrites: boolean;
  grants: string[];
  uidMap: string;
  hostUidMap: string;
  overflow: string;
  hostOverflow: string;
};

export function requireEvidence(condition: unknown): asserts condition {
  if (!condition) throw new Error('unqualified volatile runtime');
}

function mapping(text: string) {
  const rows: { inner: number; outer: number; length: number }[] = [];
  for (const line of text.trim().split('\n')) {
    const fields = line.trim().split(/\s+/);
    requireEvidence(fields.length === 3 && fields.every(field => /^\d{1,10}$/.test(field)));
    const [inner, outer, length] = fields.map(Number);
    requireEvidence(length > 0 && inner + length <= 0xffffffff && outer + length <= 0xffffffff &&
      rows.every(row => (inner + length <= row.inner || row.inner + row.length <= inner) &&
        (outer + length <= row.outer || row.outer + row.length <= outer)));
    rows.push({ inner, outer, length });
  }
  return rows;
}

export function privateMount(mount: Mount) {
  return !mount.propagation.some(flag => flag.startsWith('shared:'));
}

export function proveScopedScratch(evidence: {
  ram: Mount; statDevice: string; hasAlias: boolean; hasNestedMount: boolean;
  cgroup: Mount; scope: string; expectedSwap: { dev: bigint; ino: bigint };
  actualSwap?: { dev: bigint; ino: bigint; limit: string }; member: boolean;
}) {
  const { ram, cgroup, actualSwap, expectedSwap } = evidence;
  requireEvidence(ram.type === 'tmpfs' && ram.root === '/' && ram.device === evidence.statDevice &&
    ram.propagation.length === 0 && ['rw', 'nodev', 'nosuid'].every(flag => ram.options.includes(flag)) &&
    !evidence.hasAlias && !evidence.hasNestedMount &&
    cgroup.type === 'cgroup2' && cgroup.root === '/' && cgroup.options.includes('ro') &&
    evidence.scope === '0::/\n' && actualSwap?.dev === expectedSwap.dev && actualSwap.ino === expectedSwap.ino &&
    actualSwap.limit.trim() === '0' && evidence.member);
}

export function proveRandomDevice(path: string, evidence: RandomDeviceEvidence): string {
  const { backing, node, mount, dev } = evidence;
  const rdev = path === '/dev/random' ? '1:8' : path === '/dev/urandom' ? '1:9' : undefined;
  requireEvidence(rdev && node.canonical === path && node.character && node.rdev === rdev &&
    backing.rdev === rdev && backing.uid === 0 && backing.ino > 0n && backing.ino === node.ino &&
    backing.dev === node.dev && mount.device === node.dev && mount.type === 'devtmpfs' &&
    mount.path === path && mount.root === path.slice('/dev'.length) && mount.parent === dev.id &&
    dev.path === '/dev' && dev.type === 'tmpfs' && dev.root === '/' && privateMount(dev) &&
    privateMount(mount) && evidence.parentProtected && evidence.handlesWrites &&
    evidence.grants.length === 1 && evidence.grants[0] === 'read-file');
  const effective = mapping(evidence.uidMap);
  const initial = mapping(evidence.hostUidMap);
  requireEvidence(effective.length === initial.length && effective.every((row, i) =>
    row.inner === initial[i].inner && row.outer === initial[i].outer && row.length === initial[i].length));
  requireEvidence(!initial.some(row => row.outer === 0) &&
    evidence.overflow.trim() === '65534' && evidence.hostOverflow.trim() === '65534' && node.uid === 65534);
  return `path-beneath:read-file:${path}`;
}
