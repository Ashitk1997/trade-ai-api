import 'reflect-metadata';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Connection, Model } from 'mongoose';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { defaultServerOffset, isForexWeekend, isGoldClosed, serverOffsetFrom, toServerBars } from '../strategies/free-bars.util';
import { PublicMarketBarsService } from '../strategies/public-market-bars.service';
import { yahooBaseInterval } from '../strategies/public-market-bars.util';
import { PriceBar } from '../strategies/strategy.types';
import { User } from '../users/user.schema';
import { ForexMarketService } from './forex-market.service';
import {
  ForexBarSnapshot, ForexBarSnapshotSchema, ForexFeedState, ForexFeedStateSchema, ForexFreeMinute, ForexFreeMinuteSchema,
} from './free-forex.schemas';
import { FreeForexService } from './free-forex.service';

jest.setTimeout(120_000);

const utc = (text: string) => Date.parse(`${text}Z`) / 1000;
const bar = (time: number, price: number, extra: Partial<PriceBar> = {}): PriceBar => ({ time, open: price, high: price + 1, low: price - 1, close: price, ...extra });

describe('free candles', () => {
  it('follows the usual MT5 clock, or the one seen at the broker', () => {
    expect(defaultServerOffset(utc('2026-12-16T10:00:00'))).toBe(7_200);
    expect(defaultServerOffset(utc('2026-07-16T10:00:00'))).toBe(10_800);
    expect(defaultServerOffset(utc('2026-03-08T06:59:00'))).toBe(7_200);
    expect(defaultServerOffset(utc('2026-03-08T07:00:00'))).toBe(10_800);
    expect(defaultServerOffset(utc('2026-11-01T06:00:00'))).toBe(7_200);
    const at = utc('2026-12-16T10:00:00');
    expect(serverOffsetFrom({ offsetSec: 7_200, at })(utc('2026-07-16T10:00:00'))).toBe(10_800);
    expect(serverOffsetFrom({ offsetSec: 0, at })(utc('2026-07-16T10:00:00'))).toBe(0);
  });

  it('knows when gold rests', () => {
    expect(isGoldClosed(utc('2026-12-16T10:00:00'))).toBe(false);
    expect(isGoldClosed(utc('2026-12-16T22:30:00'))).toBe(true);
    expect(isGoldClosed(utc('2026-12-16T23:10:00'))).toBe(false);
    expect(isGoldClosed(utc('2026-12-19T12:00:00'))).toBe(true);
    expect(isGoldClosed(utc('2026-07-15T21:30:00'))).toBe(true);
  });

  it('cuts H4 and D1 on the server clock and joins the live row to its candle', () => {
    const start = utc('2026-12-15T22:00:00');
    const hours = Array.from({ length: 6 }, (_, i) => bar(start + i * 3_600, 100 + i));
    hours.push(bar(start + 5 * 3_600 + 125, 120));
    const h4 = toServerBars(hours, 14_400, defaultServerOffset);
    expect(h4.map((row) => row.time)).toEqual([utc('2026-12-16T00:00:00'), utc('2026-12-16T04:00:00')]);
    expect(h4[0]).toMatchObject({ timeUtc: start, open: 100, high: 104, low: 99, close: 103 });
    expect(h4[1]).toMatchObject({ high: 121, close: 120 });
    expect(toServerBars(hours, 86_400, defaultServerOffset)).toHaveLength(1);
  });

  it('asks Yahoo for the largest candle that fits', () => {
    expect(yahooBaseInterval(14_400, 0).interval).toBe('60m');
    expect(yahooBaseInterval(600, 0).interval).toBe('5m');
    expect(yahooBaseInterval(180, 0)).toMatchObject({ interval: '1m', daysPerCall: 7 });
    expect(yahooBaseInterval(86_400, 800 * 86_400).interval).toBe('1d');
  });

  it('leaves out a late price after the Friday close, but not for BTC', async () => {
    expect(isForexWeekend(utc('2026-12-18T21:59:00'))).toBe(false);
    expect(isForexWeekend(utc('2026-12-18T22:00:00'))).toBe(true);
    expect(isForexWeekend(utc('2026-12-20T22:00:00'))).toBe(false);
    const times = ['2026-12-17T22:00:00', '2026-12-18T10:00:00', '2026-12-18T22:30:00', '2026-12-20T23:00:00'].map(utc);
    const values = times.map(() => 1.1);
    const answer = { chart: { result: [{ timestamp: times, indicators: { quote: [{ open: values, high: values, low: values, close: values }] } }] } };
    const get = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(answer)));
    const clock = jest.spyOn(Date, 'now').mockReturnValue(utc('2026-12-21T08:00:00') * 1000);
    try {
      const query = { fromTime: utc('2026-12-17T22:00:00'), toTime: utc('2026-12-21T08:00:00'), maxBars: 100 };
      const days = async (symbol: string) => (await new PublicMarketBarsService().history(symbol, 86_400, query)).map((row) => new Date(row.time * 1000).toISOString().slice(0, 10));
      expect(await days('EURUSD')).toEqual(['2026-12-18', '2026-12-21']);
      expect(await days('BTCUSD')).toEqual(['2026-12-18', '2026-12-19', '2026-12-21']);
    } finally {
      get.mockRestore();
      clock.mockRestore();
    }
  });

  it('refuses dates older than the free history', async () => {
    const now = Date.now() / 1000;
    await expect(new PublicMarketBarsService().history('XAUUSD', 300, { fromTime: now - 100 * 86_400, toTime: now - 90 * 86_400, maxBars: 100 }))
      .rejects.toThrow('59 days');
  });
});

