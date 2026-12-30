import type { ClosedTrade, ForexPerformanceRow, PeriodCell, RealisticRow } from './strategy-performance.schema';

export type Period = { from: string; to: string };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const IST_OFFSET_S = 19_800;
const round = (value: number) => Math.round(value * 100) / 100;
const isDay = (day?: string): day is string => DAY.test(day ?? '') && !Number.isNaN(Date.parse(`${day}T00:00:00Z`));
export const istDayOf = (seconds: number) => new Date((seconds + IST_OFFSET_S) * 1000).toISOString().slice(0, 10);

/** Both IST days (YYYY-MM-DD, first one not after the last), or null. */
export function readPeriod(from?: string, to?: string): Period | null {
  return isDay(from) && isDay(to) && from <= to ? { from, to } : null;
}

/** Up to about a month by day, longer by week. */
export const cellOf = ({ from, to }: Period): 'DAY' | 'WEEK' => (Date.parse(to) - Date.parse(from) > 34 * 86_400_000 ? 'WEEK' : 'DAY');

/** The net result per IST day or week of the entry, oldest first; days without a trade are left out. */
export function cellsOf(trades: ReadonlyArray<readonly [time: number, net: number]>, cell: 'DAY' | 'WEEK'): PeriodCell[] {
  const cells = new Map<string, PeriodCell>();
  for (const [time, net] of trades) {
    const day = istDayOf(time);
    const monday = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
    const key = cell === 'DAY' ? day : new Date(Date.parse(`${day}T00:00:00Z`) - monday * 86_400_000).toISOString().slice(0, 10);
    const [, sum, count] = cells.get(key) ?? [key, 0, 0];
    cells.set(key, [key, sum + net, count + 1]);
  }
  return [...cells.values()].map(([key, net, count]): PeriodCell => [key, round(net), count]).sort((a, b) => a[0].localeCompare(b[0]));
}

/** Trades, win rate and pips of a list of results in time order. */
export function resultOf(values: number[]): Omit<RealisticRow, 'cells'> {
  let net = 0;
  let peak = 0;
  let drawdown = 0;
  let won = 0;
  for (const pips of values) {
    net += pips;
    won += Math.max(0, pips);
    peak = Math.max(peak, net);
    drawdown = Math.max(drawdown, peak - net);
  }
  const lost = won - net;
  const wins = values.filter((pips) => pips > 0).length;
  return {
    trades: values.length,
    wins,
    winRate: values.length ? round((wins / values.length) * 100) : 0,
    profitFactor: lost > 0.001 ? round(won / lost) : null,
    netPips: round(net),
    maxDrawdownPips: round(drawdown),
  };
}

const inDays = (trades: ClosedTrade[], { from, to }: Period) => trades.filter(([time]) => { const day = istDayOf(time); return day >= from && day <= to; });

/**
 * The same row over some days only, by the IST day of the entry. The trades keep their stored order, so the whole
 * stored period gives the stored result again.
 */
export function rowInPeriod({ closed = [], realClosed, ...row }: ForexPerformanceRow, { from, to }: Period): ForexPerformanceRow {
  const pipsOf = (trades: ClosedTrade[]) => resultOf(inDays(trades, { from, to }).map(([, pips]) => pips));
  return { ...row, ...pipsOf(closed), ...(realClosed ? { realistic: pipsOf(realClosed) } : {}) };
}

/** The asked days as far as they are stored. */
export const within = (asked: Period, stored: Period): Period => ({
  from: asked.from > stored.from ? asked.from : stored.from, to: asked.to < stored.to ? asked.to : stored.to,
});

/** A stored set over the asked days. `ready` is false while the set was stored without its trades: then the whole period comes back. */
export function setInPeriod(doc: { from: string; to: string; rows: ForexPerformanceRow[] }, period: Period) {
  const stored = { from: doc.from, to: doc.to };
  if (!doc.rows.every((row) => row.closed)) return { ...stored, rows: doc.rows, stored, ready: false };
  const { from, to } = within(period, stored);
  const cell = cellOf({ from, to });
  const cells = (trades: ClosedTrade[]) => cellsOf(inDays(trades, { from, to }), cell);
  const rows = doc.rows.map((row): ForexPerformanceRow => {
    const { realistic, ...result } = rowInPeriod(row, { from, to });
    return {
      ...result, cells: cells(row.closed!),
      ...(realistic && row.realClosed ? { realistic: { ...realistic, cells: cells(row.realClosed) } } : {}),
    };
  });
  return { from, to, cell, rows, stored, ready: true };
}

export const closedTrade = (time: number, pips: number): ClosedTrade => [Math.round(time), Math.round(pips * 1000) / 1000];
