export interface Bar {
  /** Candle start, epoch seconds. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export const TIMEFRAMES = [1, 5, 15, 60] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];
export type Side = 'BUY' | 'SELL';

export interface StrategyParams {
  /** Index points added beyond the pattern high/low for the stop loss. */
  slBufferPoints: number;
}

/** A setup on the index chart. BUY becomes a call (CE), SELL becomes a put (PE). All levels are index prices. */
export interface Setup {
  side: Side;
  entry: number;
  stopLoss: number;
  target: number;
  /** Start of the candle that completed the setup. */
  barTime: number;
}

/**
 * A strategy only reads closed index candles and returns a setup when the newest one completes it.
 * To add one: implement this and add it to strategy.registry.ts. Nothing else changes.
 */
export interface Strategy {
  readonly id: string;
  readonly name: string;
  readonly side: Side | 'BOTH';
  evaluate(closedBars: Bar[], params: StrategyParams): Setup | null;
}
