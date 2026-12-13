import { getPipSize } from '../candlestick-strategies/core/pip-calculation.util';
import { priceDigits } from './chart-trade-levels.util';
import {
  istCalendarDate,
  istClockParts,
  isIstMarketWeekend,
  SessionBreakoutIstWindow,
  sessionBreakoutIstWindows,
  SessionBreakoutSlot,
} from './strategy-ist-calendar.util';
import { BacktestTrade, PriceBar, StrategyParams, TradeSignal } from './strategy.types';

export interface XauusdSessionBreakoutParams {
  /** Max SL distance in price from entry (after session extreme cap). */
  maxSlPoints: number;
  /** TP distances in price (from pip targets). */
  takeProfitPoints: number;
  takeProfit2Points: number;
  takeProfit3Points: number;
  tp1Pips: number;
  tp2Pips: number;
  tp3Pips: number;
  maxSlPips: number;
}

export interface XauusdSessionBreakoutSetup {
  side: 'BUY' | 'SELL';
  session: SessionBreakoutSlot;
  signalTime: number;
  entryTime: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  rangeHigh: number;
  rangeLow: number;
  rangeTime: number;
  reason: string;
}

interface SessionRange {
  slot: SessionBreakoutSlot;
  high: number;
  low: number;
  rangeTime: number;
  rangeIndex: number;
}

interface PendingStop {
  session: SessionBreakoutSlot;
  side: 'BUY' | 'SELL';
  stop: number;
  rangeHigh: number;
  rangeLow: number;
}

