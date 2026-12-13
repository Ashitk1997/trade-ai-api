import { priceDigits } from './chart-trade-levels.util';
import { BacktestTrade, LiveSignalEvaluation, PriceBar, StrategyParams, TradeSignal } from './strategy.types';

export interface RangeTradingParams {
  rangeLookback: number;
  atrPeriod: number;
  rangeMinAtr: number;
  rangeMaxAtr: number;
  boundaryToleranceAtr: number;
  minTouchSeparation: number;
  minSupportTouches: number;
  minResistanceTouches: number;
  minWickRatio: number;
  minBodyRatio: number;
  minRewardMultiple: number;
  slBufferAtr: number;
  breakoutBufferAtr: number;
  maxTradesPerZone: number;
  maxSpreadPoints: number;
  rangeExpiryBars: number;
  initialLot: number;
}

export type RangeZoneLifecycle = 'ACTIVE' | 'INVALIDATED' | 'EXPIRED';

export interface RangeTradingZone {
  zoneId: string;
  support: number;
  resistance: number;
  atr: number;
  fromTime: number;
  toTime: number;
  detectedAtTime: number;
  status: RangeZoneLifecycle;
  tradesInZone: number;
}

export interface RangeTradingSetup {
  side: 'BUY' | 'SELL';
  kind: 'RANGE' | 'BREAKOUT';
  signalTime: number;
  entryTime: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  rangeHigh: number;
  rangeLow: number;
  zoneId: string;
  signalId: string;
  reason: string;
  rewardRisk: number;
}

export interface RangeTradingBacktestReport {
  totalTrades: number;
  buyTrades: number;
  sellTrades: number;
  wins: number;
  losses: number;
  winRate: number;
  netPoints: number;
  profitFactor: number;
  maxDrawdownPoints: number;
  averageRewardRisk: number;
  commissionPoints: number;
  spreadCostPoints: number;
  monthly: Array<{ month: string; trades: number; netPoints: number; winRate: number }>;
}

function roundPx(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

export function resolveRangeTradingParams(params: StrategyParams | Record<string, number>): RangeTradingParams {
  const read = (key: keyof RangeTradingParams, fallback: number) => {
    const value = params[key as keyof typeof params];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  return {
    rangeLookback: Math.max(20, Math.floor(read('rangeLookback', 40))),
    atrPeriod: Math.max(2, Math.floor(read('atrPeriod', 14))),
    rangeMinAtr: Math.max(0.5, read('rangeMinAtr', 2)),
    rangeMaxAtr: Math.max(2, read('rangeMaxAtr', 8)),
    boundaryToleranceAtr: Math.max(0.05, read('boundaryToleranceAtr', 0.25)),
    minTouchSeparation: Math.max(1, Math.floor(read('minTouchSeparation', 3))),
    minSupportTouches: Math.max(2, Math.floor(read('minSupportTouches', 2))),
    minResistanceTouches: Math.max(2, Math.floor(read('minResistanceTouches', 2))),
    minWickRatio: Math.min(0.95, Math.max(0.1, read('minWickRatio', 0.4))),
    minBodyRatio: Math.min(0.95, Math.max(0.05, read('minBodyRatio', 0.15))),
    minRewardMultiple: Math.max(1, read('minRewardMultiple', 1.5)),
    slBufferAtr: Math.max(0.05, read('slBufferAtr', 0.25)),
    breakoutBufferAtr: Math.max(0.05, read('breakoutBufferAtr', 0.25)),
    maxTradesPerZone: Math.max(1, Math.floor(read('maxTradesPerZone', 3))),
    maxSpreadPoints: Math.max(0.01, read('maxSpreadPoints', 0.5)),
    rangeExpiryBars: Math.max(10, Math.floor(read('rangeExpiryBars', 80))),
    initialLot: Math.max(0.01, read('initialLot', 0.01)),
  };
}

function wilder(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length < period || period < 1) return out;
  let sum = 0;
  for (let i = 0; i < period; i += 1) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i += 1) {
    prev = (prev * (period - 1) + values[i]) / period;
    out[i] = prev;
  }
  return out;
}

export function atrSeries(bars: PriceBar[], period: number): Array<number | null> {
  const tr = bars.map((bar, index) => {
    if (index === 0) return bar.high - bar.low;
    const prevClose = bars[index - 1].close;
    return Math.max(bar.high - bar.low, Math.abs(bar.high - prevClose), Math.abs(bar.low - prevClose));
  });
  return wilder(tr, period);
}

