export type UsageSegmentLike = {
  startedAt: Date;
  lastSeenAt: Date;
  endedAt?: Date | null;
};

/** Milliseconds a segment overlaps [from, to). Open segments count up to lastSeenAt only. */
export function segmentOverlapMs(segment: UsageSegmentLike, from: Date, to: Date): number {
  const start = segment.startedAt.getTime();
  const end = (segment.endedAt ?? segment.lastSeenAt).getTime();
  const lo = Math.max(start, from.getTime());
  const hi = Math.min(end, to.getTime());
  return hi > lo ? hi - lo : 0;
}

export function sumUsageMs(segments: UsageSegmentLike[], from: Date, to: Date): number {
  let total = 0;
  for (const segment of segments) total += segmentOverlapMs(segment, from, to);
  return total;
}

/** [start, end) of a calendar month in UTC. `month` is 1..12. */
export function utcMonthWindow(year: number, month: number): { from: Date; to: Date } {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error('Invalid year/month.');
  }
  return {
    from: new Date(Date.UTC(year, month - 1, 1)),
    to: new Date(Date.UTC(year, month, 1)),
  };
}

/** Parse "YYYY-MM"; defaults to the current UTC month. */
export function parseMonthKey(raw: string | undefined, now = new Date()): { year: number; month: number; key: string } {
  if (!raw) {
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth() + 1;
    return { year, month, key: `${year}-${String(month).padStart(2, '0')}` };
  }
  const match = /^(\d{4})-(\d{2})$/.exec(raw.trim());
  if (!match) throw new Error('Month must be formatted YYYY-MM.');
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) throw new Error('Month must be between 01 and 12.');
  return { year, month, key: `${match[1]}-${match[2]}` };
}

export const MS_PER_HOUR = 3_600_000;