describe('free forex feed', () => {
  let mongo: MongoMemoryServer;
  let connection: Connection;
  let minutes: Model<ForexFreeMinute>;
  let snapshots: Model<ForexBarSnapshot>;
  let state: Model<ForexFeedState>;
  let free: FreeForexService;
  let now = 0;
  let price: number | 'stale' | 'down' = 3600;
  const yahoo = {
    calls: 0,
    history: async () => { yahoo.calls += 1; return [bar(1, 1), bar(2, 1), bar(3, 1)]; },
    latestPrice: async () => ({ price: 48_000, at: now }),
  };

  const start = () => {
    const service = new FreeForexService(minutes, snapshots, state, yahoo as unknown as PublicMarketBarsService);
    service.now = () => now * 1000;
    service.fetchSwissquote = async () => {
      if (price === 'down') throw new Error('down');
      const bid = price === 'stale' ? 3600 : price;
      return [{ ts: (price === 'stale' ? now - 600 : now) * 1000, spreadProfilePrices: [{ spreadProfile: 'premium', bid, ask: bid + 0.3 }] }];
    };
    return service;
  };
  /** Watches the price once a minute. */
  const watch = async (count: number, at?: (i: number) => number) => {
    for (let i = 0; i < count; i += 1) {
      if (at) price = at(i);
      await free.collect();
      now += 60;
    }
    now -= 30;
    await free.collect();
    now += 30;
  };

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    connection = await mongoose.createConnection(mongo.getUri()).asPromise();
    minutes = connection.model(ForexFreeMinute.name, ForexFreeMinuteSchema);
    snapshots = connection.model(ForexBarSnapshot.name, ForexBarSnapshotSchema);
    state = connection.model(ForexFeedState.name, ForexFeedStateSchema);
    // The clean-up of old rows would remove this test's rows.
    await connection.collection('forex_free_minutes').createIndex({ symbol: 1, time: 1 }, { unique: true });
  });
  afterAll(async () => { await connection?.close(); await mongo?.stop(); });
  beforeEach(async () => {
    await Promise.all([minutes.deleteMany({}), snapshots.deleteMany({}), state.deleteMany({})]);
    now = utc('2026-12-16T10:02:00');
    price = 3600;
    yahoo.calls = 0;
    free = start();
  });

  const mt5 = (count: number, lastServer: number, period = 300) => Array.from({ length: count }, (_, i) => {
    const time = lastServer - (count - 1 - i) * period;
    return bar(time, 3500, { timeUtc: time - 7_200 });
  });

  it('gold continues the last MT5 candles with the watched price, also after a restart', async () => {
    // MT5's newest candle (server 12:00, forming) is not kept; 11:55 is the last closed one.
    now = utc('2026-12-16T09:58:00');
    await watch(4);
    await free.remember('XAUUSD', 300, mt5(300, utc('2026-12-16T12:00:00')));
    await watch(9, (i) => 3600 + i);
    const check = async (service: FreeForexService) => {
      const bars = await service.bars('XAUUSD', 300, 300);
      expect(bars.slice(-4).map((row) => row.time)).toEqual(['11:55', '12:00', '12:05', '12:10'].map((time) => utc(`2026-12-16T${time}:00`)));
      expect(bars[bars.length - 4].close).toBe(3500);
      expect(bars[bars.length - 2]).toMatchObject({ open: 3603, high: 3607, low: 3603, close: 3607, timeUtc: utc('2026-12-16T10:05:00') });
    };
    await check(free);
    await check(start());
  });

  it('a hole in the watched minutes drops what is before it; nothing is guessed', async () => {
    now = utc('2026-12-16T09:58:00');
    await watch(4);
    await free.remember('XAUUSD', 300, mt5(300, utc('2026-12-16T12:00:00')));
    price = 'down';
    for (let i = 0; i < 7; i += 1) { await expect(free.collect()).rejects.toThrow('down'); now += 60; }
    price = 3600;
    await watch(12);
    await expect(free.bars('XAUUSD', 300, 300)).rejects.toThrow('still being collected');
    // Only the whole candles after the hole.
    expect((await free.bars('XAUUSD', 300, 3)).length).toBe(3);
    await expect(free.bars('XAUUSD', 300, 4)).rejects.toThrow('3 of 4');
  });

  it('the daily rest is not a hole; a price that stands still in open hours is', async () => {
    now = utc('2026-12-16T21:50:00');
    await watch(5);
    price = 'stale';
    while (now < utc('2026-12-16T23:02:00')) { await free.collect(); now += 60; }
    price = 3601;
    await watch(5);
    const bars = await free.bars('XAUUSD', 60, 9);
    expect(bars[0].timeUtc).toBeLessThan(utc('2026-12-16T22:00:00'));
    price = 'stale';
    now = utc('2026-12-17T10:00:00');
    await expect(free.collect()).rejects.toThrow('not moving');
    await expect(free.tick('XAUUSD')).rejects.toThrow('not moving');
  });

  it('pairs use Yahoo candles, read once for several rows; BTC uses the Yahoo price', async () => {
    expect(await free.bars('EURUSD', 900, 3)).toHaveLength(3);
    await free.bars('EURUSD', 900, 200);
    expect(yahoo.calls).toBe(1);
    expect(await free.tick('BTCUSD')).toEqual({ bid: 48_000, ask: 48_000 });
  });

  describe('MT5 first', () => {
    let account: unknown;
    let fail = false;
    let clock: jest.SpyInstance;
    let time = 1_900_000_000_000;
    const query = (value: () => unknown) => ({ select: () => ({ lean: () => ({ exec: async () => value() }) }) });
    const freeFeed = { enabled: () => true, remember: async () => undefined, bars: async () => [bar(9, 9)], tick: async () => ({ bid: 9, ask: 9 }) };
    const connections = {
      symbolInfoTick: async () => { if (fail) throw new Error('terminal lost'); return { bid: 5, ask: 6 }; },
      priceHistory: async () => { if (fail) throw new Error('terminal lost'); return [bar(5, 5)]; },
    };
    const market = () => new ForexMarketService(
      { find: () => query(() => [{ _id: new mongoose.Types.ObjectId() }]) } as unknown as Model<User>,
      { find: () => query(() => (account ? [account] : [])) } as unknown as Model<BrokerAccount>,
      connections as unknown as MetaRpcConnectionService, freeFeed as unknown as FreeForexService,
    );
    beforeEach(() => { fail = false; account = { platform: 'MT5', terminalId: 't' }; clock = jest.spyOn(Date, 'now').mockImplementation(() => time); });
    afterEach(() => clock.mockRestore());

    it('without an account the prices are free; with one again, MT5', async () => {
      account = undefined;
      const service = market();
      expect(await service.source()).toBe('FREE');
      expect(await service.tick('XAUUSD')).toEqual({ bid: 9, ask: 9 });
      account = { platform: 'MT5', terminalId: 't' };
      time += 61_000;
      expect(await service.tick('XAUUSD')).toEqual({ bid: 5, ask: 6 });
      expect(await service.source()).toBe('MT5');
    });

    it('a short MT5 fault is an error, a minute of it moves only that symbol to free data, and MT5 comes back', async () => {
      const service = market();
      fail = true;
      await expect(service.tick('XAUUSD')).rejects.toThrow('terminal lost');
      time += 61_000;
      expect(await service.tick('XAUUSD')).toEqual({ bid: 9, ask: 9 });
      expect(await service.source('XAUUSD')).toBe('FREE');
      expect(await service.source('EURUSD')).toBe('MT5');
      fail = false;
      time += 61_000;
      expect(await service.tick('XAUUSD')).toEqual({ bid: 5, ask: 6 });
      expect(await service.source()).toBe('MT5');
    });
  });
});
