import { EventEmitter } from 'events';
import { ConfigService } from '@nestjs/config';
import { MetaRpcAdapter } from './metarpc-adapter';
import { PriceHistoryCacheService } from './price-history-cache.service';
import { MetaRpcConnectionService } from './metarpc-connection.service';
import { MetaRpcLiveTicksService } from './metarpc-live-ticks.service';
import { TerminalReadCacheService } from './terminal-read-cache.service';
import { TerminalStreamRegistry } from './terminal-stream-registry';

jest.mock('@nestjs/common', () => ({
  Injectable: () => (target: object) => target,
  Logger: class { warn() {} },
}));
jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));
jest.mock('./metarpc-adapter', () => ({
  normalizeUnixSeconds: (value: number) => value > 1e11 ? Math.floor(value / 1000) : Math.floor(value),
}));
jest.mock('./price-history-cache.service', () => ({ PriceHistoryCacheService: class {} }));
jest.mock('ws', () => {
  const { EventEmitter: Emitter } = require('events') as typeof import('events');
  return class MockSocket extends Emitter {
    static OPEN = 1;
    static instances: MockSocket[] = [];
    readyState = 1;
    constructor(public url: string) {
      super();
      MockSocket.instances.push(this);
    }
    terminate() {
      this.readyState = 3;
      this.emit('close');
    }
    close() { this.terminate(); }
  };
});

type MockSocket = EventEmitter & { readyState: number; terminate(): void; url: string };
const sockets = require('ws') as { instances: MockSocket[] };

describe('MetaRPC shared live ticks', () => {
  let service: MetaRpcLiveTicksService;
  let registry: TerminalStreamRegistry;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00Z'));
    sockets.instances.length = 0;
    const config: ConfigService = Object.create(ConfigService.prototype);
    config.get = jest.fn().mockReturnValue('test-key');
    registry = new TerminalStreamRegistry();
    service = new MetaRpcLiveTicksService(config, registry);
  });

  afterEach(() => {
    service.onModuleDestroy();
    jest.useRealTimers();
  });

  function tick(socket: MockSocket, bid: number, ask: number, symbol = 'XAUUSD', time = Date.now() / 1000) {
    socket.emit('message', JSON.stringify({ data: { symbolTick: { bid, ask, symbol, time } } }));
  }

  it('shares each account and symbol feed, isolates ticks, and rejects invalid or old ticks', () => {
    const listener = jest.fn();
    const otherListener = jest.fn();
    const release = service.subscribe('terminal-a', 'XAUUSD', listener);
    const releaseOther = service.subscribe('terminal-a', 'XAUUSD', otherListener);
    service.latest('terminal-b', 'XAUUSD');
    service.latest('terminal-a', 'EURUSD');
    expect(sockets.instances).toHaveLength(3);

    tick(sockets.instances[0], 100, 101);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(otherListener).toHaveBeenCalledTimes(1);
    expect(service.latest('terminal-a', 'XAUUSD')).toMatchObject({ bid: 100, ask: 101 });
    expect(service.latest('terminal-b', 'XAUUSD')).toBeUndefined();
    expect(service.latest('terminal-a', 'EURUSD')).toBeUndefined();
    tick(sockets.instances[0], 102, 103, 'EURUSD');
    tick(sockets.instances[0], 102, 101);
    tick(sockets.instances[0], 104, 105, 'XAUUSDm');
    sockets.instances[0].emit('message', 'null');
    expect(listener).toHaveBeenCalledTimes(2);
    expect(service.latest('terminal-a', 'XAUUSD')).toMatchObject({ bid: 104, ask: 105 });
    release();
    releaseOther();
  });

  it('falls back until fresh, on stale or disconnected ticks, and reconnects', async () => {
    const fallback = jest.fn().mockResolvedValue({ bid: 80, ask: 81 });
    const adapter: MetaRpcAdapter = Object.create(null);
    adapter.symbolInfoTick = fallback;
    const cache: PriceHistoryCacheService = Object.create(PriceHistoryCacheService.prototype);
    // Real instance: its Map fields are created in the constructor (Object.create would skip them).
    const readCache = new TerminalReadCacheService();
    const connection = new MetaRpcConnectionService(adapter, adapter, cache, service, readCache);
    expect(await connection.symbolInfoTick('MT5', 'terminal-a', 'XAUUSD')).toEqual({ bid: 80, ask: 81 });
    tick(sockets.instances[0], 100, 101);
    expect(await connection.symbolInfoTick('MT5', 'terminal-a', 'XAUUSD')).toMatchObject({ bid: 100 });
    jest.advanceTimersByTime(5_000);
    expect(await connection.symbolInfoTick('MT5', 'terminal-a', 'XAUUSD')).toEqual({ bid: 80, ask: 81 });
    tick(sockets.instances[0], 110, 111);
    sockets.instances[0].terminate();
    expect(await connection.symbolInfoTick('MT5', 'terminal-a', 'XAUUSD')).toEqual({ bid: 80, ask: 81 });
    jest.advanceTimersByTime(2_000);
    expect(sockets.instances).toHaveLength(2);
    tick(sockets.instances[1], 120, 121);
    expect(await connection.symbolInfoTick('MT5', 'terminal-a', 'XAUUSD')).toMatchObject({ bid: 120 });
    expect(await connection.symbolInfoTick('MT4', 'terminal-a', 'XAUUSD')).toEqual({ bid: 80, ask: 81 });
  });

  it('closes on terminal disconnect and frees idle feeds', () => {
    service.subscribe('terminal-a', 'XAUUSD', jest.fn());
    service.latest('terminal-b', 'XAUUSD');
    registry.closeTerminal('terminal-a');
    expect(sockets.instances[0].readyState).toBe(3);
    expect(sockets.instances[1].readyState).toBe(1);
    jest.advanceTimersByTime(60_000);
    expect(sockets.instances[1].readyState).toBe(3);
  });

  it('limits per-terminal sockets and attaches waiting subscribers when capacity frees', () => {
    for (let i = 0; i < 16; i++) service.latest('terminal-a', `SYM${i}`);
    const listener = jest.fn();
    const release = service.subscribe('terminal-a', 'XAUUSD', listener);
    expect(sockets.instances).toHaveLength(16);
    jest.advanceTimersByTime(60_000);
    jest.advanceTimersByTime(2_000);
    expect(sockets.instances).toHaveLength(17);
    tick(sockets.instances[16], 100, 101);
    expect(listener).toHaveBeenCalledTimes(1);
    release();
  });
});
