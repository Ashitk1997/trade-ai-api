jest.mock('@nestjs/common', () => ({
  Injectable: () => (target: Function) => target,
  Inject: () => () => undefined,
  Logger: class Logger { warn() {} },
  BadGatewayException: class BadGatewayException extends Error {},
  ServiceUnavailableException: class ServiceUnavailableException extends Error {},
}));
jest.mock('@nestjs/config', () => ({ ConfigService: class ConfigService {} }));

import { MetaRpcHttpClient } from './metarpc-http.client';
import { MT4Adapter, MT5Adapter } from './metarpc-adapter';
import { TerminalRequestGate } from './terminal-request-gate';
import { MetaRpcUnknownOutcomeError } from './metarpc.types';

describe('MetaRPC connection adapters', () => {
  const originalFetch = global.fetch;
  const config = { get: jest.fn().mockReturnValue('metarpc-service-key') };
  const fetchMock = jest.fn();
  const historyGate = new TerminalRequestGate({ minIntervalMs: 0, maxPending: 8, maxConcurrent: 4 });
  const client = new MetaRpcHttpClient(
    config as never,
    new TerminalRequestGate({ minIntervalMs: 0, maxPending: 8 }),
    historyGate,
  );

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock;
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('maps positions history fields and timestamps returned by MetaRPC', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          historyPositions: [
            { positionTicket: '123', symbol: 'XAUUSD', orderType: 1, volume: 0.1, openPrice: 2600, closePrice: 2590, profit: 100, closeTimeUtc: '2026-11-26T12:30:00Z' },
            { positionTicket: '124', symbol: 'EURUSD', orderType: 'ORDER_TYPE_BUY', volume: 0.2, openPrice: 1.1, closeTime: { seconds: '1795696200' } },
          ],
        },
      }),
    });
    const rows = await new MT5Adapter(client).tradeHistory('terminal-guid', { pageSize: 200 });
    expect(rows).toEqual([
      expect.objectContaining({ ticket: 123, side: 'SELL', priceOpen: 2600, priceClose: 2590, profit: 100, closedAt: Date.parse('2026-11-26T12:30:00Z') / 1000 }),
      expect.objectContaining({ ticket: 124, side: 'BUY', closedAt: 1795696200 }),
    ]);
  });

  describe('the whole history, page by page', () => {
    const NEWEST = 1_795_696_200;
    /** The vendor: closed trades an hour apart, oldest first unless asked otherwise, with a token for the next page. */
    const serve = (total: number) => fetchMock.mockImplementation(async (url: URL) => {
      const { sortType, pageSize, pageToken, pageNumber } = Object.fromEntries(url.searchParams);
      if (pageNumber) return { ok: true, json: async () => ({ error: { errorCode: 'POSITIONS_HISTORY_PAGING_INVALID' } }) };
      const skip = Number(pageToken ?? 0);
      const newestFirst = sortType === 'AH_POSITION_CLOSE_TIME_DESC';
      const historyPositions = Array.from({ length: Math.max(0, Math.min(Number(pageSize), total - skip)) }, (_, i) => {
        const age = newestFirst ? skip + i : total - 1 - skip - i;
        return { positionTicket: String(100_000 - age), symbol: 'XAUUSD', orderType: 1, volume: 0.1, openPrice: 2600, profit: 1, closeTime: { seconds: String(NEWEST - age * 3600) } };
      });
      const end = skip + historyPositions.length;
      return { ok: true, json: async () => ({ data: { historyPositions, nextPageToken: end < total ? String(end) : '' } }) };
    });
    const read = async (since?: number) => {
      const { rows, complete } = await new MT5Adapter(client).tradeHistoryPages('terminal-guid', { since });
      return { trades: new Set(rows.map((row) => row.ticket)).size, newest: rows[0]?.closedAt, complete, calls: fetchMock.mock.calls.length };
    };

    it.each([[30, 1], [1000, 1], [2500, 3]])('%i trades are all read in %i calls', async (total, calls) => {
      serve(total);
      expect(await read()).toEqual({ trades: total, newest: NEWEST, complete: true, calls });
    });

    it('stops at the asked dates', async () => {
      serve(9000);
      expect(await read(NEWEST - 86_400)).toMatchObject({ newest: NEWEST, complete: true, calls: 1 });
    });

    it('a short read has the newest trades, not the oldest', async () => {
      serve(450);
      const rows = await new MT5Adapter(client).tradeHistory('terminal-guid', { pageSize: 80 });
      expect([rows.length, rows[0].closedAt]).toEqual([80, NEWEST]);
    });

    it('keeps what it has when a later page fails, and says it is not everything', async () => {
      serve(2500);
      const answer = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation(async (url: URL) => (url.searchParams.get('pageToken') ? { ok: true, json: async () => ({ data: {} }) } : answer(url)));
      expect(await read()).toMatchObject({ trades: 1000, complete: false });
    });
  });

  it('reports an unrecognized history response instead of returning an empty history', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: { unexpected: [] } }) });
    await expect(new MT5Adapter(client).tradeHistory('terminal-guid')).rejects.toThrow('does not contain a positions list');
  });

  it('continues to accept the legacy positionInfos history shape', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ data: { positionInfos: [{ ticket: 5, symbol: 'EURUSD', type: 'SELL', volume: 1, priceOpen: 1.1, closeTime: 1795696200 }] } }),
    });
    await expect(new MT5Adapter(client).tradeHistory('terminal-guid')).resolves.toEqual([
      expect.objectContaining({ ticket: 5, side: 'SELL', closedAt: 1795696200 }),
    ]);
  });

  it('uses the MT4 API host and sends APIKey separately from the terminal id', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: { healthCheck: { isAlive: true, apiIsAlive: true, terminalIsConnectedToMtServer: true } } }) });
    const adapter = new MT4Adapter(client);

    await adapter.checkConnect('terminal-guid-4');

    const [url, options] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.origin).toBe('https://mt4.mrpc.pro');
    expect(url.pathname).toBe('/CheckConnect');
    expect(options.headers).toEqual({ APIKey: 'metarpc-service-key', id: 'terminal-guid-4', Accept: 'application/json' });
  });

  it('lets MetaRPC generate the initial terminal id for MT5 ConnectEx', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: { terminalInstanceGuid: 'terminal-guid-5', terminalType: 'MT5' } }) });
    const adapter = new MT5Adapter(client);

    await adapter.connect({
      platform: 'MT5',
      accountLogin: '123456',
      password: 'private-password',
      serverName: 'Example-Demo',
      connectionMode: 'CLUSTER',
    });

    const [url, options] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.origin).toBe('https://mt5.mrpc.pro');
    expect(url.pathname).toBe('/ConnectEx');
    expect(url.searchParams.get('user')).toBe('123456');
    expect(url.searchParams.get('password')).toBe('private-password');
    expect(url.searchParams.get('mtClusterName')).toBe('Example-Demo');
    expect(options.headers).toEqual({ APIKey: 'metarpc-service-key', Accept: 'application/json' });
  });

  it('does not accept an unexpected terminal id from the vendor response', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: { terminalInstanceGuid: 'other-terminal' } }) });
    const adapter = new MT4Adapter(client);

    await expect(adapter.connect({
      platform: 'MT4',
      terminalId: 'expected-terminal',
      accountLogin: '123456',
      password: 'private-password',
      serverName: 'Example-Demo',
      connectionMode: 'CLUSTER',
    })).rejects.toThrow(/unexpected terminal identifier/);
  });

  it('surfaces MetaRPC error codes while redacting credentials and identifiers', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        error: {
          errorCode: 'InvalidAccount',
          errorMessage: 'Login 123456 password private-password terminal-guid-secret',
        },
      }),
    });

    await expect(client.get('MT5', '/ConnectEx', 'terminal-guid-secret', {
      user: '123456',
      password: 'private-password',
    })).rejects.toThrow(
      'MetaRPC rejected the request (InvalidAccount): Login [redacted] password [redacted] [redacted]',
    );
  });

  it('maps terminal-not-found to a recoverable stale terminal error', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ error: { errorCode: 'TERMINAL_NOT_FOUND', errorMessage: 'Terminal missing' } }),
    });

    await expect(client.get('MT5', '/CheckConnect', 'stale-terminal-id')).rejects.toMatchObject({
      name: 'MetaRpcTerminalNotFoundError',
    });
  });

  it('maps terminal-instance-not-found to a recoverable stale terminal error', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        error: {
          errorCode: 'TERMINAL_INSTANCE_NOT_FOUND',
          errorMessage: 'Terminal instance with guid not found',
        },
      }),
    });

    await expect(client.get('MT5', '/CheckConnect', 'stale-terminal-id')).rejects.toMatchObject({
      name: 'MetaRpcTerminalNotFoundError',
    });
  });

  it('sends MT5 market orders through OrderSend with the terminal id header', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          returnedCode: 10009,
          returnedStringCode: 'TRADE_RETCODE_DONE',
          order: 123,
          price: 2650.12,
          volume: 0.01,
        },
      }),
    });
    const adapter = new MT5Adapter(client);

    const result = await adapter.orderSend('terminal-guid-5', {
      symbol: 'XAUUSD',
      operation: 'TMT5_ORDER_TYPE_BUY',
      volume: 0.01,
    });

    const [url, options] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.pathname).toBe('/OrderSend');
    expect(url.searchParams.get('symbol')).toBe('XAUUSD');
    expect(url.searchParams.get('operation')).toBe('TMT5_ORDER_TYPE_BUY');
    expect(url.searchParams.get('volume')).toBe('0.01');
    expect(options.headers).toEqual({ APIKey: 'metarpc-service-key', id: 'terminal-guid-5', Accept: 'application/json' });
    expect(result.returnedCode).toBe(10009);
  });

  it('never resends OrderSend after a transport failure and reports an unknown outcome', async () => {
    fetchMock.mockRejectedValue(new Error('socket hang up'));
    const adapter = new MT5Adapter(client);
    await expect(adapter.orderSend('terminal-guid-6', {
      symbol: 'XAUUSD',
      operation: 'TMT5_ORDER_TYPE_BUY',
      volume: 0.01,
    })).rejects.toBeInstanceOf(MetaRpcUnknownOutcomeError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never resends OrderSend after an unreadable response', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => '<html>gateway</html>' });
    const adapter = new MT5Adapter(client);
    await expect(adapter.orderSend('terminal-guid-7', {
      symbol: 'XAUUSD',
      operation: 'TMT5_ORDER_TYPE_BUY',
      volume: 0.01,
    })).rejects.toBeInstanceOf(MetaRpcUnknownOutcomeError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('still retries read-only calls once after a transport failure', async () => {
    fetchMock
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ data: { bid: 1, ask: 2 } }) });
    await new MT5Adapter(client).symbolInfoTick('terminal-guid-8', 'XAUUSD');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('pages a large price history so each MetaRPC call stays small', async () => {
    fetchMock.mockImplementation(async (url: URL) => {
      const toTime = Number(url.searchParams.get('toTime') ?? 0);
      const count = Number(url.searchParams.get('maxBars') ?? 400);
      const end = toTime > 0 ? toTime : 1_700_000_000;
      const bars = Array.from({ length: count }, (_, index) => {
        const time = end - (count - 1 - index) * 60;
        return { time, open: 100, high: 101, low: 99, close: 100 };
      });
      return { ok: true, json: async () => ({ data: { bars } }) };
    });
    const adapter = new MT5Adapter(client);

    const bars = await adapter.priceHistory('terminal-guid-5', {
      symbol: 'XAUUSD',
      timeframe: 1,
      maxBars: 900,
    });

    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
    expect(bars).toHaveLength(900);
    expect(bars[0].time).toBeLessThan(bars[bars.length - 1].time);
    const firstUrl = fetchMock.mock.calls[0][0] as URL;
    expect(firstUrl.searchParams.get('maxBars')).toBe('400');
  });

  it('retries once when MetaRPC returns a non-json body', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 502, text: async () => '<html>Bad Gateway</html>' })
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => JSON.stringify({ data: { ok: true } }) });

    await expect(client.get('MT5', '/PriceHistory', 'terminal-guid-5', { maxBars: 400 })).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('holds a second request for the same terminal until the first finishes', async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    fetchMock.mockImplementation(() => hold.then(() => ({
      ok: true,
      json: async () => ({ data: { ok: true } }),
    })));
    const queued = new MetaRpcHttpClient(
      config as never,
      new TerminalRequestGate({ minIntervalMs: 0, maxPending: 4 }),
      historyGate,
    );

    const first = queued.get('MT5', '/CheckConnect', 'terminal-a');
    const second = queued.get('MT5', '/CheckConnect', 'terminal-a');
    const other = queued.get('MT4', '/CheckConnect', 'terminal-b');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    release();
    await Promise.all([first, second, other]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});