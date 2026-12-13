import { istCalendarDate, istCalendarDayBefore } from './strategy-ist-calendar.util';
import { capStopLossPointsDistance } from './stop-loss-cap.util';
import { priceDigits } from './chart-trade-levels.util';
import { completedBars } from './smc/smc-detect';
import { PriceBar, StrategyParams, TradeSignal } from './strategy.types';
import { XAUUSD_MRPC_PERIOD_SEC, XAUUSD_MRPC_TF } from './xauusd-mrpc-scalp/xauusd-mrpc-scalp.types';

/** FVG entry scan runs only on closed M15 candles (matches TradingView M15). */
export const PD_FVG_SIGNAL_TF = XAUUSD_MRPC_TF.M15;
export const PD_FVG_SIGNAL_TF_SEC = XAUUSD_MRPC_PERIOD_SEC.M15;
export const PD_FVG_LIVE_M15_MAX = 2000;
export const PD_FVG_LIVE_D1_MAX = 400;

export interface PdFvgFibVpBarSet {
  m15: PriceBar[];
  d1: PriceBar[];
}

/** MetaRPC price history loader for live chart, forward-test, and auto-trade. */
export async function loadPdFvgFibVpBarSet(
  load: (timeframe: number, maxBars: number) => Promise<PriceBar[]>,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<PdFvgFibVpBarSet> {
  const [m15Raw, d1Raw] = await Promise.all([
    load(PD_FVG_SIGNAL_TF, PD_FVG_LIVE_M15_MAX),
    load(XAUUSD_MRPC_TF.D1, PD_FVG_LIVE_D1_MAX),
  ]);
  return {
    m15: barsForPdFvgScan(m15Raw, PD_FVG_SIGNAL_TF_SEC, nowSec),
    d1: completedBars(d1Raw, XAUUSD_MRPC_PERIOD_SEC.D1, nowSec),
  };
}

/**
 * Closed M15 + current forming bar so a retest on 6:00→6:15 can activate at 6:15 open before 6:30 close.
 */
export function barsForPdFvgScan(raw: PriceBar[], periodSec: number, nowSec: number): PriceBar[] {
  if (!raw.length) return [];
  const sorted = [...raw].sort((a, b) => a.time - b.time);
  const closed = completedBars(sorted, periodSec, nowSec);
  if (!closed.length) return sorted;
  const lastClosed = closed[closed.length - 1];
  const nextOpen = lastClosed.time + periodSec;
  const forming = sorted.find((bar) => bar.time === nextOpen);
  if (forming && forming.time + periodSec > nowSec) {
    return [...closed, forming];
  }
  return closed;
}

export interface PdFvgFibVpParams {
  stopLossPoints: number;
  zoneBufferPoints: number;
  minFvgPoints: number;
  fibTp1Level: number;
  fibTp2Level: number;
  fibTp3Level: number;
  vpValueAreaPct: number;
  vpBinCount: number;
  vpFilterEnabled: number;
  /** 0 = last fully closed broker D1; 1 = IST calendar yesterday (TradingView-style PDH/PDL). */
  pdDayMode: number;
  maxReentriesPerFvg: number;
  /** IST calendar day — at most one new entry per side when set to 1. */
  maxBuysPerDay: number;
  maxSellsPerDay: number;
  maxTradesPerDay: number;
  retestWindow: number;
}

const D1_PERIOD_SEC = 86_400;

export interface PdLevelContext {
  pdh: number;
  pdl: number;
  priorD1Time: number;
  profileBars: PriceBar[];
}

export interface PdFvgFibVpSetup {
  side: 'BUY' | 'SELL';
  signalTime: number;
  entryTime: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  pdh: number;
  pdl: number;
  fvgLower: number;
  fvgUpper: number;
  reentry: boolean;
  reason: string;
}

interface DailySlice {
  date: string;
  high: number;
  low: number;
  bars: PriceBar[];
}

interface VolumeProfile {
  poc: number;
  val: number;
  vah: number;
  bins: Array<{ low: number; high: number; weight: number }>;
}

interface FvgCampaign {
  side: 'BUY' | 'SELL';
  lower: number;
  upper: number;
  pdh: number;
  pdl: number;
  formedIndex: number;
  reentries: number;
  closed: boolean;
  nextEntryIndex: number;
}

function roundPx(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

export function resolvePdFvgFibVpParams(params: StrategyParams | Record<string, number>): PdFvgFibVpParams {
  const bag = params as Record<string, number>;
  const read = (key: keyof PdFvgFibVpParams, fallback: number) => {
    const value = bag[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  return {
    stopLossPoints: Math.max(0.1, read('stopLossPoints', 10)),
    zoneBufferPoints: Math.max(0, read('zoneBufferPoints', 8)),
    minFvgPoints: Math.max(0.01, read('minFvgPoints', 0.3)),
    fibTp1Level: Math.max(0.05, read('fibTp1Level', 0.786)),
    fibTp2Level: Math.max(0.05, read('fibTp2Level', 0.618)),
    fibTp3Level: Math.max(0.05, read('fibTp3Level', 0.5)),
    vpValueAreaPct: Math.min(0.95, Math.max(0.5, read('vpValueAreaPct', 0.7))),
    vpBinCount: Math.max(12, Math.floor(read('vpBinCount', 40))),
    vpFilterEnabled: read('vpFilterEnabled', 1) >= 1 ? 1 : 0,
    pdDayMode: read('pdDayMode', 1) >= 1 ? 1 : 0,
    maxReentriesPerFvg: Math.max(0, Math.floor(read('maxReentriesPerFvg', 0))),
    maxBuysPerDay: Math.max(0, Math.floor(read('maxBuysPerDay', 1))),
    maxSellsPerDay: Math.max(0, Math.floor(read('maxSellsPerDay', 1))),
    maxTradesPerDay: Math.max(1, Math.floor(read('maxTradesPerDay', 2))),
    retestWindow: Math.max(3, Math.floor(read('retestWindow', 24))),
  };
}

function d1BarOnIstDay(sorted: PriceBar[], dayYmd: string): PriceBar | null {
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    if (istCalendarDate(sorted[i].time) === dayYmd) return sorted[i];
  }
  return null;
}

/** Prior 1D candle = yesterday IST (skip back up to a week if holiday gap). */
function priorD1IstYesterdaySorted(sorted: PriceBar[], m15Time: number): PriceBar | null {
  let want = istCalendarDayBefore(istCalendarDate(m15Time));
  for (let attempt = 0; attempt < 7; attempt += 1) {
    const hit = d1BarOnIstDay(sorted, want);
    if (hit) return hit;
    want = istCalendarDayBefore(want);
  }
  return null;
}

function priorCompletedD1BarSorted(
  sorted: PriceBar[],
  m15Time: number,
  periodSec = D1_PERIOD_SEC,
): PriceBar | null {
  let prev: PriceBar | null = null;
  for (let i = 0; i < sorted.length; i += 1) {
    const open = sorted[i].time;
    const nextOpen = sorted[i + 1]?.time ?? open + periodSec;
    if (m15Time >= nextOpen) prev = sorted[i];
    else if (m15Time >= open) return prev;
  }
  return prev;
}

export function priorD1IstYesterday(d1Bars: PriceBar[], m15Time: number): PriceBar | null {
  if (!d1Bars.length) return null;
  return priorD1IstYesterdaySorted([...d1Bars].sort((a, b) => a.time - b.time), m15Time);
}

export function priorCompletedD1Bar(
  d1Bars: PriceBar[],
  m15Time: number,
  periodSec = D1_PERIOD_SEC,
): PriceBar | null {
  if (!d1Bars.length) return null;
  return priorCompletedD1BarSorted([...d1Bars].sort((a, b) => a.time - b.time), m15Time, periodSec);
}

function sliceM15ByTimeRange(bars: PriceBar[], from: number, toExclusive: number): PriceBar[] {
  if (!bars.length || toExclusive <= from) return [];
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time < from) lo = mid + 1;
    else hi = mid;
  }
  const out: PriceBar[] = [];
  for (let i = lo; i < bars.length; i += 1) {
    if (bars[i].time >= toExclusive) break;
    out.push(bars[i]);
  }
  return out;
}

/** PDH/PDL + VP profile keyed by IST calendar day — one lookup per M15 bar in scan (not O(n²)). */
function buildPdContextByDay(
  m15Bars: PriceBar[],
  d1Bars: PriceBar[] | undefined,
  pdDayMode: number,
): Map<string, PdLevelContext | null> {
  const byDay = new Map<string, PdLevelContext | null>();
  const days = new Set<string>();
  const sampleTimeByDay = new Map<string, number>();
  for (const bar of m15Bars) {
    const day = istCalendarDate(bar.time);
    days.add(day);
    if (!sampleTimeByDay.has(day)) sampleTimeByDay.set(day, bar.time);
  }

  if (d1Bars?.length) {
    const sortedD1 = [...d1Bars].sort((a, b) => a.time - b.time);
    const slices = buildDailySlices(m15Bars);
    for (const today of days) {
      const sampleTime = sampleTimeByDay.get(today) ?? 0;
      const yday = istCalendarDayBefore(today);
      const prior = pdDayMode >= 1
        ? d1BarOnIstDay(sortedD1, yday) ?? priorD1IstYesterdaySorted(sortedD1, sampleTime)
        : priorCompletedD1BarSorted(sortedD1, sampleTime);
      const m15Prior = previousDaySlice(slices, sampleTime);
      if (!prior && !m15Prior) {
        byDay.set(today, null);
        continue;
      }
      const profileBars = m15Bars.filter((bar) => istCalendarDate(bar.time) === yday);
      byDay.set(today, {
        pdh: prior?.high ?? m15Prior!.high,
        pdl: prior?.low ?? m15Prior!.low,
        priorD1Time: prior?.time ?? m15Prior!.bars[0]?.time ?? sampleTime,
        profileBars: profileBars.length ? profileBars : (m15Prior?.bars ?? []),
      });
    }
    return byDay;
  }

  const slices = buildDailySlices(m15Bars);
  for (const today of days) {
    const sampleTime = sampleTimeByDay.get(today) ?? 0;
    const prevDay = previousDaySlice(slices, sampleTime);
    if (!prevDay) {
      byDay.set(today, null);
      continue;
    }
    byDay.set(today, {
      pdh: prevDay.high,
      pdl: prevDay.low,
      priorD1Time: prevDay.bars[0]?.time ?? sampleTime,
      profileBars: prevDay.bars,
    });
  }
  return byDay;
}

let pdContextCacheKey = '';
let pdContextCacheMap: Map<string, PdLevelContext | null> | null = null;

function pdContextCacheKeyFor(m15Bars: PriceBar[], d1Bars: PriceBar[] | undefined, pdDayMode: number): string {
  const m15 = m15Bars.length
    ? `${m15Bars[0].time}-${m15Bars[m15Bars.length - 1].time}-${m15Bars.length}`
    : '0';
  const d1 = d1Bars?.length
    ? `${d1Bars[0].time}-${d1Bars[d1Bars.length - 1].time}-${d1Bars.length}`
    : '0';
  return `${m15}|${d1}|${pdDayMode}`;
}

export function resolvePdLevelContext(
  m15Bars: PriceBar[],
  m15Time: number,
  d1Bars?: PriceBar[],
  pdDayMode = 1,
): PdLevelContext | null {
  const key = pdContextCacheKeyFor(m15Bars, d1Bars, pdDayMode);
  if (pdContextCacheKey !== key || !pdContextCacheMap) {
    pdContextCacheKey = key;
    pdContextCacheMap = buildPdContextByDay(m15Bars, d1Bars, pdDayMode);
  }
  return pdContextCacheMap.get(istCalendarDate(m15Time)) ?? null;
}

function buildDailySlices(bars: PriceBar[]): DailySlice[] {
  const map = new Map<string, PriceBar[]>();
  for (const bar of bars) {
    const date = istCalendarDate(bar.time);
    const bucket = map.get(date) ?? [];
    bucket.push(bar);
    map.set(date, bucket);
  }
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, dayBars]) => {
      let high = -Infinity;
      let low = Infinity;
      for (const bar of dayBars) {
        high = Math.max(high, bar.high);
        low = Math.min(low, bar.low);
      }
      return { date, high, low, bars: dayBars.sort((x, y) => x.time - y.time) };
    });
}