function candleRange(bar: PriceBar): number {
  return Math.max(bar.high - bar.low, 0.000_01);
}

function bodyRatio(bar: PriceBar): number {
  return Math.abs(bar.close - bar.open) / candleRange(bar);
}

function lowerWickRatio(bar: PriceBar): number {
  const bodyLow = Math.min(bar.open, bar.close);
  return (bodyLow - bar.low) / candleRange(bar);
}

function upperWickRatio(bar: PriceBar): number {
  const bodyHigh = Math.max(bar.open, bar.close);
  return (bar.high - bodyHigh) / candleRange(bar);
}

function touchIndices(
  bars: PriceBar[],
  level: number,
  side: 'support' | 'resistance',
  tolerance: number,
  minSeparation: number,
): number[] {
  const touches: number[] = [];
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i];
    const touched = side === 'support'
      ? bar.low <= level + tolerance
      : bar.high >= level - tolerance;
    if (!touched) continue;
    const last = touches.at(-1);
    if (last != null && i - last < minSeparation) continue;
    touches.push(i);
  }
  return touches;
}

function levelFromTouches(
  window: PriceBar[],
  side: 'support' | 'resistance',
  tolerance: number,
  minTouches: number,
  minSeparation: number,
): number | null {
  const samples = side === 'support'
    ? window.map((bar) => bar.low)
    : window.map((bar) => bar.high);
  const candidates = [...new Set(samples.map((price) => roundPx('XAUUSD', Math.round(price / tolerance) * tolerance)))];
  let best: { level: number; count: number } | null = null;
  for (const level of candidates) {
    const touches = touchIndices(window, level, side, tolerance, minSeparation);
    if (touches.length < minTouches) continue;
    if (!best || touches.length > best.count) {
      best = { level, count: touches.length };
    }
  }
  return best?.level ?? null;
}

export function detectRangeAt(
  bars: PriceBar[],
  index: number,
  atr: Array<number | null>,
  params: RangeTradingParams,
): Omit<RangeTradingZone, 'zoneId' | 'tradesInZone'> | null {
  if (index < params.rangeLookback) return null;
  const atrNow = atr[index] ?? atr[index - 1];
  if (atrNow == null || atrNow <= 0) return null;

  const window = bars.slice(index - params.rangeLookback + 1, index + 1);
  const tolerance = Math.max(atrNow * params.boundaryToleranceAtr, 0.01);
  const support = levelFromTouches(
    window,
    'support',
    tolerance,
    params.minSupportTouches,
    params.minTouchSeparation,
  );
  const resistance = levelFromTouches(
    window,
    'resistance',
    tolerance,
    params.minResistanceTouches,
    params.minTouchSeparation,
  );
  if (support == null || resistance == null || resistance <= support) return null;

  const width = resistance - support;
  if (width < params.rangeMinAtr * atrNow || width > params.rangeMaxAtr * atrNow) return null;

  return {
    support,
    resistance,
    atr: atrNow,
    fromTime: window[0].time,
    toTime: bars[index].time,
    detectedAtTime: bars[index].time,
    status: 'ACTIVE',
  };
}

function makeZoneId(support: number, resistance: number, fromTime: number): string {
  return `RZ_${fromTime}_${support.toFixed(2)}_${resistance.toFixed(2)}`;
}

function makeSignalId(zoneId: string, side: 'BUY' | 'SELL', signalTime: number): string {
  return `${zoneId}:${side}:${signalTime}`;
}

function bullishRejection(bar: PriceBar, support: number, tolerance: number, params: RangeTradingParams): boolean {
  const touched = bar.low <= support + tolerance;
  const closedAbove = bar.close > support;
  return touched && closedAbove
    && lowerWickRatio(bar) >= params.minWickRatio
    && bodyRatio(bar) >= params.minBodyRatio
    && bar.close >= bar.open;
}

function bearishRejection(bar: PriceBar, resistance: number, tolerance: number, params: RangeTradingParams): boolean {
  const touched = bar.high >= resistance - tolerance;
  const closedBelow = bar.close < resistance;
  return touched && closedBelow
    && upperWickRatio(bar) >= params.minWickRatio
    && bodyRatio(bar) >= params.minBodyRatio
    && bar.close <= bar.open;
}

