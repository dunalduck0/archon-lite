import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { BlockList, connect as netConnect, isIPv4, isIPv6, type Socket } from 'node:net';
import { isAbsolute } from 'node:path';
import { Duplex } from 'node:stream';
import { checkServerIdentity, connect as tlsConnect } from 'node:tls';
import { Client, Pool, types, type ClientBase, type PoolConfig, type QueryResultRow } from 'pg';
import {
  ArchonError, ConfigError, GenerationStaleError, KeyProviderError, RecoveryModeBlockedError,
  ValidationError, redactSensitive, type PostgresConfig, type RepoAccessScope,
  type RuntimeDbCredentials, type RuntimeDbRoleName, type SecretKeyProvider,
} from '../shared/index.js';

export interface StorageConfig {
  readonly postgres: PostgresConfig;
  readonly keys: Pick<SecretKeyProvider, 'getMasterKey' | 'getRuntimeDbCredentials'>;
  readonly stateDirectory: string;
  readonly hostId: string;
  readonly embeddingProfile: string;
}

export const roles = ['archon_migrator', 'archon_app', 'archon_search_mcp_ro', 'archon_memory_mcp'] as const;
export const lockId = 74004;
export const hash = (text: string) => createHash('sha256').update(text).digest('hex');
export const clean = (text: string) => redactSensitive(text).redacted;
export function json(value: unknown): string {
  return JSON.stringify(value, (key, v: unknown) => {
    // Ask the shared policy about the field name even for nested/non-string secrets.
    if (key && redactSensitive(JSON.stringify({ [key]: 'value' })).redactedSpans
      .some(span => span.category === 'json_secret_field')) return '[REDACTED]';
    return typeof v === 'string' ? clean(v) : v;
  });
}
export function scopeIds(scope: RepoAccessScope) {
  if (scope.mode === 'all_human_shared') return null;
  if (scope.mode !== 'repo_filtered' || !Array.isArray(scope.allowedRepoIds) ||
      scope.allowedRepoIds.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    throw new ValidationError('Invalid repository scope');
  }
  return scope.allowedRepoIds;
}
export function limit(value: number) {
  if (!Number.isSafeInteger(value) || value < 1) throw new ValidationError('Invalid page size');
  return Math.min(100, value);
}

const forbiddenHosts = new BlockList();
forbiddenHosts.addAddress('0.0.0.0', 'ipv4');
forbiddenHosts.addAddress('::', 'ipv6');
forbiddenHosts.addAddress('::ffff:0.0.0.0', 'ipv6');

function isValidHost(host: string): boolean {
  if (isIPv4(host)) return !forbiddenHosts.check(host, 'ipv4');
  if (isIPv6(host)) return !host.includes('%') && !forbiddenHosts.check(host, 'ipv6');
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host)) return false;
  // Reject numeric/hex IPv4 shorthand hostnames (e.g. 0, 00.0.0.0, 0x0) that glibc resolves as IPv4.
  return !host.split('.').every(label => /^(?:[0-9]+|0x[0-9a-f]+)$/i.test(label));
}

export function validateTarget(p: PostgresConfig) {
  if (!isValidHost(p.host) || !/^[a-z0-9_.-]{1,63}$/i.test(p.database)
      || ['postgres','template0','template1'].includes(p.database)
      || !Number.isInteger(p.port) || p.port < 1 || p.port > 65535 ||
      !(p.host === '127.0.0.1' && p.sslMode === 'disable' ||
        p.sslMode === 'verify-full' && p.sslRootCert && isAbsolute(p.sslRootCert))) {
    throw new ConfigError('Invalid PostgreSQL endpoint or missing verify-full root certificate');
  }
}

export function pinnedRoot(p: PostgresConfig): Buffer | undefined {
  validateTarget(p);
  if (p.sslMode === 'disable') return undefined;
  try {
    const ca = readFileSync(p.sslRootCert!);
    if (ca.includes('-----BEGIN CERTIFICATE-----')) return ca;
  } catch {
    // Do not put the credential path or OS error into runtime diagnostics.
    throw new ConfigError('Cannot read PostgreSQL root certificate');
  }
  throw new ConfigError('Invalid PostgreSQL root certificate');
}

function integer(value: string) {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new ValidationError('PostgreSQL integer outside safe range');
  return n;
}

