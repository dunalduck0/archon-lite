import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { KeyProviderError } from '../shared/index.js';

export function encrypt(key: Buffer, context: string, value: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([cipher.update(value), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

export function decrypt(key: Buffer, context: string, data: Buffer): Buffer {
  try {
    const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    cipher.setAAD(Buffer.from(context));
    cipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]);
  } catch {
    throw new KeyProviderError('Encrypted storage authentication failed');
  }
}
