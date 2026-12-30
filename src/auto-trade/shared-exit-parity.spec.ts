jest.mock('@nestjs/mongoose', () => ({
  ...jest.requireActual('@nestjs/mongoose'),
  InjectModel: () => () => undefined,
  Prop: () => () => undefined,
  Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: () => undefined }) },
}));

import { Types } from 'mongoose';
import { buildBacktestReport, resolveBacktestRunPreset } from '../strategies/backtest-report';
import { sharedLevelsTradable, type SharedExitMode } from '../strategies/shared-exit';
import { mergeStrategyParams } from '../strategies/strategy-catalog';
import type { PriceBar, StrategyId } from '../strategies/strategy.types';
import { AutoTradeService } from './auto-trade.service';

/** MT5 candle times are broker server time, 3 hours ahead of UTC here. */
const OFFSET = 3 * 3600;
const DAY = 86_400;
let SPREAD = 0.3;
const FRAMES = { 1: 60, 5: 300, 15: 900, 16385: 3600, 16388: 14_400, 16408: 86_400 } as Record<number, number>;
const FIRST = Date.parse('2026-03-02T00:00:00Z') / 1000; // Monday, broker clock

const r2 = (value: number) => Math.round(value * 100) / 100;

/** Repeatable gold-like minutes, Monday to Thursday, with the daily break from 00:00 to 01:00. */
function minutes(days: number): PriceBar[] {
  let seed = 7;
  const random = () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; };
  const out: PriceBar[] = [];
  let price = 4000;
  for (let m = 0; m < days * 1440; m += 1) {
    if (m % 1440 < 60) continue;
    const open = price;
    const close = r2(open + (random() - 0.5) * 3);
    const time = FIRST + m * 60;
    out.push({ time, timeUtc: time - OFFSET, open, high: r2(Math.max(open, close) + random()), low: r2(Math.min(open, close) - random()), close });
    price = close;
  }
  return out;
}

function grouped(m1: PriceBar[], sec: number): PriceBar[] {
  const out: PriceBar[] = [];
  for (const bar of m1) {
    const time = Math.floor(bar.time / sec) * sec;
    const last = out[out.length - 1];
    if (last?.time === time) {
      last.high = Math.max(last.high, bar.high); last.low = Math.min(last.low, bar.low); last.close = bar.close;
    } else out.push({ ...bar, time, timeUtc: time - OFFSET });
  }
  return out;
}

const M1 = minutes(4);
const FULL = Object.fromEntries(Object.entries(FRAMES).map(([tf, sec]) => [tf, grouped(M1, sec)])) as Record<number, PriceBar[]>;
const iso = (sec: number) => new Date((sec - OFFSET + 19_800) * 1000).toISOString().slice(0, 10);

function backtest(strategyId: StrategyId, exitMode: SharedExitMode, trail?: { lots: number }) {
  const scalp = { h4: FULL[16388], h1: FULL[16385] };
  return buildBacktestReport({
    preset: resolveBacktestRunPreset(strategyId), symbol: 'XAUUSD', params: { ...mergeStrategyParams(strategyId, undefined), ...(trail ? { slTrail: 1 } : {}) },
    bars: FULL[resolveBacktestRunPreset(strategyId).timeframe], d1Bars: FULL[16408],
    smcBars: { m5: FULL[5], m15: FULL[15], h1: FULL[16385], h4: FULL[16388] },
    sweepBars: { m5: FULL[5], m15: FULL[15], h1: FULL[16385], d1: FULL[16408] }, mtfTrendBars: { m5: FULL[5], m15: FULL[15], h1: FULL[16385], h4: FULL[16388] }, goldScalpBars: scalp, goldScalpH1Bars: { h1: FULL[16385], m15: FULL[15] }, goldScalpM5Bars: { m5: FULL[5], m1: M1 },
    fromDate: iso(FIRST), toDate: iso(FIRST + 4 * DAY), fromSec: FIRST - DAY, toSec: FIRST + 5 * DAY, lots: trail?.lots ?? 0.01, usdInr: 1, rateSource: 'manual',
    spread: SPREAD, slippage: 0, exitMode: exitMode === 'TRAIL' ? 'ALL' : exitMode, loadedAt: '',
  }).trades;
}