function rewardRisk(side: 'BUY' | 'SELL', entry: number, stop: number, target: number): number {
  const risk = side === 'BUY' ? entry - stop : stop - entry;
  const reward = side === 'BUY' ? target - entry : entry - target;
  if (risk <= 0 || reward <= 0) return 0;
  return reward / risk;
}

function buildSetup(
  input: {
    side: 'BUY' | 'SELL';
    kind: 'RANGE' | 'BREAKOUT';
    signalBar: PriceBar;
    entryBar: PriceBar;
    zone: RangeTradingZone;
    params: RangeTradingParams;
    symbol: string;
    reason: string;
  },
): RangeTradingSetup | null {
  const { side, kind, signalBar, entryBar, zone, params, symbol, reason } = input;
  const entryPrice = roundPx(symbol, entryBar.open);
  const buffer = zone.atr * params.slBufferAtr;
  const stopLoss = side === 'BUY'
    ? roundPx(symbol, zone.support - buffer)
    : roundPx(symbol, zone.resistance + buffer);
  const takeProfit1 = side === 'BUY'
    ? roundPx(symbol, zone.resistance)
    : roundPx(symbol, zone.support);
  const rr = rewardRisk(side, entryPrice, stopLoss, takeProfit1);
  if (rr < params.minRewardMultiple) return null;

  return {
    side,
    kind,
    signalTime: signalBar.time,
    entryTime: entryBar.time,
    entryPrice,
    stopLoss,
    takeProfit1,
    takeProfit2: takeProfit1,
    takeProfit3: takeProfit1,
    rangeHigh: zone.resistance,
    rangeLow: zone.support,
    zoneId: zone.zoneId,
    signalId: makeSignalId(zone.zoneId, side, signalBar.time),
    reason,
    rewardRisk: rr,
  };
}

function exitBusyUntil(bars: PriceBar[], fromIndex: number, setup: RangeTradingSetup): number {
  for (let i = fromIndex; i < bars.length; i += 1) {
    const bar = bars[i];
    if (bar.time < setup.entryTime) continue;
    const stop = setup.side === 'BUY' ? bar.low <= setup.stopLoss : bar.high >= setup.stopLoss;
    const target = setup.side === 'BUY' ? bar.high >= setup.takeProfit1 : bar.low <= setup.takeProfit1;
    if (stop || target) return bar.time;
  }
  return bars.at(-1)?.time ?? setup.entryTime;
}

function breakoutDetected(
  bar: PriceBar,
  zone: RangeTradingZone,
  params: RangeTradingParams,
): 'BULL' | 'BEAR' | null {
  const buffer = zone.atr * params.breakoutBufferAtr;
  if (bar.close > zone.resistance + buffer) return 'BULL';
  if (bar.close < zone.support - buffer) return 'BEAR';
  return null;
}

