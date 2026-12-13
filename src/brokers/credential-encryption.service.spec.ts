import { CredentialEncryptionService, parsePreviousKeys } from './credential-encryption.service';

describe('CredentialEncryptionService', () => {
  const aesKey = 'ab'.repeat(32);

  it('round-trips with AES when BROKER_CREDENTIAL_ENCRYPTION_KEY is set', () => {
    const service = new CredentialEncryptionService({
      get: (name: string) => (name === 'BROKER_CREDENTIAL_ENCRYPTION_KEY' ? aesKey : undefined),
    } as never);
    const first = service.encrypt('broker-password');
    expect(first.iv).not.toBe('plain');
    expect(service.decrypt(first)).toBe('broker-password');
  });

  it('round-trips plain when no key is configured', () => {
    const service = new CredentialEncryptionService({
      get: () => undefined,
    } as never);
    const packed = service.encrypt('broker-password');
    expect(packed.iv).toBe('plain');
    expect(service.decrypt(packed)).toBe('broker-password');
  });

  it('decrypts legacy AES with key and rejects tampered auth tag', () => {
    const service = new CredentialEncryptionService({
      get: (name: string) => (name === 'BROKER_CREDENTIAL_ENCRYPTION_KEY' ? aesKey : undefined),
    } as never);
    const first = service.encrypt('broker-password');
    expect(() =>
      service.decrypt({ ...first, authTag: Buffer.alloc(16).toString('base64') }),
    ).toThrow();
  });

  describe('key rotation', () => {
    const oldKey = 'ab'.repeat(32);
    const newKey = 'cd'.repeat(32);
    const svc = (current?: string, previous?: string) => new CredentialEncryptionService({
      get: (name: string) => (name === 'BROKER_CREDENTIAL_ENCRYPTION_KEY' ? current
        : name === 'BROKER_CREDENTIAL_PREVIOUS_KEYS' ? previous : undefined),
    } as never);

    it('reads values written with an old key once it is listed as previous', () => {
      const legacy = svc(oldKey).encrypt('secret');
      const rotated = svc(newKey, oldKey);
      expect(rotated.decryptWithSource(legacy)).toEqual({ plaintext: 'secret', source: { previous: 1 } });
      expect(rotated.needsReencryption(legacy)).toBe(true);
    });

    it('writes with the new key and reports it as current', () => {
      const rotated = svc(newKey, oldKey);
      const fresh = rotated.encrypt('secret');
      expect(rotated.decryptWithSource(fresh).source).toBe('current');
      expect(rotated.needsReencryption(fresh)).toBe(false);
      expect(() => svc(oldKey).decrypt(fresh)).toThrow();
    });

    it('fails when the old key is not listed', () => {
      const legacy = svc(oldKey).encrypt('secret');
      expect(() => svc(newKey).decrypt(legacy)).toThrow();
    });

    it('flags base64 fallback values for encryption once a key exists', () => {
      const plain = svc().encrypt('secret');
      expect(svc(newKey).needsReencryption(plain)).toBe(true);
      expect(svc().needsReencryption(plain)).toBe(false);
    });

    it('can still read old values with only previous keys configured', () => {
      const legacy = svc(oldKey).encrypt('secret');
      expect(svc(undefined, oldKey).decrypt(legacy)).toBe('secret');
    });

    it('parses previous keys and drops invalid entries', () => {
      const parsed = parsePreviousKeys(`${oldKey}, nothex ,${newKey}`);
      expect(parsed.keys).toHaveLength(2);
      expect(parsed.invalid).toBe(1);
      expect(parsePreviousKeys(undefined)).toEqual({ keys: [], invalid: 0 });
    });
  });
});
