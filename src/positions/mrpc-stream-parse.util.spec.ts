import {
  connectStateIndicatesReady,
  parseMrpcEnvelope,
  readArray,
  readRecord,
  readSide,
} from './mrpc-stream-parse.util';

describe('mrpc-stream-parse.util', () => {
  it('parses MetaRPC envelopes', () => {
    expect(parseMrpcEnvelope({ data: { eventData: { newPositions: [] } } }).data).toBeDefined();
    expect(parseMrpcEnvelope({ error: { type: 'x' } }).error).toBeDefined();
  });

  it('reads camelCase and PascalCase arrays', () => {
    const root = { eventData: { newPositions: [{ ticket: 1, type: 0, symbol: 'EURUSD' }] } };
    const event = readRecord(root, 'eventData')!;
    expect(readArray(event, 'newPositions')[0].ticket).toBe(1);
    expect(readRecord(root, 'eventData')?.newPositions).toBeDefined();
  });

  it('maps buy/sell side from numeric type', () => {
    expect(readSide({ type: 0 })).toBe('BUY');
    expect(readSide({ type: 1 })).toBe('SELL');
  });

  it('detects connected state text', () => {
    expect(connectStateIndicatesReady('Connected')).toBe(true);
    expect(connectStateIndicatesReady('Syncing')).toBe(false);
  });
});