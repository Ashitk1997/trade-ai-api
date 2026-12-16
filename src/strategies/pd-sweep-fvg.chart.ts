import type { LsfFvg, LsfSignal } from '../liquidity-sweep-fvg/core';
import { DAY_SEC } from '../liquidity-sweep-fvg/core';
import type { ChartBox, ChartDataPayload, ChartMarker } from './chart-data.builder';
import { priceDigits } from './chart-trade-levels.util';
import { runPdSweepFvgEngine } from './pd-fvg-fib-vp.strategy';
import { PriceBar, StrategyId, StrategyParams } from './strategy.types';

const COLORS = {
  pdh: '#ef5350',
  pdl: '#26a69a',
  rangeFill: 'rgba(126, 182, 255, 0.07)',
  rangeBorder: 'rgba(126, 182, 255, 0.35)',
  buySideSweep: '#ef5350',
  sellSideSweep: '#26a69a',
  bullFill: 'rgba(38, 166, 154, 0.22)',
  bullBorder: 'rgba(38, 166, 154, 0.8)',
  bearFill: 'rgba(239, 83, 80, 0.22)',
  bearBorder: 'rgba(239, 83, 80, 0.8)',
  mitigatedFill: 'rgba(255, 152, 0, 0.22)',
  mitigatedBorder: 'rgba(255, 152, 0, 0.8)',
  deadFill: 'rgba(158, 158, 158, 0.16)',
  deadBorder: 'rgba(158, 158, 158, 0.6)',
  entry: '#2962ff',
  stop: '#ef5350',
  target: '#26a69a',
};