function previousDaySlice(slices: DailySlice[], barTime: number): DailySlice | null {
  const today = istCalendarDate(barTime);
  const index = slices.findIndex((row) => row.date === today);
  const pivot = index >= 0 ? index - 1 : slices.findIndex((row) => row.date > today) - 1;
  for (let i = pivot; i >= 0; i -= 1) {
    if (slices[i].date < today) return slices[i];
  }
  return pivot >= 0 ? slices[pivot] : null;
}

function buildVolumeProfileBars(
  rangeHigh: number,
  rangeLow: number,
  sessionBars: PriceBar[],
  params: PdFvgFibVpParams,
): VolumeProfile | null {
  if (!(rangeHigh > rangeLow)) return null;
  const step = (rangeHigh - rangeLow) / params.vpBinCount;
  const weights = new Array(params.vpBinCount).fill(0);
  for (const bar of sessionBars) {
    const span = Math.max(bar.high - bar.low, step * 0.25);
    const start = Math.max(0, Math.floor((Math.max(bar.low, rangeLow) - rangeLow) / step));
    const end = Math.min(params.vpBinCount - 1, Math.floor((Math.min(bar.high, rangeHigh) - rangeLow) / step));
    const share = span / Math.max(end - start + 1, 1);
    for (let i = start; i <= end; i += 1) weights[i] += share;
  }
  const total = weights.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return null;
  let pocIndex = 0;
  for (let i = 1; i < weights.length; i += 1) {
    if (weights[i] > weights[pocIndex]) pocIndex = i;
  }
  const target = total * params.vpValueAreaPct;
  let lowIndex = pocIndex;
  let highIndex = pocIndex;
  let covered = weights[pocIndex];
  while (covered < target && (lowIndex > 0 || highIndex < weights.length - 1)) {
    const nextLow = lowIndex > 0 ? weights[lowIndex - 1] : -1;
    const nextHigh = highIndex < weights.length - 1 ? weights[highIndex + 1] : -1;
    if (nextHigh >= nextLow) {
      highIndex += 1;
      covered += weights[highIndex];
    } else {
      lowIndex -= 1;
      covered += weights[lowIndex];
    }
  }
  const center = (idx: number) => roundPx('XAUUSD', rangeLow + (idx + 0.5) * step);
  const bins = weights.map((weight, idx) => ({
    low: rangeLow + idx * step,
    high: rangeLow + (idx + 1) * step,
    weight,
  }));
  return {
    poc: center(pocIndex),
    val: rangeLow + lowIndex * step,
    vah: rangeLow + (highIndex + 1) * step,
    bins,
  };
}