// Enforce SCRAM-SHA-256 negotiation and verify-full hostname checking at the
// wire level while matching pg's Socket lifecycle (setNoDelay/connect/keepAlive).
class ScramStream extends Duplex {
  private tcp: Socket | null = null;
  private upstream: Duplex | null = null;
  private noDelay = true;
  private keepAlive = true;
  private keepAliveDelay = 0;
  private ready = false;
  private sawSasl = false;
  private sawSaslFinal = false;
  private incoming: Buffer = Buffer.alloc(0);
  private finishPending: ((error?: Error | null) => void) | null = null;
  private readonly pendingWrites: Array<{ chunk: Buffer; cb: (error?: Error | null) => void }> = [];

  constructor(
    private readonly target: PostgresConfig,
    private readonly ca: Buffer | undefined,
  ) {
    super();
  }

  setNoDelay(noDelay = true): this {
    this.noDelay = noDelay;
    this.tcp?.setNoDelay(noDelay);
    return this;
  }

  setKeepAlive(enable = false, initialDelay = 0): this {
    this.keepAlive = enable;
    this.keepAliveDelay = initialDelay;
    this.tcp?.setKeepAlive(enable, initialDelay);
    return this;
  }

  connect(port: number, host?: string): this {
    const tcp = netConnect({ host: host ?? this.target.host, port });
    this.tcp = tcp;
    tcp.setNoDelay(this.noDelay);
    if (this.keepAlive) tcp.setKeepAlive(true, this.keepAliveDelay);
    tcp.on('error', err => this.destroy(err));
    tcp.once('connect', () => {
      if (this.destroyed) {
        tcp.destroy();
        return;
      }
      if (!this.ca) {
        this.attachUpstream(tcp);
        return;
      }
      tcp.write(Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]));
      tcp.once('data', (resp: Buffer) => {
        if (this.destroyed) {
          tcp.destroy();
          return;
        }
        if (resp.length !== 1 || resp[0] !== 0x53) {
          this.destroy(new ConfigError('PostgreSQL server rejected TLS'));
          return;
        }
        const tlsSocket = tlsConnect({
          socket: tcp,
          ca: this.ca,
          rejectUnauthorized: true,
          ...(isIPv4(this.target.host) || isIPv6(this.target.host) ? {} : { servername: this.target.host }),
          checkServerIdentity: (_h, cert) => checkServerIdentity(this.target.host, cert),
        });
        tlsSocket.on('error', err => this.destroy(err));
        tlsSocket.once('secureConnect', () => this.attachUpstream(tlsSocket));
      });
    });
    return this;
  }

  override _read(): void {}

  override _write(chunk: Buffer | string, _encoding: BufferEncoding, cb: (error?: Error | null) => void): void {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (this.upstream) {
      this.upstream.write(buf, cb);
    } else {
      this.pendingWrites.push({ chunk: buf, cb });
    }
  }

  override _final(cb: (error?: Error | null) => void): void {
    if (this.upstream) {
      this.upstream.end(cb);
    } else {
      this.finishPending = cb;
    }
  }

  override _destroy(err: Error | null, cb: (error?: Error | null) => void): void {
    const writeErr = err ?? new ConfigError('PostgreSQL connection closed');
    while (this.pendingWrites.length > 0) {
      this.pendingWrites.shift()!.cb(writeErr);
    }
    if (this.finishPending) {
      const done = this.finishPending;
      this.finishPending = null;
      done(writeErr);
    }
    this.upstream?.destroy();
    this.tcp?.destroy();
    cb(err);
  }

  private attachUpstream(sock: Duplex): void {
    if (this.destroyed) {
      sock.destroy();
      return;
    }
    this.upstream = sock;
    while (this.pendingWrites.length > 0) {
      const item = this.pendingWrites.shift()!;
      sock.write(item.chunk, item.cb);
    }
    if (this.finishPending) {
      const done = this.finishPending;
      this.finishPending = null;
      sock.end(done);
    }
    sock.on('data', (chunk: Buffer) => {
      if (this.ready) {
        this.push(chunk);
        return;
      }
      this.incoming = this.incoming.length === 0 ? chunk : Buffer.concat([this.incoming, chunk]);
      while (this.incoming.length >= 5) {
        const tag = this.incoming[0]!;
        const len = this.incoming.readInt32BE(1);
        if (len < 4 || len > 65536) {
          this.destroy(new ConfigError('Invalid PostgreSQL startup frame'));
          return;
        }
        if (this.incoming.length < 1 + len) break;
        const frame = this.incoming.subarray(0, 1 + len);
        this.incoming = this.incoming.subarray(1 + len);
        if (tag === 0x52) {
          if (len < 8) {
            this.destroy(new ConfigError('Invalid PostgreSQL authentication frame'));
            return;
          }
          const authType = frame.readInt32BE(5);
          if (authType === 10) {
            const mechanisms = frame.subarray(9).toString('utf8').split('\0');
            if (!mechanisms.includes('SCRAM-SHA-256') && !mechanisms.includes('SCRAM-SHA-256-PLUS')) {
              this.destroy(new ConfigError('PostgreSQL server did not offer SCRAM-SHA-256 authentication'));
              return;
            }
            this.sawSasl = true;
          } else if (authType === 11) {
            if (!this.sawSasl) {
              this.destroy(new ConfigError('Unexpected PostgreSQL SASL state'));
              return;
            }
          } else if (authType === 12) {
            if (!this.sawSasl) {
              this.destroy(new ConfigError('Unexpected PostgreSQL SASL state'));
              return;
            }
            this.sawSaslFinal = true;
          } else if (authType === 0) {
            if (!this.sawSaslFinal) {
              this.destroy(new ConfigError('PostgreSQL server did not negotiate SCRAM-SHA-256 authentication'));
              return;
            }
          } else {
            this.destroy(new ConfigError('PostgreSQL server requested non-SCRAM authentication'));
            return;
          }
        } else if (tag === 0x5a) {
          if (!this.sawSaslFinal) {
            this.destroy(new ConfigError('PostgreSQL server did not negotiate SCRAM-SHA-256 authentication'));
            return;
          }
          this.ready = true;
        }
        this.push(frame);
        if (this.ready) {
          if (this.incoming.length > 0) {
            this.push(this.incoming);
            this.incoming = Buffer.alloc(0);
          }
          break;
        }
      }
    });
    sock.on('end', () => this.push(null));
    sock.on('close', () => {
      if (!this.destroyed) this.destroy();
    });
    this.emit('connect');
  }
}

