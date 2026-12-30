import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema } from 'mongoose';

/** Entry time (UTC seconds) and result in pips of one closed trade. */
export type ClosedTrade = [time: number, pips: number];

/** One day or week of a strategy: its first day (YYYY-MM-DD; a week begins on Monday), the net result and the number of trades. */
export type PeriodCell = [day: string, net: number, trades: number];

/** The same trades with their end worked out on smaller candles and after the spread (strategies/realistic-exit.ts). */
export interface RealisticRow {
  trades: number; wins: number; winRate: number; profitFactor: number | null; netPips: number; maxDrawdownPips: number;
  cells?: PeriodCell[];
}

/** One strategy on one forex symbol, from a backtest on the owner's MT5 candles. Pips, before spread and commission. */
export interface ForexPerformanceRow {
  strategyId: string;
  name: string;
  /** BOTH: the backtest strategies, which buy and sell. */
  side: 'BUY' | 'SELL' | 'BOTH';
  symbol: string;
  timeframe: string;
  trades: number;
  wins: number;
  /** Percent. */
  winRate: number;
  profitFactor: number | null;
  netPips: number;
  maxDrawdownPips: number;
  /** How the trades ended: target, stop, both in one candle (counted as stop), and exits at the entry price. */
  outcomes?: { target: number; stop: number; both: number; flat: number };
  /** Not shown on the public website. */
  dashboardOnly?: boolean;
  /** Every closed trade, so the result can be shown for any dates. Never sent. */
  closed?: ClosedTrade[];
  /** Missing in results stored before it existed. */
  realistic?: RealisticRow;
  /** As `closed`, for the realistic result. Never sent. */
  realClosed?: ClosedTrade[];
  /** Only when dates were asked. */
  cells?: PeriodCell[];
}

/** The newest forex results, one document per set (FOREX: candlestick, FOREX_ENGINE: backtest strategies, rebuilt once a day; FOREX_ENGINE_YEAR: the same over a year, once a week). */
@Schema({ collection: 'strategy_performance', timestamps: true })
export class StrategyPerformance {
  @Prop({ required: true, unique: true }) market!: string;
  /** YYYY-MM-DD of the first and last candle. */
  @Prop({ required: true }) from!: string;
  @Prop({ required: true }) to!: string;
  @Prop({ type: MongooseSchema.Types.Mixed, required: true }) rows!: ForexPerformanceRow[];
  @Prop({ default: '' }) error!: string;
  /** Calculation version: an older snapshot is rebuilt at once. */
  @Prop({ default: 0 }) version!: number;
}
export const StrategyPerformanceSchema = SchemaFactory.createForClass(StrategyPerformance);
