import { optionCharges } from '../backtest/charges';
import type { Underlying } from '../broker/broker.types';
import { SQUARE_OFF, istClock } from '../market/session';
import type { FusionExitReason, IndiaFusionTrade } from './fusion.schema';

type Levels = Pick<
  IndiaFusionTrade, 'optionType' | 'spotEntry' | 'spotStop' | 'spotTarget1' | 'spotTarget2' | 'tradingDay' | 'target1Done' | 'slTrail'
>;

/**
 * What the index price `spot` at `now` means for an open Fusion paper trade, with the backtest's rules: the stop loss
 * first, then TP2; 15:15 (or a later day) closes it. TP1 only sends a message, and with the SL trail the stop loss is at the
 * entry from then on.
 */
export function fusionExit(trade: Levels, spot: number | undefined, now: number): { exit?: FusionExitReason; target1?: boolean } {
  const clock = istClock(now);
  if (clock.day !== trade.tradingDay || clock.seconds >= SQUARE_OFF) return { exit: 'SQUARE_OFF' };
  if (spot === undefined) return {};
  const call = trade.optionType === 'CE';
  const moved = Boolean(trade.slTrail) && trade.target1Done;
  const stop = moved ? trade.spotEntry : trade.spotStop;
  if (call ? spot <= stop : spot >= stop) return { exit: moved ? 'BREAKEVEN' : 'STOP_LOSS' };
  if (call ? spot >= trade.spotTarget2 : spot <= trade.spotTarget2) return { exit: 'TARGET' };
  if (!trade.target1Done && (call ? spot >= trade.spotTarget1 : spot <= trade.spotTarget1)) return { target1: true };
  return {};
}

/**
 * Is this one of the owner's paper trades: their alert, or else one that runs by their SL trail setting. Trades from
 * before the switch are everybody's.
 */
export function seesTrade(trade: Pick<IndiaFusionTrade, 'owners' | 'slTrail'>, ownerId: string, slTrail: boolean): boolean {
  return !trade.owners || trade.owners.includes(ownerId) || Boolean(trade.slTrail) === slTrail;
}

/** Option points and rupees of one lot, before and after estimated charges (brokerage, taxes, exchange fees). */
export function fusionResult(underlying: Underlying, lotSize: number, entry: number, exit: number) {
  const points = Math.round((exit - entry) * 100) / 100;
  const pnl = Math.round(points * lotSize * 100) / 100;
  const charges = optionCharges(underlying, entry * lotSize, [exit * lotSize]);
  return { points, pnl, charges, netPnl: Math.round((pnl - charges) * 100) / 100 };
}

export interface FusionTradeStats {
  trades: number;
  wins: number;
  winRate: number;
  points: number;
  pnl: number;
  netPnl: number;
  targets: number;
  stops: number;
}

/** Totals of closed paper trades; a win is a positive net result. */
export function fusionStats(trades: Array<Pick<IndiaFusionTrade, 'points' | 'pnl' | 'netPnl'> & { exitReason?: string }>): FusionTradeStats {
  const sum = (pick: (trade: (typeof trades)[number]) => number | undefined) =>
    Math.round(trades.reduce((total, trade) => total + (pick(trade) ?? 0), 0) * 100) / 100;
  const wins = trades.filter((trade) => (trade.netPnl ?? 0) > 0).length;
  return {
    trades: trades.length,
    wins,
    winRate: trades.length ? Math.round((wins / trades.length) * 1000) / 10 : 0,
    points: sum((trade) => trade.points),
    pnl: sum((trade) => trade.pnl),
    netPnl: sum((trade) => trade.netPnl),
    targets: trades.filter((trade) => trade.exitReason === 'TARGET').length,
    stops: trades.filter((trade) => trade.exitReason === 'STOP_LOSS').length,
  };
}
