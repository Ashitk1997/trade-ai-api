import {
  hydrateTelegramSignalPayload,
  telegramSignalPayloadForDb,
  trimTelegramRawMessageForDb,
} from './telegram-signal-db.util';

describe('telegram-signal-db.util', () => {
  it('trims raw message', () => {
    expect(trimTelegramRawMessageForDb('  abc  ')).toBe('abc');
  });

  it('drops rawMessage from payload', () => {
    const payload = telegramSignalPayloadForDb({
      symbol: 'XAUUSD',
      direction: 'BUY',
      entry: { type: 'MARKET', price: null, low: null, high: null },
      targets: [],
      stopLoss: 1,
      source: {
        type: 'TELEGRAM',
        groupId: 'g',
        groupName: 'G',
        messageId: 1,
        senderId: 's',
        messageTimestamp: 1,
      },
      status: 'RECEIVED',
      rawMessage: 'hello',
      ingestKind: 'live',
    });
    expect('rawMessage' in payload).toBe(false);
  });

  it('hydrates rawMessage for API consumers', () => {
    const out = hydrateTelegramSignalPayload(
      {
        symbol: 'XAUUSD',
        direction: 'BUY',
        entry: { type: 'MARKET', price: null, low: null, high: null },
        targets: [],
        stopLoss: 1,
        source: {
          type: 'TELEGRAM',
          groupId: 'g',
          groupName: 'G',
          messageId: 1,
          senderId: 's',
          messageTimestamp: 1,
        },
        status: 'NOTIFIED',
        ingestKind: 'live',
      },
      'stored raw',
    );
    expect(out.rawMessage).toBe('stored raw');
  });
});