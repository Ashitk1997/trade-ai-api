import type { StrategyAccessService } from '../../access/strategy-access.service';
import 'reflect-metadata';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Connection, Model } from 'mongoose';
import { UpstoxIndex } from '../backtest/upstox-index';
import { BrokerRegistry } from '../broker/broker.registry';
import { STRATEGIES, strategyCode } from '../strategy/strategy.registry';
import { Bar, Setup, Strategy } from '../strategy/strategy.types';
import { AlertAccessService } from './alert-access.service';
import { AlertEngineService, points } from './alert-engine.service';
import { ALERT_DISCLAIMER, alertText } from './alert-messages';
import { buildReport, reportSvg } from './alert-report';
import { AlertReportService } from './alert-report.service';
import { AlertSender } from './alert-sender.service';
import {
  AlertChannel, AlertChannelSchema, AlertSetting, AlertSettingSchema, AlertSignal, AlertSignalSchema,
} from './alert.schemas';
import { AlertsService } from './alerts.service';

jest.setTimeout(120_000);

// Wednesday 2026-12-16, IST
const ist = (time: string, day = '2026-12-16') => Date.parse(`${day}T${time}+05:30`) / 1000;

/** BUY when the newest candle closes above 100: entry 101, stop 95, TP1 105, target 110. */
const TEST_STRATEGY: Strategy = {
  id: 'ALERT_TEST',
  name: 'Alert test',
  side: 'BUY',
  oneAtATime: true,
  evaluate(bars: Bar[]): Setup | null {
    const last = bars[bars.length - 1];
    return last && last.close > 100
      ? { side: 'BUY', entry: 101, stopLoss: 95, target1: 105, target: 110, barTime: last.time }
      : null;
  },
};

/** Same setup without a TP1 of its own: entry 101, stop 95, target 113 (1:2), so the message's TP1 is 107 (1:1). */
const ONE_TARGET: Strategy = {
  ...TEST_STRATEGY,
  id: 'ALERT_TEST_ONE',
  evaluate(bars: Bar[]): Setup | null {
    const last = bars[bars.length - 1];
    return last && last.close > 100 ? { side: 'BUY', entry: 101, stopLoss: 95, target: 113, barTime: last.time } : null;
  },
};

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

