import type { OptionChain } from '../backtest/upstox-index';
import type { Bar } from '../strategy/strategy.types';
import { fusionAlertText, telegramSafe } from './fusion-messages';
import {
  atr, combine, ema, headlineTone, indexLevels, newsScore, optionScore, relevantHeadline, rsi, technicalScore,
} from './fusion-scores';
import { buildFusionReport } from './fusion-report';
import { fusionExit, fusionResult, fusionStats } from './fusion-trades';
import { FusionService, shouldAlert } from './fusion.service';

/** 2026-12-23 09:15 IST, a Wednesday. */
const DAY1 = Date.parse('2026-12-23T03:45:00Z') / 1000;
const DAY2 = DAY1 + 86_400;
const ist = (day: number, hour: number, minute: number) => day + ((hour - 9) * 60 + (minute - 15)) * 60;

/** `count` candles of `minutes` from `start`, the close moving `step` points each candle. */
function bars(start: number, minutes: number, count: number, from: number, step: number): Bar[] {
  return Array.from({ length: count }, (_, i) => {
    const open = from + i * step;
    const close = open + step;
    return { time: start + i * minutes * 60, open, high: Math.max(open, close) + 2, low: Math.min(open, close) - 2, close };
  });
}

function rising() {
  const five = [...bars(DAY1, 5, 75, 25_000, 1), ...bars(DAY2, 5, 30, 25_080, 4)];
  const fifteen = [...bars(DAY1, 15, 25, 25_000, 3), ...bars(DAY2, 15, 10, 25_080, 12)];
  const hour = [...bars(DAY1, 60, 7, 25_000, 10), ...bars(DAY2, 60, 3, 25_080, 40)];
  return { five, fifteen, hour };
}

function chain(spot: number, putHeavy: boolean): OptionChain {
  const rows = [];
  for (let strike = spot - 500; strike <= spot + 500; strike += 50) {
    const callOi = putHeavy ? 1000 : 3000;
    const putOi = putHeavy ? 3000 : 1000;
    rows.push({
      strike,
      call: { key: `C${strike}`, ltp: Math.max(5, spot - strike + 100), oi: callOi, prevOi: putHeavy ? callOi : callOi - 500 },
      put: { key: `P${strike}`, ltp: Math.max(5, strike - spot + 100), oi: putOi, prevOi: putHeavy ? putOi - 500 : putOi },
    });
  }
  return { expiry: '2026-12-29', spot, rows };
}

