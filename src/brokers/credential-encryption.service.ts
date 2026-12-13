import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface EncryptedValue {
  ciphertext: string;
  iv: string;
  authTag: string;
}

/** Which key opened a value: the current key, a previous key (index from 1), or the base64 fallback. */
export type DecryptSource = 'current' | 'plain' | { previous: number };

const HEX_KEY = /^[a-f\d]{64}$/i;

/** Parse BROKER_CREDENTIAL_PREVIOUS_KEYS (comma/space separated 64-hex keys). Invalid entries are dropped. */
export function parsePreviousKeys(raw: string | undefined | null): { keys: Buffer[]; invalid: number } {
  const pieces = String(raw ?? '')
    .split(/[\s,;]+/)
    .map((piece) => piece.trim())
    .filter(Boolean);
  const keys = pieces.filter((piece) => HEX_KEY.test(piece)).map((piece) => Buffer.from(piece, 'hex'));
  return { keys, invalid: pieces.length - keys.length };
}

/**
 * Broker / Telegram secrets at rest.
 * - With BROKER_CREDENTIAL_ENCRYPTION_KEY: AES-256-GCM (unchanged legacy behaviour).
 * - Without key: base64 only for newly saved values; legacy AES blobs still decrypt when key is set.
 * - Key rotation: put the old key(s) in BROKER_CREDENTIAL_PREVIOUS_KEYS and the new one in
 *   BROKER_CREDENTIAL_ENCRYPTION_KEY. New writes use the new key; reads try the new key, then each old
 *   key (the GCM auth tag rejects a wrong key). scripts/rotate-credentials.cjs re-encrypts stored values.
 */
@Injectable()
export class CredentialEncryptionService {
  private static readonly PLAIN_MARKER = 'plain';
  private static warned = false;
  private readonly logger = new Logger(CredentialEncryptionService.name);

  constructor(private readonly config: ConfigService) {
    if (!CredentialEncryptionService.warned) {
      CredentialEncryptionService.warned = true;
      if (!this.getKeyOptional()) {
        this.logger.warn(
          'BROKER_CREDENTIAL_ENCRYPTION_KEY is not set (or not 64 hex characters): new broker passwords and '
          + 'Telegram sessions are stored base64-encoded, NOT encrypted.',
        );
      }
      const { invalid } = parsePreviousKeys(this.config.get<string>('BROKER_CREDENTIAL_PREVIOUS_KEYS'));
      if (invalid > 0) this.logger.warn(`Ignoring ${invalid} invalid entry(ies) in BROKER_CREDENTIAL_PREVIOUS_KEYS.`);
    }
  }

  encrypt(plaintext: string): EncryptedValue {
    const key = this.getKeyOptional();
    if (key) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return {
        ciphertext: ciphertext.toString('base64'),
        iv: iv.toString('base64'),
        authTag: cipher.getAuthTag().toString('base64'),
      };
    }
    return {
      ciphertext: Buffer.from(plaintext, 'utf8').toString('base64'),
      iv: CredentialEncryptionService.PLAIN_MARKER,
      authTag: CredentialEncryptionService.PLAIN_MARKER,
    };
  }

  decrypt(value: EncryptedValue): string {
    return this.decryptWithSource(value).plaintext;
  }

  /** Decrypt and report which key worked, so a rotation can find values still on an old key. */
  decryptWithSource(value: EncryptedValue): { plaintext: string; source: DecryptSource } {
    if (
      value.iv === CredentialEncryptionService.PLAIN_MARKER
      && value.authTag === CredentialEncryptionService.PLAIN_MARKER
    ) {
      return { plaintext: Buffer.from(value.ciphertext, 'base64').toString('utf8'), source: 'plain' };
    }
    const current = this.getKeyOptional();
    const previous = parsePreviousKeys(this.config.get<string>('BROKER_CREDENTIAL_PREVIOUS_KEYS')).keys;
    if (!current && previous.length === 0) {
      throw new ServiceUnavailableException(
        'Broker credential encryption is not configured. Set BROKER_CREDENTIAL_ENCRYPTION_KEY to read existing saved passwords/sessions.',
      );
    }
    let lastError: unknown;
    const candidates: Array<{ key: Buffer; source: DecryptSource }> = [
      ...(current ? [{ key: current, source: 'current' as const }] : []),
      ...previous.map((key, index) => ({ key, source: { previous: index + 1 } })),
    ];
    for (const { key, source } of candidates) {
      try {
        return { plaintext: this.openGcm(key, value), source };
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Could not decrypt the stored credential.');
  }

  /** True when the value should be re-encrypted with the current key (old key or base64 fallback). */
  needsReencryption(value: EncryptedValue): boolean {
    if (!this.getKeyOptional()) return false;
    return this.decryptWithSource(value).source !== 'current';
  }

  hasCurrentKey(): boolean {
    return Boolean(this.getKeyOptional());
  }

  private openGcm(key: Buffer, value: EncryptedValue): string {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(value.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(value.authTag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(value.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  }

  private getKeyOptional(): Buffer | undefined {
    const configuredKey = this.config.get<string>('BROKER_CREDENTIAL_ENCRYPTION_KEY');
    if (!configuredKey || !HEX_KEY.test(configuredKey)) {
      return undefined;
    }
    return Buffer.from(configuredKey, 'hex');
  }
}