describe('India Index Strategies alerts', () => {
  let mongo: MongoMemoryServer;
  let connection: Connection;
  let channels: Model<AlertChannel>;
  let settings: Model<AlertSetting>;
  let signals: Model<AlertSignal>;
  let engine: AlertEngineService;
  let service: AlertsService;

  /** `text` is what Telegram shows (tags removed), `html` what was sent. */
  const sent: Array<{ chat: string; text: string; html: string; id: number; replyTo?: number }> = [];
  let nextId = 1;
  const shown = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const market = {
    bars: [] as Bar[], spot: undefined as number | undefined, premium: undefined as number | undefined,
    allowed: true as boolean | null, sendOk: true,
  };
  const upstox = {
    configured: () => true,
    indexKey: (underlying: string) => `IDX|${underlying}`,
    liveCandles: jest.fn(async () => market.bars),
    // Index keys get the index price, option keys (NSE_FO|…) the option price.
    prices: async (keys: string[]) => new Map(keys.flatMap((key) => {
      const price = key.startsWith('IDX|') ? market.spot : market.premium;
      return price === undefined ? [] : [[key, price] as const];
    })),
  };
  const brokers = {
    list: () => [{ id: 'dhan' }],
    get: () => ({
      atmOption: async (underlying: string, spot: number, optionType: string) => ({
        segment: 'NSE_FNO', id: '58626', lotSize: 75, underlying, optionType, strike: Math.round(spot / 50) * 50, expiry: '2026-12-22',
      }),
    }),
  };
  const access = { check: async () => market.allowed, assertAllowed: async () => undefined };
  const photos: Array<{ chat: string; caption: string; size: number }> = [];
  const sender = {
    configured: () => true,
    sendPhoto: async (chat: string, png: Buffer, caption: string) => {
      photos.push({ chat, caption, size: png.length });
      return true;
    },
    post: async (chat: string, html: string, replyTo?: number) => {
      const id = nextId++;
      sent.push({ chat, text: shown(html), html, id, ...(replyTo ? { replyTo } : {}) });
      return market.sendOk ? id : null;
    },
  };

  const bar = (time: string, close: number): Bar => ({ time: ist(time), open: 99, high: close + 1, low: 98, close });

  beforeAll(async () => {
    STRATEGIES.push(TEST_STRATEGY, ONE_TARGET);
    mongo = await MongoMemoryServer.create();
    connection = await mongoose.createConnection(mongo.getUri()).asPromise();
    channels = connection.model(AlertChannel.name, AlertChannelSchema);
    settings = connection.model(AlertSetting.name, AlertSettingSchema);
    signals = connection.model(AlertSignal.name, AlertSignalSchema);
    service = new AlertsService(
      channels, settings, signals, access as unknown as AlertAccessService, sender as unknown as AlertSender,
      upstox as unknown as UpstoxIndex, rules,
    );
    await Promise.all([channels.init(), settings.init(), signals.init()]);
  });

  afterAll(async () => {
    STRATEGIES.splice(STRATEGIES.indexOf(TEST_STRATEGY), 2);
    await connection?.close();
    await mongo?.stop();
  });

  beforeEach(async () => {
    await Promise.all([channels.deleteMany({}), settings.deleteMany({}), signals.deleteMany({})]);
    sent.length = 0;
    photos.length = 0;
    Object.assign(market, { bars: [], spot: undefined, premium: undefined, allowed: true, sendOk: true });
    upstox.liveCandles.mockClear();
    engine = new AlertEngineService(
      channels, settings, signals, upstox as unknown as UpstoxIndex, brokers as unknown as BrokerRegistry,
      access as unknown as AlertAccessService, sender as unknown as AlertSender, rules,
    );
    Object.assign(switches, { off: [], telegram: true });
  });

  const addSetting = (extra: Partial<AlertSetting> = {}) => settings.create({
    ownerId: 'u1', strategyId: TEST_STRATEGY.id, underlying: 'NIFTY', timeframe: 5, slBufferPoints: 0, enabled: true,
    telegramChatId: '', lastBarTime: 0, ...extra,
  });

  it('owner switch: a strategy that is off makes no setup and is not on the page; without Telegram settings nothing is sent', async () => {
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
    await addSetting();
    market.bars = [bar('09:50', 99), bar('09:55', 102)];
    switches.off = [TEST_STRATEGY.id];
    await engine.tick(ist('10:00:05'));
    expect(await signals.countDocuments()).toBe(0);
    expect((await settings.findOne().lean())!.lastError).toMatch(/switched off by the platform owner/);
    const page = await service.overview('u1');
    expect(page.settings).toEqual([]);
    expect(page.options.strategies.map(({ id }) => id)).not.toContain(TEST_STRATEGY.id);

    Object.assign(switches, { off: [], telegram: false });
    await settings.updateMany({}, { $set: { lastBarTime: 0 } });
    await engine.tick(ist('10:00:06'));
    expect((await signals.findOne().lean())!.status).toBe('WAITING');
    expect(sent).toHaveLength(0);
    await expect(service.setChannel('u1', { telegramChatId: '-1009' })).rejects.toThrow('TELEGRAM_OFF');

    // Switched off while it waits for the entry: cancelled.
    switches.off = [TEST_STRATEGY.id];
    market.spot = 101.5;
    await engine.tick(ist('10:00:20'));
    expect((await signals.findOne().lean())!).toMatchObject({ status: 'CANCELLED', exitReason: 'STOPPED' });
  });

  it('sends setup, entry with the ATM option, TP1 and exit, each once', async () => {
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
    const row = await addSetting({ lots: 2 });
    market.bars = [bar('09:50', 99), bar('09:55', 102)];

    await engine.tick(ist('10:00:05'));
    await engine.tick(ist('10:00:06'));
    expect(sent).toHaveLength(1);
    expect(sent[0].chat).toBe('-100123');
    // The signal card: index levels, as the option is bought only at the entry.
    expect(sent[0].text.split('\n').slice(0, 11)).toEqual([
      '🇮🇳 INDEX OPTION SIGNAL', '━━━━━━━━━━━━━━━━━━━━', '', '🟢 #AT  NIFTY 100 CE', 'BUY NIFTY above 101', '',
      '🎯 TP1   NIFTY 105', '🎯 TP2   NIFTY 110', '', '🛑 SL     NIFTY 95', '',
    ]);
    expect(sent[0].text).not.toContain('Qty');
    expect(sent[0].text).toContain('Waiting for entry');
    expect(sent[0].replyTo).toBeUndefined();
    expect((await settings.findById(row._id))!.lastBarTime).toBe(ist('09:55'));

    market.spot = 100;
    await engine.tick(ist('10:01'));
    expect(sent).toHaveLength(1);

    market.spot = 101.5;
    market.premium = 3;
    await engine.tick(ist('10:02'));
    await engine.tick(ist('10:02:01'));
    expect(sent).toHaveLength(2);
    const open = (await signals.findOne({ settingId: String(row._id) }).lean())!;
    expect(open).toMatchObject({
      status: 'OPEN', strike: 100, optionType: 'CE', spotAtEntry: 101.5, optionKey: 'NSE_FO|58626', premiumEntry: 3,
    });
    // A call is worth less at the stop and more at the targets.
    expect(open.premiumStop!).toBeLessThan(3);
    expect(open.premiumTarget1!).toBeGreaterThan(3);
    expect(open.premiumTarget!).toBeGreaterThan(open.premiumTarget1!);
    const rs = (value: number) => `₹${Math.round(value)}`;
    // ACTIVE: a reply to the signal card, with the option's premiums.
    expect(sent[1].replyTo).toBe(sent[0].id);
    expect(sent[1].text.split('\n').slice(0, 9)).toEqual([
      '✅ ACTIVE  ·  #AT', '━━━━━━━━━━━━━━━━━━━━', '', '🟢 NIFTY 100 CE  BUY ₹3', '',
      `🎯 TP1   ${rs(open.premiumTarget1!)}`, `🎯 TP2   ${rs(open.premiumTarget!)}`, '', `🛑 SL     ${rs(open.premiumStop!)}`,
    ]);
    // A short reply: the expiry, no time or disclaimer (the card has them).
    expect(sent[1].text.endsWith('\n\n📅 22 Dec expiry')).toBe(true);
    expect(sent[1].text).not.toMatch(/IST|DISCLAIMER|SEBI/);
    expect(sent[1].text).not.toContain('lot');

    market.spot = 106;
    await engine.tick(ist('10:03'));
    await engine.tick(ist('10:03:01'));
    expect(sent).toHaveLength(3);
    expect(sent[2].text).toContain('🎯 TP1 HIT  ·  #AT');
    expect(sent[2].text).toContain(`₹3 → ${rs(open.premiumTarget1!)}   +${Math.round(open.premiumTarget1!) - 3} pts\n\n✅ Book half  ·  SL moved to cost ₹3`);

    market.spot = 110.5;
    market.premium = 11;
    await engine.tick(ist('10:04'));
    expect(sent).toHaveLength(4);
    const closed = await signals.findOne({ settingId: String(row._id) }).lean();
    // Half at TP1 (105), half at 110.5, entered at 101.5.
    expect(closed).toMatchObject({ status: 'CLOSED', exitReason: 'TARGET', points: 6.25, premiumAtExit: 11 });
    expect(sent[3].text).toContain('🏆 TP2 HIT  ·  #AT');
    expect(sent[3].text).toContain('₹3 → ₹11');
    const both = (Math.round(open.premiumTarget1!) + 11) / 2 - 3;
    expect(sent[3].text).toContain(`✅ +${Math.round(both)} points  (both halves)`);
    expect(sent.slice(1).every((one) => one.replyTo === sent[0].id)).toBe(true);
    expect(closed!.freeChatId).toBeUndefined();
  });

  it('a strategy with its own exits: no target in the card, a message for each third, then the exit', async () => {
    const parts: Record<number, Array<{ part: string; all?: boolean }>> = {
      105: [{ part: 'CONVERSION' }], 104: [{ part: 'CONVERSION' }, { part: 'BASE' }], 99: [{ part: 'CLOUD', all: true }],
    };
    const own: Strategy = {
      id: 'ALERT_TEST_PARTS', name: 'Parts', side: 'BUY', oneAtATime: true,
      evaluate: (bars) => (bars[bars.length - 1].close === 102
        ? { side: 'BUY', entryType: 'MARKET', entry: 102, stopLoss: 95, barTime: bars[bars.length - 1].time } : null),
      partExits: (bars, i) => parts[bars[i].close] ?? [],
    };
    STRATEGIES.push(own);
    try {
      await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
      await addSetting({ strategyId: own.id, lots: 3 });
      Object.assign(market, { bars: [bar('09:50', 99), bar('09:55', 102)], spot: 102, premium: 100 });
      await engine.tick(ist('10:00:05'));
      await engine.tick(ist('10:00:06'));
      expect(sent).toHaveLength(2);
      for (const { text } of sent) {
        expect(text).toContain('Exit in 3 parts, each at the next line: conversion / base, all at the cloud');
        expect(text).not.toMatch(/TP1|TP2|NaN|undefined/);
      }
      expect(sent[1].text).toContain('BUY ₹100');

      const step = async (time: string, close: number, premium: number, now: string) => {
        market.bars = [...market.bars, bar(time, close)];
        Object.assign(market, { spot: close, premium });
        await engine.tick(ist(now));
        await engine.tick(ist(`${now.slice(0, 7)}9`));
      };
      await step('10:00', 105, 130, '10:05:05');
      expect(sent).toHaveLength(3);
      expect(sent[2].text).toContain('BOOK 1/3');
      expect(sent[2].text).toContain('₹100 → ₹130   +30 pts');
      expect(sent[2].text).toContain('2/3 left');
      await step('10:05', 104, 120, '10:10:05');
      expect(sent[3].text).toContain('beyond the base line');
      await step('10:10', 99, 90, '10:15:05');
      expect(sent).toHaveLength(5);
      expect(sent[4].text).toContain('EXIT: CLOUD');
      // (130 + 120 + 90) / 3 − 100
      expect(sent[4].text).toContain('+13 points  (all parts)');
      const closed = (await signals.findOne({ strategyId: own.id }).lean())!;
      expect(closed).toMatchObject({ status: 'CLOSED', exitReason: 'CLOUD' });
      expect(closed.points).toBeCloseTo((105 + 104 + 99) / 3 - 102, 2);
      expect(sent.map((one) => one.text).join()).not.toMatch(/NaN|undefined/);
    } finally {
      STRATEGIES.splice(STRATEGIES.indexOf(own), 1);
    }
  });

  it('the opposite signal opens on the candle that ends the one before, also when that one was not closed yet', async () => {
    const own: Strategy = {
      id: 'ALERT_TEST_FLIPS', name: 'Flips', side: 'BOTH', oneAtATime: true, flips: true,
      evaluate: (bars) => {
        const { close, time } = bars[bars.length - 1];
        return close === 102 ? { side: 'BUY', entryType: 'MARKET', entry: 102, stopLoss: 95, barTime: time }
          : close === 99 ? { side: 'SELL', entryType: 'MARKET', entry: 99, stopLoss: 104, barTime: time } : null;
      },
      partExits: (bars, i, side) => (side === 'BUY' && bars[i].close === 99 ? [{ part: 'CLOUD', all: true }] : []),
    };
    STRATEGIES.push(own);
    try {
      await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
      await addSetting({ strategyId: own.id, lots: 1 });
      const both = async () => (await signals.find({ strategyId: own.id }).sort({ barTime: 1 }).lean()).map((one) => [one.side, one.status, one.exitReason]);
      Object.assign(market, { bars: [bar('09:50', 99.5), bar('09:55', 102)], spot: 102, premium: 100 });
      await engine.tick(ist('10:00:05'));
      await engine.tick(ist('10:00:06'));
      expect(await both()).toEqual([['BUY', 'OPEN', undefined]]);
      market.bars = [...market.bars, bar('10:00', 99)];
      // The candles for the exits do not come on this pass: the first signal cannot end yet.
      jest.spyOn(engine as unknown as { readParts: () => Promise<void> }, 'readParts').mockResolvedValueOnce(undefined);
      Object.assign(market, { spot: 99, premium: 80 });
      await engine.tick(ist('10:05:05'));
      expect(await both()).toEqual([['BUY', 'OPEN', undefined]]);
      await engine.tick(ist('10:05:08'));
      await engine.tick(ist('10:05:09'));
      expect(await both()).toEqual([['BUY', 'CLOSED', 'CLOUD'], ['SELL', 'OPEN', undefined]]);
    } finally {
      STRATEGIES.splice(STRATEGIES.indexOf(own), 1);
    }
  });

  it('says how much to book by the lots of the setting, and closes at the line that sells the last part', () => {
    const signal = (lots: number, partMarks: Array<{ part: string; spot: number; premium: number }>) => ({
      strategyId: 'BY_LOTS', underlying: 'NIFTY', side: 'BUY', spotEntry: 25000, spotStop: 24900, strike: 25000, optionType: 'CE',
      premiumEntry: 100, premiumStop: 60, lots, partMarks, status: 'OPEN', barTime: 0, target1Done: false,
    }) as unknown as AlertSignal;
    const mark = { part: 'CONVERSION', spot: 25050, premium: 130 };
    const text = (html: string) => html.replace(/<[^>]+>/g, '');
    expect(text(alertText.parts(signal(2, [mark]), 1))).toMatch(/BOOK 1\/2[^]*1\/2 left/);
    expect(text(alertText.parts(signal(6, [mark]), 1))).toMatch(/BOOK 1\/3[^]*2\/3 left/);
    expect(text(alertText.parts(signal(4, [mark]), 1))).toMatch(/BOOK 1\/4[^]*3\/4 left/);
    expect(text(alertText.entry(signal(1, [])))).toContain('Exit at the conversion line');
    const closed = { ...signal(2, [mark]), status: 'CLOSED', exitReason: 'CONVERSION', premiumAtExit: 120 } as AlertSignal;
    expect(text(alertText.exit(closed))).toMatch(/EXIT: CONVERSION LINE[^]*\+25 points/);
  });

  it('Ichimoku Cloud: can be added with any lots, and its sample messages name the opposite cross as the target', async () => {
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123', freeChatId: '-100777' });
    const body = { strategyId: 'ICHIMOKU_CLOUD', underlying: 'NIFTY', timeframe: 15, slBufferPoints: 0 };
    const small = await service.create('u1', { ...body, timeframe: 5, lots: 1 });
    await service.update('u1', small.id, { lots: 4 });
    expect((await settings.findById(small.id))!.lots).toBe(4);
    const { id } = await service.create('u1', body);
    expect((await settings.findById(id))!.lots).toBe(1);
    service.sampleGapMs = 0;
    await service.test('u1', { strategyId: 'ICHIMOKU_CLOUD' });
    expect(sent.length).toBeGreaterThanOrEqual(7);
    expect(sent[0].text).toContain('Target: the opposite cloud cross');
    expect(sent.map((one) => one.text).join()).not.toMatch(/TP1|TP2|BOOK|conversion|NaN|undefined/);
  });

  describe('free group', () => {
    const FREE = '-100777';
    /** An open signal bought at ₹120 with the target at ₹140; the index stays between its stop and target. */
    const openSignal = (extra: Partial<AlertSignal> = {}) => signals.create({
      ownerId: 'u1', settingId: String(new mongoose.Types.ObjectId()), strategyId: TEST_STRATEGY.id, underlying: 'NIFTY',
      timeframe: 5, side: 'BUY', tradingDay: '2026-12-16', barTime: 1, status: 'OPEN', entryType: 'STOP', spotEntry: 101, spotStop: 95, spotTarget: 110,
      target1Done: false, exitRequested: false, spotAtEntry: 101, entryAt: new Date(ist('10:00') * 1000), strike: 100,
      optionType: 'CE', expiry: '2026-12-22', optionKey: 'NSE_FO|58626', lots: 1, lotSize: 75,
      premiumEntry: 120, premiumStop: 110, premiumTarget1: 130, premiumTarget: 140, freeChatId: FREE, ...extra,
    });

    it('sends the entry without SL or targets at +5, every ₹5 after it (each one), then the target, as replies', async () => {
      await channels.create({ ownerId: 'u1', telegramChatId: '-100123', freeChatId: FREE, premiumLink: 'https://t.me/+premium' });
      await openSignal();
      market.spot = 102;
      market.premium = 124;
      await engine.tick(ist('10:05'));
      expect(sent).toHaveLength(0);

      market.premium = 125.5;
      await engine.tick(ist('10:06'));
      expect(sent.map((one) => one.chat)).toEqual([FREE, FREE]);
      const [entry, first] = sent;
      expect(entry.text).toContain('🟢 #AT  NIFTY 100 CE  BUY ₹120');
      expect(entry.text).not.toContain('Qty');
      expect(entry.text).not.toMatch(/TP1|TP2|🛑|₹140|₹110/);
      expect(entry.html).toContain('<a href="https://t.me/+premium"><b>Join premium</b></a>');
      expect(entry.html.endsWith(ALERT_DISCLAIMER)).toBe(true);
      expect(first.replyTo).toBe(entry.id);
      expect(first.text.split('\n')[0]).toBe('🚀 ₹125 ++  ·  #AT');
      expect(first.text).toContain('Not SEBI registered');

      await engine.tick(ist('10:06:01'));
      expect(sent).toHaveLength(2);
      // A jump from ₹125 to ₹137: ₹130 and ₹135, each.
      market.premium = 137;
      await engine.tick(ist('10:07'));
      expect(sent.slice(2).map((one) => one.text.split('\n')[0])).toEqual(['🚀 ₹130 ++  ·  #AT', '🚀 ₹135 ++  ·  #AT']);
      // At the target: no "₹140 ++", only the target.
      market.premium = 141;
      await engine.tick(ist('10:08'));
      expect(sent).toHaveLength(5);
      expect(sent[4].text).toContain('🎯 TARGET DONE ₹140  ·  #AT');
      expect(sent[4].text).toContain('₹120 → ₹140   ✅ +20 points');
      expect(sent.slice(1).every((one) => one.replyTo === entry.id)).toBe(true);
      market.premium = 150;
      await engine.tick(ist('10:09'));
      expect(sent).toHaveLength(5);
      expect(await signals.findOne().lean()).toMatchObject({ freeStep: 3, freeDone: true, freeMessageId: entry.id });
    });

    it('sends nothing to the free group when the premium never gets +5, and the target when the index reaches it', async () => {
      await channels.create({ ownerId: 'u1', telegramChatId: '-100123', freeChatId: FREE });
      await openSignal();
      market.spot = 102;
      market.premium = 122;
      await engine.tick(ist('10:05'));
      market.spot = 94;
      market.premium = 105;
      await engine.tick(ist('10:06'));
      // Only the paid group hears about the stop loss.
      expect(sent.map((one) => one.chat)).toEqual(['-100123']);

      await signals.deleteMany({});
      sent.length = 0;
      await openSignal({ barTime: 2 });
      market.spot = 102;
      market.premium = 126;
      await engine.tick(ist('10:07'));
      market.spot = 110.5;
      market.premium = 138;
      await engine.tick(ist('10:08'));
      expect(sent.filter((one) => one.chat === FREE).map((one) => one.text.split('\n')[0])).toEqual([
        '🇮🇳 INDEX OPTION SIGNAL', '🚀 ₹125 ++  ·  #AT', '🎯 TARGET DONE ₹138  ·  #AT',
      ]);
    });

    it('takes the free group at the entry unless the alert has it switched off', async () => {
      await channels.create({ ownerId: 'u1', telegramChatId: '-100123', freeChatId: FREE });
      const on = await addSetting();
      const off = await addSetting({ underlying: 'BANKNIFTY', sendFree: false });
      market.bars = [bar('09:55', 102)];
      await engine.tick(ist('10:00:05'));
      market.spot = 101.5;
      market.premium = 3;
      await engine.tick(ist('10:01'));
      expect((await signals.findOne({ settingId: String(on._id) }).lean())!.freeChatId).toBe(FREE);
      expect((await signals.findOne({ settingId: String(off._id) }).lean())!.freeChatId).toBeUndefined();
    });
  });

  it('keeps the highest option price from the entry to the exit, for the report', async () => {
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
    const row = await addSetting();
    market.bars = [bar('09:50', 99), bar('09:55', 102)];
    await engine.tick(ist('10:00:05'));
    market.spot = 101.5;
    market.premium = 3;
    await engine.tick(ist('10:02'));
    const find = () => signals.findOne({ settingId: String(row._id) }).lean();
    expect((await find())!.premiumHigh).toBe(3);

    market.spot = 104;
    market.premium = 9;
    await engine.tick(ist('10:03'));
    market.spot = 102;
    market.premium = 5;
    await engine.tick(ist('10:04'));
    expect((await find())!.premiumHigh).toBe(9);

    market.spot = 94;
    market.premium = 1;
    await engine.tick(ist('10:05'));
    expect(await find()).toMatchObject({ status: 'CLOSED', exitReason: 'STOP_LOSS', premiumAtExit: 1, premiumHigh: 9 });
    // The exit message shows the HIGH: ₹9, 6 points over the ₹3 entry.
    expect(sent[sent.length - 1].html).toContain('🚀 HIGH <b>₹9</b>  <b>+6 pts</b>');
  });

  it('a strategy without its own TP1 gets one in the message, with a TP1 HIT alert and no change to the stop', async () => {
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
    await addSetting({ strategyId: ONE_TARGET.id });
    market.bars = [bar('09:55', 102)];
    await engine.tick(ist('10:00:05'));
    market.spot = 101;
    await engine.tick(ist('10:01'));
    expect(sent[1].text.split('\n').slice(3, 9)).toEqual([
      '🟢 NIFTY 100 CE  BUY at NIFTY 101', '', '🎯 TP1   NIFTY 107', '🎯 TP2   NIFTY 113', '', '🛑 SL     NIFTY 95',
    ]);
    market.spot = 107.5;
    await engine.tick(ist('10:02'));
    await engine.tick(ist('10:02:01'));
    expect(sent).toHaveLength(3);
    expect(sent[2].text).toContain('🎯 TP1 HIT  ·  #ATO');
    expect(sent[2].text).toContain('➡️ Next TP2 NIFTY 113  ·  SL NIFTY 95');
    // Back below the entry: the stop did not move, so it is still open.
    market.spot = 100;
    await engine.tick(ist('10:03'));
    expect(sent).toHaveLength(3);
    market.spot = 94;
    await engine.tick(ist('10:04'));
    expect(await signals.findOne().lean()).toMatchObject({
      status: 'CLOSED', exitReason: 'STOP_LOSS', alertTarget1: 107, alertTarget1Done: true, target1Done: false, points: -7,
    });
    expect(sent[3].text).toContain('🛑 SL HIT  ·  #ATO');
    expect(sent[3].text).toContain('❌ −7 index points');
  });

  it('shows index levels when the option has no price', async () => {
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
    await addSetting();
    market.bars = [bar('09:55', 102)];
    await engine.tick(ist('10:00:05'));
    market.spot = 101.5;
    await engine.tick(ist('10:01'));
    expect(sent[1].text.split('\n').slice(3, 9)).toEqual([
      '🟢 NIFTY 100 CE  BUY at NIFTY 101.5', '', '🎯 TP1   NIFTY 105', '🎯 TP2   NIFTY 110', '', '🛑 SL     NIFTY 95',
    ]);
    expect((await signals.findOne().lean())!.premiumEntry).toBeUndefined();
  });

  it('signal card shows estimated option premiums when the option price is known', async () => {
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
    const row = await addSetting();
    market.bars = [bar('09:50', 99), bar('09:55', 102)];
    market.premium = 3;

    await engine.tick(ist('10:00:05'));
    expect(sent).toHaveLength(1);
    const card = sent[0].text.split('\n');
    expect(card[3]).toBe('🟢 #AT  NIFTY 100 CE');
    expect(card[4]).toMatch(/^BUY ~₹\d+$/);
    expect(card.find((line) => line.startsWith('🎯 TP1'))).toMatch(/^🎯 TP1   ~₹\d+$/);
    expect(card.find((line) => line.startsWith('🛑 SL'))).toMatch(/^🛑 SL     ~₹\d+$/);
    expect(sent[0].text).not.toContain('NIFTY above');
    expect(sent[0].text).toContain('exact prices come with ✅ ACTIVE');
    const waiting = (await signals.findOne({ settingId: String(row._id) }).lean())!;
    // A call is worth less at the stop and more at the targets; the entry price is only an estimate.
    expect(waiting).toMatchObject({ status: 'WAITING', setupStrike: 100 });
    expect(waiting.setupPremiumStop!).toBeLessThan(waiting.setupPremiumEntry!);
    expect(waiting.setupPremiumTarget!).toBeGreaterThan(waiting.setupPremiumTarget1!);
    expect(waiting.premiumEntry).toBeUndefined();
  });

  it('cancels a setup that hits the stop before the entry and tells the user', async () => {
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
    await addSetting();
    market.bars = [bar('09:55', 102)];
    await engine.tick(ist('10:00:05'));
    market.spot = 94;
    await engine.tick(ist('10:01'));
    expect(sent).toHaveLength(2);
    expect(sent[1].text).toContain('❎ SETUP CANCELLED  ·  #AT');
    expect(sent[1].text).toContain('🟢 NIFTY 100 CE\nStop loss came before the entry');
    expect(await signals.findOne().lean()).toMatchObject({ status: 'CANCELLED', exitReason: 'INVALIDATED' });
  });

  it('uses the row chat first and shows a missing chat on the row', async () => {
    const own = await addSetting({ telegramChatId: '@my_channel' });
    const none = await addSetting({ underlying: 'BANKNIFTY' });
    market.bars = [bar('09:55', 102)];
    await engine.tick(ist('10:00:05'));
    expect(sent.map((one) => one.chat)).toEqual(['@my_channel']);
    expect((await settings.findById(own._id))!.lastError).toBe('');
    expect((await settings.findById(none._id))!.lastError).toContain('Telegram chat ID');
  });

  it('asks for candles once per index and timeframe', async () => {
    await addSetting({ telegramChatId: '1' });
    await settings.create({
      ownerId: 'u2', strategyId: TEST_STRATEGY.id, underlying: 'NIFTY', timeframe: 5, slBufferPoints: 0, enabled: true,
      telegramChatId: '2', lastBarTime: 0,
    });
    market.bars = [bar('09:55', 102)];
    await engine.tick(ist('10:00:05'));
    expect(upstox.liveCandles).toHaveBeenCalledTimes(1);
    expect(sent.map((one) => one.chat).sort()).toEqual(['1', '2']);
  });

  it('sends nothing without the plan, for an old candle, or when switched off', async () => {
    const row = await addSetting({ telegramChatId: '1' });
    market.bars = [bar('09:55', 102)];
    market.allowed = false;
    await engine.tick(ist('10:00:05'));
    expect(sent).toHaveLength(0);
    expect((await settings.findById(row._id))!.lastError).toContain('plan');

    market.allowed = true;
    market.bars = [bar('09:50', 102)];
    await engine.tick(ist('10:05:05'));
    expect(sent).toHaveLength(0);

    await settings.updateOne({ _id: row._id }, { enabled: false });
    market.bars = [bar('10:05', 102)];
    await engine.tick(ist('10:10:05'));
    expect(sent).toHaveLength(0);
  });

  it('keeps one setup at a time for a oneAtATime strategy', async () => {
    await addSetting({ telegramChatId: '1' });
    market.bars = [bar('09:55', 102)];
    await engine.tick(ist('10:00:05'));
    market.bars = [bar('09:55', 102), bar('10:00', 103)];
    await engine.tick(ist('10:05:05'));
    expect(await signals.countDocuments()).toBe(1);
  });

  it('settings: duplicate refused, wrong timeframe refused, switching off cancels the waiting setup', async () => {
    const { id } = await service.create('u1', { strategyId: TEST_STRATEGY.id, underlying: 'NIFTY', timeframe: 5, slBufferPoints: 2 });
    await expect(service.create('u1', { strategyId: TEST_STRATEGY.id, underlying: 'NIFTY', timeframe: 5, slBufferPoints: 2 }))
      .rejects.toThrow('already has an alert');
    const orr = STRATEGIES.find((one) => one.timeframes?.length && !one.timeframes.some((tf) => tf === 60));
    if (orr) {
      await expect(service.create('u1', { strategyId: orr.id, underlying: 'NIFTY', timeframe: 60, slBufferPoints: 0 }))
        .rejects.toThrow('minute candles only');
    }
    await signals.create({
      ownerId: 'u1', settingId: id, strategyId: TEST_STRATEGY.id, underlying: 'NIFTY', timeframe: 5, side: 'BUY',
      tradingDay: '2026-12-16', barTime: 1, status: 'WAITING', entryType: 'STOP', spotEntry: 101, spotStop: 95, spotTarget: 110,
      target1Done: false, exitRequested: false,
    });
    await service.update('u1', id, { enabled: false });
    expect(await signals.findOne().lean()).toMatchObject({ status: 'CANCELLED', exitReason: 'STOPPED' });

    const overview = await service.overview('u1');
    expect(overview.settings).toHaveLength(1);
    expect(overview.settings[0]).toMatchObject({ enabled: false, slBufferPoints: 2, lots: 1 });
    expect(overview.options.strategies.length).toBeGreaterThanOrEqual(9);

    await expect(service.update('u2', id, { enabled: true })).rejects.toThrow('not found');
    await service.remove('u1', id);
    expect(await settings.countDocuments()).toBe(0);
  });

  it('the signal card ends with the disclaimer; its replies are short, without time or disclaimer', async () => {
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
    await addSetting();
    market.bars = [bar('09:50', 99), bar('09:55', 102)];
    await engine.tick(ist('10:00:05'));
    market.spot = 101.5;
    await engine.tick(ist('10:02'));
    market.spot = 110;
    await engine.tick(ist('10:03'));
    expect(sent.length).toBeGreaterThanOrEqual(3);
    expect(sent[0].html.endsWith(ALERT_DISCLAIMER)).toBe(true);
    expect(sent[0].text).not.toMatch(/· \d+m/);
    for (const message of sent.slice(1)) {
      expect(message.replyTo).toBe(sent[0].id);
      expect(message.text).not.toMatch(/IST|DISCLAIMER|SEBI/);
    }
  });

  it('sends every message format of each strategy as a sample, with the disclaimer', async () => {
    service.sampleGapMs = 0;
    await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
    for (const strategy of STRATEGIES) {
      sent.length = 0;
      const result = await service.test('u1', { strategyId: strategy.id, underlying: 'BANKNIFTY' });
      const expected = strategy.partExits ? 4 : 5;
      expect(result).toEqual({ ok: true, sent: expected });
      expect(sent).toHaveLength(expected);
      for (const message of sent) {
        expect(message.chat).toBe('-100123');
        expect(message.text.startsWith('🧪 SAMPLE')).toBe(true);
        expect(message.text).toContain(`#${strategyCode(strategy.id)}`);
        expect(message.text).toContain(' BANKNIFTY ');
      }
      expect(sent.map((m) => m.html.endsWith(ALERT_DISCLAIMER))).toEqual([true, ...Array(expected - 1).fill(false)]);
      expect(sent.map((m) => m.text.split('\n')[2]).map((line) => line.replace(/^\S+ /, '').replace(/  ·  #\w+$/, '')))
        .toEqual(strategy.partExits
          ? ['INDEX OPTION SIGNAL', 'ACTIVE', 'EXIT: CLOUD', 'SETUP CANCELLED']
          : ['INDEX OPTION SIGNAL', 'ACTIVE', 'TP1 HIT', 'TP2 HIT', 'SETUP CANCELLED']);
      // The card first, the next ones reply to it; the cancelled one is a card of its own.
      expect(sent.map((m) => m.replyTo)).toEqual([undefined, ...Array(expected - 2).fill(sent[0].id), undefined]);
    }
    // With a free group: its samples go there too, without SL or targets.
    await channels.updateOne({ ownerId: 'u1' }, { freeChatId: '-100777' });
    sent.length = 0;
    expect(await service.test('u1', { strategyId: TEST_STRATEGY.id })).toEqual({ ok: true, sent: 9 });
    const free = sent.filter((m) => m.chat === '-100777');
    expect(free.map((m) => m.text.split('\n')[2].split('  ·  ')[0])).toEqual([
      '🇮🇳 INDEX OPTION SIGNAL', '🚀 ₹125 ++', '🚀 ₹130 ++', '🎯 TARGET DONE ₹140',
    ].map((line, i) => (i === 3 ? free[3].text.split('\n')[2].split('  ·  ')[0] : line)));
    expect(free[0].text).not.toContain('TP1');
    sent.length = 0;
    await service.test('u1', {});
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain('connected to this chat');
  });

  describe('daily report', () => {
    const day = '2026-12-16';
    const at = (time: string) => new Date(`${day}T${time}+05:30`);
    const signal = (extra: Partial<AlertSignal>) => signals.create({
      ownerId: 'u1', settingId: 's1', strategyId: TEST_STRATEGY.id, underlying: 'NIFTY', timeframe: 5, side: 'BUY',
      tradingDay: day, barTime: Math.random(), status: 'CLOSED', entryType: 'STOP', spotEntry: 101, spotStop: 95, spotTarget: 110,
      target1Done: false, exitRequested: false, ...extra,
    });
    const reports = () => new AlertReportService(channels, signals, settings, sender as unknown as AlertSender);

    it('adds up option points and rupees for 1 lot from entered trades; cancelled ones are only counted', async () => {
      await signal({
        strike: 100, optionType: 'CE', entryAt: at('10:00'), premiumEntry: 120, premiumTarget1: 135, premiumTarget: 150,
        premiumStop: 107, premiumAtExit: 150, exitReason: 'TARGET', target1Done: true, lots: 2, lotSize: 65,
      });
      await signal({
        strike: 100, optionType: 'CE', entryAt: at('09:30'), premiumEntry: 100, premiumTarget1: 110, premiumTarget: 120,
        premiumStop: 90, exitReason: 'STOP_LOSS', lots: 1, lotSize: 65,
      });
      await signal({ entryAt: at('11:00'), exitReason: 'SQUARE_OFF' });
      await signal({ status: 'CANCELLED', exitReason: 'INVALIDATED' });
      const report = buildReport(day, await signals.find().lean());
      // By entry time: the stop loss (planned 90) first, then TP2 with both halves ((135 + 150) / 2 - 120 = 22.5 → 23).
      expect(report.rows.map((row) => [row.time, row.result, row.points, row.rupees])).toEqual([
        ['9:30 AM', 'SL', -10, -650], ['10:00 AM', 'TP2 (TP1 ✓)', 23, 1495], ['11:00 AM', '3:15 exit', undefined, undefined],
      ]);
      // Without a lot size of its own, NIFTY's 65.
      const fallback = buildReport(day, [{ ...(await signals.findOne({ premiumEntry: 120 }).lean())!, lotSize: undefined }]);
      expect(fallback.rows[0]).toMatchObject({ lotSize: 65, rupees: 23 * 65 });
      // Always 1 lot: the alert set to 2 lots counts 23 × 65, not 23 × 2 × 65.
      expect(report).toMatchObject({ trades: 3, wins: 1, points: 13, rupees: 845, cancelled: 1, unpriced: 1 });
    });

    it('shows each trade\'s high after the entry and its 1-lot P&L, and their total', async () => {
      await signal({
        strike: 100, optionType: 'CE', entryAt: at('09:30'), premiumEntry: 44, premiumStop: 21, premiumAtExit: 21,
        premiumHigh: 58, exitReason: 'STOP_LOSS', lotSize: 65,
      });
      await signal({
        strike: 100, optionType: 'CE', entryAt: at('10:00'), premiumEntry: 40, premiumTarget: 58, premiumAtExit: 60,
        premiumHigh: 55, exitReason: 'TARGET', lotSize: 65,
      });
      // An alert from before the high was kept.
      await signal({ strike: 100, optionType: 'CE', entryAt: at('11:00'), premiumEntry: 50, premiumAtExit: 45, exitReason: 'SQUARE_OFF', lotSize: 65 });
      const report = buildReport(day, await signals.find().lean());
      // The exit counts when it is above the kept high (60 > 55).
      expect(report.rows.map((row) => [row.high, row.highPoints, row.highRupees])).toEqual([
        [58, 14, 910], [60, 20, 1300], [undefined, undefined, undefined],
      ]);
      expect(report.highRupees).toBe(2210);
      const svg = reportSvg(report);
      expect(svg).toContain('HIGH P&amp;L');
      expect(svg).toContain('₹58 · +14');
      expect(buildReport(day, []).highRupees).toBeUndefined();
    });

    it('goes to the default group once, after 3:16 PM and only when every trade is closed', async () => {
      await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
      await channels.create({ ownerId: 'u2', telegramChatId: '-100999' });
      const open = await signal({ status: 'OPEN', entryAt: at('14:00'), premiumEntry: 50, lotSize: 65 });
      const service = reports();

      await service.tick(ist('15:15:30'));
      expect(photos).toHaveLength(0);
      await service.tick(ist('15:16:05'));
      expect(photos).toHaveLength(0);

      await signals.updateOne({ _id: open._id }, { status: 'CLOSED', exitReason: 'SQUARE_OFF', premiumAtExit: 60 });
      await service.tick(ist('15:16:20'));
      expect(photos).toHaveLength(0);
      await service.tick(ist('15:16:40'));
      expect(photos).toHaveLength(1);
      expect(photos[0].chat).toBe('-100123');
      expect(photos[0].size).toBeGreaterThan(10_000);
      expect(photos[0].caption).toContain('+₹650');
      expect((await channels.findOne({ ownerId: 'u1' }).lean())!.reportDay).toBe(day);

      await reports().tick(ist('15:30'));
      await reports().tick(ist('16:00'));
      // Sent once; u2 had no alert that day, so nothing.
      expect(photos).toHaveLength(1);
    });

    it('goes to each group its alerts went to, with only that group\'s alerts', async () => {
      await channels.create({ ownerId: 'u1', telegramChatId: '' });
      await signal({ entryAt: at('10:00'), premiumEntry: 100, premiumAtExit: 110, exitReason: 'TARGET', lotSize: 65, paidChatId: '-100111' });
      await signal({ entryAt: at('11:00'), premiumEntry: 100, premiumAtExit: 90, exitReason: 'STOP_LOSS', lotSize: 65, paidChatId: '-100222' });
      await reports().tick(ist('15:17'));
      expect(photos.map((photo) => [photo.chat, photo.caption.includes('+₹650'), photo.caption.includes('−₹650')]).sort())
        .toEqual([['-100111', true, false], ['-100222', false, true]]);
      await reports().tick(ist('15:40'));
      expect(photos).toHaveLength(2);
    });

    it('the free group gets the whole day, the paid groups their own alerts', async () => {
      await channels.create({ ownerId: 'u1', telegramChatId: '-100123', freeChatId: '-100777' });
      await signal({ entryAt: at('10:00'), premiumEntry: 100, premiumAtExit: 110, exitReason: 'TARGET', lotSize: 65, paidChatId: '-100111' });
      await signal({ entryAt: at('11:00'), premiumEntry: 100, premiumAtExit: 90, exitReason: 'STOP_LOSS', lotSize: 65, paidChatId: '-100222' });
      await reports().tick(ist('15:17'));
      expect(photos.map((photo) => photo.chat).sort()).toEqual(['-100111', '-100222', '-100777']);
      expect(photos.find((photo) => photo.chat === '-100777')!.caption).toContain('2 trades');
      expect(await reports().sendToChat('-100777', day)).toBe('SENT');
      expect(photos[photos.length - 1].caption).toContain('2 trades');
    });

    it('a stuck open alert holds the report only until 3:31 PM, and a refused send is tried again', async () => {
      await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
      await signal({ status: 'OPEN', entryAt: at('14:00'), premiumEntry: 50, lotSize: 65 });
      const service = reports();
      await service.tick(ist('15:25'));
      expect(photos).toHaveLength(0);

      const send = sender.sendPhoto;
      sender.sendPhoto = async () => false;
      await reports().tick(ist('15:31:10'));
      expect(photos).toHaveLength(0);
      expect((await channels.findOne({ ownerId: 'u1' }).lean())!).toMatchObject({ reportDay: '', reportError: expect.stringContaining('could not be sent') });

      sender.sendPhoto = send;
      await reports().tick(ist('15:32'));
      expect(photos).toHaveLength(1);
      expect(photos[0].chat).toBe('-100123');
      expect((await channels.findOne({ ownerId: 'u1' }).lean())!).toMatchObject({ reportDay: day, reportError: '' });
    });

    it('/report: sends the report of the group the command came from', async () => {
      await channels.create({ ownerId: 'u1', telegramChatId: '-100123' });
      await settings.create({ ownerId: 'u1', strategyId: TEST_STRATEGY.id, underlying: 'BANKNIFTY', timeframe: 5, slBufferPoints: 0, telegramChatId: '-100555' });
      await signal({ entryAt: at('10:00'), premiumEntry: 100, premiumAtExit: 110, exitReason: 'TARGET', lotSize: 65 });
      expect(await reports().sendToChat('-100999', day)).toBe('NOT_LINKED');
      expect(await reports().sendToChat('-100555', day)).toBe('EMPTY');
      expect(await reports().sendToChat('-100123', day)).toBe('SENT');
      expect(await reports().sendToChat('-100123', '2026-12-15')).toBe('EMPTY');
      expect(photos.map((photo) => photo.chat)).toEqual(['-100123']);
    });

    it('sends nothing on a weekend or without a Telegram group', async () => {
      await channels.create({ ownerId: 'u1', telegramChatId: '' });
      await signal({ entryAt: at('10:00'), exitReason: 'TARGET' });
      await reports().tick(ist('15:20'));
      await reports().tick(ist('15:20', '2026-12-19'));
      expect(photos).toHaveLength(0);
    });
  });

  it('points: against the trade is negative', () => {
    const base = { side: 'SELL', spotEntry: 100, target1Done: false } as AlertSignal;
    expect(points(base, 104)).toBe(-4);
    expect(points({ ...base, spotAtEntry: 99 } as AlertSignal, 90)).toBe(9);
  });
});