describe('India Fusion scores', () => {
  it('computes EMA, RSI and ATR', () => {
    expect(ema([1, 2, 3], 1)).toEqual([1, 2, 3]);
    expect(rsi(Array.from({ length: 30 }, (_, i) => 100 + i))).toBe(100);
    expect(rsi(Array.from({ length: 30 }, (_, i) => 100 - i))).toBe(0);
    expect(rsi([1, 2])).toBe(50);
    expect(atr(bars(DAY1, 5, 20, 100, 1))).toBeCloseTo(5, 5);
  });

  it('scores a rising index as strongly bullish and a falling one as bearish', () => {
    const { five, fifteen, hour } = rising();
    const up = technicalScore(five, fifteen, hour);
    expect(up.score).toBeGreaterThanOrEqual(70);
    expect(up.reasons.join(' | ')).toContain('Above the opening range high');
    expect(up.reasons.join(' | ')).toContain('Above the previous day high');

    const flip = (rows: Bar[]) => rows.map((bar) => ({ ...bar, open: 50_000 - bar.open, close: 50_000 - bar.close, high: 50_000 - bar.low, low: 50_000 - bar.high }));
    const down = technicalScore(flip(five), flip(fifteen), flip(hour));
    expect(down.score).toBeLessThanOrEqual(-70);
    expect(technicalScore([], [], []).score).toBe(0);
  });

  it('reads the option chain: PCR, open interest build-up and the walls', () => {
    const bull = optionScore(chain(25_000, true), 25_010)!;
    expect(bull.pcr).toBe(3);
    expect(bull.score).toBeGreaterThan(50);
    expect(bull.atmStrike).toBe(25_000);
    expect(bull.reasons[0]).toContain('PCR 3.00');
    const bear = optionScore(chain(25_000, false), 25_010)!;
    expect(bear.score).toBeLessThan(-50);
    expect(optionScore({ expiry: 'x', spot: 0, rows: [] }, 25_000)).toBeNull();
  });

  it('scores market headlines only, and bank news for BANKNIFTY', () => {
    expect(headlineTone('Sensex, Nifty rally to record high')).toBe(1);
    expect(headlineTone('Markets fall as FIIs sell')).toBe(-1);
    expect(headlineTone('Nifty rises then falls')).toBe(0);
    expect(relevantHeadline('Carlsberg India IPO lists at 20% premium', 'NIFTY')).toBe(false);
    expect(relevantHeadline('PSU banks surge on RBI move', 'BANKNIFTY')).toBe(true);
    const rows = ['Nifty jumps 1%', 'Sensex gains 500 points', 'Markets rally on FII inflows', 'Stock market slips', 'Carlsberg IPO soars']
      .map((title) => ({ title, source: 'ET' }));
    const news = newsScore(rows, 'NIFTY')!;
    expect(news.headlines).toHaveLength(4);
    expect(news.score).toBe(33); // (3 - 1) / 4 x 100 x 4/6
    expect(newsScore([{ title: 'Carlsberg IPO soars', source: 'ET' }], 'NIFTY')).toBeNull();
  });

  it('combines the parts, leaves missing ones out and asks more on expiry day', () => {
    expect(combine({ technical: 60, options: 40, news: 20 }, false)).toEqual({ score: 49, decision: 'BUY_CE', confidence: 49 });
    expect(combine({ technical: -60, options: null, news: null }, false).decision).toBe('BUY_PE');
    expect(combine({ technical: 40, options: 40, news: 20 }, true).decision).toBe('WAIT'); // 37 < 45 on expiry day
    // A strong option score alone does not make a call against the candles.
    expect(combine({ technical: 10, options: 100, news: 100 }, false).decision).toBe('WAIT');
  });

  it('sets index levels from the ATR within the index limits', () => {
    expect(indexLevels('NIFTY', 'BUY_CE', 25_000, 20)).toEqual({ entry: 25_000, stop: 24_970, target1: 25_030, target2: 25_060, risk: 30 });
    expect(indexLevels('NIFTY', 'BUY_PE', 25_000, 2)).toEqual({ entry: 25_000, stop: 25_015, target1: 24_985, target2: 24_970, risk: 15 });
    expect(indexLevels('BANKNIFTY', 'BUY_CE', 55_000, 500)!.risk).toBe(150);
    expect(indexLevels('SENSEX', 'WAIT', 80_000, 50)).toBeNull();
  });

  it('alerts a new BUY decision from 09:30 to the alert end, at most every 15 minutes', () => {
    const noon = ist(DAY2, 12, 0);
    const buy = { decision: 'BUY_CE' as const, expiryDay: false };
    expect(shouldAlert(buy, 'WAIT', undefined, noon)).toBe(true);
    expect(shouldAlert(buy, undefined, undefined, noon)).toBe(true);
    expect(shouldAlert(buy, 'BUY_CE', undefined, noon)).toBe(false);
    expect(shouldAlert({ decision: 'WAIT', expiryDay: false }, 'BUY_CE', undefined, noon)).toBe(false);
    expect(shouldAlert(buy, 'WAIT', noon - 10 * 60, noon)).toBe(false);
    expect(shouldAlert(buy, 'WAIT', noon - 15 * 60, noon)).toBe(true);
    expect(shouldAlert(buy, 'WAIT', undefined, ist(DAY2, 9, 25))).toBe(false);
    expect(shouldAlert(buy, 'WAIT', undefined, ist(DAY2, 15, 10), '15:15')).toBe(true);
    expect(shouldAlert(buy, 'WAIT', undefined, ist(DAY2, 15, 15), '15:15')).toBe(false);
    expect(shouldAlert({ ...buy, expiryDay: true }, 'WAIT', undefined, ist(DAY2, 15, 20), '15:15')).toBe(false);
    expect(shouldAlert(buy, 'WAIT', undefined, ist(DAY2, 15, 20), '15:30')).toBe(true);
    expect(shouldAlert(buy, 'WAIT', undefined, ist(DAY2, 12, 55), '13:00')).toBe(true);
    expect(shouldAlert(buy, 'WAIT', undefined, ist(DAY2, 13, 0), '13:00')).toBe(false);
  });

  it('writes the Telegram alert without lots and with escaped text', () => {
    expect(telegramSafe('M&amp;M <up> & down')).toBe('M&amp;M &lt;up&gt; &amp; down');
    const text = fusionAlertText({
      underlying: 'NIFTY', decision: 'BUY_PE', confidence: 52, score: -52, spot: 25_010.5, technical: -70, options: -40, news: undefined,
      pcr: 0.62, support: 24_800, resistance: 25_100, expiryDay: true, expiry: '2026-12-29',
      reasons: { technical: ['1h trend down'], options: ['Call writing near the money'], news: [], notes: ['Expiry day: careful'] },
      plan: {
        entry: 25_010.5, stop: 25_040.5, target1: 24_980.5, target2: 24_950.5, risk: 30, strike: 25_000, optionType: 'PE',
        premiumEntry: 110, premiumStop: 95.5, premiumTarget1: 126, premiumTarget2: 143,
      },
      explanation: 'Sellers <dominate>',
    });
    expect(text).toContain('🔴 <b>BUY PE</b>');
    expect(text).toContain('NIFTY 25000 PE (29 Dec) @ <b>₹110</b>');
    expect(text).toContain('SL <b>25,040.5</b>');
    expect(text).toContain('TP2 <b>₹143</b>');
    expect(text).toContain('Options -40  ·  News —');
    expect(text).toContain('⚠️ Expiry day: careful');
    expect(text).toContain('🧠 Sellers &lt;dominate&gt;');
    expect(text.toLowerCase()).not.toContain('lot');
  });
});

