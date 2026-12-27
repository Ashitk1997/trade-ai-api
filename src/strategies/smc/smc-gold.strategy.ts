import { MT5_TF } from '../mt5-timeframes';
import { PriceBar, StrategyParams } from '../strategy.types';
import {
  completedBars,
  confirmedBias,
  dealingRange,
  detectFairValueGaps,
  detectOrderBlocks,
  detectStructure,
  detectSweeps,
  detectSwings,
  orderBlockInvalidated,
  overlapsZone,
} from './smc-detect';
import {
  FairValueGap,
  LiquiditySweep,
  OrderBlock,
  SMC_DEFAULTS,
  SMC_PERIOD_SEC,
  SMC_TF,
  SmcBarSet,
  SmcParams,
  SmcScanResult,
  SmcSignal,
  StructureEvent,
} from './smc.types';

export function resolveSmcParams(params: StrategyParams | Record<string, number> | undefined): SmcParams {
  const source = params ?? {};
  const read = (key: keyof SmcParams, fallback: number) => {
    const value = source[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  const pipField = source.stopLossPoints ?? source.stopLossPips;
  return {
    swingLeft: Math.max(1, Math.floor(read('swingLeft', SMC_DEFAULTS.swingLeft))),
    swingRight: Math.max(1, Math.floor(read('swingRight', SMC_DEFAULTS.swingRight))),
    displacementMultiplier: read('displacementMultiplier', SMC_DEFAULTS.displacementMultiplier),
    minFvgTicks: read('minFvgTicks', SMC_DEFAULTS.minFvgTicks),
    tickSize: read('tickSize', SMC_DEFAULTS.tickSize),
    slBufferTicks: read('slBufferTicks', SMC_DEFAULTS.slBufferTicks),
    obToleranceTicks: read('obToleranceTicks', SMC_DEFAULTS.obToleranceTicks),
    maxSpreadTicks: read('maxSpreadTicks', SMC_DEFAULTS.maxSpreadTicks),
    h1SetupExpiryCandles: Math.max(1, Math.floor(read('h1SetupExpiryCandles', SMC_DEFAULTS.h1SetupExpiryCandles))),
    m5EntryExpiryCandles: Math.max(1, Math.floor(read('m5EntryExpiryCandles', SMC_DEFAULTS.m5EntryExpiryCandles))),
    stopLossPips: Math.max(0.01, typeof pipField === 'number' && Number.isFinite(pipField) ? pipField : SMC_DEFAULTS.stopLossPips),
    takeProfitPoints: Math.max(0.01, read('takeProfitPoints', SMC_DEFAULTS.takeProfitPoints)),
    takeProfit2Points: Math.max(0.01, read('takeProfit2Points', SMC_DEFAULTS.takeProfit2Points)),
  };
}

function roundToTick(price: number, tick: number): number {
  if (tick <= 0) return price;
  const digits = Math.max(0, Math.round(-Math.log10(tick)));
  const factor = 10 ** Math.min(8, digits);
  return Math.round(price * factor) / factor;
}

/** XAUUSD: stopLossPoints is the price distance. 10 points → 10.00 away from entry. */
export function smcGoldStopDistance(params: StrategyParams | Record<string, number> | undefined): number {
  const source = params ?? {};
  const raw = source.stopLossPoints ?? source.stopLossPips ?? SMC_DEFAULTS.stopLossPips;
  return Math.max(0.01, typeof raw === 'number' && Number.isFinite(raw) ? raw : SMC_DEFAULTS.stopLossPips);
}

export function smcGoldTakeProfit1Distance(params: StrategyParams | Record<string, number> | undefined): number {
  const source = params ?? {};
  const tp1 = source.takeProfitPoints ?? SMC_DEFAULTS.takeProfitPoints;
  return Math.max(0.01, typeof tp1 === 'number' && Number.isFinite(tp1) ? tp1 : SMC_DEFAULTS.takeProfitPoints);
}

export function smcGoldTakeProfitDistance(params: StrategyParams | Record<string, number> | undefined): number {
  const source = params ?? {};
  const tp2 = source.takeProfit2Points ?? SMC_DEFAULTS.takeProfit2Points;
  if (typeof tp2 === 'number' && Number.isFinite(tp2) && tp2 > 0) return tp2;
  return SMC_DEFAULTS.takeProfit2Points;
}

function smcExitPrices(
  side: 'BUY' | 'SELL',
  entryPrice: number,
  params: SmcParams,
): { stopLoss: number; takeProfit1: number; takeProfit: number } {
  const stopDistance = smcGoldStopDistance(params);
  const tp1Distance = smcGoldTakeProfit1Distance(params);
  const tp2Distance = smcGoldTakeProfitDistance(params);
  const tick = params.tickSize;
  if (side === 'BUY') {
    return {
      stopLoss: roundToTick(entryPrice - stopDistance, tick),
      takeProfit1: roundToTick(entryPrice + tp1Distance, tick),
      takeProfit: roundToTick(entryPrice + tp2Distance, tick),
    };
  }
  return {
    stopLoss: roundToTick(entryPrice + stopDistance, tick),
    takeProfit1: roundToTick(entryPrice - tp1Distance, tick),
    takeProfit: roundToTick(entryPrice - tp2Distance, tick),
  };
}

export async function loadSmcBarSet(
  load: (timeframe: number, maxBars: number) => Promise<PriceBar[]>,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<SmcBarSet> {
  const [m5, m15, h1, h4] = await Promise.all([
    load(SMC_TF.M5, 500),
    load(SMC_TF.M15, 500),
    load(SMC_TF.H1, 400),
    load(SMC_TF.H4, 300),
  ]);
  return {
    m5: completedBars(m5, SMC_PERIOD_SEC.M5, nowSec),
    m15: completedBars(m15, SMC_PERIOD_SEC.M15, nowSec),
    h1: completedBars(h1, SMC_PERIOD_SEC.H1, nowSec),
    h4: completedBars(h4, SMC_PERIOD_SEC.H4, nowSec),
  };
}

/** Bar series used to simulate TP/SL after scan (structure still uses the full multi-TF set). */
export async function resolveSmcBacktestBars(
  smcBars: SmcBarSet,
  timeframe: number,
  load: (tf: number) => Promise<PriceBar[]>,
): Promise<PriceBar[]> {
  if (timeframe === SMC_TF.M5) return smcBars.m5;
  if (timeframe === SMC_TF.M15) return smcBars.m15;
  if (timeframe === SMC_TF.H1) return smcBars.h1;
  if (timeframe === SMC_TF.H4) return smcBars.h4;
  if (timeframe === 1 || timeframe === MT5_TF.D1) return load(timeframe);
  return smcBars.m15;
}

export function scanSmcGold(bars: SmcBarSet, paramsInput?: StrategyParams | Record<string, number>): SmcScanResult {
  const params = resolveSmcParams(paramsInput);
  const h4Swings = detectSwings(bars.h4, SMC_PERIOD_SEC.H4, params.swingLeft, params.swingRight);
  const h1Swings = detectSwings(bars.h1, SMC_PERIOD_SEC.H1, params.swingLeft, params.swingRight);
  const m15Swings = detectSwings(bars.m15, SMC_PERIOD_SEC.M15, params.swingLeft, params.swingRight);
  const m5Swings = detectSwings(bars.m5, SMC_PERIOD_SEC.M5, params.swingLeft, params.swingRight);
  const h4Events = detectStructure(bars.h4, h4Swings, SMC_PERIOD_SEC.H4);
  const h1Events = detectStructure(bars.h1, h1Swings, SMC_PERIOD_SEC.H1);
  const m15Events = detectStructure(bars.m15, m15Swings, SMC_PERIOD_SEC.M15);
  const sweeps = detectSweeps(bars.h1, h1Swings, SMC_PERIOD_SEC.H1);
  const orderBlocks = detectOrderBlocks(bars.h1, h1Events, SMC_PERIOD_SEC.H1, params);
  const fvgs = detectFairValueGaps(bars.m15, SMC_PERIOD_SEC.M15, params);
  const signals = collectSignals(bars, params, {
    h4Swings,
    h4Events,
    m15Events,
    m5Swings,
    sweeps,
    orderBlocks,
    fvgs,
  });
  const lastSignal = signals.at(-1);
  const equilibrium = lastSignal
    ? dealingRange(h4Swings, lastSignal.confirmTime)
    : dealingRange(h4Swings, Number.POSITIVE_INFINITY);

  return {
    signals,
    swings: { h4: h4Swings, h1: h1Swings, m15: m15Swings, m5: m5Swings },
    events: { h4: h4Events, h1: h1Events, m15: m15Events },
    sweeps,
    orderBlocks,
    fvgs,
    equilibrium,
  };
}

function collectSignals(
  bars: SmcBarSet,
  params: SmcParams,
  ctx: {
    h4Swings: ReturnType<typeof detectSwings>;
    h4Events: StructureEvent[];
    m15Events: StructureEvent[];
    m5Swings: ReturnType<typeof detectSwings>;
    sweeps: LiquiditySweep[];
    orderBlocks: OrderBlock[];
    fvgs: FairValueGap[];
  },
): SmcSignal[] {
  const used = new Set<string>();
  const signals: SmcSignal[] = [];
  for (const fvg of ctx.fvgs) {
    if (used.has(fvg.id)) continue;
    const signal = fvg.direction === 'BULL'
      ? matchBuy(bars, params, fvg, ctx)
      : matchSell(bars, params, fvg, ctx);
    if (!signal) {
      const visible = m15RetestSignal(bars.m15, fvg, params);
      if (!visible) continue;
      used.add(fvg.id);
      signals.push(visible);
      continue;
    }
    used.add(fvg.id);
    signals.push(signal);
  }
  return signals.sort((a, b) => a.confirmTime - b.confirmTime);
}

function m15RetestSignal(bars: PriceBar[], fvg: FairValueGap, params: SmcParams): SmcSignal | undefined {
  let waited = 0;
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i];
    const closeTime = bar.time + SMC_PERIOD_SEC.M15;
    if (closeTime <= fvg.confirmTime) continue;
    waited += 1;
    if (waited > params.m5EntryExpiryCandles) return undefined;
    if (fvg.direction === 'BULL' && bar.close < fvg.lower) return undefined;
    if (fvg.direction === 'BEAR' && bar.close > fvg.upper) return undefined;
    const entered = bar.low <= fvg.upper && bar.high >= fvg.lower;
    const bullish = fvg.direction === 'BULL' && bar.close > bar.open && bar.close > fvg.midpoint;
    const bearish = fvg.direction === 'BEAR' && bar.close < bar.open && bar.close < fvg.midpoint;
    if (!entered || (!bullish && !bearish)) continue;
    const next = bars[i + 1];
    const entryPrice = next ? next.open : bar.close;
    const side = fvg.direction === 'BULL' ? 'BUY' as const : 'SELL' as const;
    const exits = smcExitPrices(side, entryPrice, params);
    return {
      side,
      confirmTime: closeTime,
      confirmIndex: i,
      entryTime: next ? next.time : closeTime,
      entryPrice: roundToTick(entryPrice, params.tickSize),
      stopLoss: exits.stopLoss,
      takeProfit1: exits.takeProfit1,
      takeProfit: exits.takeProfit,
      reason: `${side === 'BUY' ? 'Bullish' : 'Bearish'} M15 fair value gap retest. SL ${smcGoldStopDistance(params)} pts, TP1 ${smcGoldTakeProfit1Distance(params)} pts, TP2 ${smcGoldTakeProfitDistance(params)} pts.`,
      fvgId: fvg.id,
      sweepExtreme: side === 'BUY' ? bar.low : bar.high,
    };
  }
  return undefined;
}

function matchBuy(
  bars: SmcBarSet,
  params: SmcParams,
  fvg: FairValueGap,
  ctx: {
    h4Swings: ReturnType<typeof detectSwings>;
    h4Events: StructureEvent[];
    m15Events: StructureEvent[];
    m5Swings: ReturnType<typeof detectSwings>;
    sweeps: LiquiditySweep[];
    orderBlocks: OrderBlock[];
  },
): SmcSignal | undefined {
  const setup = findDirectionalSequence(ctx.m15Events, fvg, 'BULL');
  if (!setup) return undefined;
  const sweep = pickSweep(ctx.sweeps, 'SELL_SIDE', setup, params);
  if (!sweep) return undefined;
  if (!matchingBlock(ctx.orderBlocks, bars.h1, sweep, 'BULL', params)) return undefined;

  return confirmRetest({
    side: 'BUY',
    bars: bars.m15,
    fvg,
    sweep,
    swings: ctx.m5Swings,
    params,
    h4Swings: ctx.h4Swings,
    h4Events: ctx.h4Events,
    reasonPrefix: `H4 bullish BOS, H1 sell-side sweep ${sweep.extreme}, H1 bullish OB, M15 CHOCH then BOS, bullish FVG retest`,
  });
}

function matchSell(
  bars: SmcBarSet,
  params: SmcParams,
  fvg: FairValueGap,
  ctx: {
    h4Swings: ReturnType<typeof detectSwings>;
    h4Events: StructureEvent[];
    m15Events: StructureEvent[];
    m5Swings: ReturnType<typeof detectSwings>;
    sweeps: LiquiditySweep[];
    orderBlocks: OrderBlock[];
  },
): SmcSignal | undefined {
  const setup = findDirectionalSequence(ctx.m15Events, fvg, 'BEAR');
  if (!setup) return undefined;
  const sweep = pickSweep(ctx.sweeps, 'BUY_SIDE', setup, params);
  if (!sweep) return undefined;
  if (!matchingBlock(ctx.orderBlocks, bars.h1, sweep, 'BEAR', params)) return undefined;

  return confirmRetest({
    side: 'SELL',
    bars: bars.m15,
    fvg,
    sweep,
    swings: ctx.m5Swings,
    params,
    h4Swings: ctx.h4Swings,
    h4Events: ctx.h4Events,
    reasonPrefix: `H4 bearish BOS, H1 buy-side sweep ${sweep.extreme}, H1 bearish OB, M15 CHOCH then BOS, bearish FVG retest`,
  });
}

function findDirectionalSequence(events: StructureEvent[], fvg: FairValueGap, direction: 'BULL' | 'BEAR') {
  const bos = [...events].reverse().find((event) =>
    event.kind === 'BOS' && event.direction === direction && event.confirmTime <= fvg.confirmTime,
  );
  if (!bos) return undefined;
  const choch = [...events].reverse().find((event) =>
    event.kind === 'CHOCH' && event.direction === direction && event.confirmTime < bos.confirmTime,
  );
  if (!choch) return undefined;
  return { choch, bos };
}

function pickSweep(
  sweeps: LiquiditySweep[],
  direction: LiquiditySweep['direction'],
  setup: { choch: StructureEvent; bos: StructureEvent },
  params: SmcParams,
): LiquiditySweep | undefined {
  const limit = params.h1SetupExpiryCandles * SMC_PERIOD_SEC.H1;
  return [...sweeps].reverse().find((item) =>
    item.direction === direction
    && item.confirmTime < setup.choch.confirmTime
    && setup.bos.confirmTime - item.confirmTime <= limit,
  );
}

function matchingBlock(
  blocks: OrderBlock[],
  h1: PriceBar[],
  sweep: LiquiditySweep,
  direction: 'BULL' | 'BEAR',
  params: SmcParams,
): boolean {
  const tolerance = params.obToleranceTicks * params.tickSize;
  return blocks.some((item) =>
    item.direction === direction
    && item.barIndex <= sweep.barIndex
    && item.confirmTime <= sweep.confirmTime + SMC_PERIOD_SEC.H1
    && overlapsZone(sweep.extreme, item.lower, item.upper, tolerance)
    && !orderBlockInvalidated(h1, item, sweep.confirmTime, SMC_PERIOD_SEC.H1),
  );
}

function confirmRetest(input: {
  side: 'BUY' | 'SELL';
  bars: PriceBar[];
  fvg: FairValueGap;
  sweep: LiquiditySweep;
  swings: ReturnType<typeof detectSwings>;
  params: SmcParams;
  h4Swings: ReturnType<typeof detectSwings>;
  h4Events: StructureEvent[];
  reasonPrefix: string;
}): SmcSignal | undefined {
  const { side, bars, fvg, sweep, swings, params, h4Swings, h4Events } = input;
  let waited = 0;
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i];
    const closeTime = bar.time + SMC_PERIOD_SEC.M15;
    if (closeTime <= fvg.confirmTime) continue;
    waited += 1;
    if (waited > params.m5EntryExpiryCandles) return undefined;

    if (side === 'BUY' && bar.close < fvg.lower) return undefined;
    if (side === 'SELL' && bar.close > fvg.upper) return undefined;
    if (side === 'BUY' && bar.close < sweep.extreme) return undefined;
    if (side === 'SELL' && bar.close > sweep.extreme) return undefined;

    const entered = bar.low <= fvg.upper && bar.high >= fvg.lower;
    const bullishClose = bar.close > bar.open && bar.close > fvg.midpoint && bar.close >= fvg.lower;
    const bearishClose = bar.close < bar.open && bar.close < fvg.midpoint && bar.close <= fvg.upper;
    if (!entered || (side === 'BUY' ? !bullishClose : !bearishClose)) continue;

    const bias = confirmedBias(h4Events, closeTime);
    if (side === 'BUY' && bias !== 'BULL') return undefined;
    if (side === 'SELL' && bias !== 'BEAR') return undefined;
    const range = dealingRange(h4Swings, closeTime);
    if (!range) return undefined;
    if (side === 'BUY' && bar.close >= range.mid) continue;
    if (side === 'SELL' && bar.close <= range.mid) continue;

    const next = bars[i + 1];
    const entryPrice = next ? next.open : bar.close;
    const entryTime = next ? next.time : closeTime;
    const exits = smcExitPrices(side, entryPrice, params);
    const risk = side === 'BUY' ? entryPrice - exits.stopLoss : exits.stopLoss - entryPrice;
    if (!(risk > params.tickSize)) return undefined;
    return {
      side,
      confirmTime: closeTime,
      confirmIndex: i,
      entryTime,
      entryPrice: roundToTick(entryPrice, params.tickSize),
      stopLoss: exits.stopLoss,
      takeProfit1: exits.takeProfit1,
      takeProfit: exits.takeProfit,
      reason: `${input.reasonPrefix}. M15 closed ${side === 'BUY' ? 'above' : 'below'} the FVG midpoint. SL ${smcGoldStopDistance(params)} pts, TP1 ${smcGoldTakeProfit1Distance(params)} pts, TP2 ${smcGoldTakeProfitDistance(params)} pts.`,
      fvgId: fvg.id,
      sweepExtreme: sweep.extreme,
    };
  }
  return undefined;
}

