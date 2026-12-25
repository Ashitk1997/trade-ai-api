import { istClock } from '../market/session';

/** RUPEES: real option prices. POINTS: no option prices, so only what the index moved. */
export type BacktestUnit = 'RUPEES' | 'POINTS';

export interface BacktestTrade {
  side: 'BUY' | 'SELL';
  /** Epoch seconds, exact to the minute. */
  entryAt: number;
  exitAt: number;
  spotEntry: number;
  spotStop: number;
  spotTarget1?: number;
  /** Missing for a strategy with its own exits. */
  spotTarget?: number;
  /** Such a strategy's exits in order. Backtests before 25 Dec 2026 have no lots: one third each. */
  parts?: Array<{ at: number; spot: number; reason: string; lots?: number; price?: number }>;
  spotAtEntry: number;
  /** High and low of the trading day before. For information only. */
  previousHigh?: number;
  previousLow?: number;
  spotAtExit: number;
  exitReason: string;
  /** When half was sold at the first target. */
  target1At?: number;
  optionType: 'CE' | 'PE';
  strike: number;
  /** Index points in the direction of the trade, before any cost. The average of both halves when half was sold first. */
  points: number;
  quantity?: number;
  /**
   * Prices of one option. In RUPEES they are the broker's, and missing when it had none. In POINTS they are
   * calculated (premium.ts), and so are always the three below: about what the option costs at each index level.
   */
  entryPrice?: number;
  target1Price?: number;
  exitPrice?: number;
  charges?: number;
  stopPremium?: number;
  target1Premium?: number;
  targetPremium?: number;
  /** RUPEES: after charges. */
  net?: number;
  /** POINTS: the same, but from calculated prices. */
  estimate?: number;
}

export interface MonthRow {
  month: string;
  trades: number;
  net: number;
  estimate?: number;
}

/** Money fields are index points when the unit is POINTS; charges are then 0. */
export interface BacktestSummary {
  /** Setups found on the index, also those that never reached the entry. */
  setups: number;
  trades: number;
  /** Entered, but left out of every total: the option price or the index candles up to the exit are missing. */
  noData: number;
  wins: number;
  /** How often half was sold at the first target, and how the trades ended. */
  target1Hits: number;
  exits: Record<string, number>;
  /** Percent of trades with a profit after charges. */
  winRate: number;
  gross: number;
  charges: number;
  net: number;
  /** Profits divided by losses; null when nothing was lost. */
  profitFactor: number | null;
  /** Largest fall of the running net result from its highest point, as a positive number. */
  maxDrawdown: number;
  /** Only for POINTS, when the lot size is known: the sum of the trades' estimates, and its largest fall. */
  estimate?: number;
  estimateDrawdown?: number;
}

export const round = (value: number) => Math.round(value * 100) / 100;

/** `unfinished`: entered trades without a known exit. They are not in `all`. */
export function summarize(
  setups: number, all: BacktestTrade[], unfinished: number, unit: BacktestUnit,
): { summary: BacktestSummary; months: MonthRow[] } {
  const result = (trade: BacktestTrade) => (unit === 'POINTS' ? trade.points : trade.net);
  const priced = all.filter((t) => result(t) !== undefined).sort((a, b) => a.exitAt - b.exitAt);
  const months = new Map<string, MonthRow>();
  let net = 0;
  let charges = 0;
  let won = 0;
  let lost = 0;
  let wins = 0;
  let peak = 0;
  let maxDrawdown = 0;
  let estimate: number | undefined;
  let estimatePeak = 0;
  let estimateDrawdown = 0;
  const exits: Record<string, number> = {};
  // Without the lot size of one index its trades have no estimate, and a sum of the others would be misleading.
  const estimated = priced.every((trade) => trade.estimate !== undefined);
  for (const trade of priced) {
    const value = result(trade)!;
    net += value;
    if (unit === 'RUPEES') charges += trade.charges ?? 0;
    exits[trade.exitReason] = (exits[trade.exitReason] ?? 0) + 1;
    if (value > 0) {
      wins += 1;
      won += value;
    } else lost -= value;
    peak = Math.max(peak, net);
    maxDrawdown = Math.max(maxDrawdown, peak - net);
    const month = istClock(trade.exitAt).day.slice(0, 7);
    const row = months.get(month) ?? { month, trades: 0, net: 0 };
    months.set(month, {
      month, trades: row.trades + 1, net: round(row.net + value),
      ...(estimated ? { estimate: round((row.estimate ?? 0) + trade.estimate!) } : {}),
    });
    if (estimated) {
      estimate = (estimate ?? 0) + trade.estimate!;
      estimatePeak = Math.max(estimatePeak, estimate);
      estimateDrawdown = Math.max(estimateDrawdown, estimatePeak - estimate);
    }
  }
  return {
    summary: {
      setups,
      trades: priced.length,
      noData: all.length - priced.length + unfinished,
      wins,
      target1Hits: priced.filter((t) => t.target1At !== undefined).length,
      exits,
      winRate: priced.length ? Math.round((wins / priced.length) * 1000) / 10 : 0,
      gross: round(net + charges),
      charges: round(charges),
      net: round(net),
      profitFactor: lost > 0 ? round(won / lost) : null,
      maxDrawdown: round(maxDrawdown),
      ...(estimate === undefined ? {} : { estimate: round(estimate), estimateDrawdown: round(estimateDrawdown) }),
    },
    months: [...months.values()],
  };
}