describe('India Fusion paper-trade rules', () => {
  const put = { optionType: 'PE' as const, spotEntry: 25_000, spotStop: 25_030, spotTarget1: 24_970, spotTarget2: 24_940, tradingDay: '2026-12-24', target1Done: false };
  const noon = ist(DAY2, 12, 0);
  it('exits a PE at the stop, TP2 or 15:15, and flags TP1 once', () => {
    expect(fusionExit(put, 25_000, noon)).toEqual({});
    expect(fusionExit(put, 25_030, noon)).toEqual({ exit: 'STOP_LOSS' });
    expect(fusionExit(put, 24_940, noon)).toEqual({ exit: 'TARGET' });
    expect(fusionExit(put, 24_965, noon)).toEqual({ target1: true });
    expect(fusionExit({ ...put, target1Done: true }, 24_965, noon)).toEqual({});
    expect(fusionExit(put, undefined, noon)).toEqual({});
    expect(fusionExit(put, 25_000, ist(DAY2, 15, 15))).toEqual({ exit: 'SQUARE_OFF' });
    expect(fusionExit(put, 25_000, noon + 86_400)).toEqual({ exit: 'SQUARE_OFF' }); // left open from another day
  });
  it('SL trail: the stop is the entry after TP1, and the old stop before it', () => {
    const trail = { ...put, slTrail: true };
    expect(fusionExit(trail, 25_010, noon)).toEqual({});
    expect(fusionExit(trail, 25_030, noon)).toEqual({ exit: 'STOP_LOSS' });
    expect(fusionExit({ ...trail, target1Done: true }, 24_990, noon)).toEqual({});
    expect(fusionExit({ ...trail, target1Done: true }, 25_000, noon)).toEqual({ exit: 'BREAKEVEN' });
    expect(fusionExit({ ...trail, target1Done: true }, 24_940, noon)).toEqual({ exit: 'TARGET' });
    expect(fusionExit({ ...put, target1Done: true }, 25_010, noon)).toEqual({}); // switch off: nothing moved
  });

  it('counts points, rupees of one lot, charges and totals', () => {
    const win = fusionResult('NIFTY', 65, 100, 140);
    expect(win).toMatchObject({ points: 40, pnl: 2600 });
    expect(win.charges).toBeGreaterThan(0);
    expect(win.netPnl).toBeCloseTo(2600 - win.charges, 2);
    const loss = fusionResult('NIFTY', 65, 100, 90);
    expect(fusionStats([{ ...win, exitReason: 'TARGET' }, { ...loss, exitReason: 'STOP_LOSS' }])).toMatchObject({
      trades: 2, wins: 1, winRate: 50, points: 30, pnl: 1950, targets: 1, stops: 1,
    });
    expect(fusionStats([]).winRate).toBe(0);
  });
});

