import 'reflect-metadata';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Connection, Model } from 'mongoose';
import { AlertAccessService } from '../alerts/alert-access.service';
import { AlertSender } from '../alerts/alert-sender.service';
import { AlertChannel, AlertChannelSchema } from '../alerts/alert.schemas';
import { UpstoxIndex } from '../backtest/upstox-index';
import { istClock } from '../market/session';
import type { Bar } from '../strategy/strategy.types';
import { scanIchimoku } from '../../strategies/ichimoku-cloud.strategy';
import type { StockInfo } from './nifty500';
import { StockEngineService } from './stock-engine.service';
import { groupBars } from './stock-rules';
import { STOCK_MODELS, StockAlert, StockBoard, StockCandles, StockSignal, StockStars, StockState } from './stock.schemas';
import { StocksService } from './stocks.service';
import { ist, walk } from './stocks.test-data';

jest.setTimeout(120_000);

describe('Nifty 500 engine', () => {
  let mongo: MongoMemoryServer;
  let connection: Connection;
  let engine: StockEngineService;
  let service: StocksService;
  let alerts: Model<StockAlert>;
  let signals: Model<StockSignal>;
  let candles: Model<StockCandles>;
  let channels: Model<AlertChannel>;
  let state: Model<StockState>;

  const LIST: StockInfo[] = [['UP', 'INE000000001', 'Up Ltd', 'Test'], ['FLAT', 'INE000000002', 'Flat Ltd', 'Test']];
  const key = (symbol: string) => `NSE_EQ|${LIST.find(([one]) => one === symbol)![1]}`;
  const sent: Array<{ chat: string; text: string }> = [];
  const market = { allowed: true as boolean | null, minutes: new Map<string, Bar[]>(), days: new Map<string, Bar>(), holiday: false };
  let clock = 0;

  /** Trading days up to 15 December. */
  const days = (count: number) => {
    const out: number[] = [];
    for (let time = ist('00:00', '2026-12-15'); out.length < count; time -= 86_400) {
      if (![0, 6].includes(istClock(time).weekday)) out.unshift(time);
    }
    return out;
  };
  const flat = (time: number, i: number): Bar => ({ time, open: 100, high: 101, low: 99, close: 100 + (i % 2 ? 0.5 : -0.5) });
  const session = (day: number, size: number) => Array.from({ length: Math.ceil(375 / size) }, (_, i) => day + (555 + i * size) * 60);
  const TODAY = ist('00:00');

  /** 15-minute candles of UP, ten days and today: a day that starts without a signal, has a BUY before noon and ends it. */
  const times15 = [...days(10), TODAY].flatMap((day) => session(day, 15));
  const up15 = (() => {
    for (let seed = 1; seed < 5_000; seed += 1) {
      const bars = walk(times15.length, seed, (i) => times15[i]);
      const all = scanIchimoku(bars, {}).trades;
      const today = all.filter((trade) => trade.time >= TODAY);
      const before = all.filter((trade) => trade.time < TODAY);
      const [first] = today;
      if (before.every((trade) => !trade.open && trade.legs.at(-1)!.time < TODAY) && first?.side === 'BUY' && first.time < ist('11:30')
        && !first.open && first.legs[0].reason === 'CONVERSION' && first.legs[0].time < first.legs.at(-1)!.time) return bars;
    }
    throw new Error('no such day');
  })();
  const expected = scanIchimoku(up15, {}).trades.filter((trade) => trade.time >= TODAY);
  /** Day candles of UP; the last one, today's, is a new BUY. */
  const upDays = (() => {
    const times = [...days(200), TODAY];
    for (let seed = 1; seed < 5_000; seed += 1) {
      const bars = walk(times.length, seed, (i) => times[i]);
      if (scanIchimoku(bars, {}).trades.some((trade) => trade.time === TODAY && trade.side === 'BUY')) return bars;
    }
    throw new Error('no such days');
  })();
  const upstox = {
    configured: () => true,
    stockHistory: jest.fn(async (stock: string, candle: 15 | 30 | 'day') => {
      const symbol = LIST.find((row) => key(row[0]) === stock)![0];
      if (candle === 'day') return symbol === 'UP' ? upDays.slice(0, -1) : days(200).map(flat);
      if (symbol === 'UP' && candle === 15) return up15.filter((bar) => bar.time < TODAY);
      return days(30).flatMap((day) => session(day, candle)).map(flat);
    }),
    stockToday: jest.fn(async (stock: string) => (market.minutes.get(stock) ?? []).filter((bar) => bar.time < clock)),
    stockMinutes: jest.fn(async (keys: string[]) => new Map(keys.map((one) => {
      const bars = market.holiday ? [] : (market.minutes.get(one) ?? []).filter((bar) => bar.time <= clock).slice(-2);
      return [one, { price: bars.at(-1)?.close ?? 100, candles: bars }];
    }))),
    stockDays: jest.fn(async (keys: string[]) => new Map(keys.flatMap((one) => {
      const bar = market.days.get(one);
      return bar ? [[one, { price: bar.close, candles: [bar] }]] : [];
    }))),
  };
  const access = {
    check: async () => market.allowed,
    assertAllowed: async () => { if (market.allowed === false) throw new Error('plan'); },
  };
  const sender = { configured: () => true, send: async (chat: string, text: string) => { sent.push({ chat, text }); return true; } };

  const model = <T>(name: string) => connection.model(name) as unknown as Model<T>;
  const newEngine = () => {
    const one = new StockEngineService(
      candles, model<StockBoard>(StockBoard.name), state, signals, alerts, model<StockStars>(StockStars.name),
      channels, upstox as unknown as UpstoxIndex, access as unknown as AlertAccessService, sender as unknown as AlertSender,
    );
    one.gapMs = { closed: 0, open: 0 };
    return one;
  };
  const tick = async (time: string, day?: string) => {
    clock = ist(time, day);
    await engine.tick(clock);
    // load() runs on its own
    while ((engine as unknown as { loading: boolean }).loading) await new Promise((resolve) => setTimeout(resolve, 5));
  };
  /** Every minute at five seconds past, from `from` up to and with `to`. */
  const run = async (from: string, to: string) => {
    for (let time = ist(from) + 5; time <= ist(to) + 5; time += 60) {
      clock = time;
      await engine.tick(time);
    }
  };
  /** Minutes that make today's 15-minute candles: open, high, low, then the close. */
  const minutesOf = (bars: Bar[]) => bars.flatMap((bar) => Array.from({ length: 15 }, (_, k): Bar => {
    const price = [bar.open, bar.high, bar.low][k] ?? bar.close;
    return { time: bar.time + k * 60, open: price, high: price, low: price, close: price };
  }));
  const today = () => {
    market.minutes = new Map([
      [key('UP'), minutesOf(up15.filter((bar) => bar.time >= TODAY))], [key('FLAT'), minutesOf(session(TODAY, 15).map(flat))],
    ]);
  };
  /** The signals saved for UP on 15 minutes are those of the backtest. */
  const sameAsBacktest = async () => {
    const found = await signals.find({ symbol: 'UP', timeframe: 15, barTime: { $gte: TODAY } }).sort({ barTime: 1 }).lean();
    expect(found.map((one) => [one.side, one.barTime, one.entry, one.exitTime, one.exitReason]))
      .toEqual(expected.map((one) => {
        const end = one.open ? undefined : one.legs.at(-1);
        return [one.side, one.time, one.entry, end?.time, end?.reason];
      }));
  };
  const buys = expected.filter((trade) => trade.side === 'BUY').length;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    connection = await mongoose.createConnection(mongo.getUri()).asPromise();
    for (const { name, schema } of STOCK_MODELS) connection.model(name, schema);
    channels = connection.model(AlertChannel.name, AlertChannelSchema);
    alerts = model<StockAlert>(StockAlert.name);
    signals = model<StockSignal>(StockSignal.name);
    candles = model<StockCandles>(StockCandles.name);
    state = model<StockState>(StockState.name);
    service = new StocksService(
      candles, model<StockBoard>(StockBoard.name), state, signals, alerts, model<StockStars>(StockStars.name), channels,
      access as unknown as AlertAccessService, sender as unknown as AlertSender, upstox as unknown as UpstoxIndex,
    );
  });
  afterAll(async () => {
    await connection?.close();
    await mongo?.stop();
  });
  beforeEach(async () => {
    await Promise.all(Object.values(connection.models).map((model) => model.deleteMany({})));
    await state.create({ key: 'state', list: LIST, listAt: ist('08:00') });
    await channels.create({ ownerId: 'u1', telegramChatId: '-100' });
    sent.length = 0;
    Object.assign(market, { allowed: true, holiday: false, days: new Map(), minutes: new Map() });
    jest.clearAllMocks();
    engine = newEngine();
    await engine.prepare();
  });

  it('reads the history once a day, builds candles from one request a minute, and alerts each signal once', async () => {
    today();
    await tick('08:00');
    expect(upstox.stockHistory).toHaveBeenCalledTimes(6);
    await tick('08:01');
    expect(upstox.stockHistory).toHaveBeenCalledTimes(6);
    await service.saveAlert('u1', { timeframe: 15, enabled: true });
    await run('09:16', '15:31');
    expect(upstox.stockMinutes).toHaveBeenCalledTimes(375);
    expect(upstox.stockToday).not.toHaveBeenCalled();

    // The candles built from minutes are those of the exchange.
    const saved = (await candles.findOne({ symbol: 'UP' }).lean())!;
    expect(saved.today.map(([time, open, high, low, close]) => ({ time, open, high, low, close })))
      .toEqual(groupBars(market.minutes.get(key('UP'))!, 15));

    await sameAsBacktest();
    expect(await signals.countDocuments({ symbol: 'FLAT' })).toBe(0);
    const news = sent.filter(({ text }) => text.includes('NEW BUY'));
    expect(news).toHaveLength(buys);
    expect(news[0].chat).toBe('-100');
    expect(news[0].text).toContain('<b>UP</b>');
    expect(news[0].text).toContain('15m');

    const page = await service.overview('u1', 15);
    expect(page.stocks.find((row) => row.symbol === 'UP')).toMatchObject({ price: up15.at(-1)!.close, view: { close: up15.at(-1)!.close } });
    expect(page.signals.filter((one) => one.barTime >= TODAY)).toHaveLength(expected.length);
    const chart = await service.chart('u1', 'UP', 30);
    expect(chart.candles).toHaveLength(120);
    expect(chart.candles.at(-1)!.cloudA).not.toBeNull();
  });

  it('says when to book parts and when to leave', async () => {
    today();
    await tick('08:00');
    await service.saveAlert('u1', { timeframe: 15, enabled: true });
    await run('09:16', '15:31');
    const text = sent.map((one) => one.text).join('\n');
    expect(text).toContain('NEW BUY');
    expect(text).toContain('BOOK A PART');
    expect(text).toContain('EXIT THE REST');
    const done = (await signals.findOne({ symbol: 'UP', timeframe: 15, side: 'BUY', barTime: { $gte: TODAY } }).lean())!;
    expect(done).toMatchObject({ open: false, exitReason: expect.any(String), percent: expect.any(Number) });
    // SELL is off by default.
    expect(text).not.toContain('SELL');
  });

  it('after a restart in the session reads today again, and does not repeat an alert', async () => {
    today();
    await tick('08:00');
    await service.saveAlert('u1', { timeframe: 15, enabled: true });
    await run('09:16', '12:03');
    const before = sent.length;
    expect(before).toBeGreaterThan(0);
    engine = newEngine();
    await tick('12:20:05');
    await tick('12:20:10');
    expect(upstox.stockToday).toHaveBeenCalledTimes(2);
    expect(upstox.stockHistory).toHaveBeenCalledTimes(6);
    await run('12:21', '15:31');
    expect(upstox.stockToday).toHaveBeenCalledTimes(2);
    const saved = (await candles.findOne({ symbol: 'UP' }).lean())!;
    expect(saved.today).toHaveLength(25);
    expect(saved.today.map((row) => row[4])).toEqual(groupBars(market.minutes.get(key('UP'))!, 15).map((bar) => bar.close));
    expect(sent.filter(({ text }) => text.includes('NEW BUY'))).toHaveLength(buys);
    await sameAsBacktest();
  });

  it('reads the day candle after the close, also when the worker starts in the evening', async () => {
    today();
    market.days.set(key('UP'), upDays.at(-1)!);
    market.days.set(key('FLAT'), { time: ist('00:00'), open: 100, high: 101, low: 99, close: 100 });
    await alerts.create({ ownerId: 'u1', timeframe: 1440, enabled: true, since: 0 });
    for (const time of ['19:00', '19:01', '19:02']) await tick(time);
    const found = await signals.find({ timeframe: 1440, barTime: TODAY }).lean();
    expect(found).toMatchObject([{ symbol: 'UP', side: 'BUY', entry: upDays.at(-1)!.close, seeded: false }]);
    expect(sent.filter(({ text }) => text.includes('1D') && text.includes('NEW BUY'))).toHaveLength(1);
    expect((await service.overview('u1', 15)).stocks.every((row) => row.view)).toBe(true);
  });

  it('is quiet on a holiday but still shows the last day', async () => {
    today();
    market.holiday = true;
    await tick('08:00');
    await tick('10:00');
    for (let i = 0; i < 20; i += 1) await tick(`10:00:${String(10 + i)}`);
    expect(upstox.stockMinutes).toHaveBeenCalledTimes(1);
    expect(upstox.stockToday).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
    expect((await service.overview('u1', 1440)).stocks.every((row) => row.view)).toBe(true);
  });

  it('sends only starred stocks when asked, and nothing without the plan', async () => {
    today();
    await tick('08:00');
    await service.saveAlert('u1', { timeframe: 15, enabled: true, starredOnly: true });
    await service.star('u1', { symbol: 'FLAT', starred: true });
    await alerts.create({ ownerId: 'u2', timeframe: 30, enabled: true, since: 0, telegramChatId: '-200' });
    await run('09:16', '12:01');
    expect(sent.filter((one) => one.chat === '-100')).toHaveLength(0);
    market.allowed = false;
    await run('12:02', '15:31');
    const page = await service.overview('u2', 15);
    expect(page).toMatchObject({ planAllowed: false, stocks: [], signals: [] });
    await expect(service.saveAlert('u2', { timeframe: 15, enabled: true })).rejects.toThrow('plan');
    await expect(service.star('u1', { symbol: 'NOPE', starred: true })).rejects.toThrow('Nifty 500');
  });
});
