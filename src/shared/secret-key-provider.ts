import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { KeyProviderError } from './errors.js';

export interface KeyEscrowBundle {
  readonly version: 1;
  readonly kdf: 'scrypt';
  readonly scryptParams: {
    readonly N: number;
    readonly r: number;
    readonly p: number;
  };
  readonly cipher: 'aes-256-gcm';
  readonly saltBase64: string;
  readonly ivBase64: string;
  readonly authTagBase64: string;
  readonly ciphertextBase64: string;
}

export interface SecretKeyProvider {
  getMasterKey(): Promise<Buffer>;
  getEmbeddingFallbackApiKey(options?: { readonly required?: boolean }): Promise<string | undefined>;
  exportEscrow(passphrase: string): Promise<KeyEscrowBundle>;
  importEscrow(bundle: KeyEscrowBundle, passphrase: string): Promise<Buffer>;
}

export interface LinuxSecretKeyProviderOptions {
  readonly credentialsDirectory?: string;
  readonly keyfilePath?: string;
  /** Existing embedding probes explicitly opt out. No admin mode exists. */
  readonly allowAdminBootstrap?: false;
}

interface RuntimeKeyfileSchema {
  readonly masterKeyHex: string;
  readonly embeddingFallbackApiKey?: string;
}

const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const MASTER_KEY_HEX_REGEX = /^[0-9a-f]{64}$/i;

function assertStrictModeAndOwner(
  targetPath: string,
  expectedType: 'file' | 'dir',
  label: string,
): void {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(targetPath);
  } catch (err: unknown) {
    throw new KeyProviderError(`${label} ("${targetPath}") is unavailable.`, { cause: err });
  }
  if (stat.isSymbolicLink()) {
    throw new KeyProviderError(`${label} ("${targetPath}") must not be a symlink.`);
  }
  if (expectedType === 'file' && !stat.isFile()) {
    throw new KeyProviderError(`${label} ("${targetPath}") must be a regular file.`);
  }
  if (expectedType === 'dir' && !stat.isDirectory()) {
    throw new KeyProviderError(`${label} ("${targetPath}") must be a directory.`);
  }
  const perms = stat.mode & 0o777;
  if ((perms & 0o077) !== 0) {
    const required = expectedType === 'dir' ? '0700' : '0600';
    throw new KeyProviderError(
      `${label} ("${targetPath}") has insecure permissions 0${perms.toString(8)}; required ${required} or stricter.`,
    );
  }
  const currentUid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  if (currentUid !== undefined && stat.uid !== currentUid) {
    throw new KeyProviderError(
      `${label} ("${targetPath}") is owned by UID ${stat.uid}, expected service UID ${currentUid}.`,
    );
  }
}

/**
 * Validates systemd `LoadCredential` (`$CREDENTIALS_DIRECTORY`) paths.
 * Systemd mounts `$CREDENTIALS_DIRECTORY` as root (`uid === 0`) with POSIX ACLs
 * granting read/traverse access to the service user, which surfaces as group read/exec
 * ACL-mask bits (`0o050`/`0o040`). World bits (`0o007`) and group-write (`0o020`) are
 * always rejected fail-closed. Non-root directories/files owned by the service UID must
 * still obey strict `0700`/`0600` owner-only permissions.
 */
function assertLoadCredentialModeAndOwner(
  targetPath: string,
  expectedType: 'file' | 'dir',
  label: string,
): void {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(targetPath);
  } catch (err: unknown) {
    throw new KeyProviderError(`${label} ("${targetPath}") is unavailable.`, { cause: err });
  }
  if (stat.isSymbolicLink()) {
    throw new KeyProviderError(`${label} ("${targetPath}") must not be a symlink.`);
  }
  if (expectedType === 'file' && !stat.isFile()) {
    throw new KeyProviderError(`${label} ("${targetPath}") must be a regular file.`);
  }
  if (expectedType === 'dir' && !stat.isDirectory()) {
    throw new KeyProviderError(`${label} ("${targetPath}") must be a directory.`);
  }
  const perms = stat.mode & 0o777;
  const currentUid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  const isRootOwned = stat.uid === 0;
  const isCurrentUidOwned = currentUid !== undefined && stat.uid === currentUid;

  if (currentUid !== undefined && !isCurrentUidOwned && !isRootOwned) {
    throw new KeyProviderError(
      `${label} ("${targetPath}") is owned by UID ${stat.uid}, expected service UID ${currentUid} or systemd LoadCredential root UID 0.`,
    );
  }

  if ((perms & 0o007) !== 0 || (perms & 0o020) !== 0) {
    throw new KeyProviderError(
      `${label} ("${targetPath}") has insecure permissions 0${perms.toString(8)}; world access and group-write are forbidden.`,
    );
  }

  // Non-root user-owned credential directories/files (e.g. dev/tests) require strict 0700/0600
  if (!isRootOwned && (perms & 0o077) !== 0) {
    const required = expectedType === 'dir' ? '0700' : '0600';
    throw new KeyProviderError(
      `${label} ("${targetPath}") has insecure permissions 0${perms.toString(8)}; required ${required} or stricter.`,
    );
  }
}

