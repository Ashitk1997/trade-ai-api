import { partialCloseVolume, profitProtectLevel, resolveProfitProtectMinMfe } from '../auto-trade/profit-protect.util';
import type { ManagedTradePlan } from '../auto-trade/auto-trade-trailing.util';
import type { PriceBar } from './strategy.types';

import { BadRequestException } from '@nestjs/common';

export type BacktestProfitProtection = {
  mode: 'AUTO' | 'TELEGRAM';
  minRiskPct: number;
  minPeakPoints: number;
  retracePct: number;
  bookPct: number;
  fullCloseRetracePct: number;
  reEntryEnabled: boolean;
  reEntrySlPoints: number;
  reEntryUseLastBookVolume: boolean;
  maxCycles: number;
};

export type ProtectionSetup = {
  time: number;
  side: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  bars: PriceBar[];
  entryAtBarOpen?: boolean;
};

export type ProtectionOutcome = {
  exit: 'STOP_LOSS' | 'TARGET_3' | 'PROFIT_PROTECT' | 'OPEN';
  exitPrice: number;
  exitTime: number;
  grossPoints: number;
  costVolume: number;
  stopGap: boolean;
  tp1Hit: boolean;
  tp2Hit: boolean;
  tp3Hit: boolean;
};

export function validateBacktestProtectionSettings(
  settings: BacktestProfitProtection | undefined,
  symbol: string,
): void {
  if (!settings) return;
  if (!symbol.trim().toUpperCase().startsWith('XAUUSD')) {
    throw new BadRequestException(
      'Profit protection backtest currently supports XAUUSD symbols only (100 oz per lot assumed).',
    );
  }
  if (settings.mode === 'AUTO' && settings.bookPct > 99) {
    throw new BadRequestException('Auto Trade book percentage must not exceed 99.');
  }
  if (settings.mode === 'TELEGRAM' && settings.fullCloseRetracePct > 0
    && settings.fullCloseRetracePct <= settings.retracePct) {
    throw new BadRequestException('Full close retrace must exceed the first retrace, or be 0.');
  }
}

