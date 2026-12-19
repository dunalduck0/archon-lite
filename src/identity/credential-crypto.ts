import crypto from 'node:crypto';

const CIPHER_PREFIX = 'v1';
const IV_BYTES = 12;

export function parseEncryptionKey(keyHex: string): Buffer {
  if (!/^[0-9a-f]{64}$/i.test(keyHex)) {
    throw new Error('Identity encryption key must be a 64-character hex string (32 bytes).');
  }
  return Buffer.from(keyHex, 'hex');
}

export function encryptUserToken(
  plaintextToken: string,
  githubAccountId: string,
  key: Buffer,
): string {
  if (key.length !== 32) {
    throw new Error('Identity encryption key must be 32 bytes.');
  }
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`identity:github:${githubAccountId}`, 'utf8'));
  const ciphertext = Buffer.concat([
    cipher.update(plaintextToken, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return [
    CIPHER_PREFIX,
    iv.toString('base64'),
    authTag.toString('base64'),
    ciphertext.toString('base64'),
  ].join(':');
}

export function decryptUserToken(
  encoded: string,
  githubAccountId: string,
  key: Buffer,
): string {
  if (key.length !== 32) {
    throw new Error('Identity encryption key must be 32 bytes.');
  }
  const parts = encoded.split(':');
  if (parts.length !== 4 || parts[0] !== CIPHER_PREFIX) {
    throw new Error('Invalid encrypted credential format.');
  }
  const iv = Buffer.from(parts[1]!, 'base64');
  const authTag = Buffer.from(parts[2]!, 'base64');
  const ciphertext = Buffer.from(parts[3]!, 'base64');
  if (iv.length !== IV_BYTES || authTag.length !== 16) {
    throw new Error('Invalid encrypted credential IV or authentication tag length.');
  }

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAAD(Buffer.from(`identity:github:${githubAccountId}`, 'utf8'));
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString('utf8');
}

export function hashOpaqueToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}
