import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, writeFileSync,
} from 'node:fs';
import { userInfo } from 'node:os';
import { basename, dirname } from 'node:path';
import { ConfigError } from '../shared/index.js';

const sentinel = '.archon-lite-state';
const appId = Buffer.from('eaaafd19cd134b4683d6c497504f2f31', 'hex');
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const validPath = /^(?:\/(?!\.{1,2}(?:\/|$))[\w.-]+)+$/;

function invalid(): never {
  throw new ConfigError('Unverified recovery identity or path.');
}

function daemon(): number {
  const { username, uid } = userInfo();
  if (process.platform !== 'linux' || username !== 'archon-lite' || uid <= 0) invalid();
  return uid;
}

// sd_id128_get_machine_app_specific: HMAC-SHA256 over the binary application
// ID keyed by the binary machine ID, truncated and marked as a v4 UUID.
export function deriveHostId(): string {
  daemon();
  try {
    const machine = readFileSync('/etc/machine-id', 'utf8');
    if (!/^(?!0{32})[a-f0-9]{32}\n?$/.test(machine)) invalid();
    const id = createHmac('sha256', Buffer.from(machine.trim(), 'hex')).update(appId).digest();
    id[6] = (id.readUInt8(6) & 15) | 64;
    id[8] = (id.readUInt8(8) & 63) | 128;
    return id.toString('hex', 0, 16);
  } catch {
    return invalid();
  }
}

// Pass the open descriptor, not a pathname that can be replaced between stat
// calls. st_dev alone is not stable across a remount or reboot.
function identity(fd: number): string {
  const stat = fstatSync(fd, { bigint: true });
  const fs = spawnSync('/usr/bin/stat', ['-fLc', '%i', '/proc/self/fd/3'], {
    stdio: ['ignore', 'pipe', 'ignore', fd], encoding: 'utf8', env: {}, timeout: 1000,
  });
  if (fs.status !== 0 || !/^(?!0+$)[a-f0-9]+$/i.test(fs.stdout.trim()) ||
      stat.ino <= 0n || stat.birthtimeNs <= 0n) invalid();
  return `${fs.stdout.trim()}:${stat.ino}:${stat.birthtimeNs}`;
}

function directory<T>(path: string, owner: number, mode: number, work: (fd: number, id: string) => T): T {
  if (!validPath.test(path) || !Number.isSafeInteger(owner) || owner <= 0) invalid();
  let fd = openSync('/', flags | constants.O_DIRECTORY);
  try {
    for (const component of path.slice(1).split('/')) {
      const next = openSync(`/proc/self/fd/${fd}/${component}`, flags | constants.O_DIRECTORY);
      closeSync(fd);
      fd = next;
      const stat = fstatSync(fd);
      if ((stat.uid !== 0 && stat.uid !== owner) || (stat.mode & 0o022) !== 0) invalid();
    }
    const dir = fstatSync(fd);
    if (dir.uid !== owner || (dir.mode & 0o7777) !== mode) invalid();
    const result = work(fd, identity(fd));
    const current = lstatSync(path, { bigint: true });
    const opened = fstatSync(fd, { bigint: true });
    if (current.dev !== opened.dev || current.ino !== opened.ino || !current.isDirectory()) invalid();
    return result;
  } finally {
    closeSync(fd);
  }
}

function stateSentinel(stateDir: string, hostId: string, initialize: boolean): void {
  const uid = daemon();
  if (hostId !== deriveHostId()) invalid();
  try {
    directory(stateDir, uid, 0o700, (dir, id) => {
      const path = `/proc/self/fd/${dir}/${sentinel}`;
      const contents = `archon-lite:v1:${hostId}:${id}\n`;
      const fd = openSync(path, initialize
        ? constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_CREAT | constants.O_EXCL : flags, 0o600);
      try {
        const file = fstatSync(fd);
        if (!file.isFile() || file.uid !== uid || (file.mode & 0o7777) !== 0o600 || file.nlink !== 1) invalid();
        if (initialize) {
          writeFileSync(fd, contents);
          fsyncSync(fd);
          fsyncSync(dir);
        } else if (file.size !== contents.length || readFileSync(fd, 'utf8') !== contents) invalid();
      } finally {
        closeSync(fd);
      }
    });
  } catch {
    invalid();
  }
}

export function initializeStateDirectorySentinel(stateDir: string, hostId: string): void {
  stateSentinel(stateDir, hostId, true);
}

export function verifyStateDirectorySentinel(stateDir: string, hostId: string): void {
  stateSentinel(stateDir, hostId, false);
}

// Provisioning records this fingerprint outside the control directory. Startup
// compares against that pin; it must never learn a new pin from a missing marker.
export function recoveryControlIdentity(markerPath: string): string {
  const uid = daemon();
  if (!validPath.test(markerPath)) invalid();
  try {
    const admin = Number(execFileSync('/usr/bin/id', ['-u', 'archon-admin'], {
      env: {}, encoding: 'utf8', timeout: 1000,
    }));
    if (admin === uid) invalid();
    return directory(dirname(markerPath), admin, 0o750, (dir, id) => {
      try {
        lstatSync(`/proc/self/fd/${dir}/${basename(markerPath)}`);
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          return createHash('sha256').update(`${markerPath}:${id}`).digest('hex');
        }
      }
      return invalid();
    });
  } catch {
    return invalid();
  }
}

export interface RecoveryPaths {
  readonly stateDir: string;
  readonly markerPath: string;
  readonly controlIdentity: string;
}

export function verifiedHost(paths: RecoveryPaths): string | null {
  try {
    const host = deriveHostId();
    verifyStateDirectorySentinel(paths.stateDir, host);
    return recoveryControlIdentity(paths.markerPath) === paths.controlIdentity ? host : null;
  } catch (error) {
    if (error instanceof ConfigError) return null;
    throw error;
  }
}