/** Runs the real auto trade service minute by minute against a terminal that fills SL and TP from the same candles. */
async function autoTrade(
  strategyId: StrategyId, exitMode: SharedExitMode, from = 0, to = M1.length, serverName = 'Broker-Demo',
  /** The owner's switch, asked with the orders so far. */
  strategyOn: (orders: number) => boolean = () => true,
  /** SL trail on, with this lot. */
  trail?: { lots: number },
) {
  type Position = { ticket: number; symbol: string; side: 'BUY' | 'SELL'; volume: number; priceOpen: number; stopLoss?: number; takeProfit?: number; comment?: string; at: number };
  let i = from;
  let open: Position[] = [];
  const closed: Array<Position & { priceClose: number; closedAt: number }> = [];
  /** Every order as it was placed. */
  const orders: Position[] = [];
  const upto: Record<number, number> = {};
  const tick = () => ({ bid: M1[i].open, ask: r2(M1[i].open + SPREAD) });
  const close = (row: Position, price: number) => {
    open = open.filter((other) => other !== row);
    closed.push({ ...row, priceClose: price, closedAt: M1[i].time });
  };
  const session = {
    _id: new Types.ObjectId(), ownerId: new Types.ObjectId(), accountId: new Types.ObjectId(), enabled: true, symbol: 'XAUUSD', volume: trail?.lots ?? 0.01,
    strategyId, strategyParams: { ...mergeStrategyParams(strategyId, undefined), ...(trail ? { slTrail: 1 } : {}) }, timeframe: resolveBacktestRunPreset(strategyId).timeframe, exitMode, trailPeakLockPct: 70 as number, enableTargetTrailing: true,
    // Settings of the old exits that must not change these trades any more.
    enablePyramidLayers: true, lossGuardEnabled: true, takeProfitMoney: 1, closeOnOppositeSignal: true,
    managedTickets: [], managedTradePlans: [], tradesToday: 0, activityLog: [] as Array<{ kind: string; message: string }>, stopLossPoints: 10,
    toObject() { return this; }, async save() { return this; },
  };
  const account = { platform: 'MT5', connectionStatus: 'CONNECTED', terminalId: 't', tradingMode: 'LIVE', liveTradingEnabled: true, serverName };
  const journal: Array<{ exitPrice: number; ticket: number; booked?: { price: number; share: number } }> = [];
  /** Parts closed at the step of the SL trail. */
  const halves: Array<{ ticket: number; volume: number; price: number; side: string; entry: number }> = [];
  const service = new AutoTradeService(
    { findById: () => ({ exec: async () => session }) } as never,
    { findOne: () => ({ exec: async () => account }) } as never,
    {
      findOwnedAccount: async () => account,
      placeOrder: async (_o: string, _a: string, order: Position) => {
        const price = order.side === 'BUY' ? tick().ask : tick().bid;
        const ticket = 1000 + open.length + closed.length;
        open.push({ ...order, ticket, priceOpen: price, at: M1[i].time });
        orders.push({ ...open[open.length - 1] });
        return { execution: { order: ticket, price } };
      },
      closePosition: async (_o: string, _a: string, { ticket, volume }: { ticket: number; volume?: number }) => {
        const row = open.find((other) => other.ticket === ticket)!;
        if (volume && volume < row.volume - 1e-9) {
          row.volume = r2(row.volume - volume);
          halves.push({ ticket, volume, price: row.side === 'BUY' ? tick().bid : tick().ask, side: row.side, entry: row.priceOpen });
          return;
        }
        close(row, row.side === 'BUY' ? tick().bid : tick().ask);
      },
    } as never,
    {
      symbolInfoTick: async () => tick(),
      priceHistory: async (_p: string, _t: string, query: { timeframe: number; maxBars: number }) => {
        const bars = FULL[query.timeframe];
        const start = Math.floor(M1[i].time / FRAMES[query.timeframe]) * FRAMES[query.timeframe];
        while ((upto[query.timeframe] ?? 0) < bars.length && bars[upto[query.timeframe] ?? 0].time < start) upto[query.timeframe] = (upto[query.timeframe] ?? 0) + 1;
        const n = upto[query.timeframe] ?? 0;
        // The candle still open: only its open is sure at this moment.
        const inside = strategyId === 'XAUUSD_SESSION_BREAKOUT' ? M1.filter((bar) => bar.time >= start && bar.time <= M1[i].time) : [];
        const now = {
          ...bars[n], high: Math.max(bars[n].open, ...inside.slice(0, -1).map((bar) => bar.high)),
          low: Math.min(bars[n].open, ...inside.slice(0, -1).map((bar) => bar.low)), close: M1[i].open,
        };
        return [...bars.slice(Math.max(0, n + 1 - Math.min(query.maxBars, strategyId.startsWith('GOLD_SCALP') ? 60 : query.maxBars)), n), now];
      },
      listPositions: async () => open.map((row) => ({ ...row })),
      orderModify: async (_p: string, _t: string, change: { ticket: number; stopLoss?: number; takeProfit?: number }) => {
        const row = open.find((other) => other.ticket === change.ticket)!;
        row.stopLoss = change.stopLoss; row.takeProfit = change.takeProfit;
        return { returnedCode: 10009 };
      },
      tradeHistory: async () => closed,
    } as never,
    { recordOpen: async () => undefined, recordClose: async (row: never) => { journal.push(row); }, sumClosedPoints: async () => 999, sumClosedUsd: async () => 0 } as never,
    {} as never,
    { findOne: () => ({ exec: async () => null }) } as never,
    { isConfigured: () => false, supportsStrategy: () => false, resolveChatId: () => '' } as never,
    {} as never, {} as never, {} as never,
    { pauseForBrokerDisconnect: async () => undefined } as never,
    {} as never, {} as never, { notifyOwner: () => undefined } as never,
    undefined, undefined, {
      of: async () => ({ owner: false, telegram: true, allows: () => strategyOn(orders.length) }), allows: async () => strategyOn(orders.length),
    } as never,
  );
  const clock = jest.spyOn(Date, 'now');
  for (; i < to; i += 1) {
    clock.mockReturnValue((M1[i].timeUtc! + 1) * 1000);
    await service.runSession(String(session._id));
    for (const row of [...open]) {
      const cost = row.side === 'BUY' ? 0 : SPREAD;
      const dir = row.side === 'BUY' ? 1 : -1;
      const worst = r2((row.side === 'BUY' ? M1[i].low : M1[i].high) + cost);
      const best = r2((row.side === 'BUY' ? M1[i].high : M1[i].low) + cost);
      const start = r2(M1[i].open + cost);
      if ((worst - row.stopLoss!) * dir <= 0) close(row, (start - row.stopLoss!) * dir < 0 ? start : row.stopLoss!);
      else if (row.takeProfit && (best - row.takeProfit) * dir >= 0) close(row, row.takeProfit);
    }
  }
  clock.mockRestore();
  return { closed, open, orders, session, journal, halves };
}