export function scanRangeTradingSetups(
  bars: PriceBar[],
  paramsInput: StrategyParams,
  symbol = 'XAUUSD',
  spreadPoints = 0,
): RangeTradingSetup[] {
  const params = resolveRangeTradingParams(paramsInput);
  const atr = atrSeries(bars, params.atrPeriod);
  const warmup = params.rangeLookback + params.atrPeriod + 2;
  if (bars.length < warmup + 2) return [];
  if (spreadPoints > params.maxSpreadPoints) return [];

  const setups: RangeTradingSetup[] = [];
  const signalIds = new Set<string>();
  let active: RangeTradingZone | null = null;
  let busyUntil = -1;
  let openPositionUntil = -1;
  let lastTouchBar = -1;

  for (let i = warmup; i < bars.length - 1; i += 1) {
    const signalBar = bars[i];
    const entryBar = bars[i + 1];
    if (signalBar.time <= busyUntil || signalBar.time <= openPositionUntil) continue;

    const detected = detectRangeAt(bars, i, atr, params);
    if (detected) {
      const zoneId = makeZoneId(detected.support, detected.resistance, detected.fromTime);
      if (!active || active.zoneId !== zoneId) {
        active = { ...detected, zoneId, tradesInZone: 0 };
      } else {
        active.support = detected.support;
        active.resistance = detected.resistance;
        active.atr = detected.atr;
        active.toTime = detected.toTime;
        active.status = 'ACTIVE';
      }
      lastTouchBar = i;
    }

    if (!active || active.status !== 'ACTIVE') continue;

    const breakout = breakoutDetected(signalBar, active, params);
    if (breakout) {
      active = { ...active, status: 'INVALIDATED', toTime: signalBar.time };
      continue;
    }

    if (i - lastTouchBar > params.rangeExpiryBars) {
      active = { ...active, status: 'EXPIRED', toTime: signalBar.time };
      continue;
    }

    const tolerance = Math.max(active.atr * params.boundaryToleranceAtr, 0.01);
  if (active.tradesInZone >= params.maxTradesPerZone) continue;

    const tryBuy = bullishRejection(signalBar, active.support, tolerance, params);
    const trySell = bearishRejection(signalBar, active.resistance, tolerance, params);

    if (tryBuy && !trySell) {
      const setup = buildSetup({
        side: 'BUY',
        kind: 'RANGE',
        signalBar,
        entryBar,
        zone: active,
        params,
        symbol,
        reason: `Range buy: support touch + bullish rejection, close above ${active.support.toFixed(2)}.`,
      });
      if (setup && !signalIds.has(setup.signalId)) {
        setups.push(setup);
        signalIds.add(setup.signalId);
        active = { ...active, tradesInZone: active.tradesInZone + 1 };
        const done = exitBusyUntil(bars, i + 1, setup);
        busyUntil = done;
        openPositionUntil = done;
      }
      continue;
    }

    if (trySell && !tryBuy) {
      const setup = buildSetup({
        side: 'SELL',
        kind: 'RANGE',
        signalBar,
        entryBar,
        zone: active,
        params,
        symbol,
        reason: `Range sell: resistance touch + bearish rejection, close below ${active.resistance.toFixed(2)}.`,
      });
      if (setup && !signalIds.has(setup.signalId)) {
        setups.push(setup);
        signalIds.add(setup.signalId);
        active = { ...active, tradesInZone: active.tradesInZone + 1 };
        const done = exitBusyUntil(bars, i + 1, setup);
        busyUntil = done;
        openPositionUntil = done;
      }
    }
  }

  return setups;
}

export function simulateRangeTradingTrades(
  bars: PriceBar[],
  setups: RangeTradingSetup[],
): BacktestTrade[] {
  return setups.map((setup) => {
    let exitTimeAt = setup.entryTime;
    let exitPrice = setup.entryPrice;
    const start = bars.findIndex((bar) => bar.time >= setup.entryTime);
    for (let i = Math.max(start, 0); i < bars.length; i += 1) {
      const bar = bars[i];
      if (bar.time < setup.entryTime) continue;
      const stopHit = setup.side === 'BUY' ? bar.low <= setup.stopLoss : bar.high >= setup.stopLoss;
      const targetHit = setup.side === 'BUY' ? bar.high >= setup.takeProfit1 : bar.low <= setup.takeProfit1;
      if (stopHit && targetHit) {
        exitTimeAt = bar.time;
        exitPrice = setup.stopLoss;
        break;
      }
      if (stopHit || targetHit) {
        exitTimeAt = bar.time;
        exitPrice = stopHit ? setup.stopLoss : setup.takeProfit1;
        break;
      }
    }
    if (exitPrice === setup.entryPrice && bars.length > 0) {
      const last = bars.at(-1)!;
      exitTimeAt = last.time;
      exitPrice = last.close;
    }
    const points = setup.side === 'BUY' ? exitPrice - setup.entryPrice : setup.entryPrice - exitPrice;
    return {
      side: setup.side,
      entryTime: setup.entryTime,
      entryPrice: setup.entryPrice,
      exitTime: exitTimeAt,
      exitPrice,
      points,
    };
  });
}

export function latestActiveRange(
  bars: PriceBar[],
  paramsInput: StrategyParams,
): RangeTradingZone | null {
  const params = resolveRangeTradingParams(paramsInput);
  const atr = atrSeries(bars, params.atrPeriod);
  for (let i = bars.length - 1; i >= params.rangeLookback; i -= 1) {
    const detected = detectRangeAt(bars, i, atr, params);
    if (!detected) continue;
    return {
      ...detected,
      zoneId: makeZoneId(detected.support, detected.resistance, detected.fromTime),
      tradesInZone: 0,
    };
  }
  return null;
}

