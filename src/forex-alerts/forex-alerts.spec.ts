import type { StrategyAccessService } from '../access/strategy-access.service';
import 'reflect-metadata';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Connection, Model } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import { AutoTradeSession, AutoTradeSessionSchema } from '../auto-trade/auto-trade.schema';
import { BrokerAccount, BrokerAccountSchema } from '../brokers/broker-account.schema';
import { BrokerAccountService } from '../brokers/broker-account.service';
import {
  CandlestickStrategyConfigRecord, CandlestickStrategyConfigSchema,
} from '../candlestick-strategies/schemas/candlestick-strategy-config.schema';
import { ALERT_DISCLAIMER } from '../india/alerts/alert-messages';
import { AlertSender } from '../india/alerts/alert-sender.service';
import { LiveSignalEvaluation } from '../strategies/strategy.types';
import { ForexAlertAccess } from './forex-alert-access.service';
import { ForexAlertEngineService } from './forex-alert-engine.service';
import { buildForexReport } from './forex-alert-report';
import { decideWaiting, isMarketOpen, planFromEvaluation } from './forex-alert-rules';
import { forexAlertStrategies } from './forex-alert-strategies';
import {
  ForexAlertChannel, ForexAlertChannelSchema, ForexAlertSetting, ForexAlertSettingSchema, ForexAlertSignal, ForexAlertSignalSchema,
} from './forex-alert.schemas';
import { ForexAlertsService } from './forex-alerts.service';
import { ForexMarketService } from './forex-market.service';

jest.setTimeout(120_000);

// Wednesday 2026-12-16, UTC
const utc = (time: string, day = '2026-12-16') => Date.parse(`${day}T${time}Z`) / 1000;

/** The owner's switches as the services ask them. */
const switches = { off: [] as string[], telegram: true };
const rules = {
  of: async () => ({ owner: false, telegram: switches.telegram, allows: (_market: string, id: string) => !switches.off.includes(id) }),
  allows: async (_owner: string, _market: string, id: string) => !switches.off.includes(id),
  telegram: async () => switches.telegram,
  assertStrategy: async (_owner: string, _market: string, id: string) => { if (switches.off.includes(id)) throw new Error('STRATEGY_OFF'); },
  assertTelegram: async () => { if (!switches.telegram) throw new Error('TELEGRAM_OFF'); },
  assertChat: async (_owner: string, next?: string) => { if (next && !switches.telegram) throw new Error('TELEGRAM_OFF'); },
} as unknown as StrategyAccessService;