function densityAt(profile: VolumeProfile, price: number): number {
  const hit = profile.bins.find((bin) => price >= bin.low && price < bin.high);
  return hit?.weight ?? 0;
}

export function targetAchievableByVolumeProfile(
  side: 'BUY' | 'SELL',
  entry: number,
  tp3: number,
  profile: VolumeProfile,
): boolean {
  if (side === 'SELL') {
    if (!(tp3 < entry)) return false;
    if (tp3 <= profile.val) return true;
    const atTarget = densityAt(profile, tp3);
    const atPoc = densityAt(profile, profile.poc);
    return tp3 < profile.poc && atTarget <= atPoc * 0.9;
  }
  if (!(tp3 > entry)) return false;
  if (tp3 >= profile.vah) return true;
  const atTarget = densityAt(profile, tp3);
  const atPoc = densityAt(profile, profile.poc);
  return tp3 > profile.poc && atTarget <= atPoc * 0.9;
}

/** SELL uses fibTp1/2/3 down from PDH; BUY uses the mirrored ladder up toward PDH (same TV 0–1 scale). */
function buyFibRatios(params: PdFvgFibVpParams): [number, number, number] {
  const r1 = 1 - params.fibTp2Level;
  const r2 = params.fibTp2Level;
  const r3 = params.fibTp1Level;
  return [r1, r2, r3].sort((a, b) => a - b) as [number, number, number];
}