export function evaluateRangeTradingLive(input: {
  symbol: string;
  params: StrategyParams;
  bars: PriceBar[];
  bid: number;
  ask: number;
}): LiveSignalEvaluation {
  const params = resolveRangeTradingParams(input.params);
  const spread = Math.max(0, input.ask - input.bid);
  const needed = params.rangeLookback + params.atrPeriod + 5;
  if (input.bars.length < needed) {
    return { signal: 'HOLD', note: 'Range Trading is waiting for enough M5 candles (40-bar lookback + ATR).' };
  }
  if (spread > params.maxSpreadPoints) {
    return { signal: 'HOLD', note: `Spread ${spread.toFixed(2)} exceeds limit ${params.maxSpreadPoints.toFixed(2)}.` };
  }

  const setups = scanRangeTradingSetups(input.bars, input.params, input.symbol, spread);
  const lastClosed = input.bars.length >= 2 ? input.bars[input.bars.length - 2] : input.bars.at(-1);
  const lastBarTime = lastClosed?.time ?? 0;
  const last = [...setups].reverse().find((setup) => setup.signalTime === lastBarTime);
  if (!last) {
    const zone = latestActiveRange(input.bars, input.params);
    return {
      signal: 'HOLD',
      note: zone
        ? `Active range ${zone.support.toFixed(2)} – ${zone.resistance.toFixed(2)}. No touch+rejection on last closed candle.`
        : 'No qualifying XAUUSD range on M5.',
    };
  }
  return {
    signal: last.side as TradeSignal,
    alertKey: last.signalId,
    note: last.reason,
    entryPrice: last.entryPrice,
    stopLoss: last.stopLoss,
    takeProfit: last.takeProfit1,
    takeProfit1: last.takeProfit1,
    takeProfit2: last.takeProfit2,
    takeProfit3: last.takeProfit3,
  };
}

export function buildRangeTradingBacktestReport(
  trades: BacktestTrade[],
  setups: RangeTradingSetup[],
  options?: { spreadPoints?: number; commissionPointsPerTrade?: number },
): RangeTradingBacktestReport {
  const spread = options?.spreadPoints ?? 0.35;
  const commission = options?.commissionPointsPerTrade ?? 0.05;
  const buyTrades = trades.filter((t) => t.side === 'BUY').length;
  const sellTrades = trades.length - buyTrades;
  const wins = trades.filter((t) => t.points > 0).length;
  const losses = trades.length - wins;
  const grossWin = trades.filter((t) => t.points > 0).reduce((s, t) => s + t.points, 0);
  const grossLoss = Math.abs(trades.filter((t) => t.points <= 0).reduce((s, t) => s + t.points, 0));
  const spreadCost = trades.length * spread;
  const commissionCost = trades.length * commission;
  const netPoints = trades.reduce((s, t) => s + t.points, 0) - spreadCost - commissionCost;

  let peak = 0;
  let equity = 0;
  let maxDd = 0;
  for (const trade of [...trades].sort((a, b) => a.exitTime - b.exitTime)) {
    equity += trade.points - spread - commission;
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, peak - equity);
  }

  const monthly = new Map<string, { trades: number; net: number; wins: number }>();
  for (const trade of trades) {
    const month = new Date(trade.entryTime * 1000).toISOString().slice(0, 7);
    const row = monthly.get(month) ?? { trades: 0, net: 0, wins: 0 };
    row.trades += 1;
    row.net += trade.points - spread - commission;
    if (trade.points > 0) row.wins += 1;
    monthly.set(month, row);
  }

  const avgRr = setups.length
    ? setups.reduce((s, setup) => s + setup.rewardRisk, 0) / setups.length
    : 0;

  return {
    totalTrades: trades.length,
    buyTrades,
    sellTrades,
    wins,
    losses,
    winRate: trades.length ? (wins / trades.length) * 100 : 0,
    netPoints: roundPx('XAUUSD', netPoints),
    profitFactor: grossLoss > 0 ? roundPx('XAUUSD', grossWin / grossLoss) : grossWin > 0 ? 999 : 0,
    maxDrawdownPoints: roundPx('XAUUSD', maxDd),
    averageRewardRisk: roundPx('XAUUSD', avgRr),
    commissionPoints: roundPx('XAUUSD', commissionCost),
    spreadCostPoints: roundPx('XAUUSD', spreadCost),
    monthly: [...monthly.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, row]) => ({
        month,
        trades: row.trades,
        netPoints: roundPx('XAUUSD', row.net),
        winRate: row.trades ? (row.wins / row.trades) * 100 : 0,
      })),
  };
}
