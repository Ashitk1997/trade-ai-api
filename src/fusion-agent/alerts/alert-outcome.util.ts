/** IST calendar day bounds for Mongo queries (UTC instants). */
export function istDayRange(forDate: Date): { start: Date; end: Date; label: string } {
  const label = istDateKey(forDate);
  const parts = label.split('-').map(Number);
  const y = parts[0];
  const m = parts[1];
  const d = parts[2];
  const startUtc = new Date(Date.UTC(y, m - 1, d, -5, -30, 0, 0));
  const endUtc = new Date(Date.UTC(y, m - 1, d + 1, -5, -30, 0, 0));
  return { start: startUtc, end: endUtc, label };
}

export function istDateKey(d: Date): string {
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

export type AlertLike = {
  decision: string;
  entry?: number;
  sl?: number;
  tp1?: number;
  tp2?: number;
  tp3?: number;
};

import type { LevelOutcome } from '../journal/journal-outcome.util';

/** SL counts only while the last closed bar still closed through SL (no “earlier SL” messaging). */
export function finalizeAlertSlByLastClose(
  side: string,
  sl: number,
  afterCandles: { c: number }[],
  outcome: LevelOutcome['outcome'],
): LevelOutcome['outcome'] {
  if (!afterCandles.length || !outcome.slHit) return outcome;
  const buy = side.toUpperCase() === 'BUY';
  const last = afterCandles[afterCandles.length - 1];
  const stillStopped = buy ? last.c <= sl : last.c >= sl;
  if (stillStopped) return outcome;

  const nextFirst: LevelOutcome['outcome']['firstEvent'] =
    outcome.tp3Hit ? 'TP3' : outcome.tp2Hit ? 'TP2' : outcome.tp1Hit ? 'TP1' : 'NONE';

  const profit = outcome.profit
    ? { ...outcome.profit, slLossPts: undefined, summaryMr: undefined, summaryEn: undefined }
    : outcome.profit;

  return {
    ...outcome,
    slHit: false,
    firstEvent: nextFirst,
    whyMissedMr: '',
    whyMissedEn: '',
    whyMissedHi: '',
    profit,
  };
}

/** Short alert-only summaries — Live = SL not closed through, no journal “why missed” essay. */
export function alertOutcomeSummaries(outcome: LevelOutcome['outcome']): {
  summaryMr?: string;
  summaryEn?: string;
} {
  const anyTp = outcome.tp1Hit || outcome.tp2Hit || outcome.tp3Hit;
  const p = outcome.profit;
  if (outcome.slHit) {
    return { summaryMr: p?.summaryMr, summaryEn: p?.summaryEn };
  }
  if (!anyTp) {
    return {
      summaryMr: 'गेतल्यापासून SL close झालेला नाही — Live.',
      summaryEn: 'No SL close since signal — Live.',
    };
  }
  return { summaryMr: p?.summaryMr ?? outcome.whyMissedMr, summaryEn: p?.summaryEn ?? outcome.whyMissedEn };
}

/** With the SL trail the trade ends when a candle after the one that reached TP1 closes back at the entry: later candles do not count. */
export function untilBackAtEntry<T extends { h: number; l: number; c: number }>(side: string, entry: number, tp1: number, candles: T[]): T[] {
  const buy = side.toUpperCase() === 'BUY';
  const first = candles.findIndex((bar) => (buy ? bar.h >= tp1 : bar.l <= tp1));
  if (first < 0) return candles;
  const back = candles.findIndex((bar, i) => i > first && (buy ? bar.c <= entry : bar.c >= entry));
  return back < 0 ? candles : candles.slice(0, back + 1);
}

export function detectHits(
  side: string,
  bar: { high: number; low: number; close: number },
  levels: { sl?: number; tp1?: number; tp2?: number; tp3?: number },
): { sl?: boolean; tp1?: boolean; tp2?: boolean; tp3?: boolean } {
  const buy = side.toUpperCase() === 'BUY';
  const out: { sl?: boolean; tp1?: boolean; tp2?: boolean; tp3?: boolean } = {};
  if (levels.sl != null) {
    // SL only on candle close through level (matches journal / UI)
    out.sl = buy ? bar.close <= levels.sl : bar.close >= levels.sl;
  }
  if (levels.tp1 != null) {
    out.tp1 = buy ? bar.high >= levels.tp1 : bar.low <= levels.tp1;
  }
  if (levels.tp2 != null) {
    out.tp2 = buy ? bar.high >= levels.tp2 : bar.low <= levels.tp2;
  }
  if (levels.tp3 != null) {
    out.tp3 = buy ? bar.high >= levels.tp3 : bar.low <= levels.tp3;
  }
  return out;
}

export function exitForReport(alert: {
  decision: string;
  entry?: number;
  sl?: number;
  tp1?: number;
  tp2?: number;
  tp3?: number;
  exitPrice?: number;
  telegramSlAt?: Date;
  telegramTp1At?: Date;
  telegramTp2At?: Date;
  telegramTp3At?: Date;
}): number | undefined {
  if (alert.exitPrice != null) return alert.exitPrice;
  if (alert.telegramSlAt && alert.sl != null) return alert.sl;
  if (alert.telegramTp3At && alert.tp3 != null) return alert.tp3;
  if (alert.telegramTp2At && alert.tp2 != null) return alert.tp2;
  if (alert.telegramTp1At && alert.tp1 != null) return alert.tp1;
  return undefined;
}