function stripSingleTrailingNewline(raw: string): string {
  return raw.replace(/\r?\n$/, '');
}

function readCredentialFileStrict(
  credsDir: string,
  fileName: string,
  required: boolean,
): string | undefined {
  assertLoadCredentialModeAndOwner(credsDir, 'dir', 'CREDENTIALS_DIRECTORY');
  let files: string[];
  try {
    files = fs.readdirSync(credsDir);
  } catch {
    throw new KeyProviderError('Cannot verify the credential directory.');
  }
  if (files.some(name => /^(db_|database_|pg|postgres|archon[_-](admin|migrator|app))/i.test(name))) {
    throw new KeyProviderError('Database credentials are forbidden with peer authentication.');
  }
  const fullPath = path.join(credsDir, fileName);
  if (!files.includes(fileName)) {
    if (required) {
      throw new KeyProviderError(
        `Required credential "${fileName}" not found in CREDENTIALS_DIRECTORY.`,
      );
    }
    return undefined;
  }
  assertLoadCredentialModeAndOwner(fullPath, 'file', `Credential "${fileName}"`);
  const value = stripSingleTrailingNewline(fs.readFileSync(fullPath, 'utf8'));
  if (value.length === 0) {
    throw new KeyProviderError(`Credential "${fileName}" is empty.`);
  }
  return value;
}

function parseMasterKeyHex(hex: string): Buffer {
  const trimmed = hex.trim();
  if (!MASTER_KEY_HEX_REGEX.test(trimmed)) {
    throw new KeyProviderError('Master key must be a 64-character hex-encoded 256-bit key.');
  }
  return Buffer.from(trimmed, 'hex');
}

function deriveEscrowKey(
  passphrase: string,
  salt: Buffer,
  N: number,
  r: number,
  p: number,
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    try {
      crypto.scrypt(
        passphrase,
        salt,
        32,
        { N, r, p, maxmem: SCRYPT_MAXMEM },
        (err, derivedKey) => {
          if (err) {
            reject(new KeyProviderError('Key escrow derivation failed.', { cause: err }));
            return;
          }
          resolve(derivedKey);
        },
      );
    } catch (err: unknown) {
      reject(new KeyProviderError('Key escrow derivation failed.', { cause: err }));
    }
  });
}

export async function exportKeyEscrow(
  masterKey: Buffer,
  passphrase: string,
): Promise<KeyEscrowBundle> {
  if (!Buffer.isBuffer(masterKey) || masterKey.byteLength !== 32) {
    throw new KeyProviderError('Master key for escrow export must be exactly 32 bytes.');
  }
  if (typeof passphrase !== 'string' || passphrase.trim().length < 8) {
    throw new KeyProviderError(
      'Key escrow export requires a non-empty passphrase of at least 8 characters.',
    );
  }

  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const derivedKey = await deriveEscrowKey(passphrase, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P);

  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', derivedKey, iv);
    const encrypted = Buffer.concat([cipher.update(masterKey), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return {
      version: 1,
      kdf: 'scrypt',
      scryptParams: { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      cipher: 'aes-256-gcm',
      saltBase64: salt.toString('base64'),
      ivBase64: iv.toString('base64'),
      authTagBase64: authTag.toString('base64'),
      ciphertextBase64: encrypted.toString('base64'),
    };
  } finally {
    derivedKey.fill(0);
  }
}

export async function importKeyEscrow(
  bundle: KeyEscrowBundle,
  passphrase: string,
): Promise<Buffer> {
  if (typeof passphrase !== 'string' || passphrase.trim().length === 0) {
    throw new KeyProviderError('Key escrow import requires a non-empty passphrase.');
  }
  if (
    typeof bundle !== 'object' ||
    bundle === null ||
    bundle.version !== 1 ||
    bundle.kdf !== 'scrypt' ||
    bundle.cipher !== 'aes-256-gcm' ||
    typeof bundle.scryptParams !== 'object' ||
    bundle.scryptParams === null
  ) {
    throw new KeyProviderError('Unsupported or malformed key escrow bundle.');
  }

  const { N, r, p } = bundle.scryptParams;
  if (
    !Number.isSafeInteger(N) ||
    N < 16384 ||
    N > 131072 ||
    (N & (N - 1)) !== 0 ||
    !Number.isSafeInteger(r) ||
    r < 1 ||
    r > 16 ||
    !Number.isSafeInteger(p) ||
    p < 1 ||
    p > 8
  ) {
    throw new KeyProviderError('Invalid scrypt parameters in key escrow bundle.');
  }

  if (
    typeof bundle.saltBase64 !== 'string' ||
    typeof bundle.ivBase64 !== 'string' ||
    typeof bundle.authTagBase64 !== 'string' ||
    typeof bundle.ciphertextBase64 !== 'string' ||
    bundle.saltBase64.length === 0 ||
    bundle.ivBase64.length === 0 ||
    bundle.authTagBase64.length === 0 ||
    bundle.ciphertextBase64.length === 0
  ) {
    throw new KeyProviderError(
      'Malformed key escrow bundle: base64 cryptographic fields must be non-empty strings.',
    );
  }

  const salt = Buffer.from(bundle.saltBase64, 'base64');
  const iv = Buffer.from(bundle.ivBase64, 'base64');
  const authTag = Buffer.from(bundle.authTagBase64, 'base64');
  const ciphertext = Buffer.from(bundle.ciphertextBase64, 'base64');

  if (salt.byteLength !== 16 || iv.byteLength !== 12 || authTag.byteLength !== 16) {
    throw new KeyProviderError('Malformed cryptographic metadata in key escrow bundle.');
  }

  const derivedKey = await deriveEscrowKey(passphrase, salt, N, r, p);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', derivedKey, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    if (decrypted.byteLength !== 32) {
      throw new KeyProviderError('Decrypted escrow key has invalid length.');
    }
    return decrypted;
  } catch (err: unknown) {
    if (err instanceof KeyProviderError) {
      throw err;
    }
    throw new KeyProviderError(
      'Failed to decrypt key escrow bundle (wrong passphrase or tampered ciphertext).',
      { cause: err },
    );
  } finally {
    derivedKey.fill(0);
  }
}