/** TradingView: 0 = PDL, 1 = PDH. SELL TP1/2/3 = 78.6% / 61.8% / 50% of range (high→low). */
export function fibTargets(
  symbol: string,
  side: 'BUY' | 'SELL',
  entry: number,
  pdl: number,
  pdh: number,
  params: PdFvgFibVpParams,
): { stopLoss: number; takeProfit1: number; takeProfit2: number; takeProfit3: number } | null {
  const move = Math.max(pdh - pdl, 0.01);
  const entryPx = roundPx(symbol, entry);
  const slPts = capStopLossPointsDistance(params.stopLossPoints);
  const stopLoss = side === 'BUY' ? roundPx(symbol, entryPx - slPts) : roundPx(symbol, entryPx + slPts);

  if (side === 'SELL') {
    const r3 = params.fibTp3Level > 0.01 ? params.fibTp3Level : 0;
    const takeProfit1 = roundPx(symbol, pdl + move * params.fibTp1Level);
    const takeProfit2 = roundPx(symbol, pdl + move * params.fibTp2Level);
    const takeProfit3 = roundPx(symbol, r3 <= 0.01 ? pdl : pdl + move * r3);
    if (entryPx <= takeProfit1 + 0.005) return null;
    if (entryPx <= takeProfit3 + 0.005) return null;
    return { stopLoss, takeProfit1, takeProfit2, takeProfit3 };
  }

  const [br1, br2, br3] = buyFibRatios(params);
  const takeProfit1 = roundPx(symbol, pdl + move * br1);
  const takeProfit2 = roundPx(symbol, pdl + move * br2);
  const takeProfit3 = roundPx(
    symbol,
    params.fibTp3Level <= 0.01 ? pdh : pdl + move * br3,
  );
  if (entryPx >= takeProfit1 - 0.005) return null;
  if (entryPx >= takeProfit3 - 0.005) return null;
  return { stopLoss, takeProfit1, takeProfit2, takeProfit3 };
}

