import { fatalTelegramSessionError } from './telegram-mtproto-client.service';

describe('fatalTelegramSessionError', () => {
  it('detects sessions Telegram has killed for good', () => {
    expect(fatalTelegramSessionError(new Error('406: AUTH_KEY_DUPLICATED (caused by InvokeWithLayer)'))).toBe('AUTH_KEY_DUPLICATED');
    expect(fatalTelegramSessionError(new Error('401: AUTH_KEY_UNREGISTERED'))).toBe('AUTH_KEY_UNREGISTERED');
    expect(fatalTelegramSessionError(new Error('401: SESSION_REVOKED'))).toBe('SESSION_REVOKED');
    expect(fatalTelegramSessionError('USER_DEACTIVATED_BAN')).toBe('USER_DEACTIVATED_BAN');
  });

  it('ignores errors a retry can fix', () => {
    expect(fatalTelegramSessionError(new Error('TIMEOUT'))).toBeNull();
    expect(fatalTelegramSessionError(new Error('FLOOD_WAIT_30'))).toBeNull();
    expect(fatalTelegramSessionError(new Error('Not connected'))).toBeNull();
    expect(fatalTelegramSessionError(undefined)).toBeNull();
  });
});
