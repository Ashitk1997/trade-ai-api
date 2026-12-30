/** A closed trade of the journal, as far as the results need it. */
export type ResultTrade = { strategyId?: string; pips?: number; highPips?: number; exitReason?: string; closedAt?: Date | string };

const EXIT_LABEL: Record<string, string> = {
  SL: 'Stop loss', TP1: 'First target', TP2: 'Final target', PROFIT_PROTECT: 'Profit protected', PROFIT_PROTECT_FULL: 'Profit protected (full)',
  OPPOSITE: 'Opposite signal', LOSS_GUARD: 'Loss guard', MONEY: 'Money target', OTHER: 'Other',
};

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const round = (value: number, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;
export const istDay = (at: Date | string | number) => new Date(new Date(at).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

/** Won ÷ lost; null when nothing was lost. */
const factor = (values: number[]) => {
  const lost = values.filter((v) => v < 0).reduce((sum, v) => sum - v, 0);
  return lost > 0 ? round(values.filter((v) => v > 0).reduce((sum, v) => sum + v, 0) / lost, 2) : null;
};
const rate = (values: number[]) => (values.length ? round((values.filter((v) => v > 0).length / values.length) * 100) : 0);

/**
 * Win rate and net pips per strategy and per IST day, over the user's own closed forex trades.
 * Pips, not dollars: the journal's dollar value is only right for gold. Trades without a result are left out.
 */
export function strategyResults(trades: ResultTrade[], nameOf: (id: string) => string | undefined) {
  const rows = trades
    .filter((row): row is ResultTrade & { pips: number; closedAt: Date | string } => Number.isFinite(row.pips) && Boolean(row.closedAt))
    .sort((a, b) => new Date(a.closedAt).getTime() - new Date(b.closedAt).getTime());

  let running = 0;
  let peak = 0;
  let maxDrawdown = 0;
  const strategies = new Map<string, number[]>();
  const days = new Map<string, { trades: number; net: number; cumulative: number }>();
  for (const row of rows) {
    running += row.pips;
    peak = Math.max(peak, running);
    maxDrawdown = Math.max(maxDrawdown, peak - running);
    const id = row.strategyId?.trim() || 'OTHER';
    strategies.set(id, [...(strategies.get(id) ?? []), row.pips]);
    const day = days.get(istDay(row.closedAt)) ?? { trades: 0, net: 0, cumulative: 0 };
    days.set(istDay(row.closedAt), { trades: day.trades + 1, net: day.net + row.pips, cumulative: running });
  }

  const hours = new Map<number, number[]>();
  const exits = new Map<string, number[]>();
  for (const row of rows) {
    const hour = new Date(new Date(row.closedAt).getTime() + IST_OFFSET_MS).getUTCHours();
    hours.set(hour, [...(hours.get(hour) ?? []), row.pips]);
    const reason = row.exitReason ?? 'OTHER';
    exits.set(reason, [...(exits.get(reason) ?? []), row.pips]);
  }
  const total = (values: number[]) => round(values.reduce((sum, v) => sum + v, 0));
  const withHigh = rows.filter((row) => Number.isFinite(row.highPips));

  const all = rows.map((row) => row.pips);
  return {
    trades: all.length,
    wins: all.filter((v) => v > 0).length,
    winRate: rate(all),
    net: round(running),
    profitFactor: factor(all),
    maxDrawdown: round(maxDrawdown),
    byStrategy: [...strategies.entries()].map(([id, values]) => ({
      id,
      name: id === 'OTHER' ? 'Manual / other' : nameOf(id) ?? id,
      trades: values.length,
      wins: values.filter((v) => v > 0).length,
      winRate: rate(values),
      net: total(values),
      profitFactor: factor(values),
    })).sort((a, b) => b.net - a.net),
    daily: [...days.entries()].map(([day, value]) => ({ day, trades: value.trades, net: round(value.net), cumulative: round(value.cumulative) })),
    /** By the IST hour a trade closed in: the journal does not know when an auto trade was opened. */
    byHour: [...hours.entries()].sort(([a], [b]) => a - b)
      .map(([hour, values]) => ({ hour, trades: values.length, wins: values.filter((v) => v > 0).length, net: total(values) })),
    exits: [...exits.entries()].map(([reason, values]) => ({ reason, label: EXIT_LABEL[reason] ?? reason, count: values.length, net: total(values) }))
      .sort((a, b) => b.count - a.count),
    /** Over the trades that have a best price: how much more they were worth there. */
    high: { trades: withHigh.length, missed: total(withHigh.map((row) => row.highPips! - row.pips)) },
  };
}
