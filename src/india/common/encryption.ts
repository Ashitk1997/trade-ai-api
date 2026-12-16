import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Checked where it is used, so a missing key never stops the forex API from starting. */
export function indiaEncryptionKey(config: ConfigService): string {
  const key = config.get<string>('INDIA_ENCRYPTION_KEY')?.trim() ?? '';
  if (!/^[a-f\d]{64}$/i.test(key)) {
    throw new ServiceUnavailableException('India auto trade is not set up: INDIA_ENCRYPTION_KEY must be 64 hex characters.');
  }
  return key;
}

/** AES-256-GCM, stored as iv.tag.ciphertext (base64). There is no plain-text fallback. */
export function encrypt(plaintext: string, hexKey: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(hexKey, 'hex'), iv);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((part) => part.toString('base64')).join('.');
}

export function decrypt(value: string, hexKey: string): string {
  const [iv, tag, body] = value.split('.').map((part) => Buffer.from(part, 'base64'));
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(hexKey, 'hex'), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}