function bearishFvg(first: PriceBar, third: PriceBar): { lower: number; upper: number } | null {
  if (third.high >= first.low) return null;
  return { lower: third.high, upper: first.low };
}

function bullishFvg(first: PriceBar, third: PriceBar): { lower: number; upper: number } | null {
  if (third.low <= first.high) return null;
  return { lower: first.high, upper: third.low };
}

function gapTouchesZone(gap: { lower: number; upper: number }, level: number, buffer: number): boolean {
  const zoneLow = level - buffer;
  const zoneHigh = level + buffer;
  return gap.upper >= zoneLow && gap.lower <= zoneHigh;
}

/** M15 limit at FVG high (BUY) or low (SELL) — filled when price trades through the level on the entry bar. */
export function pdFvgLimitOrderFilled(bar: PriceBar, side: 'BUY' | 'SELL', entry: number): boolean {
  if (side === 'BUY') return bar.low <= entry + 1e-9;
  return bar.high >= entry - 1e-9;
}

/** Retest wick through FVG entry edge (SELL: high ≥ FVG low; BUY: low ≤ FVG high). */
function fvgRetestAtEntry(
  bar: PriceBar,
  side: 'BUY' | 'SELL',
  entryPx: number,
  lower: number,
  upper: number,
): boolean {
  if (side === 'SELL') return bar.high >= entryPx - 1e-9 && bar.low <= upper + 1e-9;
  return bar.low <= entryPx + 1e-9 && bar.high >= lower - 1e-9;
}