// Match PostgreSQL's src/common/saslprep.c exact order: non_ascii_space_ranges
// (0x2000..0x200B) is checked before commonly_mapped_to_nothing_ranges.
function isSaslprepNonAsciiSpace(cp: number): boolean {
  return cp === 0x00a0 || cp === 0x1680
    || (cp >= 0x2000 && cp <= 0x200b)
    || cp === 0x202f || cp === 0x205f || cp === 0x3000;
}

function isSaslprepMappedToNothing(cp: number): boolean {
  return cp === 0x00ad || cp === 0x034f || cp === 0x1806
    || (cp >= 0x180b && cp <= 0x180d)
    || (cp >= 0x200b && cp <= 0x200d)
    || cp === 0x2060
    || (cp >= 0xfe00 && cp <= 0xfe0f)
    || cp === 0xfeff;
}

function isSaslprepProhibited(cp: number): boolean {
  return cp <= 0x1f || cp === 0x7f
    || (cp >= 0x80 && cp <= 0x9f)
    || cp === 0x06dd || cp === 0x070f || cp === 0x180e
    || cp === 0x2028 || cp === 0x2029
    || (cp >= 0x2061 && cp <= 0x2063)
    || (cp >= 0x206a && cp <= 0x206f)
    || (cp >= 0xd800 && cp <= 0xdfff)
    || (cp >= 0xe000 && cp <= 0xf8ff)
    || (cp >= 0xfdd0 && cp <= 0xfdef)
    || (cp & 0xffff) >= 0xfffe
    || (cp >= 0xfff9 && cp <= 0xfffd)
    || (cp >= 0x2ff0 && cp <= 0x2ffb)
    || cp === 0x0340 || cp === 0x0341
    || cp === 0x200e || cp === 0x200f
    || (cp >= 0x202a && cp <= 0x202e)
    || (cp >= 0x1d173 && cp <= 0x1d17a)
    || cp === 0xe0001 || (cp >= 0xe0020 && cp <= 0xe007f)
    || (cp >= 0xf0000 && cp <= 0xffffd)
    || (cp >= 0x100000 && cp <= 0x10fffd);
}

