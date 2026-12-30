export type StrategyMarket = 'FOREX' | 'INDIA';
export type StrategyOverride = { key: string; enabled: boolean };

/** A strategy as the owner's switches name it. The same pattern (Hammer) is a separate one in each market. */
export const strategyKey = (market: StrategyMarket, id: string) => `${market}:${id}`;

export const STRATEGY_OFF = 'This strategy is switched off by the platform owner.';
export const TELEGRAM_OFF = 'Telegram settings are not open for this account. Ask the platform owner.';

/** A customer's own switch comes before the one for everybody. */
export function strategyOn(key: string, disabled: readonly string[], overrides: readonly StrategyOverride[]): boolean {
  return overrides.find((row) => row.key === key)?.enabled ?? !disabled.includes(key);
}