function tp3Reached(
  bars: PriceBar[],
  fromIndex: number,
  side: 'BUY' | 'SELL',
  tp3: number,
): boolean {
  for (let i = fromIndex; i < bars.length; i += 1) {
    const bar = bars[i];
    if (side === 'BUY' && bar.high >= tp3) return true;
    if (side === 'SELL' && bar.low <= tp3) return true;
  }
  return false;
}

/** Align scan spacing with default backtest exit (TP1 or SL). */
function earliestSetupPerIstDaySide(setups: PdFvgFibVpSetup[]): PdFvgFibVpSetup[] {
  const best = new Map<string, PdFvgFibVpSetup>();
  for (const setup of setups) {
    const key = `${istCalendarDate(setup.entryTime)}:${setup.side}`;
    const prev = best.get(key);
    if (!prev || setup.entryTime < prev.entryTime) best.set(key, setup);
  }
  return [...best.values()].sort((a, b) => a.entryTime - b.entryTime);
}

function nextIndexAfterTp1OrSl(
  bars: PriceBar[],
  entryIndex: number,
  side: 'BUY' | 'SELL',
  stopLoss: number,
  tp1: number,
): number {
  for (let i = entryIndex; i < bars.length; i += 1) {
    const bar = bars[i];
    if (side === 'BUY' && (bar.low <= stopLoss || bar.high >= tp1)) return i + 1;
    if (side === 'SELL' && (bar.high >= stopLoss || bar.low <= tp1)) return i + 1;
  }
  return bars.length;
}