function structuralStop(
  side: 'BUY' | 'SELL',
  sweepExtreme: number,
  swings: ReturnType<typeof detectSwings>,
  asOf: number,
  bars: PriceBar[],
  entryIndex: number,
): number {
  const known = swings.filter((swing) => swing.confirmTime <= asOf);
  if (side === 'BUY') {
    const swing = [...known].reverse().find((item) => item.kind === 'LOW');
    return Math.min(sweepExtreme, swing?.price ?? bars[entryIndex].low);
  }
  const swing = [...known].reverse().find((item) => item.kind === 'HIGH');
  return Math.max(sweepExtreme, swing?.price ?? bars[entryIndex].high);
}

export function latestLiveSmcSignal(
  scan: SmcScanResult,
  lastClosedM15: PriceBar | undefined,
): SmcSignal | undefined {
  if (!lastClosedM15) return undefined;
  const closeTime = lastClosedM15.time + SMC_PERIOD_SEC.M15;
  return scan.signals.find((signal) => signal.confirmTime === closeTime);
}

export function priceSmcSignal(
  signal: SmcSignal,
  quote?: { bid: number; ask: number },
  params?: SmcParams,
): SmcSignal {
  if (!quote) return signal;
  const tick = params?.tickSize ?? SMC_DEFAULTS.tickSize;
  const maxSpread = (params?.maxSpreadTicks ?? SMC_DEFAULTS.maxSpreadTicks) * tick;
  const spread = quote.ask - quote.bid;
  if (spread > maxSpread) {
    return { ...signal, entryPrice: Number.NaN, stopLoss: Number.NaN, takeProfit1: Number.NaN, takeProfit: Number.NaN, reason: `${signal.reason} Rejected: spread ${spread.toFixed(2)} exceeds the limit.` };
  }
  const entryPrice = signal.side === 'BUY' ? quote.ask : quote.bid;
  const resolved = params ?? resolveSmcParams(undefined);
  const exits = smcExitPrices(signal.side, entryPrice, resolved);
  return {
    ...signal,
    entryPrice: roundToTick(entryPrice, tick),
    stopLoss: exits.stopLoss,
    takeProfit1: exits.takeProfit1,
    takeProfit: exits.takeProfit,
    reason: signal.reason,
  };
}