export function saslprepPassword(password: string): string {
  if (!password) throw new KeyProviderError('Invalid DB credential');
  let mapped = '';
  for (const ch of password) {
    const cp = ch.codePointAt(0)!;
    if (isSaslprepNonAsciiSpace(cp)) {
      mapped += ' ';
    } else if (!isSaslprepMappedToNothing(cp)) {
      mapped += ch;
    }
  }
  const normalized = mapped.normalize('NFKC');
  if (!normalized) throw new KeyProviderError('Invalid DB credential');
  for (const ch of normalized) {
    if (isSaslprepProhibited(ch.codePointAt(0)!)) {
      throw new KeyProviderError('Invalid DB credential');
    }
  }
  return normalized;
}

export function connection(p: PostgresConfig, credentials: RuntimeDbCredentials, role: RuntimeDbRoleName): PoolConfig {
  const ca = pinnedRoot(p);
  const { username, password } = credentials[role];
  if (username !== role || !password) throw new KeyProviderError('Incorrect runtime role credential');
  return {
    host: p.host, port: p.port, database: p.database, user: role, password: saslprepPassword(password),
    ssl: false,
    stream: () => new ScramStream(p, ca),
    max: role === 'archon_app' ? 8 : 1, connectionTimeoutMillis: 5000, keepAlive: true,
    types: {
      getTypeParser(oid, format) {
        if (format !== 'binary') {
          if (oid === 20) return integer;
          if (Number(oid) === 1016) return (value: string) => types.getTypeParser(oid)(value).map(integer);
          if (oid === 1184) return (value: string) => new Date(value).toISOString();
        }
        return types.getTypeParser(oid, format);
      },
    },
  };
}

export function storageError(error: unknown): ArchonError {
  if (error instanceof ArchonError) return error;
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID') return new ConfigError('PostgreSQL TLS hostname mismatch');
  if (code === 'P0401') return new RecoveryModeBlockedError('Recovery or stale instance');
  if (code === 'P0402') return new GenerationStaleError('Stale session generation');
  const safeCode = typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : 'STORAGE_ERROR';
  return new ArchonError(safeCode, `PostgreSQL operation failed (${safeCode})`);
}

// Convert only the selected top-level SQL columns; JSON payload keys are opaque.
export async function rows<T extends QueryResultRow>(c: ClientBase, sql: string, args: unknown[] = []): Promise<T[]> {
  const result = await c.query<T>(sql, args);
  for (const row of result.rows) {
    for (const key of Object.keys(row)) {
      if (key.includes('_')) {
        Object.defineProperty(row, key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()),
          { value: row[key], enumerable: true, configurable: true });
        delete row[key];
      }
    }
  }
  return result.rows;
}

export async function one<T extends QueryResultRow>(c: ClientBase, sql: string, args: unknown[] = []): Promise<T> {
  const [row] = await rows<T>(c, sql, args);
  if (!row) throw new ValidationError('Missing or conflicting storage record');
  return row;
}

export async function transaction<T>(pool: Pool, work: (c: ClientBase) => Promise<T>): Promise<T> {
  const c = await pool.connect().catch(error => { throw storageError(error); });
  try {
    await c.query('BEGIN');
    const result = await work(c);
    await c.query('COMMIT');
    c.release();
    return result;
  } catch (error) {
    // Closing aborts the transaction even after a broken connection or failed COMMIT.
    c.release(true);
    throw storageError(error);
  }
}

export interface Database {
  readonly profile: string;
  readonly epoch: number;
  read<T>(work: (c: ClientBase) => Promise<T>): Promise<T>;
  auth<T>(work: (c: ClientBase) => Promise<T>): Promise<T>;
  write<T>(work: (c: ClientBase) => Promise<T>): Promise<T>;
}

export function runtimeConnections(config: StorageConfig, credentials: RuntimeDbCredentials) {
  const options = (role: RuntimeDbRoleName) => connection(config.postgres, credentials, role);
  return {
    lease: new Client(options('archon_app')),
    app: new Pool(options('archon_app')),
    migrator: new Pool(options('archon_migrator')),
    reader: new Pool(options('archon_search_mcp_ro')),
    writer: new Pool(options('archon_memory_mcp')),
  };
}
