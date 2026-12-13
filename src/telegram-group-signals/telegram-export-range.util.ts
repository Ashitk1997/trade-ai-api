import { istDayEndExclusiveUtc, istDayStartUtc, istPeriodStart } from '../auto-trade/trade-journal.service';

export type TelegramExportRangeKind = 'today' | 'last_week' | 'last_3_months' | 'custom';

const MS_DAY = 24 * 60 * 60 * 1000;

export function resolveTelegramExportDateRange(input: {
  range: TelegramExportRangeKind;
  fromDate?: string;
  toDate?: string;
  now?: Date;
}): { from: Date; toExclusive: Date } {
  const now = input.now ?? new Date();
  if (input.range === 'custom') {
    const from = istDayStartUtc(input.fromDate ?? '');
    const toExclusive = istDayEndExclusiveUtc(input.toDate ?? '');
    if (!from || !toExclusive) {
      throw new Error('Custom range requires valid fromDate and toDate (YYYY-MM-DD, IST).');
    }
    if (from >= toExclusive) {
      throw new Error('fromDate must be on or before toDate.');
    }
    return { from, toExclusive };
  }
  const todayStart = istPeriodStart('day', now);
  const tomorrowStart = new Date(todayStart.getTime() + MS_DAY);
  if (input.range === 'today') {
    return { from: todayStart, toExclusive: tomorrowStart };
  }
  if (input.range === 'last_week') {
    return { from: new Date(todayStart.getTime() - 6 * MS_DAY), toExclusive: tomorrowStart };
  }
  return { from: new Date(todayStart.getTime() - 89 * MS_DAY), toExclusive: tomorrowStart };
}