const TF_MIN: Record<string, number> = { '1m': 1, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240, '1d': 1440 };

export function tfMs(timeframe: string, bars: number): number {
  const m = TF_MIN[timeframe] ?? 5;
  return bars * m * 60 * 1000;
}

export function candlesAlignWithCall(
  rows: { time: Date | string }[],
  callAt: Date,
  timeframe: string,
  maxBarsDrift = 5,
): boolean {
  if (!rows.length) return false;
  const at = callAt.getTime();
  const last = new Date(rows[rows.length - 1].time).getTime();
  const slack = tfMs(timeframe, maxBarsDrift);
  return last >= at - slack && last <= at + slack;
}

export const JOURNAL_STUDY_TIMEFRAMES = ['4h', '1h', '15m', '5m'] as const;

/** Exclude the still-forming candle — SL/TP only on closed bars. */
export function filterClosedCandles<T extends { time: Date | string }>(candles: T[], timeframe: string, now = Date.now()): T[] {
  const barMs = tfMs(timeframe, 1);
  return candles.filter(c => new Date(c.time).getTime() + barMs <= now);
}