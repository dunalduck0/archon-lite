import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isIPv4, isIPv6 } from 'node:net';
import { isAbsolute } from 'node:path';
import { checkServerIdentity, type ConnectionOptions } from 'node:tls';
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

export function validateTarget(p: PostgresConfig) {
  const validHost = (isIPv4(p.host) || isIPv6(p.host))
    ? p.host !== '0.0.0.0' && p.host !== '::'
    : /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(p.host);
  if (!validHost || !/^[a-z0-9_.-]{1,63}$/i.test(p.database)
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

export function connection(p: PostgresConfig, credentials: RuntimeDbCredentials, role: RuntimeDbRoleName): PoolConfig {
  const ca = pinnedRoot(p);
  // pg omits SNI for IP literals. Always check the configured PGHOST, not a
  // fallback name derived by TLS from the preconnected socket.
  const ssl: ConnectionOptions | false = ca ? {
    ca, rejectUnauthorized: true,
    checkServerIdentity: (_host, cert) => checkServerIdentity(p.host, cert),
  } : false;
  const { username, password } = credentials[role];
  if (username !== role || !password) throw new KeyProviderError('Incorrect runtime role credential');
  return {
    host: p.host, port: p.port, database: p.database, user: role, password,
    ssl,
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