/** Display options (numeric strategy params, 0/1 flags). */
function displayOptions(params: StrategyParams) {
  const bag = params as Record<string, number | undefined>;
  const num = (key: string, fallback: number) => {
    const value = bag[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  return {
    showPdRange: num('showPdRange', 1) >= 1,
    rangeHistoryDays: Math.max(1, Math.min(30, Math.floor(num('rangeHistoryDays', 5)))),
    showBullishFvg: num('showBullishFvg', 1) >= 1,
    showBearishFvg: num('showBearishFvg', 1) >= 1,
    showMitigatedZones: num('showMitigatedZones', 1) >= 1,
    showInvalidatedZones: num('showInvalidatedZones', 1) >= 1,
    maxHistoricalZones: Math.max(1, Math.min(200, Math.floor(num('maxHistoricalZones', 30)))),
  };
}

function zoneColors(fvg: LsfFvg): { fill: string; border: string } {
  if (fvg.status === 'MITIGATED') return { fill: COLORS.mitigatedFill, border: COLORS.mitigatedBorder };
  if (fvg.status === 'INVALIDATED' || fvg.status === 'EXPIRED') return { fill: COLORS.deadFill, border: COLORS.deadBorder };
  return fvg.direction === 'BULLISH'
    ? { fill: COLORS.bullFill, border: COLORS.bullBorder }
    : { fill: COLORS.bearFill, border: COLORS.bearBorder };
}

/** Where a level line stops: trade exit, order end, or the latest candle while still active. */
function signalEnd(signal: LsfSignal, lastTime: number): number {
  return signal.trade?.exitTime ?? signal.order.closedAt ?? lastTime;
}

export function buildPdSweepFvgChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
  d1Bars?: PriceBar[];
}): ChartDataPayload {
  const { symbol, timeframe, bars, params } = input;
  const opts = displayOptions(params);
  const digits = priceDigits(symbol);
  const fmt = (value: number) => value.toFixed(digits);
  const result = runPdSweepFvgEngine(bars, params, symbol, input.d1Bars);
  const lastTime = bars.at(-1)?.time ?? 0;
  const overlays: ChartDataPayload['overlays'] = [];
  const boxes: ChartBox[] = [];
  const markers: ChartMarker[] = [];
  const line = (id: string, title: string, color: string, from: number, to: number, price: number, lineStyle = 0) => {
    overlays.push({
      id,
      title,
      color,
      lineStyle,
      points: [{ time: from, value: price }, { time: to > from ? to : from + 60, value: price }],
    });
  };

  // Previous-day range: one rectangle per trading day, PDH/PDL lines with prices on the current day.
  if (opts.showPdRange) {
    const days = result.levels.filter((row) => row !== null).slice(-opts.rangeHistoryDays);
    days.forEach((levels, index) => {
      const current = index === days.length - 1;
      const to = current ? lastTime : Math.min(levels!.dayStart + DAY_SEC, lastTime);
      boxes.push({
        id: `pd-range-${levels!.dayKey}`,
        fromTime: levels!.dayStart,
        toTime: to,
        top: levels!.pdh,
        bottom: levels!.pdl,
        fill: COLORS.rangeFill,
        border: COLORS.rangeBorder,
        label: current ? `PD range ${levels!.previousDayKey}` : undefined,
      });
      line(`pd-pdh-${levels!.dayKey}`, current ? `PDH ${fmt(levels!.pdh)}` : '', COLORS.pdh, levels!.dayStart, to, levels!.pdh, 2);
      line(`pd-pdl-${levels!.dayKey}`, current ? `PDL ${fmt(levels!.pdl)}` : '', COLORS.pdl, levels!.dayStart, to, levels!.pdl, 2);
    });
  }

  for (const sweep of result.sweeps) {
    const pdh = sweep.direction === 'PDH';
    if (sweep.kind === 'BREAKOUT') {
      markers.push({
        time: sweep.candleTime,
        position: pdh ? 'belowBar' : 'aboveBar',
        shape: pdh ? 'arrowUp' : 'arrowDown',
        text: `${sweep.direction} Break`,
        color: pdh ? COLORS.sellSideSweep : COLORS.buySideSweep,
      });
      continue;
    }
    markers.push({
      time: sweep.candleTime,
      position: pdh ? 'aboveBar' : 'belowBar',
      shape: pdh ? 'arrowDown' : 'arrowUp',
      text: `${sweep.direction} Sweep ${fmt(sweep.wickExtreme)}`,
      color: pdh ? COLORS.buySideSweep : COLORS.sellSideSweep,
    });
  }

  const visibleZones = result.fvgs
    .filter((fvg) => (fvg.direction === 'BULLISH' ? opts.showBullishFvg : opts.showBearishFvg))
    .filter((fvg) => opts.showMitigatedZones || fvg.status !== 'MITIGATED')
    .filter((fvg) => opts.showInvalidatedZones || fvg.status !== 'INVALIDATED')
    .slice(-opts.maxHistoricalZones);
  for (const fvg of visibleZones) {
    const end = fvg.invalidatedAt ?? fvg.expiredAt ?? lastTime;
    const colors = zoneColors(fvg);
    boxes.push({
      id: `fvg-${fvg.fvgId}`,
      fromTime: fvg.firstCandleTime,
      toTime: Math.max(end, fvg.createdTime),
      top: fvg.high,
      bottom: fvg.low,
      fill: colors.fill,
      border: colors.border,
      label: `${fvg.direction === 'BULLISH' ? 'Bull' : 'Bear'} FVG ${fmt(fvg.low)}–${fmt(fvg.high)} · ${fvg.status}`,
    });
  }

  // Trade levels: lines stop when the order expires/cancels or the trade closes.
  const shownSignals = result.signals.slice(-opts.maxHistoricalZones);
  shownSignals.forEach((signal, index) => {
    const latest = index === shownSignals.length - 1;
    const to = signalEnd(signal, lastTime);
    const tag = `pdsf-${signal.signalId}`;
    line(`${tag}-entry`, latest ? `Entry ${fmt(signal.entry)}` : '', COLORS.entry, signal.createdAt, to, signal.entry);
    const beAt = signal.breakEvenAt !== undefined && signal.breakEvenAt < to ? signal.breakEvenAt : undefined;
    line(`${tag}-sl`, latest && beAt === undefined ? `SL ${fmt(signal.initialStopLoss)}` : '', COLORS.stop, signal.createdAt, beAt ?? to, signal.initialStopLoss, 2);
    if (beAt !== undefined) line(`${tag}-be`, latest ? `BE SL ${fmt(signal.entry)}` : '', COLORS.stop, beAt, to, signal.entry, 2);
    signal.takeProfits.forEach((price, k) => {
      const exitLevel = price === signal.takeProfit;
      line(`${tag}-tp${k + 1}`, latest ? `TP${k + 1} ${fmt(price)}` : '', COLORS.target, signal.createdAt, to, price, exitLevel ? 0 : 2);
    });
    if (signal.order.filledAt !== undefined) {
      markers.push({
        time: signal.order.filledAt,
        position: signal.side === 'BUY' ? 'belowBar' : 'aboveBar',
        shape: signal.side === 'BUY' ? 'arrowUp' : 'arrowDown',
        text: `${signal.sequence > 0 ? 'Re ' : ''}${signal.side} ${fmt(signal.order.fillPrice ?? signal.entry)}`,
        color: COLORS.entry,
      });
    }
    if (signal.trade?.exit === 'TP' || signal.trade?.exit === 'SL') {
      markers.push({
        time: signal.trade.exitTime ?? to,
        position: signal.side === 'BUY' ? 'aboveBar' : 'belowBar',
        shape: 'circle',
        text: `${signal.trade.breakEven ? 'BE' : signal.trade.exit}${signal.trade.ambiguous ? '?' : ''} ${fmt(signal.trade.exitPrice ?? 0)}`,
        color: signal.trade.exit === 'TP' ? COLORS.target : COLORS.stop,
      });
    }
  });

  markers.sort((a, b) => a.time - b.time);
  const closed = result.signals.filter((signal) => signal.trade && signal.trade.exit !== 'OPEN');
  const wins = closed.filter((signal) => (signal.trade?.points ?? 0) > 0).length;
  const netPoints = closed.reduce((sum, signal) => sum + (signal.trade?.points ?? 0), 0);
  const levels = result.levels.at(-1);
  const pending = result.signals.filter((signal) => signal.order.status === 'PENDING');
  const sweptToday = levels ? result.sweeps.filter((sweep) => sweep.dayKey === levels.dayKey).map((sweep) => sweep.direction) : [];
  const note = levels
    ? `PDH ${fmt(levels.pdh)} / PDL ${fmt(levels.pdl)} · ${input.strategyId === 'PDH_PDL_BREAKOUT_FVG' ? 'broken' : 'swept'}: ${sweptToday.length ? sweptToday.join(', ') : 'none'} · pending: `
      + (pending.length ? pending.map((signal) => `${signal.side} @ ${fmt(signal.entry)}`).join(', ') : 'none')
    : 'Waiting for a completed previous trading day.';

  return {
    symbol,
    timeframe,
    strategyId: input.strategyId,
    bars,
    overlays,
    boxes,
    rsi: [],
    markers,
    tradeSetups: result.signals.map((signal) => ({
      time: signal.createdAt,
      side: signal.side,
      entry: signal.entry,
      stopLoss: signal.initialStopLoss,
      takeProfit1: signal.takeProfit,
      takeProfit2: signal.takeProfit,
    })),
    showRsi: false,
    signalNote: note,
    pnl: {
      totalTrades: closed.length,
      wins,
      losses: closed.length - wins,
      winRate: closed.length ? (wins / closed.length) * 100 : 0,
      netPoints: Math.round(netPoints * 100) / 100,
    },
  };
}
