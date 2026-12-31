import type { AlertResult } from './schemas/alert-event.schema';
import { istDateKey, istDayRange } from './alert-outcome.util';

const DAY_MS = 86_400_000;
const BAR_MS = 5 * 60_000;
/** An alert that reached neither the SL nor the last target is not followed longer than this. */
export const RESULT_MAX_MS = 7 * DAY_MS;
/** The first candle must start this soon after the signal, or part of the move is missing. */
const FIRST_BAR_MS = 90 * 60_000;

/** Usual spread, in price. Taken off every result. */
function spreadOf(symbol: string): number {
  if (symbol.includes('XAU')) return 0.3;
  if (symbol.includes('XAG')) return 0.03;
  if (symbol.includes('BTC')) return 20;
  if (symbol.includes('ETH')) return 2;
  return symbol.includes('JPY') ? 0.015 : 0.00015;
}

/** USD of a price move of 1.0 on 0.01 lot; undefined when the pair is not priced in USD. */
export function usdPerPrice(symbol: string, price: number): number | undefined {
  if (symbol.includes('XAU')) return 1;
  if (symbol.includes('XAG')) return 50;
  if (symbol.includes('BTC') || symbol.includes('ETH')) return 0.01;
  if (symbol.slice(3, 6) === 'USD') return 1000;
  return symbol.startsWith('USD') && price > 0 ? 1000 / price : undefined;
}

export type ResultInput = {
  symbol: string;
  side: string;
  signalAt: Date;
  entry: number;
  sl: number;
  tps: (number | undefined)[];
  slTrail?: boolean;
};

export type ResultBar = { time: Date; high: number; low: number };

/**
 * Owner's rule: the result is the highest target reached before the SL. "SL" only when the SL came before any target.
 * The SL counts when price touches it, as at the broker. When one candle touches both, the SL counts as first.
 */
export function alertResult(input: ResultInput, bars: ResultBar[], now = Date.now()): AlertResult {
  const symbol = input.symbol.toUpperCase();
  const buy = input.side.toUpperCase() === 'BUY';
  const start = input.signalAt.getTime();
  const after = bars.filter((bar) => {
    const at = bar.time.getTime();
    return at > start && at <= start + RESULT_MAX_MS && at + BAR_MS <= now;
  });
  if (!after.length || after[0].time.getTime() - start > FIRST_BAR_MS) {
    return now - start > DAY_MS ? { status: 'NO_DATA', open: false } : { status: 'LIVE', open: true };
  }

  const targets = input.tps.flatMap((price, i) => (price == null ? [] : [{ price, level: i + 1 }]));
  let best: { price: number; level: number } | undefined;
  let endedAt: Date | undefined;
  for (const bar of after) {
    const stop = input.slTrail && best ? input.entry : input.sl;
    if (buy ? bar.low <= stop : bar.high >= stop) {
      endedAt = bar.time;
      break;
    }
    for (const target of targets) {
      if (target.level > (best?.level ?? 0) && (buy ? bar.high >= target.price : bar.low <= target.price)) best = target;
    }
    if (best && best === targets[targets.length - 1]) {
      endedAt = bar.time;
      break;
    }
  }

  const open = !endedAt && now - start <= RESULT_MAX_MS;
  if (!best && !endedAt) return open ? { status: 'LIVE', open } : { status: 'NO_DATA', open };

  const move = Math.abs((best ? best.price : input.sl) - input.entry);
  const points = (best ? move : -move) - spreadOf(symbol);
  const perPrice = usdPerPrice(symbol, input.entry);
  return {
    status: best ? (`TP${best.level}` as AlertResult['status']) : 'SL',
    open,
    points: round(points, 5),
    usd: perPrice === undefined ? undefined : round(points * perPrice, 2),
    endedAt,
  };
}

export type PnlRow = { at: Date; usd: number };

export type PnlSummary = {
  trades: number;
  wins: number;
  losses: number;
  winRate: number | null;
  netUsd: number;
  /** Total won / total lost; null while nothing was lost. */
  profitFactor: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  /** One row per IST day that has a result. */
  daily: { day: string; trades: number; net: number; cumulative: number }[];
};

export function summarizePnl(rows: PnlRow[]): PnlSummary {
  const sorted = [...rows].sort((a, b) => a.at.getTime() - b.at.getTime());
  const won = sorted.filter((row) => row.usd > 0);
  const lost = sorted.filter((row) => row.usd < 0);
  const sum = (list: PnlRow[]) => list.reduce((total, row) => total + row.usd, 0);
  const gain = sum(won);
  const loss = -sum(lost);
  const daily: PnlSummary['daily'] = [];
  let total = 0;
  for (const row of sorted) {
    const day = istDateKey(row.at);
    let last = daily[daily.length - 1];
    if (last?.day !== day) daily.push((last = { day, trades: 0, net: 0, cumulative: 0 }));
    total += row.usd;
    last.trades += 1;
    last.net = round(last.net + row.usd, 2);
    last.cumulative = round(total, 2);
  }
  return {
    trades: sorted.length,
    wins: won.length,
    losses: lost.length,
    winRate: sorted.length ? round((100 * won.length) / sorted.length, 1) : null,
    netUsd: round(gain - loss, 2),
    profitFactor: loss > 0 ? round(gain / loss, 2) : null,
    avgWin: won.length ? round(gain / won.length, 2) : null,
    avgLoss: lost.length ? round(-loss / lost.length, 2) : null,
    daily,
  };
}

/** The hours the owner is watching: 12:00 up to 17:00 IST. */
export const QUIET_HOURS_IST = { from: 12, to: 17 } as const;

export function inQuietHours(at: Date): boolean {
  const hour = new Date(at.getTime() + 5.5 * 3_600_000).getUTCHours();
  return hour >= QUIET_HOURS_IST.from && hour < QUIET_HOURS_IST.to;
}

export type AlertFilter = { days?: number; timeframe?: string; side?: string };

/** Query values from the page; anything unknown means "all". */
export function parseAlertFilter(query: { days?: string; timeframe?: string; side?: string }): AlertFilter {
  const days = Math.floor(Number(query.days));
  const side = String(query.side ?? '').toUpperCase();
  const timeframe = String(query.timeframe ?? '');
  return {
    days: days > 0 ? Math.min(days, 365) : undefined,
    timeframe: /^\d{1,2}[mhd]$/.test(timeframe) ? timeframe : undefined,
    side: side === 'BUY' || side === 'SELL' ? side : undefined,
  };
}

/** `days` = calendar days in IST with today as the last one. */
export function alertFilterQuery(filter: AlertFilter, now = new Date()): Record<string, unknown> {
  return {
    ...(filter.days
      ? { createdAt: { $gte: new Date(istDayRange(now).start.getTime() - (filter.days - 1) * DAY_MS) } }
      : {}),
    ...(filter.timeframe ? { timeframe: filter.timeframe } : {}),
    ...(filter.side ? { decision: filter.side } : {}),
  };
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