export class LinuxSecretKeyProvider implements SecretKeyProvider {
  private readonly credentialsDirectory?: string;
  private readonly keyfilePath?: string;

  public constructor(options: LinuxSecretKeyProviderOptions) {
    this.credentialsDirectory = options.credentialsDirectory;
    this.keyfilePath = options.keyfilePath;
    if (!this.credentialsDirectory && !this.keyfilePath) {
      throw new KeyProviderError('A credentials directory or keyfile is required.');
    }
  }

  private readRuntimeKeyfileStrict(): RuntimeKeyfileSchema {
    if (!this.keyfilePath) {
      throw new KeyProviderError('No keyfilePath configured.');
    }
    assertStrictModeAndOwner(path.dirname(this.keyfilePath), 'dir', 'Keyfile parent directory');
    assertStrictModeAndOwner(this.keyfilePath, 'file', 'Keyfile');

    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(this.keyfilePath, 'utf8'));
    } catch (err: unknown) {
      throw new KeyProviderError('Keyfile contains malformed JSON.', { cause: err });
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new KeyProviderError('Keyfile must be a JSON object.');
    }
    if (Object.keys(parsed).some(key => key !== 'masterKeyHex' && key !== 'embeddingFallbackApiKey') ||
        !('masterKeyHex' in parsed) || typeof parsed.masterKeyHex !== 'string') {
      throw new KeyProviderError('Invalid master key or unsupported keyfile field.');
    }
    if (!('embeddingFallbackApiKey' in parsed)) return { masterKeyHex: parsed.masterKeyHex };
    if (typeof parsed.embeddingFallbackApiKey !== 'string' || !parsed.embeddingFallbackApiKey.trim()) {
      throw new KeyProviderError('Invalid fallback key.');
    }
    return { masterKeyHex: parsed.masterKeyHex, embeddingFallbackApiKey: parsed.embeddingFallbackApiKey };
  }

  public async getMasterKey(): Promise<Buffer> {
    if (this.credentialsDirectory) {
      const hex = readCredentialFileStrict(
        this.credentialsDirectory,
        'master_key',
        true,
      )!;
      return parseMasterKeyHex(hex);
    }
    const kf = this.readRuntimeKeyfileStrict();
    return parseMasterKeyHex(kf.masterKeyHex);
  }

  public async getEmbeddingFallbackApiKey(options?: {
    readonly required?: boolean;
  }): Promise<string | undefined> {
    const required = options?.required === true;
    if (this.credentialsDirectory) {
      return readCredentialFileStrict(
        this.credentialsDirectory,
        'embedding_fallback_api_key',
        required,
      );
    }
    const kf = this.readRuntimeKeyfileStrict();
    if (!kf.embeddingFallbackApiKey && required) {
      throw new KeyProviderError(
        'Required embedding_fallback_api_key is missing while fallback embedding override is configured.',
      );
    }
    return kf.embeddingFallbackApiKey;
  }

  public async exportEscrow(passphrase: string): Promise<KeyEscrowBundle> {
    const masterKey = await this.getMasterKey();
    try {
      return await exportKeyEscrow(masterKey, passphrase);
    } finally {
      masterKey.fill(0);
    }
  }

  public async importEscrow(bundle: KeyEscrowBundle, passphrase: string): Promise<Buffer> {
    return importKeyEscrow(bundle, passphrase);
  }
}
