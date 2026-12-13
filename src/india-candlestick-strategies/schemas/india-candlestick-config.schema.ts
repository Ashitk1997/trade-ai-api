import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { CandlestickStrategyId, CandlestickTimeframe } from '../../candlestick-strategies/candlestick-strategy.types';

export type IndiaCandlestickConfigDocument = HydratedDocument<IndiaCandlestickConfigRecord>;

@Schema({ collection: 'india_candlestick_configs', timestamps: true })
export class IndiaCandlestickConfigRecord {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true, index: true })
  strategyId!: CandlestickStrategyId;

  @Prop({ default: false })
  enabled!: boolean;

  @Prop({ default: 'NSE_INDEX|Nifty 50' })
  instrumentKey!: string;

  @Prop({ default: 'NIFTY' })
  symbol!: string;

  @Prop({ default: '15M' })
  timeframe!: CandlestickTimeframe;

  @Prop({ default: 'BREAKOUT', enum: ['BREAKOUT', 'RETEST'] })
  entryMode!: 'BREAKOUT' | 'RETEST';

  @Prop()
  tickSizeOverride?: number;

  @Prop({ default: 2 })
  swingLeftBars!: number;

  @Prop({ default: 2 })
  swingRightBars!: number;

  @Prop({ default: 0.5 })
  minimumRiskReward!: number;

  @Prop()
  telegramChatId?: string;

  @Prop({ default: true })
  notificationsEnabled!: boolean;

  @Prop({ default: true })
  notifyPatternDetected!: boolean;

  @Prop({ default: true })
  notifyConfirmed!: boolean;

  @Prop({ default: true })
  notifyEntry!: boolean;

  @Prop({ default: true })
  notifyTpSl!: boolean;

  /** Telegram copy frames signals as ITM index options (CE/PE + strike). */
  @Prop({ default: true })
  optionsItmAlerts!: boolean;

  /** Optional strike step override (default Nifty 50, Sensex/BankNifty 100). */
  @Prop()
  optionStrikeStep?: number;
}

export const IndiaCandlestickConfigSchema = SchemaFactory.createForClass(IndiaCandlestickConfigRecord);
IndiaCandlestickConfigSchema.index({ ownerId: 1, strategyId: 1 }, { unique: true });