export function scanPdFvgFibVpSetups(
  bars: PriceBar[],
  paramsInput: StrategyParams,
  symbol = 'XAUUSD',
  d1Bars?: PriceBar[],
): PdFvgFibVpSetup[] {
  const params = resolvePdFvgFibVpParams(paramsInput);
  if (bars.length < 80) return [];

  const setups: PdFvgFibVpSetup[] = [];
  const dayCounts = new Map<string, { buy: number; sell: number }>();
  const campaigns: FvgCampaign[] = [];
  const pdByDay = buildPdContextByDay(bars, d1Bars, params.pdDayMode);

  const sideCount = (time: number, side: 'BUY' | 'SELL') => {
    const bucket = dayCounts.get(istCalendarDate(time)) ?? { buy: 0, sell: 0 };
    return side === 'BUY' ? bucket.buy : bucket.sell;
  };
  const canTradeSide = (side: 'BUY' | 'SELL', time: number) => {
    const maxSide = side === 'BUY' ? params.maxBuysPerDay : params.maxSellsPerDay;
    if (maxSide <= 0) return false;
    const bucket = dayCounts.get(istCalendarDate(time)) ?? { buy: 0, sell: 0 };
    const total = bucket.buy + bucket.sell;
    if (total >= params.maxTradesPerDay) return false;
    return sideCount(time, side) < maxSide;
  };
  const markTrade = (side: 'BUY' | 'SELL', time: number) => {
    const key = istCalendarDate(time);
    const bucket = dayCounts.get(key) ?? { buy: 0, sell: 0 };
    if (side === 'BUY') bucket.buy += 1;
    else bucket.sell += 1;
    dayCounts.set(key, bucket);
    for (const campaign of campaigns) {
      if (campaign.side === side) campaign.closed = true;
    }
  };

  const vpPass = (
    side: 'BUY' | 'SELL',
    entryPx: number,
    tp3: number,
    ctx: PdLevelContext,
  ) => {
    if (!params.vpFilterEnabled) return true;
    const profile = buildVolumeProfileBars(ctx.pdh, ctx.pdl, ctx.profileBars, params);
    return profile ? targetAchievableByVolumeProfile(side, entryPx, tp3, profile) : true;
  };

  const hasOpenCampaign = (side: 'BUY' | 'SELL', day: string) =>
    campaigns.some((c) => !c.closed && c.side === side && istCalendarDate(bars[c.formedIndex].time) === day);

  for (let k = 2; k < bars.length - 1; k += 1) {
    const ctx = pdByDay.get(istCalendarDate(bars[k].time)) ?? null;
    if (!ctx) continue;
    const { pdh, pdl } = ctx;

    const bear = bearishFvg(bars[k - 2], bars[k]);
    const bull = bullishFvg(bars[k - 2], bars[k]);
    const day = istCalendarDate(bars[k].time);
    if (
      bear
      && bear.upper - bear.lower >= params.minFvgPoints
      && gapTouchesZone(bear, pdh, params.zoneBufferPoints)
      && canTradeSide('SELL', bars[k].time)
      && !hasOpenCampaign('SELL', day)
    ) {
      const entryPx = roundPx(symbol, bear.lower);
      const levels = fibTargets(symbol, 'SELL', entryPx, pdl, pdh, params);
      if (levels && vpPass('SELL', entryPx, levels.takeProfit3, ctx)) {
        campaigns.push({
          side: 'SELL',
          lower: bear.lower,
          upper: bear.upper,
          pdh,
          pdl,
          formedIndex: k,
          reentries: 0,
          closed: false,
          nextEntryIndex: k + 1,
        });
      }
    }
    if (
      bull
      && bull.upper - bull.lower >= params.minFvgPoints
      && gapTouchesZone(bull, pdl, params.zoneBufferPoints)
      && canTradeSide('BUY', bars[k].time)
      && !hasOpenCampaign('BUY', day)
    ) {
      const entryPx = roundPx(symbol, bull.upper);
      const levels = fibTargets(symbol, 'BUY', entryPx, pdl, pdh, params);
      if (levels && vpPass('BUY', entryPx, levels.takeProfit3, ctx)) {
        campaigns.push({
          side: 'BUY',
          lower: bull.lower,
          upper: bull.upper,
          pdh,
          pdl,
          formedIndex: k,
          reentries: 0,
          closed: false,
          nextEntryIndex: k + 1,
        });
      }
    }

    for (const campaign of campaigns) {
      if (campaign.closed || k < campaign.nextEntryIndex || k <= campaign.formedIndex) continue;
      if (k > campaign.formedIndex + params.retestWindow * 4 && campaign.reentries === 0) {
        campaign.closed = true;
        continue;
      }

      const edgePx = campaign.side === 'BUY' ? campaign.upper : campaign.lower;
      const levelsAtBar = fibTargets(symbol, campaign.side, edgePx, campaign.pdl, campaign.pdh, params);
      if (!levelsAtBar) {
        campaign.closed = true;
        continue;
      }
      if (campaign.reentries > 0 && tp3Reached(bars, campaign.formedIndex, campaign.side, levelsAtBar.takeProfit3)) {
        campaign.closed = true;
        continue;
      }

      const entryEdge = campaign.side === 'BUY' ? campaign.upper : campaign.lower;
      const entryPx = roundPx(symbol, entryEdge);
      if (!fvgRetestAtEntry(bars[k], campaign.side, entryPx, campaign.lower, campaign.upper)) continue;
      if (k + 1 >= bars.length) continue;

      /** Retest on bar k (~6:10 on 6:00 candle); active next M15 open (6:15). */
      const entryIndex = k + 1;
      const entryTime = bars[k + 1].time;
      if (!canTradeSide(campaign.side, entryTime)) continue;

      const levels = fibTargets(symbol, campaign.side, entryPx, campaign.pdl, campaign.pdh, params);
      if (!levels) continue;
      const isReentry = campaign.reentries > 0;
      setups.push({
        side: campaign.side,
        signalTime: bars[k].time,
        entryTime,
        entryPrice: entryPx,
        stopLoss: levels.stopLoss,
        takeProfit1: levels.takeProfit1,
        takeProfit2: levels.takeProfit2,
        takeProfit3: levels.takeProfit3,
        pdh: campaign.pdh,
        pdl: campaign.pdl,
        fvgLower: campaign.lower,
        fvgUpper: campaign.upper,
        reentry: isReentry,
        reason: isReentry
          ? `Re-entry ${campaign.side} at FVG ${campaign.side === 'BUY' ? 'high' : 'low'} (PDH ${campaign.pdh.toFixed(2)} / PDL ${campaign.pdl.toFixed(2)}). Retest prior M15; active next candle. SL ${params.stopLossPoints} pts.`
          : `${campaign.side} FVG in PD${campaign.side === 'SELL' ? 'H' : 'L'} zone. FVG ${campaign.side === 'BUY' ? 'high' : 'low'} retest; active next M15 open. Fib SL ${params.stopLossPoints} pts.`,
      });
      markTrade(campaign.side, entryTime);
      campaign.reentries += 1;
      campaign.nextEntryIndex = nextIndexAfterTp1OrSl(
        bars,
        entryIndex,
        campaign.side,
        levels.stopLoss,
        levels.takeProfit1,
      );
      if (campaign.reentries > params.maxReentriesPerFvg) {
        campaign.closed = true;
      }
      break;
    }
  }

  return earliestSetupPerIstDaySide(setups);
}