describe('Forex Strategies alerts', () => {
  let mongo: MongoMemoryServer;
  let connection: Connection;
  let channels: Model<ForexAlertChannel>;
  let settings: Model<ForexAlertSetting>;
  let signals: Model<ForexAlertSignal>;
  let candlestickConfigs: Model<CandlestickStrategyConfigRecord>;
  let accounts: Model<BrokerAccount>;
  let autoTrade: Model<AutoTradeSession>;
  let engine: ForexAlertEngineService;
  let service: ForexAlertsService;

  const sent: Array<{ chat: string; text: string; html: string; id: number; replyTo?: number }> = [];
  let nextId = 1;
  const shown = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const market = { source: 'MT5', tick: { bid: 2650, ask: 2650.2 }, bars: [{ time: 100 }, { time: 200 }, { time: 300 }], evaluation: { signal: 'HOLD' } as LiveSignalEvaluation };
  const marketService = {
    source: async () => market.source,
    bars: async () => market.bars,
    tick: async () => market.tick,
  };
  const sender = {
    configured: () => true,
    post: async (chat: string, html: string, replyTo?: number) => {
      const id = nextId++;
      sent.push({ chat, text: shown(html), html, id, ...(replyTo ? { replyTo } : {}) });
      return id;
    },
    sendPhoto: async () => true,
  };
  const access = { check: async () => true, assertAllowed: async () => undefined };
  const orders: unknown[] = [];
  const brokerAccounts = { placeOrder: async (...args: unknown[]) => { orders.push(args); return { execution: { order: 777 } }; } };
  const config = { get: () => '' };

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    connection = await mongoose.createConnection(mongo.getUri()).asPromise();
    channels = connection.model(ForexAlertChannel.name, ForexAlertChannelSchema);
    settings = connection.model(ForexAlertSetting.name, ForexAlertSettingSchema);
    signals = connection.model(ForexAlertSignal.name, ForexAlertSignalSchema);
    candlestickConfigs = connection.model(CandlestickStrategyConfigRecord.name, CandlestickStrategyConfigSchema);
    accounts = connection.model(BrokerAccount.name, BrokerAccountSchema);
    autoTrade = connection.model(AutoTradeSession.name, AutoTradeSessionSchema);
    await Promise.all([channels.init(), settings.init(), signals.init()]);
  });

  afterAll(async () => {
    await connection?.close();
    await mongo?.stop();
  });

  beforeEach(async () => {
    await Promise.all([channels.deleteMany({}), settings.deleteMany({}), signals.deleteMany({}), candlestickConfigs.deleteMany({}), autoTrade.deleteMany({})]);
    sent.length = 0;
    orders.length = 0;
    market.tick = { bid: 2650, ask: 2650.2 };
    market.evaluation = { signal: 'HOLD' };
    market.source = 'MT5';
    engine = new ForexAlertEngineService(
      channels, settings, signals, marketService as unknown as ForexMarketService, access as unknown as ForexAlertAccess,
      sender as unknown as AlertSender, brokerAccounts as unknown as BrokerAccountService, rules,
    );
    engine.evaluateLive = async () => ({ evaluation: market.evaluation });
    service = new ForexAlertsService(
      channels, settings, signals, candlestickConfigs, accounts, autoTrade, access as unknown as ForexAlertAccess, sender as unknown as AlertSender,
      marketService as unknown as ForexMarketService, config as unknown as ConfigService, rules,
    );
    Object.assign(switches, { off: [], telegram: true });
    service.sampleGapMs = 0;
  });

  const addSetting = (extra: Partial<ForexAlertSetting> = {}) => settings.create({
    ownerId: 'u1', strategyId: 'GOLD_SCALP', symbol: 'XAUUSD', timeframe: 240, enabled: true, telegramChatId: '', lastBarTime: 100, ...extra,
  });
  const first = (index: number) => sent[index].text.split('\n')[0];

  it('owner switch: a strategy that is off gives no new signal, but an open one still goes to its target', async () => {
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
    await addSetting();
    market.evaluation = { signal: 'BUY', stopLoss: 2645, takeProfit1: 2655, takeProfit2: 2660, alertKey: 'gs:1' };
    await engine.tick(utc('10:00:00'));
    switches.off = ['GOLD_SCALP'];
    market.tick = { bid: 2661, ask: 2661.2 };
    await engine.tick(utc('10:00:20'));
    expect((await signals.findOne().lean())!).toMatchObject({ status: 'CLOSED', exitReason: 'TARGET' });

    await settings.updateMany({}, { $set: { lastBarTime: 100 } });
    market.evaluation = { signal: 'BUY', stopLoss: 2645, takeProfit1: 2655, takeProfit2: 2680, alertKey: 'gs:2' };
    await engine.tick(utc('10:05:00'));
    expect(await signals.countDocuments()).toBe(1);
    expect((await settings.findOne().lean())!.lastError).toMatch(/switched off by the platform owner/);

    // Hidden on the page, and it cannot be added or switched on again.
    const page = await service.overview('u1');
    expect(page.settings).toEqual([]);
    expect(page.options.strategies.map(({ id }) => id)).not.toContain('GOLD_SCALP');
    expect(page.options.strategies.length).toBeGreaterThan(5);
    await expect(service.create('u1', { strategyId: 'GOLD_SCALP', symbol: 'XAUUSD', timeframe: 240 } as never)).rejects.toThrow('STRATEGY_OFF');
  });

  it('owner switch: a setup still waiting when its strategy goes off is cancelled without a message', async () => {
    const row = await addSetting();
    await signals.create({
      ownerId: 'u1', settingId: String(row._id), strategyId: 'GOLD_SCALP', symbol: 'XAUUSD', timeframe: 240, side: 'BUY', status: 'WAITING', key: 'w',
      entry: 2650, stop: 2645, target1: 2655, target: 2660, entryType: 'STOP', tradingDay: '2026-01-01', pipSize: 0.1, expiresAt: utc('23:00:00'),
    });
    switches.off = ['GOLD_SCALP'];
    await engine.tick(utc('10:00:00'));
    expect((await signals.findOne().lean())!).toMatchObject({ status: 'CANCELLED', exitReason: 'STOPPED' });
    expect(sent).toHaveLength(0);
  });

  it('owner switch: without Telegram settings signals are made and followed, but nothing is sent, and no group can be set', async () => {
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123', freeChatId: '-100777' });
    await addSetting({ telegramChatId: '-100555' });
    switches.telegram = false;
    market.evaluation = { signal: 'BUY', stopLoss: 2645, takeProfit1: 2655, takeProfit2: 2660, alertKey: 'gs:1' };
    await engine.tick(utc('10:00:00'));
    market.tick = { bid: 2654.5, ask: 2654.7 };
    await engine.tick(utc('10:00:20'));
    market.tick = { bid: 2661, ask: 2661.2 };
    await engine.tick(utc('10:00:40'));
    expect((await signals.findOne().lean())!).toMatchObject({ status: 'CLOSED', exitReason: 'TARGET' });
    expect(sent).toHaveLength(0);
    expect((await settings.findOne().lean())!.lastError).toBe('');
    await expect(service.setChannel('u1', { telegramChatId: '-1009' })).rejects.toThrow('TELEGRAM_OFF');
    await expect(service.test('u1', {})).rejects.toThrow('TELEGRAM_OFF');
  });

  it('engine: one ACTIVE card, free group steps of $2 up to the target, TP1 and TP2 as replies; no lots', async () => {
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123', freeChatId: '-100777', premiumLink: 'https://t.me/+vip' });
    await addSetting({ lots: 0.5 });
    market.evaluation = { signal: 'BUY', stopLoss: 2645, takeProfit1: 2655, takeProfit2: 2660, alertKey: 'gs:1' };

    await engine.tick(utc('10:00:00'));
    expect(sent).toHaveLength(1);
    expect(sent[0].chat).toBe('-100123');
    expect(sent[0].text.split('\n').slice(0, 9)).toEqual([
      '🌍 FOREX SIGNAL  ·  ✅ ACTIVE', '━━━━━━━━━━━━━━━━━━━━', '', '🟢 #GS  XAUUSD  BUY 2650.20', '',
      '🎯 TP1   2655.00', '🎯 TP2   2660.00', '', '🛑 SL     2645.00',
    ]);
    expect(sent[0].text.toLowerCase()).not.toContain('lot');
    expect(sent[0].html.endsWith(ALERT_DISCLAIMER)).toBe(true);
    expect(await signals.findOne().lean()).toMatchObject({ status: 'OPEN', entryType: 'MARKET', freeChatId: '-100777', key: 'gs:1' });

    // The same setup on the next pass: not again.
    await engine.tick(utc('10:00:30'));
    expect(sent).toHaveLength(1);

    market.tick = { bid: 2652.1, ask: 2652.3 };
    await engine.tick(utc('10:01:00'));
    expect(sent).toHaveLength(1);

    market.tick = { bid: 2652.3, ask: 2652.5 };
    await engine.tick(utc('10:02:00'));
    expect(sent.slice(1).map((one) => one.chat)).toEqual(['-100777', '-100777']);
    expect(sent[1].text).toContain('🟢 #GS  XAUUSD  BUY 2650.20');
    expect(sent[1].text).not.toMatch(/TP1|TP2|🛑|2645|2660/);
    expect(sent[1].html).toContain('<a href="https://t.me/+vip"><b>Join premium</b></a>');
    expect(first(2)).toBe('🚀 2652.20 ++  ·  #GS');
    expect(sent[2].replyTo).toBe(sent[1].id);

    // A jump: 2654.20 and 2656.20 each, then TP1 to the paid group.
    market.tick = { bid: 2656.5, ask: 2656.7 };
    await engine.tick(utc('10:03:00'));
    expect(sent.slice(3).map((one) => [one.chat, first(sent.indexOf(one))])).toEqual([
      ['-100777', '🚀 2654.20 ++  ·  #GS'], ['-100777', '🚀 2656.20 ++  ·  #GS'], ['-100123', '🎯 TP1 HIT  ·  #GS'],
    ]);
    expect(sent[5].replyTo).toBe(sent[0].id);

    market.tick = { bid: 2660.1, ask: 2660.3 };
    await engine.tick(utc('10:04:00'));
    expect(sent.slice(6).map((one) => [one.chat, first(sent.indexOf(one))])).toEqual([
      ['-100777', '🚀 2658.20 ++  ·  #GS'], ['-100123', '🏆 TP2 HIT  ·  #GS'], ['-100777', '🎯 TARGET DONE 2660.00  ·  #GS'],
    ]);
    expect(sent[7].text).toContain('✅ +98 pips');
    expect(sent[7].replyTo).toBe(sent[0].id);
    expect(sent[8].replyTo).toBe(sent[1].id);
    expect(await signals.findOne().lean()).toMatchObject({ status: 'CLOSED', exitReason: 'TARGET', pips: 98, freeStep: 4, freeDone: true });
    // Engines never trade from here.
    expect(orders).toHaveLength(0);
  });

  it('FVG + IFVG: a breakaway waits for its break, with TP3 on the card, and ends at TP2', async () => {
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
    await addSetting({ strategyId: 'FVG_IFVG', timeframe: 15 });
    market.evaluation = {
      signal: 'HOLD', messageTarget3: 2670,
      pending: { side: 'BUY', key: 'fvg:1', entry: 2655, stopLoss: 2650, takeProfit1: 2660, takeProfit2: 2665, expiresAt: 200 + 900 * 31 },
    };
    market.tick = { bid: 2653, ask: 2653.2 };
    await engine.tick(utc('10:00:00'));
    expect(await signals.findOne().lean()).toMatchObject({ status: 'WAITING', entryType: 'STOP', entry: 2655, expiresAt: utc('10:00:00') + 900 * 30 });
    expect(sent[0].text).toContain('#FVG  XAUUSD  BUY\nabove 2655.00');
    expect(sent[0].text).toContain('🎯 TP2   2665.00\n🎯 TP3   2670.00');
    market.tick = { bid: 2655, ask: 2655.2 };
    await engine.tick(utc('10:01:00'));
    expect(first(1)).toBe('✅ ACTIVE  ·  #FVG');
    market.tick = { bid: 2665, ask: 2665.2 };
    await engine.tick(utc('10:02:00'));
    expect(await signals.findOne().lean()).toMatchObject({ status: 'CLOSED', exitReason: 'TARGET' });
  });

  it('a new row starts with the next candle; HOLD sends nothing', async () => {
    const row = await addSetting({ lastBarTime: 0 });
    market.evaluation = { signal: 'BUY', stopLoss: 2645 };
    await engine.tick(utc('10:00:00'));
    expect(sent).toHaveLength(0);
    expect((await settings.findById(row._id))!.lastBarTime).toBe(200);
  });

  it('waiting setup: ACTIVE replies to its card and the MT5 order goes; an old one expires', async () => {
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
    const account = new mongoose.Types.ObjectId().toString();
    const row = await addSetting({ strategyId: 'BULLISH_ENGULFING', symbol: 'EURUSD', timeframe: 15, mt5AutoTrade: true, accountId: account, lots: 0.2 });
    const base = {
      ownerId: 'u1', settingId: String(row._id), strategyId: 'BULLISH_ENGULFING', symbol: 'EURUSD', timeframe: 15, side: 'BUY',
      tradingDay: '2026-12-16', status: 'WAITING', entryType: 'STOP', entry: 1.085, stop: 1.083, target1: 1.087, target: 1.089,
      pipSize: 0.0001, paidChatId: '-100123', paidMessageId: 42,
    } as const;
    await signals.create({ ...base, key: 'a' });
    market.tick = { bid: 1.08508, ask: 1.0851 };
    await engine.tick(utc('10:00:00'));
    expect(first(0)).toBe('✅ ACTIVE  ·  #BUE');
    expect(sent[0].replyTo).toBe(42);
    expect(sent[0].text).toContain('🟢 #BUE  EURUSD  BUY 1.08500');
    expect(orders).toEqual([['u1', account, expect.objectContaining({ symbol: 'EURUSD', side: 'BUY', volume: 0.2, stopLoss: 1.083, takeProfit: 1.089 })]]);
    expect(await signals.findOne({ key: 'a' }).lean()).toMatchObject({ status: 'OPEN', mt5Ticket: 777 });

    await signals.deleteMany({});
    sent.length = 0;
    await signals.create({ ...base, key: 'b', expiresAt: utc('09:00:00') });
    market.tick = { bid: 1.0845, ask: 1.0846 };
    await engine.tick(utc('10:30:00'));
    expect(first(0)).toBe('❎ SETUP CANCELLED  ·  #BUE');
    expect(sent[0].text).toContain('Entry not reached in time');
  });

  it.each([[0.2, [0.1]], [0.01, []]])('SL trail of the MT5 order, %f lots: half closed halfway, SL to the entry, the alert is unchanged', async (lots, halves) => {
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
    const accountId = new mongoose.Types.ObjectId().toString();
    const row = await addSetting({ strategyId: 'BULLISH_ENGULFING', symbol: 'EURUSD', timeframe: 15, mt5AutoTrade: true, accountId, lots, slTrail: true });
    await signals.create({
      ownerId: 'u1', settingId: String(row._id), strategyId: 'BULLISH_ENGULFING', symbol: 'EURUSD', timeframe: 15, side: 'BUY', key: 'a',
      tradingDay: '2026-12-16', status: 'WAITING', entryType: 'STOP', entry: 1.085, stop: 1.083, target1: 1.087, target: 1.089, pipSize: 0.0001,
      paidChatId: '-100123', paidMessageId: 42,
    });
    const position = { ticket: 777, volume: lots, priceOpen: 1.085, stopLoss: 1.083 };
    const closed: number[] = [];
    const stops: number[] = [];
    Object.assign(brokerAccounts, {
      listOpenPositions: async () => ({ positions: [position] }),
      closePosition: async (_o: string, _a: string, { volume }: { volume: number }) => { closed.push(volume); position.volume -= volume; },
      modifyOrder: async (_o: string, _a: string, { stopLoss }: { stopLoss: number }) => { stops.push(stopLoss); position.stopLoss = stopLoss; },
    });
    market.tick = { bid: 1.08508, ask: 1.0851 };
    await engine.tick(utc('10:00:00'));
    expect(await signals.findOne({ key: 'a' }).lean()).toMatchObject({ status: 'OPEN', mt5StepTarget: 1.087, mt5Lots: lots });
    expect(closed).toEqual([]);
    market.tick = { bid: 1.0871, ask: 1.0872 };
    await engine.tick(utc('10:01:00'));
    await engine.tick(utc('10:02:00'));
    expect(closed).toEqual(halves);
    expect(stops).toEqual([1.085]);
    expect(await signals.findOne({ key: 'a' }).lean()).toMatchObject({ status: 'OPEN', stop: 1.083, mt5StepDone: true });
  });

  it('on free prices the alert goes but no MT5 order; the page shows the source', async () => {
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
    const account = new mongoose.Types.ObjectId().toString();
    const row = await addSetting({ strategyId: 'BULLISH_ENGULFING', symbol: 'EURUSD', timeframe: 15, mt5AutoTrade: true, accountId: account });
    await signals.create({
      ownerId: 'u1', settingId: String(row._id), strategyId: 'BULLISH_ENGULFING', symbol: 'EURUSD', timeframe: 15, side: 'BUY', key: 'f',
      tradingDay: '2026-12-16', status: 'WAITING', entryType: 'STOP', entry: 1.085, stop: 1.083, target1: 1.087, target: 1.089, pipSize: 0.0001,
    });
    market.source = 'FREE';
    market.tick = { bid: 1.08508, ask: 1.0851 };
    await engine.tick(utc('10:00:00'));
    expect(first(0)).toBe('✅ ACTIVE  ·  #BUE');
    expect(orders).toHaveLength(0);
    expect((await signals.findOne({ key: 'f' }).lean())!.mt5Error).toContain('free prices');
    expect(await service.overview('u1')).toMatchObject({ feedConnected: false, feedSource: 'FREE' });
    market.source = 'OFF';
    await engine.tick(utc('10:05:00'));
    expect((await settings.findById(row._id))!.lastError).toContain('not connected');
  });

  it('closes what is open at the Friday close', async () => {
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
    const row = await addSetting();
    await signals.create({
      ownerId: 'u1', settingId: String(row._id), strategyId: 'GOLD_SCALP', symbol: 'XAUUSD', timeframe: 240, side: 'SELL', key: 'w',
      tradingDay: '2026-12-18', status: 'OPEN', entryType: 'MARKET', entry: 2650, stop: 2655, target1: 2645, target: 2640, pipSize: 0.1,
    });
    market.tick = { bid: 2647.8, ask: 2648 };
    await engine.tick(utc('21:00:00', '2026-12-18'));
    expect(first(0)).toBe('⏰ CLOSED · WEEK END  ·  #GS');
    expect(sent[0].text).toContain('✅ +20 pips');
    expect(await signals.findOne().lean()).toMatchObject({ status: 'CLOSED', exitReason: 'WEEK_END', exitPrice: 2648 });
  });

  it('PDH/PDL 50% Sweep: TP1 moves the stop to the entry, then a return to the entry closes at the entry', async () => {
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
    const row = await addSetting({ strategyId: 'PDH_PDL_MID_SWEEP', timeframe: 15 });
    await signals.create({
      ownerId: 'u1', settingId: String(row._id), strategyId: 'PDH_PDL_MID_SWEEP', symbol: 'XAUUSD', timeframe: 15, side: 'SELL', key: 'm',
      tradingDay: '2026-12-16', status: 'OPEN', entryType: 'MARKET', entry: 2695, stop: 2705, target1: 2650, target: 2600, pipSize: 0.1,
    });
    market.tick = { bid: 2649.8, ask: 2650 };
    await engine.tick(utc('10:00:00'));
    expect(first(0)).toBe('🎯 TP1 HIT  ·  #PDM');
    expect(sent[0].text).toContain('🛡️ SL moved to entry 2695.00');
    expect(await signals.findOne().lean()).toMatchObject({ status: 'OPEN', target1Done: true, stop: 2695 });
    market.tick = { bid: 2695, ask: 2695.2 };
    await engine.tick(utc('10:05:00'));
    expect(first(1)).toBe('🛡️ SL HIT AT ENTRY  ·  #PDM');
    expect(await signals.findOne().lean()).toMatchObject({ status: 'CLOSED', exitReason: 'STOP_LOSS', exitPrice: 2695, priceHigh: 2650 });
    // HIGH: the best price for the SELL (lowest ask), 450 pips from the entry.
    expect(sent[1].text).toContain('🚀 HIGH 2650.00  +450 pips');
    expect(forexAlertStrategies().find((s) => s.id === 'PDH_PDL_MID_SWEEP')).toMatchObject({ code: 'PDM', symbols: ['XAUUSD'], timeframes: [15] });
  });

  it('moves the old candlestick alerts that were on, once, and switches them off', async () => {
    const owner = new mongoose.Types.ObjectId();
    await candlestickConfigs.create({ ownerId: owner, strategyId: 'HAMMER', enabled: true, symbol: 'XAUUSDm', timeframe: '1H', telegramChatId: '-1009', mt5AutoTradeEnabled: true, accountId: 'acc', mt5Volume: 0.05 });
    await candlestickConfigs.create({ ownerId: owner, strategyId: 'MORNING_STAR', enabled: false, symbol: 'XAUUSD', timeframe: '15M' });
    expect(await service.migrateCandlestick()).toBe(1);
    expect(await service.migrateCandlestick()).toBe(0);
    expect(await settings.find().lean()).toEqual([expect.objectContaining({
      ownerId: String(owner), strategyId: 'HAMMER', symbol: 'XAUUSD', timeframe: 60, telegramChatId: '-1009', mt5AutoTrade: true, lots: 0.05, enabled: true,
    })]);
    expect(await candlestickConfigs.findOne({ strategyId: 'HAMMER' }).lean()).toMatchObject({ enabled: false, forexAlertsMigrated: true });
  });

  it('moves auto trade Telegram alerts (trade strategy and add-ons), once, and switches them off there', async () => {
    const owner = new mongoose.Types.ObjectId();
    await autoTrade.create({
      ownerId: owner, accountId: new mongoose.Types.ObjectId(), enabled: true, symbol: 'XAUUSDm', volume: 0.01, strategyId: 'GOLD_SCALP',
      timeframe: 240, telegramAlertsEnabled: true, telegramChatId: '-1007',
      telegramWatchStrategies: [{ strategyId: 'EMA_CROSS', alertsEnabled: true }, { strategyId: 'SMC_GOLD_CHALLENGE', alertsEnabled: false }],
    });
    await autoTrade.create({
      ownerId: owner, accountId: new mongoose.Types.ObjectId(), enabled: true, symbol: 'XAUUSD', volume: 0.01, strategyId: 'GOLD_SCALP', timeframe: 5,
    });
    expect(await service.migrateAutoTradeTelegram()).toBe(2);
    expect(await service.migrateAutoTradeTelegram()).toBe(0);
    const rows = await settings.find().sort({ strategyId: 1 }).lean();
    expect(rows.map((row) => [row.strategyId, row.symbol, row.telegramChatId, row.enabled, row.mt5AutoTrade])).toEqual([
      ['EMA_CROSS', 'XAUUSD', '-1007', true, false],
      ['GOLD_SCALP', 'XAUUSD', '-1007', true, false],
    ]);
    const moved = await autoTrade.findOne({ telegramChatId: '-1007' }).lean();
    expect(moved).toMatchObject({ enabled: true, telegramAlertsEnabled: false, forexAlertsMigrated: true });
    expect(moved!.telegramWatchStrategies.every((watch) => watch.alertsEnabled === false)).toBe(true);
  });

  it('samples of every strategy: card first, replies after, the disclaimer, no lots; free samples too', async () => {
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
    for (const strategy of forexAlertStrategies()) {
      sent.length = 0;
      const expected = strategy.kind === 'candlestick' ? 5 : 4;
      expect(await service.test('u1', { strategyId: strategy.id })).toEqual({ ok: true, sent: expected });
      for (const message of sent) {
        expect(message.text.startsWith('🧪 SAMPLE')).toBe(true);
        expect(message.text).toContain(`#${strategy.code}`);
        expect(message.text.toLowerCase()).not.toContain('lot');
        expect(message.html.endsWith(ALERT_DISCLAIMER)).toBe(true);
      }
      expect(sent.slice(1, -1).every((m) => m.replyTo === sent[0].id)).toBe(true);
    }
    await channels.updateOne({ ownerId: 'u1' }, { freeChatId: '-100777' });
    sent.length = 0;
    expect(await service.test('u1', { strategyId: 'GOLD_SCALP' })).toEqual({ ok: true, sent: 8 });
    expect(sent.filter((m) => m.chat === '-100777').map((m) => m.text.split('\n')[2].split('  ·  ')[0])).toEqual([
      '🌍 FOREX SIGNAL', '🚀 2652.50 ++', '🚀 2654.50 ++', '🎯 TARGET DONE 2660.50',
    ]);
  });

  it('settings: wrong timeframe or symbol refused, duplicate refused, MT5 only for candlestick', async () => {
    await expect(service.create('u1', { strategyId: 'GOLD_SCALP', symbol: 'XAUUSD', timeframe: 15 })).rejects.toThrow('candles only');
    await expect(service.create('u1', { strategyId: 'GOLD_SCALP', symbol: 'EURUSD', timeframe: 240 })).rejects.toThrow('XAUUSD only');
    const { id } = await service.create('u1', { strategyId: 'GOLD_SCALP', symbol: 'XAUUSD', timeframe: 240, mt5AutoTrade: true });
    expect(await settings.findById(id).lean()).toMatchObject({ mt5AutoTrade: false, sendFree: true, lastBarTime: 0 });
    await expect(service.create('u1', { strategyId: 'GOLD_SCALP', symbol: 'XAUUSD', timeframe: 240 })).rejects.toThrow('already has');
    await expect(service.update('u1', id, { mt5AutoTrade: true })).rejects.toThrow('Auto trade page');
    await service.create('u1', { strategyId: 'HAMMER', symbol: 'EURUSD', timeframe: 15 });
    const overview = await service.overview('u1');
    expect(overview.settings.map((row) => row.strategyId)).toEqual(['GOLD_SCALP', 'HAMMER']);
    expect(overview.options.strategies.length).toBe(26);
  });

  it('daily report: pips of closed trades, open ones counted apart', () => {
    const at = (time: string) => new Date(`2026-12-16T${time}+05:30`);
    const row = (extra: Partial<ForexAlertSignal>) => ({
      ownerId: 'u1', settingId: 's', strategyId: 'GOLD_SCALP', symbol: 'XAUUSD', timeframe: 240, side: 'BUY', key: 'k', tradingDay: '2026-12-16',
      status: 'CLOSED', entryType: 'MARKET', entry: 2650, stop: 2645, target1: 2655, target: 2660, target1Done: false, freeStep: 0, freeDone: false,
      ...extra,
    }) as ForexAlertSignal;
    const report = buildForexReport('2026-12-16', [
      row({ entryAt: at('12:00'), exitReason: 'TARGET', exitPrice: 2660, pips: 100, target1Done: true }),
      row({ entryAt: at('10:00'), exitReason: 'STOP_LOSS', exitPrice: 2645, pips: -50 }),
      row({ entryAt: at('14:00'), status: 'OPEN' }),
      row({ status: 'CANCELLED', exitReason: 'INVALIDATED' }),
    ]);
    expect(report.rows.map((r) => [r.time, r.result, r.pips])).toEqual([
      ['10:00 AM', 'SL', -50], ['12:00 PM', 'TP2 (TP1 ✓)', 100], ['2:00 PM', 'Open', undefined],
    ]);
    expect(report).toMatchObject({ trades: 3, wins: 1, pips: 50, open: 1, cancelled: 1 });
  });

  it('rules: market hours, plans and waiting', () => {
    expect(isMarketOpen(utc('12:00:00', '2026-12-19'))).toBe(false);
    expect(isMarketOpen(utc('21:30:00', '2026-12-20'))).toBe(false);
    expect(isMarketOpen(utc('22:30:00', '2026-12-20'))).toBe(true);
    expect(isMarketOpen(utc('20:50:00', '2026-12-18'))).toBe(false);
    const tick = { bid: 2650, ask: 2650.2 };
    expect(planFromEvaluation('XAUUSD', { signal: 'BUY', stopLoss: 2651 }, tick)).toBeNull();
    expect(planFromEvaluation('XAUUSD', { signal: 'BUY', stopLoss: 2645.2 }, tick))
      .toEqual({ side: 'BUY', entry: 2650.2, stop: 2645.2, target: 2660.2, target1: 2655.2, target1Own: false });
    // A TP1 past the target is not used.
    expect(planFromEvaluation('XAUUSD', { signal: 'SELL', stopLoss: 2655, takeProfit1: 2630, takeProfit: 2640 }, tick))
      .toMatchObject({ entry: 2650, target: 2640, target1: 2645, target1Own: false });
    const waiting = { side: 'SELL', entryType: 'STOP', entry: 2640, stop: 2648, target: 2620 } as ForexAlertSignal;
    expect(decideWaiting(waiting, { bid: 2648, ask: 2648.2 }, utc('10:00:00'))).toBe('INVALIDATED');
    expect(decideWaiting(waiting, { bid: 2639.9, ask: 2640.1 }, utc('10:00:00'))).toBe('ENTER');
    expect(decideWaiting(waiting, { bid: 2645, ask: 2645.2 }, utc('10:00:00'))).toBe('WAIT');
  });
});
