import {
  isMetaRpcHistoryNotReadyError,
  isMetaRpcTerminalBridgeError,
  isMetaRpcTickUnavailableError,
  symbolNamesForMrpcTick,
  symbolTickCandidates,
  tickSymbolMatches,
} from './metarpc-tick.util';

describe('metarpc-tick.util', () => {
  it('detects MT5 tick-unavailable errors', () => {
    expect(isMetaRpcTickUnavailableError(new Error('MQL5_SIDE_ERROR ErrMarketLasttimeUnknown 4304'))).toBe(true);
    expect(isMetaRpcTickUnavailableError(new Error('TERMINAL_SCRIPT_NOT_POLLING'))).toBe(true);
    expect(isMetaRpcTickUnavailableError(new Error('account not found'))).toBe(false);
  });

  it('detects terminal bridge errors', () => {
    expect(isMetaRpcTerminalBridgeError(new Error('TERMINAL_SCRIPT_NOT_POLLING'))).toBe(true);
    expect(
      isMetaRpcTerminalBridgeError(
        new Error('MetaRPC rejected (TERMINAL_API_NOT_RESPONDING): state: Unreachable'),
      ),
    ).toBe(true);
    expect(isMetaRpcTerminalBridgeError(new Error('History still downloading'))).toBe(false);
  });

  it('detects history-not-ready errors', () => {
    expect(
      isMetaRpcHistoryNotReadyError(
        new Error('HistoryNotReady ErrMarketUnknownSymbol History for US30 is still downloading'),
      ),
    ).toBe(true);
    expect(isMetaRpcHistoryNotReadyError(new Error('TERMINAL_NOT_FOUND'))).toBe(false);
  });

  it('builds symbol tick candidates', () => {
    const rows = symbolTickCandidates('XAUUSD');
    expect(rows).toContain('XAUUSD');
    expect(rows).not.toContain('XAGUSD');
    expect(rows.length).toBeGreaterThan(1);
    const indices = symbolTickCandidates('US30');
    expect(indices.some((row) => /US30|DJ30|USTEC/i.test(row))).toBe(true);
  });

  it('matches broker tick symbol aliases', () => {
    expect(tickSymbolMatches('XAUUSD', 'XAUUSDm')).toBe(true);
    expect(tickSymbolMatches('XAUUSD', 'XAGUSD')).toBe(false);
    expect(tickSymbolMatches('XAUUSD', 'EURUSD')).toBe(false);
    expect(tickSymbolMatches('XAGUSD', 'XAGUSDm')).toBe(true);
    expect(symbolNamesForMrpcTick('XAUUSD')).toContain('XAUUSD');
    expect(symbolNamesForMrpcTick('XAUUSD')).not.toContain('XAGUSD');
  });
});