/** OHLC approximation: open, adverse wick, favorable wick, close; not tick-by-tick execution. */
export function simulateProfitProtection(
  setup: ProtectionSetup,
  lots: number,
  settings: BacktestProfitProtection,
  toSec = Infinity,
): ProtectionOutcome {
  const dir = setup.side === 'BUY' ? 1 : -1;
  const hits = { tp1Hit: false, tp2Hit: false, tp3Hit: false };
  let entry = setup.entry;
  let stop = setup.stopLoss;
  let peak = entry;
  let openLots = lots;
  let gross = 0;
  let costVolume = 0;
  let lastPrice = entry;
  let lastExitPrice = entry;
  let lastTime = setup.time;
  let bookedPeak: number | undefined;
  let pivot: number | undefined;
  let lastBookLots = lots;
  let cycles = 0;
  let finalExit: ProtectionOutcome['exit'] = 'OPEN';
  let finished = false;
  let stopGap = false;

  const plan = (): ManagedTradePlan => ({
    ticket: 0, side: setup.side, entryPrice: entry, stopLoss: stop,
    baselineStopLoss: stop, takeProfit1: setup.tp1, takeProfit2: setup.tp2,
    trailStage: 0, maxFavorablePrice: peak, profitProtectPeakBooked: bookedPeak,
  });
  const close = (price: number, volume: number) => {
    gross += (price - entry) * dir * volume;
    costVolume += volume;
    openLots = Math.max(0, Math.round((openLots - volume) * 100) / 100);
    lastPrice = price;
    lastExitPrice = price;
  };
  const complete = (exit: ProtectionOutcome['exit'], price: number) => {
    if (openLots > 0) close(price, openLots);
    finalExit = exit;
    finished = true;
  };
  const step = (from: number, to: number) => {
    let current = from;
    for (let iteration = 0; iteration < 20 && !finished; iteration += 1) {
      const favorable = (to - current) * dir > 0;
      if (openLots <= 0) {
        if (pivot === undefined) { finished = true; break; }
        if (!favorable && (to - setup.stopLoss) * dir <= 0) {
          finished = true;
          break;
        }
        if (favorable && (to - pivot) * dir > 0 && (current - pivot) * dir <= 0) {
          current = pivot;
          entry = pivot;
          stop = entry - dir * settings.reEntrySlPoints;
          peak = entry;
          bookedPeak = undefined;
          openLots = settings.reEntryUseLastBookVolume ? lastBookLots : lots;
          pivot = undefined;
          continue;
        }
        break;
      }

      if (favorable) {
        if ((to - setup.tp1) * dir >= 0) hits.tp1Hit = true;
        if ((to - setup.tp2) * dir >= 0) hits.tp2Hit = true;
        if ((to - setup.tp3) * dir >= 0) {
          hits.tp3Hit = true;
          complete('TARGET_3', (current - setup.tp3) * dir >= 0 ? current : setup.tp3);
          break;
        }
        if ((to - peak) * dir > 0) peak = to;
        break;
      }

      const candidates: Array<{ price: number; kind: 'stop' | 'book' | 'full' }> = [];
      if ((current - stop) * dir <= 0) candidates.push({ price: current, kind: 'stop' });
      else if ((to - stop) * dir <= 0) candidates.push({ price: stop, kind: 'stop' });

      const gained = (peak - entry) * dir;
      const minPeak = settings.mode === 'AUTO'
        ? resolveProfitProtectMinMfe(plan(), { profitProtectMinRiskPct: settings.minRiskPct })
        : Math.max(0.01, settings.minPeakPoints);
      if (gained >= minPeak && gained > 0) {
        const level = profitProtectLevel(plan(), settings.retracePct);
        const alreadyBooked = bookedPeak !== undefined && (peak - bookedPeak) * dir <= 0.0001;
        if (level !== null && !alreadyBooked && (to - level) * dir < 0 && (current - entry) * dir > 0) {
          candidates.push({ price: (current - level) * dir < 0 ? current : level, kind: 'book' });
        }
        if (settings.mode === 'TELEGRAM' && settings.fullCloseRetracePct > settings.retracePct) {
          const full = profitProtectLevel(plan(), settings.fullCloseRetracePct);
          if (full !== null && (to - full) * dir <= 0) {
            candidates.push({ price: (current - full) * dir < 0 ? current : full, kind: 'full' });
          }
        }
      }
      if (!candidates.length) break;
      const priority = { stop: 0, full: 1, book: 2 };
      candidates.sort((a, b) => (b.price - a.price) * dir || priority[a.kind] - priority[b.kind]);
      const event = candidates[0];
      current = event.price;
      if (event.kind === 'stop') { complete('STOP_LOSS', current); break; }
      const previousPeak = peak;
      const partial = event.kind === 'book' ? partialCloseVolume(openLots, settings.bookPct) : 0;
      const volume = partial > 0 ? partial : openLots;
      close(current, volume);
      lastBookLots = volume;
      bookedPeak = previousPeak;
      peak = current;
      if (openLots <= 0) {
        finalExit = 'PROFIT_PROTECT';
        cycles += 1;
        if (settings.mode === 'TELEGRAM' && settings.reEntryEnabled
          && (settings.maxCycles === 0 || cycles < settings.maxCycles)
          && (previousPeak - setup.tp3) * dir < 0) {
          pivot = previousPeak;
        } else finished = true;
      }
    }
  };

  const intervals = setup.bars.slice(1).map((bar, index) => bar.time - setup.bars[index].time).filter((value) => value > 0);
  const period = intervals.reduce((min, interval) => Math.min(min, interval), Infinity);
  for (const bar of setup.bars) {
    if (bar.time < setup.time || (bar.time === setup.time && !setup.entryAtBarOpen)
      || bar.time > toSec || (Number.isFinite(period) && bar.time + period - 1 > toSec) || finished) continue;
    lastTime = bar.time;
    const adverse = setup.side === 'BUY' ? bar.low : bar.high;
    const favorable = setup.side === 'BUY' ? bar.high : bar.low;
    if (openLots > 0 && (bar.open - stop) * dir <= 0) {
      stopGap = bar.time > setup.time && (bar.open - stop) * dir < -1e-9;
      complete('STOP_LOSS', bar.open);
    }
    else if (openLots > 0 && (bar.open - setup.tp3) * dir >= 0) {
      hits.tp1Hit = true;
      hits.tp2Hit = true;
      hits.tp3Hit = true;
      complete('TARGET_3', bar.open);
    } else if (openLots <= 0 && pivot !== undefined && (bar.open - setup.stopLoss) * dir <= 0) {
      finished = true;
    } else if (openLots <= 0 && pivot !== undefined && (bar.open - pivot) * dir > 0) {
      entry = bar.open;
      stop = entry - dir * settings.reEntrySlPoints;
      peak = entry;
      bookedPeak = undefined;
      openLots = settings.reEntryUseLastBookVolume ? lastBookLots : lots;
      pivot = undefined;
    } else if (openLots > 0) {
      if ((bar.open - peak) * dir > 0) peak = bar.open;
      if ((bar.open - setup.tp1) * dir >= 0) hits.tp1Hit = true;
      if ((bar.open - setup.tp2) * dir >= 0) hits.tp2Hit = true;
      step(bar.open, bar.open);
    }
    if (!finished) step(bar.open, adverse);
    if (!finished) step(adverse, favorable);
    if (!finished) step(favorable, bar.close);
    if (!finished) lastPrice = bar.close;
  }
  if (!finished && openLots <= 0) finalExit = 'PROFIT_PROTECT';
  return {
    exit: finalExit, exitPrice: finalExit === 'OPEN' ? lastPrice : lastExitPrice, exitTime: lastTime,
    grossPoints: gross / lots, costVolume: costVolume / lots, stopGap, ...hits,
  };
}