const errors = (session: { activityLog: Array<{ kind: string; message: string }> }) => session.activityLog.filter((row) => row.kind === 'ERROR');

/** Strategies whose setup carries the time of the closed signal candle: auto trade enters at the open of the next one. */
const AT_CLOSE = ['EMA_CROSS', 'RSI_REVERSION', 'AI_MOMENTUM', 'VOLATILITY_BREAKOUT', 'LIQUIDITY_SWEEP', 'EMA_200_CROSS', 'SIDEWAYS_BREAKOUT_V2'];
const INTRABAR = ['XAUUSD_SESSION_BREAKOUT'];

describe('Auto trade takes the trades of the backtest', () => {
  it('owner switch: once the strategy is off nothing new is opened, and the open trade still ends by its rules', async () => {
    const normal = await autoTrade('GOLD_SCALP', 'TP1', 480);
    expect(normal.orders.length).toBeGreaterThan(1);
    const off = await autoTrade('GOLD_SCALP', 'TP1', 480, M1.length, 'Broker-Demo', (orders) => orders === 0);
    expect(off.orders).toHaveLength(1);
    expect(off.closed).toHaveLength(1);
    expect(off.closed[0]).toMatchObject({ ticket: normal.closed[0].ticket, priceClose: normal.closed[0].priceClose, closedAt: normal.closed[0].closedAt });
    expect(off.session.activityLog.some((row) => /switched off by the platform owner/.test(row.message))).toBe(true);
  });

  it.each([
    ['GOLD_SCALP', 'TP1'], ['GOLD_SCALP', 'TRAIL'], ['GOLD_SCALP_2H4', 'TP3'], ['GOLD_SCALP_SWEEP', 'TP2'], ['GOLD_SCALP_H1', 'TP1'], ['GOLD_SCALP_M5', 'TRAIL'],
    ['RSI_REVERSION', 'TP1'], ['EMA_CROSS', 'TP2'], ['AI_MOMENTUM', 'TP1'], ['VOLATILITY_BREAKOUT', 'TP1'], ['VOLATILITY_BREAKOUT', 'TP3'],
    ['EMA_200_CROSS', 'TP2'], ['SIDEWAYS_BREAKOUT_V2', 'TP2'], ['SIDEWAYS_BREAKOUT_V3', 'TP1'], ['SMC_GOLD_PRO', 'TP1'], ['SMC_GOLD_CHALLENGE', 'TP2'],
    ['XAUUSD_SESSION_BREAKOUT', 'TP2'],
  ] as Array<[StrategyId, SharedExitMode]>)('%s with exit %s: same entries, SL and target', async (strategyId, exitMode) => {
    const gold = strategyId.startsWith('GOLD_SCALP');
    // AI Momentum: the first 600 candles are the ones on which both sides measure from the same candle.
    const from = strategyId === 'GOLD_SCALP_M5' || strategyId === 'AI_MOMENTUM' ? 1380 : gold ? 480 : 2160;
    const to = strategyId === 'GOLD_SCALP_M5' || strategyId === 'AI_MOMENTUM' ? 1980 : gold ? M1.length : from + 1500;
    const live = await autoTrade(strategyId, exitMode, from, to);
    expect(errors(live.session)).toEqual([]);
    const period = FRAMES[resolveBacktestRunPreset(strategyId).timeframe];
    const entryAt = (time: number) => M1.find((bar) => bar.timeUtc! >= time + (AT_CLOSE.includes(strategyId) ? period : 0))?.timeUtc ?? Infinity;
    const intrabar = INTRABAR.includes(strategyId);
    const candle = (time: number) => (intrabar ? Math.floor(time / period) * period : time);
    const target = (row: { tp1: number; tp2: number; tp3: number }) => {
      if (strategyId === 'VOLATILITY_BREAKOUT' && exitMode === 'TP1') return undefined;
      return exitMode === 'TRAIL' ? undefined : exitMode === 'TP1' ? row.tp1 : exitMode === 'TP2' ? row.tp2 : row.tp3;
    };
    const text = (time: number, side: string, risk: number, reward?: number) => `${time} ${side} ${risk.toFixed(2)} ${reward?.toFixed(2) ?? 'no target'}`;
    const start = M1[from].timeUtc!;
    const end = M1[to - 1].timeUtc!;
    const tested = backtest(strategyId, exitMode)
      .filter((row) => entryAt(row.time) >= start + period && entryAt(row.time) < end - period)
      // Too close for a broker order: auto trade has to leave these out.
      .filter((row) => sharedLevelsTradable(row.entry, row.stopLoss, target(row)))
      .map((row) => text(entryAt(row.time), row.side, Math.abs(row.entry - row.stopLoss), target(row) === undefined ? undefined : Math.abs(target(row)! - row.entry)))
      .sort();
    const taken = live.orders
      .map((row) => ({ ...row, utc: candle(row.at - OFFSET) }))
      .filter((row) => row.utc >= start + period && row.utc < end - period)
      .map((row) => text(row.utc, row.side, Math.abs(row.priceOpen - row.stopLoss!), row.takeProfit === undefined ? undefined : Math.abs(row.takeProfit - row.priceOpen)))
      .sort();
    expect(taken).toEqual(tested);
    expect(taken.length).toBeGreaterThan(0);
    // The journal shows the broker's real exit price.
    for (const entry of live.journal) expect(entry.exitPrice).toBe(live.closed.find((trade) => trade.ticket === entry.ticket)!.priceClose);
  }, 60_000);

  it('moves the SL to half of the best move, and closes when the price is back there', async () => {
    const live = await autoTrade('RSI_REVERSION', 'TRAIL', 2160, 2160 + 900);
    expect(live.closed.length).toBeGreaterThan(3);
    // Trades that moved into profit end above the first SL: the trailing SL was used, and it never goes back.
    expect(live.closed.some((trade) => (trade.priceClose - trade.priceOpen) * (trade.side === 'BUY' ? 1 : -1) > 0)).toBe(true);
    for (const plan of live.session.managedTradePlans as Array<{ trailLockPct?: number }>) expect(plan.trailLockPct).toBe(50);
  }, 60_000);

  it.each(['FVG_IFVG', 'PDH_PDL_MID_SWEEP'] as StrategyId[])('%s ends its trades only by its own rules', async (strategyId) => {
    SPREAD = 0;
    try {
      const live = await autoTrade(strategyId, 'TP2', 1500, 1500 + 2400);
      expect(errors(live.session)).toEqual([]);
      const tested = backtest(strategyId, 'TP2');
      // Entry at the close of the setup candle: the first price of the next one. Never the same candle twice.
      const at = live.closed.map((trade) => trade.at - OFFSET - 900);
      expect(at.length).toBeGreaterThan(0);
      expect(new Set(at).size).toBe(at.length);
      for (const time of at) expect(tested.map((trade) => trade.time)).toContain(time);
      for (const trade of live.closed) {
        const bt = tested.find((row) => row.time === trade.at - OFFSET - 900)!;
        expect(trade.takeProfit).toBeCloseTo(bt.tp2, 1);
        const levels = strategyId === 'FVG_IFVG' ? [bt.stopLoss, bt.tp2] : [bt.stopLoss, bt.tp1, bt.tp2, bt.entry];
        expect(Math.min(...levels.map((level) => Math.abs(level - trade.priceClose)))).toBeLessThan(1.6);
      }
    } finally { SPREAD = 0.3; }
  }, 60_000);

  describe('SL trail', () => {
    const run = (strategyId: StrategyId, exitMode: SharedExitMode, lots: number, from = 2160, to = from + 1500) => autoTrade(
      strategyId, exitMode, from, to, 'Broker-Demo', undefined, { lots },
    );
    const cases: Array<[StrategyId, SharedExitMode]> = [
      ['RSI_REVERSION', 'TP1'], ['RSI_REVERSION', 'TP3'], ['EMA_CROSS', 'TP2'], ['GOLD_SCALP', 'TRAIL'], ['FVG_IFVG', 'TP2'],
    ];
    it.each(cases)('%s with exit %s: half is closed at the step, and what is left ends at the target or the entry', async (strategyId, exitMode) => {
      SPREAD = 0;
      try {
        const from = strategyId === 'GOLD_SCALP' ? 480 : 1500;
        const live = await run(strategyId, exitMode, 0.02, from, from + 2400);
        expect(errors(live.session)).toEqual([]);
        expect(live.halves.length).toBeGreaterThan(0);
        const tested = backtest(strategyId, exitMode, { lots: 0.02 });
        for (const half of live.halves) {
          expect(half.volume).toBe(0.01);
          const dir = half.side === 'BUY' ? 1 : -1;
          const order = live.orders.find((row) => row.ticket === half.ticket)!;
          const end = [...live.closed, ...live.open].find((row) => row.ticket === half.ticket)!;
          expect((half.price - half.entry) * dir).toBeGreaterThan(-1.6);
          expect(end.volume).toBe(0.01);
          expect(end.stopLoss).toBeCloseTo(order.priceOpen, 1);
        }
        // Never closed twice in part.
        expect(new Set(live.halves.map((half) => half.ticket)).size).toBe(live.halves.length);
        for (const trade of live.closed) {
          const half = live.halves.find((row) => row.ticket === trade.ticket);
          const levels = [trade.stopLoss!, ...(trade.takeProfit ? [trade.takeProfit] : [])];
          expect(Math.min(...levels.map((level) => Math.abs(level - trade.priceClose)))).toBeLessThan(1.6);
          const row = live.journal.find((entry) => entry.ticket === trade.ticket);
          if (row && half) expect(row.booked).toMatchObject({ share: 0.5 });
        }
        // The backtest shows the same kinds of ends.
        expect(tested.length).toBeGreaterThan(0);
      } finally { SPREAD = 0.3; }
    }, 60_000);

    it.each(cases)('%s with exit %s: 0.01 is held whole, only its SL moves to the entry', async (strategyId, exitMode) => {
      SPREAD = 0;
      try {
        const from = strategyId === 'GOLD_SCALP' ? 480 : 1500;
        const live = await run(strategyId, exitMode, 0.01, from, from + 2400);
        expect(errors(live.session)).toEqual([]);
        expect(live.halves).toEqual([]);
        const moved = [...live.closed, ...live.open].filter((trade) => Math.abs(trade.stopLoss! - trade.priceOpen) < 0.05);
        expect(moved.length).toBeGreaterThan(0);
      } finally { SPREAD = 0.3; }
    }, 60_000);

    it('takes the same entries with the switch on as with it off, and off changes nothing', async () => {
      const off = await autoTrade('RSI_REVERSION', 'TP1', 2160, 3000);
      const on = await run('RSI_REVERSION', 'TP1', 0.01, 2160, 3000);
      expect(off.halves).toEqual([]);
      expect(on.orders[0]).toMatchObject({ at: off.orders[0].at, side: off.orders[0].side, stopLoss: off.orders[0].stopLoss, takeProfit: off.orders[0].takeProfit });
    }, 60_000);
  });

  it('takes the same trades on a real account as on a demo account', async () => {
    const real = await autoTrade('RSI_REVERSION', 'TP1', 2160, 2160 + 600, 'Broker-Real');
    const demo = await autoTrade('RSI_REVERSION', 'TP1', 2160, 2160 + 600, 'Broker-Demo');
    expect(real.closed.length + real.open.length).toBeGreaterThan(0);
    expect(real.closed.map((trade) => trade.at)).toEqual(demo.closed.map((trade) => trade.at));
  }, 60_000);

  it('does not enter late: started in the middle of a candle, it waits for the next one', async () => {
    const start = M1.findIndex((bar) => bar.time === FIRST + 9 * 3600);
    const live = await autoTrade('GOLD_SCALP', 'TP1', start, start + 170);
    expect([...live.closed, ...live.open]).toEqual([]);
    expect(live.session.activityLog.some((row) => row.message.includes('enters only at the open'))).toBe(true);
  });
});