describe('India Fusion service', () => {
  type Row = Record<string, any>;
  /** In-memory stand-in for the paper-trade collection: just what the service uses. */
  function tradeModel(rows: Row[]) {
    const matches = (row: Row, filter: Row) => Object.entries(filter)
      .every(([key, value]) => (value && typeof value === 'object' && '$ne' in value ? row[key] !== value.$ne : row[key] === value));
    const apply = (row: Row, update: Row) => {
      const { $set, $max, ...plain } = update;
      Object.assign(row, plain, $set ?? {});
      for (const [key, value] of Object.entries($max ?? {})) row[key] = Math.max(row[key] ?? -Infinity, value as number);
    };
    const result = (value: unknown) => {
      const done = { exec: async () => value, lean: () => done, sort: () => done, limit: () => done };
      return done;
    };
    return {
      rows,
      findOne: (filter: Row) => result(rows.find((row) => matches(row, filter)) ?? null),
      find: (filter: Row) => result(rows.filter((row) => matches(row, filter)).map((row) => ({ ...row }))),
      exists: (filter: Row) => ({ exec: async () => rows.some((row) => matches(row, filter)) }).exec(),
      create: async (row: Row) => { const made = { _id: `t${rows.length + 1}`, ...row }; rows.push(made); return made; },
      updateOne: (filter: Row, update: Row) => ({ exec: async () => { const row = rows.find((one) => matches(one, filter)); if (row) apply(row, update); } }),
      findOneAndUpdate: (filter: Row, update: Row) => {
        const row = rows.find((one) => matches(one, filter));
        if (row) apply(row, update);
        return result(row ? { ...row } : null);
      },
    };
  }

  function service(options: { photoFails?: boolean; chainFails?: boolean; owners?: Array<Record<string, unknown>>; trades?: Row[] } = {}) {
    const { five, fifteen, hour } = rising();
    const spot = five[five.length - 1].close;
    const strike = Math.round(spot / 50) * 50;
    const market = { spot, ltp: 100 as number | undefined };
    const upstox = {
      configured: () => true,
      indexKey: () => 'NSE_INDEX|Nifty 50',
      prices: async () => new Map<string, number>([
        ['NSE_INDEX|Nifty 50', market.spot], ...(market.ltp === undefined ? [] : [[`C${strike}`, market.ltp] as [string, number]]),
      ]),
      optionLotSize: async () => 65,
      liveCandles: async (_u: string, timeframe: number) => (timeframe === 5 ? five : timeframe === 15 ? fifteen : hour),
      optionExpiries: async () => ['2026-12-22', '2026-12-29'],
      optionChain: async () => {
        if (options.chainFails) throw new Error('down');
        return chain(Math.round(spot / 50) * 50, true);
      },
    };
    const saved: Record<string, unknown>[] = [];
    const sent: Array<{ chat: string; text: string }> = [];
    const photos: Array<{ chat: string; png: Buffer; caption: string }> = [];
    const query = (value: unknown) => ({ sort: () => ({ lean: () => ({ exec: async () => value }) }), lean: () => ({ exec: async () => value }) });
    const snapshots = {
      findOne: () => query(null),
      create: async (row: Record<string, unknown>) => { saved.push(row); return { _id: `s${saved.length}`, ...row }; },
      updateOne: (filter: { _id: string }, change: Record<string, unknown>) => ({
        exec: async () => { Object.assign(saved[Number(filter._id.slice(1)) - 1], change); },
      }),
    };
    const settings = {
      find: () => query(options.owners ?? [{ ownerId: 'o1', enabled: true, underlyings: ['NIFTY'], telegramChatId: '', aiExplain: true }]),
      updateOne: () => ({ exec: async () => undefined }),
      updateMany: () => ({ exec: async () => undefined }),
    };
    const channels = { findOne: () => query({ telegramChatId: '-1001' }) };
    const replies: Array<{ chat: string; text: string; replyTo?: number }> = [];
    const sender = {
      send: async (chat: string, text: string) => { sent.push({ chat, text }); return true; },
      sendPhoto: async (chat: string, png: Buffer, caption: string) => {
        if (options.photoFails) return false;
        photos.push({ chat, png, caption });
        return true;
      },
      post: async (chat: string, text: string, replyTo?: number) => {
        if (replyTo) replies.push({ chat, text, replyTo });
        else sent.push({ chat, text });
        return 500 + sent.length;
      },
    };
    const trades = tradeModel(options.trades ?? []);
    const fusion = new FusionService(settings as never, snapshots as never, channels as never, trades as never, upstox as never, sender as never);
    fusion.headlines = async () => [{ title: 'Nifty, Sensex rally on FII buying', source: 'ET' }, { title: 'Bank Nifty gains', source: 'ET' }];
    return { fusion, saved, sent, photos, spot, strike, market, trades, replies, settings };
  }

  it('scores an index with its ATM option premiums', async () => {
    const { fusion, spot } = service();
    const data = await fusion.analyze('NIFTY', ist(DAY2, 11, 50));
    expect(data.decision).toBe('BUY_CE');
    expect(data.options).toBeGreaterThan(0);
    expect(data.news).toBe(33);
    expect(data.headlines).toHaveLength(2);
    expect(data.expiry).toBe('2026-12-29');
    expect(data.expiryDay).toBe(false);
    expect(data.plan?.strike).toBe(Math.round(spot / 50) * 50);
    expect(data.plan?.optionType).toBe('CE');
    expect(data.plan?.premiumEntry).toBeGreaterThan(0);
    expect(data.plan!.premiumTarget2!).toBeGreaterThan(data.plan!.premiumEntry!);
    expect(data.plan!.premiumStop!).toBeLessThan(data.plan!.premiumEntry!);
  });

  it('still scores when the option chain fails', async () => {
    const { fusion } = service({ chainFails: true });
    const data = await fusion.analyze('NIFTY', ist(DAY2, 11, 50));
    expect(data.options).toBeUndefined();
    expect(data.reasons?.notes).toContain('Option chain not available, scored without it.');
    expect(data.plan?.strike).toBeUndefined();
  });

  it('scans once per 5-minute candle and sends a new BUY to the India alerts chat', async () => {
    const { fusion, saved, sent } = service();
    const now = ist(DAY2, 11, 55) + 25;
    await fusion.tick(now - 10); // 15 s after the close: too early
    expect(saved).toHaveLength(0);
    await fusion.tick(now);
    await fusion.tick(now + 5); // same candle
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ source: 'SCAN', decision: 'BUY_CE', alerted: true });
    expect(sent).toHaveLength(1);
    expect(sent[0].chat).toBe('-1001');
    expect(sent[0].text).toContain('India Fusion AI · NIFTY');
    await fusion.tick(ist(DAY2, 16, 0)); // market closed
    expect(saved).toHaveLength(1);
  });

  it("sends only to owners whose alert end is still ahead", async () => {
    const owners = [
      { ownerId: 'early', enabled: true, underlyings: ['NIFTY'], telegramChatId: '-1', aiExplain: false, alertUntil: '13:00' },
      { ownerId: 'late', enabled: true, underlyings: ['NIFTY'], telegramChatId: '-2', aiExplain: false, alertUntil: '15:15' },
    ];
    const { fusion, saved, sent } = service({ owners });
    await fusion.tick(ist(DAY2, 13, 30) + 25);
    expect(sent.map((row) => row.chat)).toEqual(['-2']);
    expect(saved[0]).toMatchObject({ alerted: true });

    const morning = service({ owners });
    await morning.fusion.tick(ist(DAY2, 11, 0) + 25);
    expect(morning.sent.map((row) => row.chat)).toEqual(['-1', '-2']);

    const closing = service({ owners: owners.slice(0, 1) });
    await closing.fusion.tick(ist(DAY2, 13, 30) + 25);
    expect(closing.sent).toHaveLength(0);
    expect(closing.saved[0]).toMatchObject({ alerted: false });
  });

  it('paper-trades an alert: buys the ATM option, replies at TP1, exits at TP2 and reports the day', async () => {
    const { fusion, trades, replies, market, strike, sent, photos } = service();
    const start = ist(DAY2, 11, 55) + 25;
    await fusion.tick(start);
    expect(trades.rows).toHaveLength(1);
    const trade = trades.rows[0];
    expect(trade).toMatchObject({
      status: 'OPEN', optionType: 'CE', strike, optionKey: `C${strike}`, premiumEntry: 100, lotSize: 65, messages: [{ chatId: '-1001', messageId: 501 }],
    });
    const risk = trade.spotTarget1 - trade.spotEntry;
    expect(trade.spotTarget2 - trade.spotEntry).toBeCloseTo(2 * risk, 5);

    market.spot = trade.spotTarget1 + 1;
    market.ltp = 118;
    await fusion.tick(start + 6);
    expect(trades.rows[0]).toMatchObject({ target1Done: true, status: 'OPEN', premiumHigh: 118 });
    expect(replies[0]).toMatchObject({ chat: '-1001', replyTo: 501 });
    expect(replies[0].text).toContain('TP1 hit');

    market.spot = trade.spotEntry + risk * 1.5;
    market.ltp = 131;
    await fusion.tick(start + 12);
    market.spot = trade.spotTarget2 + 1;
    market.ltp = 140;
    await fusion.tick(start + 18);
    expect(trades.rows[0]).toMatchObject({ status: 'CLOSED', exitReason: 'TARGET', premiumExit: 140, points: 40, pnl: 2600, premiumHigh: 140 });
    expect(trades.rows[0].netPnl).toBeLessThan(2600);
    expect(trades.rows[0].netPnl).toBeGreaterThan(2400);
    expect(replies[1].text).toContain('TP2 hit');
    expect(replies[1].text).toContain('+40 pts');
    expect(replies[1].text.toLowerCase()).not.toContain('lot');

    const before = sent.length;
    await fusion.tick(ist(DAY2, 15, 31));
    expect(sent).toHaveLength(before);
    expect(photos).toHaveLength(1);
    expect(photos[0].chat).toBe('-1001');
    expect(photos[0].png.subarray(1, 4).toString()).toBe('PNG');
    expect(photos[0].caption).toContain('1 trade · 1 won');
    const report = buildFusionReport('2026-12-24', trades.rows as never);
    expect(report).toMatchObject({ trades: 1, wins: 1, points: 40, rupees: Math.round(trades.rows[0].netPnl) });
    expect(report.rows[0]).toMatchObject({ time: '11:55 AM', contract: `NIFTY ${strike} CE`, entry: 100, exit: 140, result: 'TP2', high: 140, highPoints: 40, lotSize: 65 });
    expect(report.rows[0].highRupees).toBe(report.rows[0].rupees);
  });

  it('sends the daily report as text when Telegram does not take the picture', async () => {
    const { fusion, market, sent } = service({ photoFails: true });
    await fusion.tick(ist(DAY2, 11, 55) + 25);
    market.ltp = 90;
    await fusion.tick(ist(DAY2, 15, 15) + 1);
    const before = sent.length;
    await fusion.tick(ist(DAY2, 15, 31));
    expect(sent).toHaveLength(before + 1);
    expect(sent[before].text).toContain('1 trade  ·  0 won');
  });

  it('sends the report again when its group asks for it, and to no other group', async () => {
    const { fusion, market, sent, photos } = service();
    await fusion.tick(ist(DAY2, 11, 55) + 25);
    const chat = sent[0].chat;
    expect(await fusion.sendReportToChat(chat, '2026-12-24')).toBe('OPEN');
    market.ltp = 90;
    await fusion.tick(ist(DAY2, 15, 15) + 1);
    expect(await fusion.sendReportToChat(chat, '2026-12-24')).toBe('SENT');
    expect(photos).toHaveLength(1);
    expect(await fusion.sendReportToChat(chat, '2026-12-23')).toBe('EMPTY');
    expect(await fusion.sendReportToChat('-100999', '2026-12-24')).toBe('NOT_LINKED');
    expect(photos).toHaveLength(1);
  });

  it('closes an open paper trade at 15:15 at its last price', async () => {
    const { fusion, trades, market, replies } = service();
    await fusion.tick(ist(DAY2, 11, 55) + 25);
    market.ltp = 90;
    await fusion.tick(ist(DAY2, 13, 0));
    market.ltp = undefined; // no price at the square-off
    await fusion.tick(ist(DAY2, 15, 15) + 1);
    expect(trades.rows[0]).toMatchObject({ status: 'CLOSED', exitReason: 'SQUARE_OFF', premiumExit: 90, points: -10, pnl: -650 });
    expect(replies.at(-1)!.text).toContain('3:15 square-off');
  });

  it('SL trail: owners with it on have their own trade, which ends at the entry after TP1; the others run on', async () => {
    const owner = (ownerId: string, chat: string, slTrail?: boolean) => ({
      ownerId, enabled: true, underlyings: ['NIFTY'], telegramChatId: chat, aiExplain: false, slTrail,
    });
    const { fusion, trades, replies, market, sent, photos } = service({ owners: [owner('plain', '-1'), owner('trail', '-2', true)] });
    const start = ist(DAY2, 11, 55) + 25;
    await fusion.tick(start);
    expect(sent.map((row) => row.chat)).toEqual(['-1', '-2']);
    expect(trades.rows.map((row) => [row.owners, row.slTrail ?? false])).toEqual([[['plain'], false], [['trail'], true]]);
    const { spotEntry, spotTarget1, spotTarget2 } = trades.rows[0];

    market.spot = spotTarget1 + 1;
    await fusion.tick(start + 6);
    const tp1 = (chat: string) => replies.find((row) => row.chat === chat && row.text.includes('TP1 hit'))!.text;
    expect(tp1('-1')).toContain('TP2 or SL');
    expect(tp1('-2')).toContain('SL moved to entry');

    market.spot = spotEntry - 0.1;
    market.ltp = 99;
    await fusion.tick(start + 12);
    expect(trades.rows.map((row) => [row.status, row.exitReason])).toEqual([['OPEN', undefined], ['CLOSED', 'BREAKEVEN']]);
    expect(replies.at(-1)).toMatchObject({ chat: '-2' });
    expect(replies.at(-1)!.text).toContain('SL at entry');

    market.spot = spotTarget2 + 1;
    market.ltp = 140;
    await fusion.tick(start + 18);
    expect(trades.rows[0]).toMatchObject({ status: 'CLOSED', exitReason: 'TARGET' });

    await fusion.tick(ist(DAY2, 15, 31));
    expect(photos.map((row) => [row.chat, row.caption.includes('1 trade · 1 won')])).toEqual([['-1', true], ['-2', false]]);
    expect(buildFusionReport('2026-12-24', [trades.rows[1]] as never).rows[0].result).toBe('SL at entry');
  });

  it('keeps one paper trade per index: the same side is not sent again, the opposite side reverses', async () => {
    const open = (optionType: 'CE' | 'PE') => ({
      _id: 'old', snapshotId: 'x', underlying: 'NIFTY', tradingDay: '2026-12-24', optionType, strike: 25_000, expiry: '2026-12-29',
      optionKey: 'OLD', lotSize: 65, status: 'OPEN', entryAt: 0, spotEntry: 25_000, spotStop: optionType === 'CE' ? 1 : 99_999,
      spotTarget1: optionType === 'CE' ? 99_998 : 2, spotTarget2: optionType === 'CE' ? 99_999 : 1, premiumEntry: 80, lastPrice: 70,
      target1Done: false, messages: [{ chatId: '-1001', messageId: 7 }],
    });
    const same = service({ trades: [open('CE')] });
    await same.fusion.tick(ist(DAY2, 11, 55) + 25);
    expect(same.sent).toHaveLength(0);
    expect(same.saved[0]).toMatchObject({ decision: 'BUY_CE', alerted: false });
    expect(same.trades.rows).toHaveLength(1);

    const opposite = service({ trades: [open('PE')] });
    await opposite.fusion.tick(ist(DAY2, 11, 55) + 25);
    expect(opposite.trades.rows[0]).toMatchObject({ status: 'CLOSED', exitReason: 'REVERSED', premiumExit: 70, points: -10 });
    expect(opposite.replies[0]).toMatchObject({ replyTo: 7 });
    expect(opposite.trades.rows[1]).toMatchObject({ status: 'OPEN', optionType: 'CE' });
    expect(opposite.sent).toHaveLength(1);
  });
});
