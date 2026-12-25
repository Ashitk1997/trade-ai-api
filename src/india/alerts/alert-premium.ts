import { OptionType } from '../broker/broker.types';
import { impliedVolatility, optionPremium } from '../backtest/premium';

export interface PremiumPlan {
  entry: number;
  stop: number;
  /** Missing when the strategy has no target. */
  target1?: number;
  target?: number;
}

/**
 * Option prices for an alert. `ltp` is the real price of the option when the index reached the entry; its volatility
 * prices the option at the index's stop loss and targets (Black-Scholes, as in backtests), so the levels read as
 * premiums. Without a TP1 in the strategy, TP1 is halfway to the target, for the message only.
 */
export function premiumPlan(
  option: { optionType: OptionType; strike: number; expiry: string },
  spot: number,
  ltp: number,
  levels: { stop: number; target1?: number; target?: number },
  now: number,
): PremiumPlan {
  const at = { type: option.optionType, strike: option.strike, expiry: option.expiry, time: now };
  const volatility = impliedVolatility(at, spot, ltp);
  const price = (index: number) => optionPremium(at, index, volatility);
  return {
    entry: ltp,
    stop: price(levels.stop),
    ...(levels.target === undefined ? {} : { target1: price(levels.target1 ?? (spot + levels.target) / 2), target: price(levels.target) }),
  };
}

/**
 * Estimated option prices for the signal card, before the entry: the option's price now (`ltp`, with the index at
 * `spot`) gives its volatility, which prices it at the entry, stop loss and targets. The ACTIVE card has the real ones.
 */
export function setupPremiumPlan(
  option: { optionType: OptionType; strike: number; expiry: string },
  spot: number,
  ltp: number,
  levels: { entry: number; stop: number; target1?: number; target?: number },
  now: number,
): PremiumPlan {
  const at = { type: option.optionType, strike: option.strike, expiry: option.expiry, time: now };
  const volatility = impliedVolatility(at, spot, ltp);
  const price = (index: number) => optionPremium(at, index, volatility);
  return {
    entry: price(levels.entry),
    stop: price(levels.stop),
    ...(levels.target === undefined ? {} : {
      target1: price(levels.target1 ?? (levels.entry + levels.target) / 2), target: price(levels.target),
    }),
  };
}