export function latestPdLevels(bars: PriceBar[], d1Bars?: PriceBar[], paramsInput?: StrategyParams) {
  const last = bars.at(-1);
  if (!last) return null;
  const ctx = resolvePdLevelContext(
    bars,
    last.time,
    d1Bars,
    resolvePdFvgFibVpParams(paramsInput ?? {}).pdDayMode,
  );
  if (!ctx) return null;
  return {
    pdh: ctx.pdh,
    pdl: ctx.pdl,
    fromTime: ctx.priorD1Time,
    toTime: last.time,
  };
}

export function evaluatePdFvgFibVpLive(input: {
  symbol: string;
  params: StrategyParams;
  bars: PriceBar[];
  d1Bars?: PriceBar[];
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
  if (input.bars.length < 80) {
    return { signal: 'HOLD', note: 'PDH/PDL FVG (Fib+VP) is waiting for enough M15 candles.' };
  }
  const setups = scanPdFvgFibVpSetups(input.bars, input.params, input.symbol, input.d1Bars);
  const lastBarTime = input.bars.at(-1)?.time ?? 0;
  const recent = setups.filter(
    (setup) => setup.entryTime <= lastBarTime && setup.entryTime >= lastBarTime - PD_FVG_SIGNAL_TF_SEC * 3,
  );
  const last = recent.length ? recent[recent.length - 1] : undefined;
  if (!last) {
    const levels = latestPdLevels(input.bars, input.d1Bars, input.params);
    const label = levels ? ` PDH ${levels.pdh.toFixed(2)} / PDL ${levels.pdl.toFixed(2)}.` : '';
    return { signal: 'HOLD', note: `No PDH/PDL FVG retest on the latest closed M15 candle.${label}` };
  }
  return {
    signal: last.side,
    alertKey: `PDH_PDL_FVG_FIB:M15:${last.entryTime}:${last.side}:${last.reentry ? 'R' : '1'}`,
    note: last.reason,
    entryPrice: last.entryPrice,
    stopLoss: last.stopLoss,
    takeProfit: last.takeProfit1,
    takeProfit1: last.takeProfit1,
    takeProfit2: last.takeProfit2,
    takeProfit3: last.takeProfit3,
  };
}