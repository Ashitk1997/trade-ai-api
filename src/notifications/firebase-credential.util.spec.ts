import { resolveFirebaseCredentialPath } from './firebase-credential.util';

describe('resolveFirebaseCredentialPath', () => {
  it('returns empty for blank path', () => {
    expect(resolveFirebaseCredentialPath('')).toBe('');
  });
});