function roundPx(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

/**
 * Max SL cap = `stopLossPoints` in **price** (Pine: 10 points on XAU).
 * Take-profit fields = **pips** (100 / 150 / 200 → 10 / 15 / 20 price on XAU).
 */
export function resolveXauusdSessionBreakoutParams(
  params: StrategyParams | Record<string, number>,
  symbol = 'XAUUSD',
): XauusdSessionBreakoutParams {
  const pip = getPipSize(symbol);
  const read = (key: keyof StrategyParams, fallback: number) => {
    const value = params[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  const maxSlPoints = Math.max(0.1, read('stopLossPoints', 10));
  const tp1Pips = Math.max(1, read('takeProfitPoints', 100));
  const tp2Pips = Math.max(1, read('takeProfit2Points', 150));
  const tp3Pips = Math.max(1, read('takeProfit3Points', 200));
  const toPrice = (pips: number) => Math.max(pip, pips * pip);
  return {
    maxSlPoints,
    maxSlPips: Math.round(maxSlPoints / pip),
    tp1Pips,
    tp2Pips,
    tp3Pips,
    takeProfitPoints: toPrice(tp1Pips),
    takeProfit2Points: toPrice(tp2Pips),
    takeProfit3Points: toPrice(tp3Pips),
  };
}

function barMatchesWindow(barTime: number, window: SessionBreakoutIstWindow): boolean {
  const clock = istClockParts(barTime);
  return clock.hour === window.hour && clock.minute === window.minute;
}

function firstStopHit(bar: PriceBar, pending: PendingStop[]): PendingStop | null {
  const buyStops = pending.filter((row) => row.side === 'BUY' && bar.high >= row.stop);
  const sellStops = pending.filter((row) => row.side === 'SELL' && bar.low <= row.stop);
  if (!buyStops.length && !sellStops.length) return null;
  if (buyStops.length && !sellStops.length) {
    return buyStops.reduce((best, row) => (row.stop < best.stop ? row : best), buyStops[0]);
  }
  if (sellStops.length && !buyStops.length) {
    return sellStops.reduce((best, row) => (row.stop > best.stop ? row : best), sellStops[0]);
  }

  const bullishPath = bar.close >= bar.open;
  const sequence = bullishPath
    ? [
      { edge: bar.open, kind: 'open' as const },
      { edge: bar.low, kind: 'low' as const },
      { edge: bar.high, kind: 'high' as const },
      { edge: bar.close, kind: 'close' as const },
    ]
    : [
      { edge: bar.open, kind: 'open' as const },
      { edge: bar.high, kind: 'high' as const },
      { edge: bar.low, kind: 'low' as const },
      { edge: bar.close, kind: 'close' as const },
    ];

  let first: PendingStop | null = null;
  let firstDistance = Infinity;
  for (let leg = 0; leg < sequence.length - 1; leg += 1) {
    const from = sequence[leg].edge;
    const to = sequence[leg + 1].edge;
    const rising = to >= from;
    for (const order of [...buyStops, ...sellStops]) {
      if (order.side === 'BUY') {
        if (!rising || from >= order.stop) continue;
        if (to < order.stop) continue;
        const dist = order.stop - from;
        if (dist < firstDistance) {
          firstDistance = dist;
          first = order;
        }
      } else if (to <= order.stop && from > order.stop && !rising) {
        const dist = from - order.stop;
        if (dist < firstDistance) {
          firstDistance = dist;
          first = order;
        }
      } else if (rising && from <= order.stop && to >= order.stop) {
        const dist = order.stop - from;
        if (dist < firstDistance) {
          firstDistance = dist;
          first = order;
        }
      }
    }
  }
  return first ?? buyStops[0] ?? sellStops[0];
}

function buildLevels(
  symbol: string,
  side: 'BUY' | 'SELL',
  entry: number,
  candleExtreme: number,
  params: XauusdSessionBreakoutParams,
): { entry: number; stopLoss: number; takeProfit1: number; takeProfit2: number; takeProfit3: number; risk: number } | null {
  const entryPx = roundPx(symbol, entry);
  const cappedStop = side === 'BUY'
    ? Math.max(candleExtreme, entryPx - params.maxSlPoints)
    : Math.min(candleExtreme, entryPx + params.maxSlPoints);
  const stopPx = roundPx(symbol, cappedStop);
  const risk = side === 'BUY' ? entryPx - stopPx : stopPx - entryPx;
  if (!(risk > 0)) return null;
  const dir = side === 'BUY' ? 1 : -1;
  return {
    entry: entryPx,
    stopLoss: stopPx,
    takeProfit1: roundPx(symbol, entryPx + dir * params.takeProfitPoints),
    takeProfit2: roundPx(symbol, entryPx + dir * params.takeProfit2Points),
    takeProfit3: roundPx(symbol, entryPx + dir * params.takeProfit3Points),
    risk,
  };
}

export type SessionBreakoutSimOutcome = {
  exit: 'STOP_LOSS' | 'TARGET_1' | 'TARGET_2' | 'TARGET_3' | 'OPEN';
  exitPrice: number;
  exitTime: number;
  tp1Hit: boolean;
  tp2Hit: boolean;
  tp3Hit: boolean;
};

/** Fixed SL from entry bar (inclusive); no peak trail — matches live/Pine session logic. */
export function simulateXauusdSessionBreakoutExit(
  setup: {
    side: 'BUY' | 'SELL';
    entry: number;
    stopLoss: number;
    tp1: number;
    tp2: number;
    tp3: number;
    time: number;
  },
  bars: PriceBar[],
  mode: 'LADDER' | 'TP1' | 'TP2' | 'TP3' = 'LADDER',
): SessionBreakoutSimOutcome {
  const hits = { tp1Hit: false, tp2Hit: false, tp3Hit: false };
  const start = bars.findIndex((bar) => bar.time >= setup.time);
  if (start < 0) {
    const last = bars.at(-1);
    return { exit: 'OPEN', exitPrice: setup.entry, exitTime: last?.time ?? setup.time, ...hits };
  }

  const markTps = (bar: PriceBar) => {
    if (setup.side === 'BUY') {
      if (bar.high >= setup.tp1) hits.tp1Hit = true;
      if (bar.high >= setup.tp2) hits.tp2Hit = true;
      if (bar.high >= setup.tp3) hits.tp3Hit = true;
    } else {
      if (bar.low <= setup.tp1) hits.tp1Hit = true;
      if (bar.low <= setup.tp2) hits.tp2Hit = true;
      if (bar.low <= setup.tp3) hits.tp3Hit = true;
    }
  };

  const fixedTarget = mode === 'TP1'
    ? { price: setup.tp1, exit: 'TARGET_1' as const }
    : mode === 'TP2'
      ? { price: setup.tp2, exit: 'TARGET_2' as const }
      : mode === 'TP3'
        ? { price: setup.tp3, exit: 'TARGET_3' as const }
        : null;

  for (let i = start; i < bars.length; i += 1) {
    const bar = bars[i];
    const slHit = setup.side === 'BUY' ? bar.low <= setup.stopLoss : bar.high >= setup.stopLoss;
    if (slHit) {
      markTps(bar);
      return { exit: 'STOP_LOSS', exitPrice: setup.stopLoss, exitTime: bar.time, ...hits };
    }
    markTps(bar);
    if (fixedTarget) {
      const tpHit = setup.side === 'BUY'
        ? bar.high >= fixedTarget.price
        : bar.low <= fixedTarget.price;
      if (tpHit) {
        return { exit: fixedTarget.exit, exitPrice: fixedTarget.price, exitTime: bar.time, ...hits };
      }
    } else if (hits.tp3Hit) {
      return { exit: 'TARGET_3', exitPrice: setup.tp3, exitTime: bar.time, ...hits };
    }
  }

  const last = bars[bars.length - 1];
  return { exit: 'OPEN', exitPrice: last.close, exitTime: last.time, ...hits };
}

/** Ladder report: credit highest TP touched; only count SL when flat stop (not gap fill). */
export function sessionBreakoutLadderGrossPoints(
  setup: Pick<XauusdSessionBreakoutSetup, 'side' | 'entryPrice' | 'stopLoss' | 'takeProfit1' | 'takeProfit2' | 'takeProfit3'>,
  outcome: SessionBreakoutSimOutcome,
): number {
  const dir = setup.side === 'BUY' ? 1 : -1;
  const pts = (price: number) => Math.round((price - setup.entryPrice) * dir * 100) / 100;
  const flatStop =
    outcome.exit === 'STOP_LOSS' && Math.abs(outcome.exitPrice - setup.stopLoss) < 0.05;
  if (flatStop) {
    if (outcome.tp3Hit) return pts(setup.takeProfit3);
    if (outcome.tp2Hit) return pts(setup.takeProfit2);
    if (outcome.tp1Hit) return pts(setup.takeProfit1);
    return pts(outcome.exitPrice);
  }
  if (outcome.exit === 'TARGET_3' || outcome.tp3Hit) return pts(setup.takeProfit3);
  if (outcome.exit === 'TARGET_2' || outcome.tp2Hit) return pts(setup.takeProfit2);
  if (outcome.exit === 'TARGET_1' || outcome.tp1Hit) return pts(setup.takeProfit1);
  if (outcome.exit === 'STOP_LOSS' || outcome.exit === 'OPEN') return pts(outcome.exitPrice);
  return pts(outcome.exitPrice);
}

function positionFlatTime(
  bars: PriceBar[],
  fromIndex: number,
  side: 'BUY' | 'SELL',
  sl: number,
  tps: [number, number, number],
): number {
  const entryTime = bars[fromIndex]?.time ?? 0;
  const outcome = simulateXauusdSessionBreakoutExit(
    {
      side,
      entry: bars[fromIndex]?.close ?? sl,
      stopLoss: sl,
      tp1: tps[0],
      tp2: tps[1],
      tp3: tps[2],
      time: entryTime,
    },
    bars,
    'LADDER',
  );
  return outcome.exitTime;
}

function sessionLabel(slot: SessionBreakoutSlot, windows: SessionBreakoutIstWindow[]): string {
  const row = windows.find((window) => window.slot === slot);
  if (!row) return slot;
  const hh = String(row.hour).padStart(2, '0');
  const mm = String(row.minute).padStart(2, '0');
  return `${hh}:${mm} IST`;
}

export function scanXauusdSessionBreakoutSetups(
  bars: PriceBar[],
  paramsInput: StrategyParams,
  symbol = 'XAUUSD',
): XauusdSessionBreakoutSetup[] {
  if (bars.length < 2) return [];
  const params = resolveXauusdSessionBreakoutParams(paramsInput, symbol);
  const byDay = new Map<string, number[]>();
  for (let i = 0; i < bars.length; i += 1) {
    if (isIstMarketWeekend(bars[i].time)) continue;
    const day = istCalendarDate(bars[i].time);
    const bucket = byDay.get(day) ?? [];
    bucket.push(i);
    byDay.set(day, bucket);
  }

  const setups: XauusdSessionBreakoutSetup[] = [];
  let busyUntilTime = -1;

  for (const day of [...byDay.keys()].sort()) {
    const indices = byDay.get(day)!;
    const month = istClockParts(bars[indices[0]].time).month;
    const windows = sessionBreakoutIstWindows(month);
    const ranges = new Map<SessionBreakoutSlot, SessionRange>();
    let tradedMorning = false;
    let tradedAfternoon = false;

    for (const i of indices) {
      const bar = bars[i];
      for (const window of windows) {
        if (!barMatchesWindow(bar.time, window)) continue;
        if (ranges.has(window.slot)) continue;
        ranges.set(window.slot, {
          slot: window.slot,
          high: bar.high,
          low: bar.low,
          rangeTime: bar.time,
          rangeIndex: i,
        });
      }
    }

    for (const i of indices) {
      const bar = bars[i];
      if (bar.time <= busyUntilTime) continue;

      const pending: PendingStop[] = [];
      const morning = ranges.get('morning');
      const afternoon = ranges.get('afternoon');
      if (morning && i > morning.rangeIndex && !tradedMorning) {
        pending.push({
          session: 'morning',
          side: 'BUY',
          stop: morning.high,
          rangeHigh: morning.high,
          rangeLow: morning.low,
        });
        pending.push({
          session: 'morning',
          side: 'SELL',
          stop: morning.low,
          rangeHigh: morning.high,
          rangeLow: morning.low,
        });
      }
      if (afternoon && i > afternoon.rangeIndex && !tradedAfternoon) {
        pending.push({
          session: 'afternoon',
          side: 'BUY',
          stop: afternoon.high,
          rangeHigh: afternoon.high,
          rangeLow: afternoon.low,
        });
        pending.push({
          session: 'afternoon',
          side: 'SELL',
          stop: afternoon.low,
          rangeHigh: afternoon.high,
          rangeLow: afternoon.low,
        });
      }
      if (!pending.length) continue;

      const filled = firstStopHit(bar, pending);
      if (!filled) continue;

      const candleExtreme = filled.side === 'BUY' ? filled.rangeLow : filled.rangeHigh;
      const levels = buildLevels(symbol, filled.side, filled.stop, candleExtreme, params);
      if (!levels) continue;

      const label = sessionLabel(filled.session, windows);
      const pattern = filled.side === 'BUY' ? `${label} HIGH BREAK` : `${label} LOW BREAK`;
      setups.push({
        side: filled.side,
        session: filled.session,
        signalTime: bar.time,
        entryTime: bar.time,
        entryPrice: levels.entry,
        stopLoss: levels.stopLoss,
        takeProfit1: levels.takeProfit1,
        takeProfit2: levels.takeProfit2,
        takeProfit3: levels.takeProfit3,
        rangeHigh: filled.rangeHigh,
        rangeLow: filled.rangeLow,
        rangeTime: filled.session === 'morning' ? morning!.rangeTime : afternoon!.rangeTime,
        reason: `${filled.side} ${pattern}. SL capped at ${params.maxSlPoints} price (${params.maxSlPips} pips); TP ${params.tp1Pips}/${params.tp2Pips}/${params.tp3Pips} pips.`,
      });

      if (filled.session === 'morning') tradedMorning = true;
      else tradedAfternoon = true;

      busyUntilTime = positionFlatTime(
        bars,
        i,
        filled.side,
        levels.stopLoss,
        [levels.takeProfit1, levels.takeProfit2, levels.takeProfit3],
      );
    }
  }

  return setups.sort((a, b) => a.entryTime - b.entryTime);
}

export function simulateXauusdSessionBreakoutTrades(
  bars: PriceBar[],
  setups: XauusdSessionBreakoutSetup[],
): BacktestTrade[] {
  return setups.map((setup) => {
    const start = bars.findIndex((bar) => bar.time >= setup.entryTime);
    const exitTime = positionFlatTime(
      bars,
      Math.max(start, 0),
      setup.side,
      setup.stopLoss,
      [setup.takeProfit1, setup.takeProfit2, setup.takeProfit3],
    );
    const exitBar = bars.find((bar) => bar.time === exitTime);
    let exitPrice = setup.entryPrice;
    if (exitBar) {
      const slHit = setup.side === 'BUY' ? exitBar.low <= setup.stopLoss : exitBar.high >= setup.stopLoss;
      if (slHit) exitPrice = setup.stopLoss;
      else if (setup.side === 'BUY' && exitBar.high >= setup.takeProfit3) exitPrice = setup.takeProfit3;
      else if (setup.side === 'SELL' && exitBar.low <= setup.takeProfit3) exitPrice = setup.takeProfit3;
      else exitPrice = exitBar.close;
    }
    const points = setup.side === 'BUY' ? exitPrice - setup.entryPrice : setup.entryPrice - exitPrice;
    return {
      side: setup.side,
      entryTime: setup.entryTime,
      entryPrice: setup.entryPrice,
      exitTime,
      exitPrice,
      points,
    };
  });
}

export function evaluateXauusdSessionBreakoutLive(input: {
  symbol: string;
  params: StrategyParams;
  bars: PriceBar[];
  timeframeMinutes?: number;
}): {
  signal: TradeSignal;
  note?: string;
  entryPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
  takeProfit1?: number;
  takeProfit2?: number;
  takeProfit3?: number;
  alertKey?: string;
} {
  const tf = input.timeframeMinutes ?? 15;
  if (tf !== 15) {
    return { signal: 'HOLD', note: 'Session Breakout PRO requires the M15 chart (15-minute candles).' };
  }
  if (input.bars.length < 32) {
    return { signal: 'HOLD', note: 'Session Breakout PRO is waiting for IST session candles on M15.' };
  }
  const setups = scanXauusdSessionBreakoutSetups(input.bars, input.params, input.symbol);
  const lastBarTime = input.bars.at(-1)?.time ?? 0;
  const last = [...setups].reverse().find((setup) => setup.entryTime === lastBarTime);
  if (!last) {
    const month = istClockParts(lastBarTime).month;
    const windows = sessionBreakoutIstWindows(month);
    const labels = windows.map((w) => sessionLabel(w.slot, windows)).join(' & ');
    return { signal: 'HOLD', note: `No M15 session breakout on the latest candle. Daily boxes: ${labels}.` };
  }
  const day = istCalendarDate(last.entryTime);
  return {
    signal: last.side,
    alertKey: `XAUUSD_SESSION_BREAKOUT:${day}:${last.session}:${last.side}:${last.entryTime}`,
    note: last.reason,
    entryPrice: last.entryPrice,
    stopLoss: last.stopLoss,
    takeProfit: last.takeProfit1,
    takeProfit1: last.takeProfit1,
    takeProfit2: last.takeProfit2,
    takeProfit3: last.takeProfit3,
  };
}