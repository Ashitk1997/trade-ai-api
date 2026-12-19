import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema } from 'mongoose';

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
}

/** The newest forex results, one document per set (FOREX: candlestick, FOREX_ENGINE: backtest strategies). Rebuilt once a day. */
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