/** SL is assumed first when both levels are inside one candle and no ticks are available. */
export function simulateSmcTrades(bars: PriceBar[], signals: SmcSignal[]) {
  const trades: Array<{ side: 'BUY' | 'SELL'; entryTime: number; entryPrice: number; exitTime: number; exitPrice: number; points: number }> = [];
  for (const signal of signals) {
    const start = bars.findIndex((bar) => bar.time >= signal.entryTime);
    if (start < 0) continue;
    let exitPrice = signal.entryPrice;
    let exitTime = bars[bars.length - 1].time;
    for (let i = start; i < bars.length; i += 1) {
      const bar = bars[i];
      if (signal.side === 'BUY') {
        const stopHit = bar.low <= signal.stopLoss;
        const targetHit = bar.high >= signal.takeProfit;
        if (stopHit || targetHit) {
          exitPrice = stopHit ? signal.stopLoss : signal.takeProfit;
          exitTime = bar.time;
          break;
        }
      } else {
        const stopHit = bar.high >= signal.stopLoss;
        const targetHit = bar.low <= signal.takeProfit;
        if (stopHit || targetHit) {
          exitPrice = stopHit ? signal.stopLoss : signal.takeProfit;
          exitTime = bar.time;
          break;
        }
      }
    }
    const points = signal.side === 'BUY' ? exitPrice - signal.entryPrice : signal.entryPrice - exitPrice;
    trades.push({ side: signal.side, entryTime: signal.entryTime, entryPrice: signal.entryPrice, exitTime, exitPrice, points });
  }
  return trades;
}
